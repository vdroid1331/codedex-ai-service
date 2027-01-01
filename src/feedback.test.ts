// Needs a MongoDB and Redis that may be emptied: see README.md
import { hasDatabases } from './testEnv';

import assert from 'node:assert';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test, { after, before, beforeEach } from 'node:test';

import { AI_RESULT_CHANNEL, aiMessageSchema, DEFAULT_SETTINGS, type InterviewSource, type ProblemSource } from 'codedex-shared/contracts';
import { type AuthUser, ConflictError, NotFoundError, SETTINGS_KEY, UnauthorizedError } from 'codedex-shared/server';
import Redis from 'ioredis';
import mongoose from 'mongoose';

import createApp from './app';
import { Budget } from './budget';
import { Feedbacks } from './models';
import { geminiModel } from './providers/gemini';
import { openAIModel } from './providers/openai';
import type { Model } from './providers/provider';
import { addJobTo, createQueue, startWorker } from './queue';
import redis from './redis';

if(!hasDatabases) redis.disconnect();

const [FAILED, ACCEPTED, PROBLEM, INTERVIEW] = ['a', 'b', 'c', 'd'].map(letter => letter.repeat(24));
const EXPLANATION = { summary: 'It starts at zero.', cause: 'Negative numbers.', line: 1, nextStep: 'Try one number.' };
const COACHING = { summary: 'Clear.', strengths: [], improvements: ['Say what you did.'], questions: ['Why?'] };
const REVIEW = { timeComplexity: 'O(n)', spaceComplexity: 'O(1)', summary: 'Good.', issues: [], nextStep: 'Nothing.' };

