import { createHash } from 'node:crypto';

import { type AIAllowance, type AIFeedback, type AIKind, type AskAI, type AIUsage, type FindAI, AI_KINDS, type InterviewChat, type InterviewReply, type Language, MAX_AI_CODE_LENGTH, MAX_INTERVIEW_MESSAGES, TIME_ZONE } from 'codedex-shared/contracts';
import { type AuthUser, BadRequestError, checkOpen, checkPermissions, ClosedError, ConflictError, ForbiddenError, hasPermission, NotFoundError, ServiceUnavailableError, type createSettingsReader, TooManyRequestsError } from 'codedex-shared/server';
import mongoose from 'mongoose';

import { toDraftInput, toMatchInput, toTestsInput } from './adminPrompts';
import { askModels, NoAnswerError, TOMORROW } from './askModels';
import { giveBack, GOOGLE_ZONE, leftForUser, nextDay, takeFromUser } from './budget';
import { toAnswerInput, toStoryInput } from './coachPrompts';
import env from './env';
import { toInterviewInput, toRubricInput, type Turn } from './interviewPrompts';
import logger from './logger';
import { type FeedbackDocument, Feedbacks } from './models';
import { normalize, PROMPT_VERSION, toInput, toPrompt } from './prompts';
import { NOBODY } from './providers/mock';
import type { Embedder, Model } from './providers/provider';
import type { Services } from './services';

/** After that, a job must have got lost. */
const LOST_AFTER_MS = 10 * 60 * 1000;
const FAILURES = ['WA', 'TLE', 'MLE', 'RE', 'CE'];
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

type Dependencies = {
    models: Model[];
    /** Only for the numbers in the admin panel */
    embedder?: Embedder;
    services: Services;
    readSettings: ReturnType<typeof createSettingsReader>;
    addJob(feedbackId: string, canWait: boolean): Promise<unknown>;
    /** Tells the browser of the user */
    publish(userId: string, feedback: AIFeedback): Promise<unknown>;
};

/** Admins try things out, and look after the limits themselves. */
const hasNoLimit = (user: AuthUser) => hasPermission(user, 'queue:manage');

/** What a question is about, and the text for the model. */
type Subject = {
    problemId?: string, submissionId?: string, matchId?: string, interviewId?: string, attemptId?: string, storyId?: string, text?: string, language?: Language, code?: string, isDesign?: boolean,
    lines: number, input(marker?: string): string
};

const FOR_ADMINS: AIKind[] = ['tests', 'draft', 'match'];

function checkLength(...codes: string[]) {
    if(codes.some(code => code.length > MAX_AI_CODE_LENGTH)) throw new BadRequestError(`AI feedback is only for code with up to ${MAX_AI_CODE_LENGTH} characters`);
}

export function toPublic(feedback: FeedbackDocument): AIFeedback {
    const { _id, kind, status, submissionId, matchId, interviewId, attemptId, storyId, text, problemId, createdAt, content, message, writtenBy } = feedback as FeedbackDocument & { createdAt: Date };
    return {
        id: String(_id), kind, status, createdAt: createdAt.toISOString(),
        ...(problemId && { problemId }), ...(submissionId && { submissionId }), ...(matchId && { matchId }), ...(interviewId && { interviewId }), ...(attemptId && { attemptId }), ...(storyId && { storyId }), ...(text && { text }),
        ...(content && { content }), ...(message && { message }), ...(writtenBy && { model: writtenBy })
    } as AIFeedback;
}

export class FeedbackService {
    constructor(private readonly dependencies: Dependencies) {}

