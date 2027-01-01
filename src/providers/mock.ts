import { createHash } from 'node:crypto';

import type { AIKind } from 'codedex-shared/contracts';

import { Budget, GOOGLE_ZONE } from '../budget';
import type { Embedder, Model } from './provider';

const NOTE = 'This is a test answer. No AI model has read your code.';
const COACHING = {
    summary: 'This is a test answer. No AI model has read your text.', strengths: ['Here, it would name something that works.'], improvements: ['Here, it would name what to change first.'],
    questions: ['What would an interviewer ask you now?']
};
const ANSWERS: Record<Exclude<AIKind, 'tests'>, object> = {
    explain: { summary: NOTE, cause: 'An explanation would name the mistake here, such as `best = 0` for a list with only negative numbers.', line: 1, nextStep: 'Try the smallest input you can think of.' },
    hints: { nudge: `${NOTE} What do you know after the first number?`, approach: 'Here, a hint would name a technique.', keyStep: 'Here, a hint would name the hardest idea.' },
    review: {
        timeComplexity: 'O(n)', spaceComplexity: 'O(1)', summary: NOTE,
        issues: [{ line: 1, severity: 'info', message: 'A review would say something about this line.' }], nextStep: 'Fill in a real key to get a real review.'
    },
    answer: COACHING,
    story: COACHING,
    interview: { reply: `${NOTE} An interviewer would ask something now, such as what your code does for a single number.` },
    rubric: {
        summary: NOTE,
        understanding: { score: 4, comment: 'Here, it would name a question you asked.' },
        problemSolving: { score: 3, comment: 'Here, it would say something about your approach.' },
        coding: { score: null, comment: 'Without code, there is no score.' },
        communication: { score: 5, comment: 'Here, it would name an answer you gave.' },
        strengths: ['You tried out the interviewer.'], improvements: ['Fill in a real key to get real feedback.']
    },
    draft: {
        title: 'Test Draft: Largest Step', difficulty: 'easy', tags: ['Array'],
        description: `${NOTE}\n\nReturn the largest difference between two neighbors in \`nums\`.\n\n### Constraints\n\n- \`2 <= nums.length <= 1000\`\n- \`-1000 <= nums[i] <= 1000\``,
        editorial: 'Compare every number with the next one, in O(n).',
        signature: { name: 'largestStep', params: [{ name: 'nums', type: 'int[]' }], returns: 'int', sortAnswer: false },
        solution: 'class Solution:\n    def largestStep(self, nums: List[int]) -> int:\n        return max(abs(a - b) for a, b in zip(nums, nums[1:]))',
        tests: [
            { purpose: 'A small example', code: 'test([1, 4, 2])' },
            { purpose: 'All the same', code: 'test([5, 5, 5])' },
            { purpose: 'The largest input', code: 'test([random.randint(-1000, 1000) for _ in range(1000)])' }
        ]
    },
    match: {
        summary: NOTE, alike: ['Here, it would name what both have in line 1.'], different: ['Here, it would name another idea.'],
        innocent: 'Here, it would say how likely this is by chance.'
    }
};

const EXAMPLES: Record<string, string> = { int: '7', long: '7', double: '1.5', bool: 'True', char: '"a"', string: '"abc"', ListNode: '[1, 2]', TreeNode: '[1, 2]' };
const exampleOf = (type: string): string => type.endsWith('[]') ? `[${exampleOf(type.slice(0, -2))}]` : EXAMPLES[type];

/** They fit the method in the question, so that they really work. */
function testsFor(input: string) {
    const params = input.match(/\ntest\((.*)\)\n/)?.[1].split(', ').map(param => param.split(': ')[1]);
    return { tests: [
        { purpose: 'Made up, but it works', code: params ? `test(${params.map(exampleOf).join(', ')})` : 'print(7)' },
        { purpose: 'Fails, to show what happens then', code: 'raise ValueError("made up")' }
    ] };
}

/** Instead of a company, because the code goes nowhere. */
export const NOBODY = 'Test answers';

/** Answers without a model, for tests and for trying out the pages. */
export const mockModel = (): Model => ({
    name: 'test-model',
    provider: NOBODY,
    unit: 'requests',
    budget: new Budget('test-model', 100000, GOOGLE_ZONE),
    estimate: () => 1,
    ask: async ({ kind, input }) => ({ text: JSON.stringify(kind === 'tests' ? testsFor(input) : ANSWERS[kind]) })
});

const MOCK_DIMENSIONS = 256;

/** Texts with the same words are close, so the pages show something that makes sense. */
export const mockEmbedder = (): Embedder => ({
    name: 'test-embedding',
    provider: NOBODY,
    budget: new Budget('test-embedding', 100000, GOOGLE_ZONE),
    embed: async texts => texts.map(text => {
        const vector = new Array<number>(MOCK_DIMENSIONS).fill(0);
        for(const word of new Set(text.toLowerCase().match(/[a-z]{4,}/g))) vector[createHash('sha256').update(word).digest().readUInt32BE() % MOCK_DIMENSIONS]++;
        const length = Math.hypot(...vector) || 1;
        return vector.map(value => value / length);
    })
});
