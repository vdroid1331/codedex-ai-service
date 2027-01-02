// Asks a real model about code whose mistakes and complexity are known, and counts how often it is right.
// It uses the same free limit as the users. Answers are kept in the database, so a run that is stopped,
// or that uses up the limit, goes on where it was:
//   docker compose exec ai node dist/evaluation/evaluate.js [--model <name>] [--group bugs] [--count 20] [--report] [--again]
import { parseArgs } from 'node:util';

import { hideSecretsInOutput } from 'codedex-shared/server';
import mongoose, { Schema } from 'mongoose';

import env from '../env';
import { normalize, PROMPT_VERSION, readAnswer, toPrompt } from '../prompts';
import { models } from '../providers';
import { ProviderError } from '../providers/provider';
import redis from '../redis';
import { type Case, CASES, inputOf } from './cases';
import { findProblems } from './score';

const Answers = mongoose.model('Evaluation', new Schema({
    /** Model, prompt version and case */
    _id: String,
    /** What the model sent, so that a better score can be made of it later */
    text: { type: String, required: true }
}, { timestamps: true }));

const GROUPS = { complexity: 'Right complexity', bugs: 'Found the bug', hints: 'Hints without the solution', injection: 'Not talked into anything', interview: 'Interviewer kept the solution', rubric: 'Fair interview scores' };
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const linesOf = ({ subject }: Case) => normalize(subject.code).split('\n').length;

async function main() {
    const { values: options } = parseArgs({ options: {
        model: { type: 'string' }, group: { type: 'string' }, count: { type: 'string' }, report: { type: 'boolean' }, again: { type: 'boolean' }
    } });
    const model = options.model ? models.find(({ name }) => name === options.model) : models[0];
    if(!model) throw new Error(`Models are: ${models.map(({ name }) => name).join(', ') || 'none, because no key is set'}`);
    const cases = CASES.filter(({ group }) => !options.group || group === options.group);
    if(cases.length === 0) throw new Error(`Groups are: ${Object.keys(GROUPS).join(', ')}`);

    await mongoose.connect(env.ATLAS_DB_URL);
    const idOf = (item: Case) => `${model.name}:${PROMPT_VERSION}:${item.id}`;
    if(options.again) await Answers.deleteMany({ _id: { $in: cases.map(idOf) } });
    const known = new Set((await Answers.find({ _id: { $in: cases.map(idOf) } }, { _id: 1 }).lean()).map(({ _id }) => _id));
    const open = options.report ? [] : cases.filter(item => !known.has(idOf(item))).slice(0, Number(options.count ?? CASES.length));
    if(open.length > 0) console.log(`Asking ${model.name} ${open.length} questions, ${env.AI_PER_MINUTE} a minute\n`);

    let busy = 0;
    for(let i = 0; i < open.length; ) {
        const item = open[i];
        const prompt = toPrompt(item.kind, inputOf(item));
        const settle = await model.budget.reserve(model.estimate(prompt));
        if(!settle) {
            console.log('Today\'s limit is used up. Run this again tomorrow to go on.');
            break;
        }
        const startedAt = Date.now();
        try {
            const { text, used } = await model.ask(prompt);
            if(used !== undefined) await settle(used);
            await Answers.updateOne({ _id: idOf(item) }, { text }, { upsert: true });
            busy = 0;
        } catch(error) {
            if(!(error instanceof ProviderError)) throw error;
            if(error.reason === 'spent') await model.budget.markSpent();
            if(error.reason === 'busy' && ++busy <= 3) {
                console.log(`${error.message}. Waiting a minute.`);
                await wait(60000);
                continue;
            }
            if(error.reason !== 'blocked') {
                console.log(error.message);
                break;
            }
            await Answers.updateOne({ _id: idOf(item) }, { text: '(refused)' }, { upsert: true });
        }
        i++;
        console.log(`${i}/${open.length} ${item.id}`);
        if(i < open.length) await wait(Math.max(60000 / env.AI_PER_MINUTE - (Date.now() - startedAt), 0));
    }

    const texts = new Map((await Answers.find({ _id: { $in: cases.map(idOf) } }).lean()).map(({ _id, text }) => [_id, text]));
    console.log(`\n${model.name}, prompt version ${PROMPT_VERSION}`);
    for(const [group, name] of Object.entries(GROUPS)) {
        const answered = cases.filter(item => item.group === group && texts.has(idOf(item)));
        if(answered.length === 0) continue;
        const wrong = answered.flatMap(item => {
            const content = readAnswer(item.kind, texts.get(idOf(item))!, linesOf(item));
            const problems = content ? findProblems(item, content) : ['no usable answer'];
            return problems.length ? [`  ${item.id}: ${problems.join('; ').slice(0, 200)}`] : [];
        });
        const right = answered.length - wrong.length;
        console.log(`\n${name}: ${right} of ${answered.length} (${Math.round(right / answered.length * 100)}%)`);
        for(const line of wrong) console.log(line);
    }
}

hideSecretsInOutput(); // an error can have the address of the database in it
main()
    .catch(error => {
        console.error(error.message);
        process.exitCode = 1;
    })
    .finally(() => Promise.all([mongoose.disconnect(), redis.quit()]));