    /** Answers right away if the same question was asked before. Otherwise, the worker does the rest. */
    async ask(user: AuthUser, question: AskAI): Promise<AIFeedback> {
        const { models, readSettings, addJob } = this.dependencies;
        checkOpen(await readSettings(), 'ai', user);
        if(models.length === 0) throw new ClosedError('AI feedback is not set up on this server');

        const { kind } = question;
        const { input, ...about } = await this.#prepare(user, question);
        // With the same marker every time, one that can't be in the texts
        // An interview has one question at a time, whatever it is
        const parts = about.interviewId ? [kind, about.interviewId] : [PROMPT_VERSION, models[0].name, kind, input('\0')];
        // These are about the life of the user, so nobody else ever gets the same answer
        if(about.attemptId || about.storyId) parts.push(user.id, about.attemptId ?? about.storyId!);
        const key = createHash('sha256').update(JSON.stringify(parts)).digest('hex');
        const base = { userId: user.id, kind, ...about, key, promptVersion: PROMPT_VERSION };

        await this.#forgetLost(user.id);
        // Who asks for a draft again wants another one, and a conversation goes on
        const [known] = kind === 'draft' || kind === 'interview' ? [] : await Feedbacks.find({ key, status: 'DONE' }).sort({ createdAt: -1 }).limit(1).lean();
        if(known) {
            const own = await Feedbacks.findOne({ userId: user.id, key, status: 'DONE', submissionId: about.submissionId, matchId: about.matchId }).lean();
            if(own) return toPublic(own);
            const { content, writtenBy } = known;
            return toPublic((await Feedbacks.create({ ...base, status: 'DONE', content, writtenBy, isCached: true })).toObject());
        }
        const pending = await Feedbacks.findOne({ userId: user.id, key, status: 'PENDING' }).lean();
        if(pending) return this.#sameAs(pending, about);

        const budgets = await Promise.all(models.map(({ budget }) => budget.read()));
        if(budgets.every(({ isSpent }) => isSpent)) throw new ClosedError(TOMORROW);

        let feedback: FeedbackDocument;
        try {
            feedback = (await Feedbacks.create({ ...base, input: input() })).toObject();
        } catch(error) {
            const isDouble = error instanceof mongoose.mongo.MongoServerError && error.code === 11000;
            const first = isDouble && await Feedbacks.findOne({ userId: user.id, key, status: { $ne: 'FAILED' } }).sort({ createdAt: -1 }).lean();
            if(first) return this.#sameAs(first, about);
            throw error;
        }
        // Only now, so that a double click counts once
        if(!hasNoLimit(user) && !await this.#isPaid(user, about)) {
            const countedOn = await takeFromUser(user.id).catch(() => undefined);
            if(!countedOn) {
                await Feedbacks.deleteOne({ _id: feedback._id });
                if(countedOn === undefined) throw new ServiceUnavailableError('AI feedback');
                throw new TooManyRequestsError(`You have used your ${env.AI_USER_DAILY_LIMIT} AI requests of today. You get new ones tomorrow.`);
            }
            await Feedbacks.updateOne({ _id: feedback._id }, { countedOn });
            feedback.countedOn = countedOn;
        }
        try {
            await addJob(String(feedback._id), FOR_ADMINS.includes(kind));
        } catch(error) {
            logger.error({ err: error }, 'could not queue a question');
            await this.#fail(feedback, 'AI feedback is not available right now.');
            throw new ServiceUnavailableError('AI feedback');
        }
        return toPublic(feedback);
    }

