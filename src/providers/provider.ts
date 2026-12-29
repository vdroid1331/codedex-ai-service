import type { AIKind } from 'codedex-shared/contracts';

import type { Budget } from '../budget';
import type { Prompt } from '../prompts';

/**
 * Why there was no answer:
 * - busy: another try in a moment can work
 * - spent: nothing more today
 * - blocked: the provider refused this text
 * - broken: a wrong key, an unknown model and so on. Somebody has to look at it
 */
export type FailureReason = 'busy' | 'spent' | 'blocked' | 'broken';

export class ProviderError extends Error {
    constructor(readonly reason: FailureReason, message: string) {
        super(message);
        this.name = 'ProviderError';
    }
}

/** One model of a provider. To use another provider, write one of these and add it to index.ts. */
export type Model = {
    name: string;
    /** The company that gets to see the code */
    provider: string;
    /** Answers quickly and has a large limit, so it is asked first when somebody waits in an interview */
    isQuick?: boolean;
    unit: 'requests' | 'tokens';
    budget: Budget;
    /** The most that this can use of the budget */
    estimate(prompt: Prompt): number;
    /** Returns JSON, and what it really used if that is known by then. Throws a ProviderError */
    ask(prompt: Prompt): Promise<{ text: string, used?: number }>;
};

/** Turns texts into vectors that are close to each other if the texts are alike. */
export type Embedder = {
    /** Also says how the vectors were made, because others can't be compared with them */
    name: string;
    provider: string;
    budget: Budget;
    /** One vector for each text, in the same order. Throws a ProviderError */
    embed(texts: string[]): Promise<number[][]>;
};

/** `maxTokens` is long enough for its thoughts, which count too. After `timeoutMs`, another model can still be asked. */
export const effortFor = (kind: AIKind) => kind === 'tests' || kind === 'draft'
    ? { maxTokens: 24576, timeoutMs: 60000, thinking: 'medium' } as const
    : { maxTokens: 8192, timeoutMs: 30000, thinking: 'low' } as const;