/* eslint-disable @typescript-eslint/no-explicit-any */
test('AI feedback', { skip: !hasDatabases && 'set TEST_DB_URL and TEST_REDIS_PORT' }, async t => {
    // Plays the part of Google and OpenAI
    let requests: { url: string, headers: any, body: any }[] = [];
    let answers: { status?: number, body: object }[] = [];
    const provider = createServer((request, response) => {
        let text = '';
        request.on('data', chunk => text += chunk).on('end', () => {
            requests.push({ url: request.url!, headers: request.headers, body: JSON.parse(text) });
            const { status = 200, body } = answers.length > 1 ? answers.shift()! : answers[0];
            response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
        });
    });
    const google = (content: object | string, status = 'completed') => ({ body: {
        id: 'i1', status, steps: [{ type: 'model_output', content: [{ type: 'text', text: typeof content === 'string' ? content : JSON.stringify(content) }] }]
    } });
    const refusal = (status: number, code: string) => ({ status, body: { error: { code, message: 'no' } } });

    let submissions: Record<string, any>;
    let helpError: Error | undefined;
    let source: ProblemSource, interview: InterviewSource, looked: (string | undefined)[][];
    const asked: string[] = [];
    const services = {
        fetchHelp: async (userId: string, about: any) => {
            if(helpError) throw helpError;
            asked.push(userId);
            return { submission: submissions[about.submissionId] };
        },
        fetchProblem: async () => ({ title: 'Sum', difficulty: 'easy', description: 'Add.', testCases: [] }),
        fetchInterview: async (userId: string, _id: string, problemId?: string) => {
            if(helpError) throw helpError;
            looked.push([userId, problemId]);
            return interview;
        },
        fetchAnswer: async (userId: string) => {
            if(userId !== 'ann') throw new NotFoundError('Answer', FAILED);
            return { problemId: PROBLEM, text: 'We talked.', model: 'A model', checklist: ['Names the reason'] };
        },
        fetchStory: async () => {
            if(helpError) throw helpError;
            return { title: 'Late', text: 'Situation: We were late.' };
        },
        fetchSource: async () => source,
        fetchMatch: async () => ({ problemId: PROBLEM, language: 'PYTHON' as const, similarity: 91, codes: ['best = 0', 'top = 0'] })
    };
    const USERS: Record<string, AuthUser> = Object.fromEntries([['sam', ['ai:use', 'problem:create', 'problem:update:own']], ['mod', ['ai:use', 'contest:manage']], ['ann', ['ai:use']], ['bob', ['ai:use']], ['eve', []], ['adam', ['ai:use', 'queue:manage']]]
        .map(([id, permissions]) => [id, { id: id as string, permissions: permissions as string[], sessionId: 's', expiresAt: 0 }]));
    const authenticate = async (header?: string) => USERS[header ?? ''] ?? Promise.reject(new UnauthorizedError());

    let models: Model[], app: Awaited<ReturnType<typeof createApp>>, jobs: string[], waiting: string[], url: string;
    const start = async (list = models) => {
        await app?.fastify.close();
        app = await createApp({ addJob: async (id, canWait) => (canWait ? waiting : jobs).push(id), models: list, services, authenticate });
    };
    const call = async (user: string, method: 'GET' | 'POST', path: string, payload?: object) => {
        const response = await app.fastify.inject({ method, url: `/api/v1${path}`, payload, headers: { authorization: user } });
        const { data, message } = response.json();
        return { status: response.statusCode, data, message };
    };
    const explain = (user = 'ann') => call(user, 'POST', '/ai/feedback', { kind: 'explain', submissionId: FAILED });
    const hints = (code: string, user = 'ann') => call(user, 'POST', '/ai/feedback', { kind: 'hints', problemId: PROBLEM, language: 'C', code });
    const left = async (user = 'ann') => (await call(user, 'GET', '/ai/allowance')).data.left;
    /** What the worker does, without waiting between tries */
    const work = async (tries = 1, list = jobs) => {
        const id = list.shift()!;
        for(let i = 1; i <= tries; i++) await app.service.answer(id, i === tries).catch(() => {});
        return (await Feedbacks.findById(id).lean())!;
    };

    before(async () => {
        await mongoose.connect(process.env.ATLAS_DB_URL!);
        await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve));
        url = `http://127.0.0.1:${(provider.address() as AddressInfo).port}`;
    });
    beforeEach(async () => {
        await mongoose.connection.dropDatabase();
        await Feedbacks.syncIndexes();
        await redis.flushdb();
        [requests, answers, jobs, waiting, helpError, looked] = [[], [google(EXPLANATION)], [], [], undefined, []];
        interview = { kind: 'coding', minutes: 45, isRunning: true, secondsUsed: 600, waiting: 0, problems: [{ problemId: PROBLEM, tries: 0 }] };
        source = { title: 'Sum', difficulty: 'easy', description: 'Add.', authorId: 'sam', solution: { language: 'PYTHON', code: 'SOLUTION' }, testCases: [{ input: '1', output: '2' }] };
        const base = { problemId: PROBLEM, language: 'PYTHON', code: 'best = 0', passed: 1, total: 5 };
        submissions = { [FAILED]: { ...base, id: FAILED, status: 'WA', message: 'Failed on hidden test 2' }, [ACCEPTED]: { ...base, id: ACCEPTED, status: 'AC' } };
        models = ['main', 'overflow'].map(name => geminiModel({ apiKey: 'secret-key', name, dailyLimit: 3, baseUrl: url }));
        await start();
    });
    after(async () => {
        await app.fastify.close();
        provider.close();
        await mongoose.connection.dropDatabase();
        await mongoose.disconnect();
        await redis.quit();
    });

    await t.test('explains a failure, and tells the browser', async () => {
        const listener = new Redis({ port: Number(process.env.REDIS_PORT) });
        await listener.subscribe(AI_RESULT_CHANNEL);
        const heard = new Promise<string>(resolve => listener.once('message', (_channel, message) => resolve(message)));

        const { status, data } = await explain();
        assert.deepStrictEqual([status, data.status, await left()], [201, 'PENDING', 1]);
        await work();
        assert.deepStrictEqual(aiMessageSchema.parse(JSON.parse(await heard)).feedback.content, EXPLANATION);
        await listener.quit();

        const { data: saved } = await call('ann', 'GET', `/ai/feedback/${data.id}`);
        assert.deepStrictEqual([saved.status, saved.content, saved.model], ['DONE', EXPLANATION, 'main']);
        assert.deepStrictEqual((await call('ann', 'GET', `/ai/feedback?submissionId=${FAILED}`)).data, saved);
        assert.strictEqual((await Feedbacks.findById(data.id).lean())!.input, undefined);

        const [{ url: path, headers, body }] = requests;
        assert.match(path, /\/interactions$/);
        assert.strictEqual(headers['x-goog-api-key'], 'secret-key');
        assert.deepStrictEqual([body.model, body.store, body.response_format.mime_type], ['main', false, 'application/json']);
        assert.match(body.input, /1\| best = 0/);
        assert.ok(!JSON.stringify(body).includes('ann'), 'nothing about the user');
    });

    await t.test('feedback on a story is never shared', async () => {
        answers = [google(COACHING)];
        const ask = (user: string, storyId = FAILED) => call(user, 'POST', '/ai/feedback', { kind: 'story', storyId });
        const { data } = await ask('ann');
        await work();
        const { data: saved } = await call('ann', 'GET', `/ai/feedback?storyId=${FAILED}`);
        assert.deepStrictEqual([saved.id, saved.storyId, saved.content], [data.id, FAILED, COACHING]);
        assert.match(requests[0].body.system_instruction, /STAR form/);
        assert.strictEqual((await ask('ann')).data.id, data.id, 'the same story is free');
        assert.strictEqual(jobs.length, 0);

        // The same text
        assert.strictEqual((await ask('bob')).data.status, 'PENDING');
        assert.strictEqual((await ask('ann', ACCEPTED)).data.storyId, ACCEPTED);
        assert.strictEqual(jobs.length, 2);
        assert.strictEqual((await call('bob', 'GET', `/ai/feedback/${data.id}`)).status, 404);
        helpError = new ConflictError('There is no AI feedback while your interview is running');
        assert.strictEqual((await ask('ann')).status, 409);
    });

    await t.test('a written answer is compared with the model', async () => {
        answers = [google(COACHING)];
        const ask = (user: string) => call(user, 'POST', '/ai/feedback', { kind: 'answer', attemptId: FAILED });
        assert.strictEqual((await ask('ann')).data.problemId, PROBLEM);
        await work();
        const { input } = requests[0].body;
        for(const text of ['We talked.', 'A model', '- Names the reason', 'problem "Sum"']) assert.ok(input.includes(text), text);
        assert.deepStrictEqual((await call('ann', 'GET', `/ai/feedback?attemptId=${FAILED}`)).data.content, COACHING);
        assert.strictEqual((await ask('bob')).status, 404);
    });

    await t.test('others can neither see nor ask', async () => {
        const { data } = await explain();
        assert.strictEqual((await call('bob', 'GET', `/ai/feedback/${data.id}`)).status, 404);
        assert.strictEqual((await call('bob', 'GET', '/ai/feedback/nonsense')).status, 404);
        assert.strictEqual((await call('bob', 'GET', `/ai/feedback?submissionId=${FAILED}`)).data, null);
        assert.strictEqual((await explain('eve')).status, 403);
        assert.strictEqual((await explain('nobody')).status, 401);
        assert.deepStrictEqual([(await call('ann', 'GET', '/admin/ai')).status, (await call('adam', 'GET', '/admin/ai')).status], [403, 200]);
    });

    await t.test('the same question costs nothing the second time, for anyone', async () => {
        const doubles = await Promise.all([explain(), explain(), explain()]);
        assert.strictEqual(new Set(doubles.map(({ data }) => data.id)).size, 1);
        assert.deepStrictEqual([jobs.length, await left()], [1, 1]);
        await work();

        assert.strictEqual((await explain()).data.id, doubles[0].data.id);
        submissions[FAILED].code = 'best = 0  \r\n\n';
        const other = (await explain('bob')).data;
        assert.deepStrictEqual([other.status, other.content, await left('bob')], ['DONE', EXPLANATION, 2]);
        submissions[FAILED].code = 'best = -1';
        assert.strictEqual((await explain('bob')).data.status, 'PENDING');
        assert.strictEqual(requests.length, 1);
    });

    await t.test('everyone has a few a day, and admins have no limit', async () => {
        for(const code of ['a', 'b']) assert.strictEqual((await hints(code)).status, 201);
        const refused = await hints('c');
        assert.strictEqual(await Feedbacks.countDocuments(), 2);
        assert.strictEqual((await call('ann', 'GET', `/ai/feedback?problemId=${PROBLEM}`)).data.kind, 'hints');
        assert.deepStrictEqual([(await call('bob', 'GET', `/ai/feedback?problemId=${PROBLEM}`)).data, (await call('bob', 'GET', '/ai/feedback')).status], [null, 400]);
        assert.strictEqual(refused.status, 429);
        assert.match(refused.message, /2 AI requests/);
        for(const code of ['1', '2', '3']) assert.strictEqual((await hints(code, 'adam')).status, 201);
        assert.strictEqual(await left('adam'), undefined);
    });

    await t.test('only what makes sense is asked', async () => {
        assert.strictEqual((await call('ann', 'POST', '/ai/feedback', { kind: 'review', submissionId: FAILED })).status, 409);
        assert.strictEqual((await call('ann', 'POST', '/ai/feedback', { kind: 'explain', submissionId: ACCEPTED })).status, 409);
        submissions[FAILED].status = 'IE';
        assert.strictEqual((await explain()).status, 409);
        submissions[ACCEPTED].code = 'x'.repeat(20001);
        assert.strictEqual((await call('ann', 'POST', '/ai/feedback', { kind: 'review', submissionId: ACCEPTED })).status, 400);
        helpError = new ConflictError('This problem is in a contest right now');
        assert.deepStrictEqual([(await hints('a')).status, (await hints('a')).message], [409, 'This problem is in a contest right now']);
        assert.deepStrictEqual([jobs.length, await left()], [0, 2]);
    });

    await t.test('setters get ideas for tests of their own problems', async () => {
        const ask = (user: string) => call(user, 'POST', '/ai/feedback', { kind: 'tests', problemId: PROBLEM });
        source.signature = { name: 'sum', params: [{ name: 'nums', type: 'int[]' }], returns: 'int', sortAnswer: false };
        assert.deepStrictEqual([(await ask('ann')).status, (await ask('mod')).status], [403, 403]);
        const { status, data } = await ask('sam');
        assert.deepStrictEqual([status, data.problemId, jobs.length, waiting.length], [201, PROBLEM, 0, 1], 'users go first');
        const content = { tests: [{ purpose: 'Empty', code: 'test([])' }] };
        answers = [google(content)];
        assert.deepStrictEqual((await work(1, waiting)).content, content);
        assert.match(requests[0].body.input, /test\(nums: int\[\]\)[^]*Input:\n1\nOutput:\n2[^]*SOLUTION/);
        assert.strictEqual((await call('sam', 'GET', `/ai/feedback?problemId=${PROBLEM}&kind=tests`)).data.id, data.id);
        assert.strictEqual((await call('sam', 'GET', `/ai/feedback?problemId=${PROBLEM}`)).data, null);

        source.testCases = [];
        assert.strictEqual((await ask('sam')).data.status, 'PENDING', 'other tests, another question');
        source.solution = undefined;
        assert.deepStrictEqual([(await ask('sam')).status, (await ask('sam')).message], [409, 'Save a reference solution first. The expected outputs come from it.']);
        source.authorId = 'someone';
        assert.strictEqual((await ask('sam')).status, 403);
    });

    await t.test('every draft is a new one, and one that would not work is refused', async () => {
        const ask = (user = 'sam') => call(user, 'POST', '/ai/feedback', { kind: 'draft', topic: 'Stacks', difficulty: 'easy' });
        assert.deepStrictEqual([(await ask('ann')).status, (await ask('mod')).status], [403, 403]);
        const draft = {
            title: 'Plates', difficulty: 'easy', tags: ['Stack'], description: 'Stack them.', editorial: 'A stack.', solution: 'class Solution: pass',
            signature: { name: 'stack', params: [{ name: 'plates', type: 'int[]' }], returns: 'int', sortAnswer: false }, tests: [{ purpose: 'One', code: 'test([1])' }]
        };
        answers = [google(draft)];
        const first = (await ask()).data;
        assert.strictEqual((await ask()).data.id, first.id, 'a double click');
        assert.deepStrictEqual((await work(1, waiting)).content, draft);
        const second = (await ask()).data;
        assert.notStrictEqual(second.id, first.id);
        assert.strictEqual((await call('sam', 'GET', '/ai/feedback?kind=draft')).data.id, second.id);
        answers = [google({ ...draft, signature: { ...draft.signature, name: 'lambda' } })];
        assert.strictEqual((await work(1, waiting)).status, 'FAILED');
    });

    await t.test('a summary of a match, without a name', async () => {
        const ask = (user: string) => call(user, 'POST', '/ai/feedback', { kind: 'match', contestId: ACCEPTED, matchId: FAILED });
        assert.deepStrictEqual([(await ask('ann')).status, (await ask('sam')).status], [403, 403]);
        const { data } = await ask('mod');
        const content = { summary: 'Nearly the same.', alike: ['Line 1'], different: [], innocent: 'It is short.' };
        answers = [google(content)];
        assert.deepStrictEqual((await work(1, waiting)).content, content);
        const { input } = requests[0].body;
        assert.match(input, /first solution in Python[^]*1\| best = 0[^]*second solution in Python[^]*1\| top = 0/);
        assert.ok(!input.includes('SOLUTION'), 'the reference solution stays here');
        assert.strictEqual((await call('mod', 'GET', `/ai/feedback?matchId=${FAILED}`)).data.id, data.id);
    });

    const say = (text: string, user = 'ann', code = 'best = 0') =>
        call(user, 'POST', '/ai/feedback', { kind: 'interview', interviewId: INTERVIEW, problemId: PROBLEM, language: 'PYTHON', code, text });
    const chat = async (user = 'ann') => (await call(user, 'GET', `/ai/interviews/${INTERVIEW}`)).data;

    await t.test('an interview is a conversation, and costs one request', async () => {
        await start([models[0], { ...models[1], isQuick: true }]);
        answers = [google({ reply: 'What about zero?' })];
        const { status, data } = await say('I add them.');
        assert.deepStrictEqual([status, data.status, data.text, await left()], [201, 'PENDING', 'I add them.', 1]);
        assert.deepStrictEqual(looked, [['ann', PROBLEM]]);
        assert.strictEqual((await say('I add them.')).data.id, data.id, 'a double click');
        assert.strictEqual((await say('And then?')).status, 409, 'one at a time');
        assert.strictEqual((await work()).writtenBy, 'overflow', 'the quick one goes first');

        await hints('uses up the last request');
        jobs = [];
        assert.strictEqual(await left(), 0);
        assert.strictEqual((await say('It stays the same.', 'ann', 'best = 1')).status, 201, 'the first one paid for all');
        await work();
        const { input } = requests.at(-1)!.body;
        assert.match(input, /10 of 45 minutes[^]*1\| best = 1[^]*you said [^]*Hi![^]*candidate said [^]*I add them\.[^]*you said [^]*What about zero\?[^]*candidate says now [^]*It stays the same\./);
        const { messages, left: more } = await chat();
        assert.deepStrictEqual([messages.map(({ text, content }: any) => [text, content.reply]), more], [[['I add them.', 'What about zero?'], ['It stays the same.', 'What about zero?']], 10]);
        assert.deepStrictEqual(await chat('bob'), { messages: [], left: 12 });
        assert.ok(!JSON.stringify(messages).includes('best = '), 'the code is only for the service');
    });

    await t.test('a message without an answer costs nothing, and there are only so many', async () => {
        answers = [refusal(400, 'safety')];
        await say('Hello');
        await work();
        const { messages: [failed], left: more } = await chat();
        assert.deepStrictEqual([failed.status, failed.text, more, await left()], ['FAILED', 'Hello', 12, 2]);
        answers = [google({ reply: 'Go on.' })];
        await say('Hello');
        await work();
        assert.deepStrictEqual([(await chat()).messages.length, await left()], [1, 1], 'the failed one is gone');

        const one = (await Feedbacks.findOne({ status: 'DONE' }).lean())!;
        await Feedbacks.insertMany(Array.from({ length: 11 }, () => ({ ...one, _id: new mongoose.Types.ObjectId() })));
        assert.deepStrictEqual([(await say('One more')).status, (await chat()).left], [409, 0]);
        interview.isRunning = false;
        assert.match((await say('Too late')).message, /over/);
        helpError = new ConflictError('This problem is in a contest right now');
        assert.strictEqual((await say('Hello')).message, helpError.message);
    });

    await t.test('feedback on an interview, once, and only after it', async () => {
        const area = { score: 3, comment: 'Solid.' };
        const rubric = { summary: 'Good.', understanding: area, problemSolving: area, coding: area, communication: { score: null, comment: 'Little.' }, strengths: [], improvements: ['Test it.'] };
        const ask = (user = 'ann') => call(user, 'POST', '/ai/feedback', { kind: 'rubric', interviewId: INTERVIEW });
        assert.match((await ask()).message, /once the interview is over/);
        answers = [google({ reply: 'Why?' })];
        await say('I add them.');
        await work();
        interview = { ...interview, isRunning: false, waiting: 1 };
        assert.match((await ask()).message, /still being judged/);
        interview.waiting = 0;
        assert.match((await ask('bob')).message, /talked to the interviewer/);
        assert.strictEqual((await ask()).status, 201);
        answers = [google({ ...rubric, summary: '```\ncode\n```' }), google(rubric)];
        assert.deepStrictEqual((await work()).content, rubric);
        assert.match(requests.at(-1)!.body.input, /code that was not submitted[^]*best = 0[^]*I add them\.[^]*Why\?/);
        assert.strictEqual(await left(), 1, 'the first message paid for it');

        const again = (await ask()).data;
        assert.deepStrictEqual([again.status, jobs.length], ['DONE', 0]);
        assert.strictEqual((await call('ann', 'GET', `/ai/feedback?interviewId=${INTERVIEW}`)).data.id, again.id);
    });

    await t.test('an interview about system design has notes instead of code', async () => {
        const design = (rest: object) => call('ann', 'POST', '/ai/feedback', { kind: 'interview', interviewId: INTERVIEW, problemId: PROBLEM, code: 'Drawing:\nApp -> Cache', text: 'I add a cache.', ...rest });
        assert.match((await design({})).message, /Choose a language/);
        interview = { ...interview, kind: 'design', problems: [{ problemId: PROBLEM, tries: 0, model: 'MODEL ANSWER' }] };
        assert.match((await design({ language: 'C' })).message, /has no code/);
        answers = [google({ reply: 'What if it stops?' })];
        assert.strictEqual((await design({})).status, 201);
        await work();
        const said = requests.at(-1)!.body;
        assert.match(JSON.stringify(said), /system design interview/);
        assert.match(said.input, /MODEL ANSWER[^]*App -> Cache[^]*you design a system[^]*says now [^]*I add a cache\./);

        interview = { ...interview, isRunning: false, problems: [{ ...interview.problems[0], tries: 1, design: 'THE ANSWER THAT WAS SENT' }] };
        const area = { score: 3, comment: 'Solid.' };
        answers = [google({ summary: 'Good.', understanding: area, problemSolving: area, coding: area, communication: area, strengths: [], improvements: [] })];
        assert.strictEqual((await call('ann', 'POST', '/ai/feedback', { kind: 'rubric', interviewId: INTERVIEW })).status, 201);
        await work();
        const { input } = requests.at(-1)!.body;
        assert.match(input, /THE ANSWER THAT WAS SENT[^]*I add a cache\.[^]*What if it stops\?/);
        assert.ok(!input.includes('App -> Cache'), 'the one that was sent is newer');
    });

    await t.test('can be turned off, and is off without a provider', async () => {
        await redis.set(SETTINGS_KEY, JSON.stringify({ ...DEFAULT_SETTINGS, ai: false }));
        await start();
        assert.deepStrictEqual([(await explain()).status, (await explain('adam')).status, (await call('ann', 'GET', '/ai/allowance')).data.isOn], [503, 503, false]);
        await redis.del(SETTINGS_KEY);
        await start([]);
        assert.deepStrictEqual([(await explain()).status, (await call('ann', 'GET', '/ai/allowance')).data.isOn], [503, false]);
    });

    await t.test('the second model takes over when the first one is used up', async () => {
        answers = [refusal(429, 'quota_exceeded'), google(EXPLANATION)];
        await explain();
        assert.strictEqual((await work()).writtenBy, 'overflow');
        await hints('a');
        answers = [google({ nudge: 'a', approach: 'b', keyStep: 'c' })];
        await work();
        assert.deepStrictEqual(requests.map(({ body }) => body.model), ['main', 'overflow', 'overflow'], 'the first one is not asked again today');
    });

    await t.test('when both are used up, it is back tomorrow, and nobody loses a request', async () => {
        answers = [refusal(429, 'quota_exceeded')];
        await explain();
        const { status, message } = await work();
        assert.deepStrictEqual([status, await left()], ['FAILED', 2]);
        assert.match(message!, /tomorrow/);
        const refused = await hints('a');
        assert.strictEqual(refused.status, 503);
        assert.match(refused.message, /tomorrow/);
        assert.strictEqual(requests.length, 2);
    });

    await t.test('tries again if it is busy, but not if the key is wrong', async () => {
        answers = [refusal(429, 'rate_limit_exceeded'), refusal(503, 'service_unavailable'), google(EXPLANATION)];
        await explain();
        assert.strictEqual((await work(2)).status, 'DONE');

        answers = [refusal(503, 'service_unavailable')];
        await hints('a');
        const busy = await work(2);
        assert.match(busy.message!, /busy/);

        await redis.flushdb();
        requests = [];
        answers = [refusal(401, 'authentication')];
        await hints('b');
        assert.match((await work(4)).message!, /not available/);
        assert.strictEqual(requests.length, 2, 'one for each model');
    });

    await t.test('a busy model is asked last for a while', async () => {
        answers = [refusal(503, 'service_unavailable'), google({ nudge: 'a', approach: 'b', keyStep: 'c' })];
        await hints('first');
        assert.strictEqual((await work()).writtenBy, 'overflow');
        requests = [];
        await hints('second');
        assert.strictEqual((await work()).writtenBy, 'overflow');
        assert.strictEqual(requests.length, 1);
    });

    await t.test('never goes over its own limit of a day', async () => {
        const model = geminiModel({ apiKey: 'k', name: 'small', dailyLimit: 3, baseUrl: url });
        const taken = await Promise.all(Array.from({ length: 10 }, () => model.budget.reserve(1)));
        assert.strictEqual(taken.filter(Boolean).length, 3);
        assert.deepStrictEqual(await model.budget.read(), { used: 3, isSpent: true });
    });

    await t.test('useless answers are not shown', async () => {
        for(const [i, answer] of [google('not JSON'), google(REVIEW), google({ ...EXPLANATION, cause: '```\ncode\n```' }), google('', 'incomplete'), refusal(400, 'safety')].entries()) {
            await redis.flushdb();
            answers = [answer];
            submissions[FAILED].code = `best = ${i}`;
            await explain();
            const { status, message } = await work();
            assert.deepStrictEqual([status, message], ['FAILED', 'The AI had no useful answer this time.'], `answer ${i}`);
        }
    });

    await t.test('OpenAI is only asked if the free tokens are enough for the longest answer', async () => {
        const openAI = (freeTokens: number) => openAIModel({ apiKey: 'k', name: 'gpt-5.6-luna', freeTokens, baseUrl: `${url}/v1` });
        await start([openAI(20000)]);
        answers = [{ body: { id: 'r', object: 'response', status: 'completed', usage: { total_tokens: 1200 },
            output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: JSON.stringify(REVIEW), annotations: [] }] }] } }];
        await call('ann', 'POST', '/ai/feedback', { kind: 'review', submissionId: ACCEPTED });
        assert.deepStrictEqual((await work()).content, REVIEW);
        assert.strictEqual(requests[0].body.text.format.strict, true);
        assert.strictEqual((await call('adam', 'GET', '/admin/ai')).data.models[0].used, 1200, 'what it really used');

        await redis.flushdb();
        await start([openAI(10000)]);
        await hints('a');
        assert.match((await work()).message!, /tomorrow/);
        assert.strictEqual(requests.length, 1, 'no request that could cost something');
    });

    await t.test('a lost job doesn\'t block the next one', async () => {
        const { data } = await explain();
        await Feedbacks.collection.updateOne({ _id: new mongoose.Types.ObjectId(data.id) }, { $set: { createdAt: new Date(Date.now() - 11 * 60000) } });
        assert.strictEqual((await call('ann', 'GET', `/ai/feedback/${data.id}`)).data.status, 'FAILED');
        assert.strictEqual(await left(), 2);
        assert.notStrictEqual((await explain()).data.id, data.id);
    });

    await t.test('the admin panel sees what was used', async () => {
        await explain();
        await work();
        await explain('bob');
        const { data } = await call('adam', 'GET', '/admin/ai');
        assert.deepStrictEqual(data.models[0], { name: 'main', provider: 'Google', unit: 'requests', limit: 3, used: 1, isSpent: false });
        assert.deepStrictEqual(data.kinds[0], { kind: 'explain', done: 1, failed: 0, cached: 1 });
    });

    await t.test('without Redis, a budget gives nothing', async () => {
        const original = redis.multi;
        redis.multi = (() => { throw new Error('gone'); }) as never;
        await assert.rejects(new Budget('x', 5, 'UTC').reserve(1));
        redis.multi = original;
    });

    await t.test('the queue brings it all together', async () => {
        const queue = createQueue();
        const real = await createApp({ addJob: addJobTo(queue), models, services, authenticate });
        const worker = startWorker(real.service);
        const { data } = (await real.fastify.inject({ method: 'POST', url: '/api/v1/ai/feedback', payload: { kind: 'explain', submissionId: FAILED }, headers: { authorization: 'ann' } })).json();
        for(let i = 0; i < 50 && (await Feedbacks.findById(data.id).lean())!.status === 'PENDING'; i++) await new Promise(resolve => setTimeout(resolve, 100));
        assert.strictEqual((await Feedbacks.findById(data.id).lean())!.status, 'DONE');
        await worker.close();
        await queue.close();
        await real.fastify.close();
    });
});