    /** For a double click. Another message has to wait for the answer to the last one. */
    #sameAs(feedback: FeedbackDocument, { text }: Pick<Subject, 'text'>) {
        if((feedback.text ?? undefined) !== text) throw new ConflictError('The interviewer is still answering. Send this in a moment.');
        return toPublic(feedback);
    }

    /** The first message pays for the whole interview, once it was answered. */
    async #isPaid({ id: userId }: AuthUser, { interviewId }: Pick<Subject, 'interviewId'>) {
        return Boolean(interviewId && await Feedbacks.exists({ userId, interviewId, kind: 'interview', status: 'DONE' }));
    }

    /** What was said in an interview and answered, oldest first. */
    async #getTurns(userId: string, interviewId: string): Promise<Turn[]> {
        const messages = await Feedbacks.find({ userId, interviewId, kind: 'interview', status: 'DONE' }).sort({ createdAt: 1 }).lean();
        return messages.map(({ problemId, text, content, language, code }) => ({ problemId: problemId!, text: text!, reply: (content as InterviewReply).reply, language: language ?? undefined, code: code ?? '' }));
    }

    /** Reads what the question is about, and checks whether this user may ask it. */
    async #prepare(user: AuthUser, question: AskAI): Promise<Subject> {
        const { services } = this.dependencies;
        switch(question.kind) {
            case 'tests': {
                const { problemId } = question;
                const mayEditAll = hasPermission(user, 'problem:update:any');
                if(!mayEditAll) checkPermissions(user, 'problem:update:own');
                const source = await services.fetchSource(problemId);
                if(!mayEditAll && source.authorId !== user.id) throw new ForbiddenError('You can only change your own problems');
                if(!source.solution) throw new ConflictError('Save a reference solution first. The expected outputs come from it.');
                checkLength(source.solution.code);
                return { problemId, lines: 0, input: marker => toTestsInput(source, marker) };
            }
            case 'draft':
                checkPermissions(user, 'problem:create');
                return { lines: 0, input: marker => toDraftInput(question, marker) };
            case 'match': {
                checkPermissions(user, 'contest:manage');
                const { contestId, matchId } = question;
                const match = await services.fetchMatch(contestId, matchId);
                checkLength(...match.codes);
                const source = await services.fetchSource(match.problemId);
                return { problemId: match.problemId, matchId, lines: 0, input: marker => toMatchInput(source, match, marker) };
            }
            case 'interview': {
                const { interviewId, problemId, language, text } = question;
                const [interview, turns] = await Promise.all([services.fetchInterview(user.id, interviewId, problemId), this.#getTurns(user.id, interviewId)]);
                if(!interview.isRunning) throw new ConflictError('This interview is over');
                if(turns.length >= MAX_INTERVIEW_MESSAGES) throw new ConflictError(`You have sent all ${MAX_INTERVIEW_MESSAGES} messages of this interview`);
                const isDesign = interview.kind === 'design';
                if(isDesign !== (language === undefined)) throw new BadRequestError(isDesign ? 'This interview has no code' : 'Choose a language first');
                const problem = await services.fetchProblem(problemId);
                const code = normalize(question.code);
                return { interviewId, problemId, text, language, code, isDesign, lines: 0, input: marker => toInterviewInput({ problem, problemId, interview, language, code, turns, text }, marker) };
            }
            case 'rubric': {
                const { interviewId } = question;
                const [interview, turns] = await Promise.all([services.fetchInterview(user.id, interviewId), this.#getTurns(user.id, interviewId)]);
                if(interview.isRunning) throw new ConflictError('There is feedback once the interview is over');
                if(interview.waiting > 0) throw new ConflictError('Your last submission is still being judged');
                if(turns.length === 0) throw new ConflictError('There is only feedback on interviews in which you talked to the interviewer');
                const problems = await Promise.all(interview.problems.map(({ problemId }) => services.fetchProblem(problemId)));
                return { interviewId, isDesign: interview.kind === 'design', lines: 0, input: marker => toRubricInput(interview, problems, turns, marker) };
            }
            case 'answer': {
                const { attemptId } = question;
                const answer = await services.fetchAnswer(user.id, attemptId);
                const problem = await services.fetchProblem(answer.problemId);
                return { attemptId, problemId: answer.problemId, lines: 0, input: marker => toAnswerInput(problem, answer, marker) };
            }
            case 'story': {
                const { storyId } = question;
                const story = await services.fetchStory(user.id, storyId);
                return { storyId, lines: 0, input: marker => toStoryInput(story, marker) };
            }
            default: return this.#prepareForUser(user, question);
        }
    }

    async #prepareForUser(user: AuthUser, question: Extract<AskAI, { kind: 'explain' | 'review' | 'hints' }>): Promise<Subject> {
        const { services } = this.dependencies;
        const { kind } = question;
        const submissionId = kind === 'hints' ? undefined : question.submissionId;
        const { submission } = await services.fetchHelp(user.id, kind === 'hints' ? { problemId: question.problemId } : { submissionId: question.submissionId });
        const subject = kind === 'hints' ? question : submission;
        if(!subject) throw new ServiceUnavailableError('submission service');
        if(kind === 'explain' && !FAILURES.includes(submission!.status)) throw new ConflictError('Only code that failed the tests can be explained');
        if(kind === 'review' && submission!.status !== 'AC') throw new ConflictError('Only accepted code is reviewed. Ask for an explanation instead.');
        checkLength(subject.code);

        const { problemId, language } = subject;
        const code = normalize(subject.code);
        const problem = await services.fetchProblem(problemId);
        return { problemId, submissionId, lines: code.split('\n').length, input: marker => toInput(kind, { problem, language, code, submission }, marker) };
    }

    /** Called by the worker. Throws if it should be tried again. */
    async answer(feedbackId: string, isLastTry: boolean) {
        const feedback = await Feedbacks.findById(feedbackId).lean();
        if(feedback?.status !== 'PENDING') return; // the job ran twice, or took too long
        try {
            const { content, model } = await askModels(this.dependencies.models, toPrompt(feedback.kind, feedback.input ?? '', feedback.isDesign), feedback.lines);
            await this.#finish(feedback, { status: 'DONE', content, writtenBy: model });
        } catch(error) {
            const canTryAgain = !(error instanceof NoAnswerError) || error.isBusy;
            if(canTryAgain && !isLastTry) throw error;
            if(!(error instanceof NoAnswerError)) logger.error({ err: error, feedbackId }, 'could not answer a question');
            await this.#fail(feedback, error instanceof NoAnswerError ? error.message : 'AI feedback is not available right now.');
        }
    }

    async #fail(feedback: FeedbackDocument, message: string) {
        const isChanged = await this.#finish(feedback, { status: 'FAILED', message });
        if(isChanged && feedback.countedOn) await giveBack(feedback.userId, feedback.countedOn);
    }

    async #finish({ _id, userId }: FeedbackDocument, result: object) {
        const saved = await Feedbacks.findOneAndUpdate({ _id, status: 'PENDING' }, { $set: result, $unset: { input: 1 } }, { returnDocument: 'after' }).lean();
        if(!saved) return false;
        // The browser also asks by itself, so this may fail
        await this.dependencies.publish(userId, toPublic(saved)).catch(error => logger.warn({ err: error }, 'could not push the feedback'));
        return true;
    }

    async #forgetLost(userId: string) {
        for(const lost of await Feedbacks.find({ userId, status: 'PENDING', createdAt: { $lt: new Date(Date.now() - LOST_AFTER_MS) } }).lean()) {
            await this.#fail(lost, 'The AI took too long. Please try again.');
        }
    }

    async get(user: AuthUser, id: string) {
        await this.#forgetLost(user.id);
        const feedback = mongoose.isObjectIdOrHexString(id) ? await Feedbacks.findOne({ _id: id, userId: user.id }).lean() : null;
        if(!feedback) throw new NotFoundError('Feedback', id);
        return toPublic(feedback);
    }

    /** The last thing the user asked about something. Null if there is nothing. */
    async getLatest(user: AuthUser, about: FindAI) {
        await this.#forgetLost(user.id);
        const [feedback] = await Feedbacks.find({ userId: user.id, ...about, status: { $ne: 'FAILED' } }).sort({ createdAt: -1 }).limit(1).lean();
        return feedback ? toPublic(feedback) : null;
    }

    /** What the user and the interviewer said. The last message is there even without an answer, to send it again. */
    async getInterview(user: AuthUser, interviewId: string): Promise<InterviewChat> {
        await this.#forgetLost(user.id);
        const messages = mongoose.isObjectIdOrHexString(interviewId) ? await Feedbacks.find({ userId: user.id, interviewId, kind: 'interview' }).sort({ createdAt: 1 }).lean() : [];
        return {
            messages: messages.filter(({ status }, i) => status !== 'FAILED' || i === messages.length - 1).map(toPublic) as InterviewChat['messages'],
            left: Math.max(MAX_INTERVIEW_MESSAGES - messages.filter(({ status }) => status !== 'FAILED').length, 0)
        };
    }

    async getAllowance(user: AuthUser): Promise<AIAllowance> {
        const { models, readSettings } = this.dependencies;
        return {
            isOn: models.length > 0 && (await readSettings()).ai,
            sentTo: [...new Set(models.map(({ provider }) => provider).filter(provider => provider !== NOBODY))],
            ...(!hasNoLimit(user) && { left: await leftForUser(user.id), limit: env.AI_USER_DAILY_LIMIT }),
            resetsAt: nextDay(TIME_ZONE).toISOString()
        };
    }

    /** For the admin panel. */
    async getUsage(): Promise<AIUsage> {
        const { embedder } = this.dependencies;
        const [compared, used, groups] = await Promise.all([
            embedder?.budget.read(),
            Promise.all(this.dependencies.models.map(async ({ name, provider, unit, budget }) => ({ name, provider, unit, limit: budget.limit, ...await budget.read() }))),
            Feedbacks.aggregate<{ _id: { kind: string, status: string, isCached: boolean }, count: number }>([
                { $match: { createdAt: { $gte: new Date(Date.now() - WEEK_MS) } } },
                { $group: { _id: { kind: '$kind', status: '$status', isCached: '$isCached' }, count: { $sum: 1 } } }
            ])
        ]);
        const count = (kind: string, status: string, isCached: boolean) =>
            groups.find(({ _id }) => _id.kind === kind && _id.status === status && _id.isCached === isCached)?.count ?? 0;
        return {
            models: used,
            kinds: AI_KINDS.map(kind => ({ kind, done: count(kind, 'DONE', false), failed: count(kind, 'FAILED', false), cached: count(kind, 'DONE', true) })),
            embedding: embedder && compared ? { name: embedder.name, provider: embedder.provider, limit: embedder.budget.limit, ...compared } : null,
            perUser: env.AI_USER_DAILY_LIMIT,
            perMinute: env.AI_PER_MINUTE,
            promptVersion: PROMPT_VERSION,
            resetsAt: nextDay(GOOGLE_ZONE).toISOString()
        };
    }
}
