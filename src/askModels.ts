import logger from './logger';
import { type Prompt, readAnswer } from './prompts';
import { type FailureReason, type Model, ProviderError } from './providers/provider';

/** No model had an answer. Only if one was busy does it make sense to try again. */
export class NoAnswerError extends Error {
    constructor(readonly isBusy: boolean, message: string) {
        super(message);
        this.name = 'NoAnswerError';
    }
}

export const TOMORROW = 'AI feedback is back tomorrow. Today\'s free limit is used up.';

/** Busy ones last, so that nobody waits for them if another one can answer. In a conversation, quick ones first. */
async function inOrder(all: Model[], { kind }: Prompt) {
    const models = kind === 'interview' ? all.toSorted((a, b) => Number(b.isQuick ?? false) - Number(a.isQuick ?? false)) : all;
    const resting = await Promise.all(models.map(({ budget }) => budget.isResting()));
    return [...models.filter((_, i) => !resting[i]), ...models.filter((_, i) => resting[i])];
}

/** Asks one model after the other, until one has an answer that can be shown. */
export async function askModels(models: Model[], prompt: Prompt, lines: number) {
    const reasons = new Set<FailureReason>();
    for(const model of await inOrder(models, prompt)) {
        const settle = await model.budget.reserve(model.estimate(prompt));
        if(!settle) {
            reasons.add('spent');
            continue;
        }
        try {
            const { text, used } = await model.ask(prompt);
            if(used !== undefined) await settle(used);
            const content = readAnswer(prompt.kind, text, lines);
            if(content) return { content, model: model.name };
            logger.warn({ model: model.name, kind: prompt.kind }, 'the answer can not be used');
            reasons.add('blocked');
        } catch(error) {
            // What was reserved stays that way: the provider may have counted it
            if(!(error instanceof ProviderError)) throw error;
            reasons.add(error.reason);
            if(error.reason === 'spent') await model.budget.markSpent();
            if(error.reason === 'busy') await model.budget.rest();
            logger[error.reason === 'broken' ? 'error' : 'warn']({ model: model.name, reason: error.reason, detail: error.message }, 'no answer from a model');
        }
    }
    if(reasons.has('busy')) throw new NoAnswerError(true, 'The AI is busy right now. Please try again in a few minutes.');
    if(reasons.has('blocked')) throw new NoAnswerError(false, 'The AI had no useful answer this time.');
    if(reasons.size === 1 && reasons.has('spent')) throw new NoAnswerError(false, TOMORROW);
    throw new NoAnswerError(false, 'AI feedback is not available right now.');
}
