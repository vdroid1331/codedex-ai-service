import { createHash } from 'node:crypto';

import { type AIAllowance, type AIFeedback, type AskAI, type AIUsage, AI_KINDS, MAX_AI_CODE_LENGTH } from 'codedex-shared/contracts';
import { type AuthUser, BadRequestError, checkOpen, ClosedError, ConflictError, hasPermission, NotFoundError, ServiceUnavailableError, type createSettingsReader, TooManyRequestsError } from 'codedex-shared/server';
import mongoose from 'mongoose';

import { askModels, NoAnswerError, TOMORROW } from './askModels';
import { giveBack, GOOGLE_ZONE, leftForUser, nextDay, takeFromUser } from './budget';
import env from './env';
import logger from './logger';
import { type FeedbackDocument, Feedbacks } from './models';
import { normalize, PROMPT_VERSION, type Subject, toInput, toPrompt } from './prompts';
import { NOBODY } from './providers/mock';
import type { Model } from './providers/provider';
import type { Services } from './services';

/** After that, a job must have got lost. */
const LOST_AFTER_MS = 10 * 60 * 1000;
const FAILURES = ['WA', 'TLE', 'MLE', 'RE', 'CE'];
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

type Dependencies = {
    models: Model[];
    services: Services;
    readSettings: ReturnType<typeof createSettingsReader>;
    addJob(feedbackId: string): Promise<unknown>;
    /** Tells the browser of the user */
    publish(userId: string, feedback: AIFeedback): Promise<unknown>;
};

/** Admins try things out, and look after the limits themselves. */
const hasNoLimit = (user: AuthUser) => hasPermission(user, 'queue:manage');

export function toPublic(feedback: FeedbackDocument): AIFeedback {
    const { _id, kind, status, submissionId, problemId, createdAt, content, message, writtenBy } = feedback as FeedbackDocument & { createdAt: Date };
    return {
        id: String(_id), kind, status, problemId, createdAt: createdAt.toISOString(),
        ...(submissionId && { submissionId }), ...(content && { content }), ...(message && { message }), ...(writtenBy && { model: writtenBy })
    } as AIFeedback;
}

export class FeedbackService {
    constructor(private readonly dependencies: Dependencies) {}

    /** Answers right away if the same question was asked before. Otherwise, the worker does the rest. */
    async ask(user: AuthUser, question: AskAI): Promise<AIFeedback> {
        const { models, services, readSettings, addJob } = this.dependencies;
        checkOpen(await readSettings(), 'ai', user);
        if(models.length === 0) throw new ClosedError('AI feedback is not set up on this server');

        const { kind } = question;
        const submissionId = kind === 'hints' ? undefined : question.submissionId;
        const { submission } = await services.fetchHelp(user.id, kind === 'hints' ? { problemId: question.problemId } : { submissionId: question.submissionId });
        const subject = kind === 'hints' ? question : submission;
        if(!subject) throw new ServiceUnavailableError('submission service');
        if(kind === 'explain' && !FAILURES.includes(submission!.status)) throw new ConflictError('Only code that failed the tests can be explained');
        if(kind === 'review' && submission!.status !== 'AC') throw new ConflictError('Only accepted code is reviewed. Ask for an explanation instead.');
        if(subject.code.length > MAX_AI_CODE_LENGTH) throw new BadRequestError(`AI feedback is only for code with up to ${MAX_AI_CODE_LENGTH} characters`);

        const { problemId, language } = subject;
        const code = normalize(subject.code);
        const context: Subject = { problem: await services.fetchProblem(problemId), language, code, submission };
        // With the same marker every time, one that can't be in the texts
        const key = createHash('sha256').update(JSON.stringify([PROMPT_VERSION, models[0].name, kind, toInput(kind, context, '\0')])).digest('hex');
        const base = { userId: user.id, kind, problemId, submissionId, key, lines: code.split('\n').length, promptVersion: PROMPT_VERSION };

        await this.#forgetLost(user.id);
        const [known] = await Feedbacks.find({ key, status: 'DONE' }).sort({ createdAt: -1 }).limit(1).lean();
        if(known) {
            const own = await Feedbacks.findOne({ userId: user.id, key, status: 'DONE', submissionId }).lean();
            if(own) return toPublic(own);
            const { content, writtenBy } = known;
            return toPublic((await Feedbacks.create({ ...base, status: 'DONE', content, writtenBy, isCached: true })).toObject());
        }
        const pending = await Feedbacks.findOne({ userId: user.id, key, status: 'PENDING' }).lean();
        if(pending) return toPublic(pending);

        const budgets = await Promise.all(models.map(({ budget }) => budget.read()));
        if(budgets.every(({ isSpent }) => isSpent)) throw new ClosedError(TOMORROW);

        let feedback: FeedbackDocument;
        try {
            feedback = (await Feedbacks.create({ ...base, input: toInput(kind, context) })).toObject();
        } catch(error) {
            const isDouble = error instanceof mongoose.mongo.MongoServerError && error.code === 11000;
            const first = isDouble && await Feedbacks.findOne({ userId: user.id, key, status: { $ne: 'FAILED' } }).lean();
            if(first) return toPublic(first);
            throw error;
        }
        // Only now, so that a double click counts once
        if(!hasNoLimit(user)) {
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
            await addJob(String(feedback._id));
        } catch(error) {
            logger.error({ err: error }, 'could not queue a question');
            await this.#fail(feedback, 'AI feedback is not available right now.');
            throw new ServiceUnavailableError('AI feedback');
        }
        return toPublic(feedback);
    }

    /** Called by the worker. Throws if it should be tried again. */
    async answer(feedbackId: string, isLastTry: boolean) {
        const feedback = await Feedbacks.findById(feedbackId).lean();
        if(feedback?.status !== 'PENDING') return; // the job ran twice, or took too long
        try {
            const { content, model } = await askModels(this.dependencies.models, toPrompt(feedback.kind, feedback.input ?? ''), feedback.lines);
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

    /** The last thing the user asked about a submission, or the last hints for a problem. Null if there is nothing. */
    async getLatest(user: AuthUser, about: { submissionId: string } | { problemId: string }) {
        await this.#forgetLost(user.id);
        const filter = 'problemId' in about ? { ...about, kind: 'hints' as const } : about;
        const [feedback] = await Feedbacks.find({ userId: user.id, ...filter, status: { $ne: 'FAILED' } }).sort({ createdAt: -1 }).limit(1).lean();
        return feedback ? toPublic(feedback) : null;
    }

    async getAllowance(user: AuthUser): Promise<AIAllowance> {
        const { models, readSettings } = this.dependencies;
        return {
            isOn: models.length > 0 && (await readSettings()).ai,
            sentTo: [...new Set(models.map(({ provider }) => provider).filter(provider => provider !== NOBODY))],
            ...(!hasNoLimit(user) && { left: await leftForUser(user.id), limit: env.AI_USER_DAILY_LIMIT }),
            resetsAt: nextDay(GOOGLE_ZONE).toISOString()
        };
    }

    /** For the admin panel. */
    async getUsage(): Promise<AIUsage> {
        const [used, groups] = await Promise.all([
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
            perUser: env.AI_USER_DAILY_LIMIT,
            perMinute: env.AI_PER_MINUTE,
            promptVersion: PROMPT_VERSION,
            resetsAt: nextDay(GOOGLE_ZONE).toISOString()
        };
    }
}
