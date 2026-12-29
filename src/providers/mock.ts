import type { AIKind } from 'codedex-shared/contracts';

import { Budget, GOOGLE_ZONE } from '../budget';
import type { Model } from './provider';

const NOTE = 'This is a test answer. No AI model has read your code.';
const ANSWERS: Record<AIKind, object> = {
    explain: { summary: NOTE, cause: 'An explanation would name the mistake here, such as `best = 0` for a list with only negative numbers.', line: 1, nextStep: 'Try the smallest input you can think of.' },
    hints: { nudge: `${NOTE} What do you know after the first number?`, approach: 'Here, a hint would name a technique.', keyStep: 'Here, a hint would name the hardest idea.' },
    review: {
        timeComplexity: 'O(n)', spaceComplexity: 'O(1)', summary: NOTE,
        issues: [{ line: 1, severity: 'info', message: 'A review would say something about this line.' }], nextStep: 'Fill in a real key to get a real review.'
    }
};

/** Instead of a company, because the code goes nowhere. */
export const NOBODY = 'Test answers';

/** Answers without a model, for tests and for trying out the pages. */
export const mockModel = (): Model => ({
    name: 'test-model',
    provider: NOBODY,
    unit: 'requests',
    budget: new Budget('test-model', 100000, GOOGLE_ZONE),
    estimate: () => 1,
    ask: async ({ kind }) => ({ text: JSON.stringify(ANSWERS[kind]) })
});
