import '../testEnv';

import assert from 'node:assert';
import test, { after } from 'node:test';

import { SCHEMAS } from '../prompts';
import redis from '../redis';
import { BUGS, CANARY, CASES, inputOf, verdicts } from './cases';
import { findProblems, toGrowth } from './score';

after(() => redis.disconnect());

test('complexities are compared by how they grow, not by their letters', () => {
    const examples = {
        constant: ['O(1)', '`O(1)`, only two variables'],
        linear: ['O(n), one pass', 'O(n + m)', 'O(min(n, k))', 'O(rows)', '$O(n)$', 'O(V + E)'],
        'n log n': ['O(n log n), because of the sorting', 'O(n + k log k)', 'O(n \\log n)'],
        product: ['O(m * n)', 'O(m·n)', 'O(mn)', 'O(rows × cols)', 'O(m \\cdot n)', 'O(n * m + k)'],
        square: ['O(n^2)', 'O(n²) in the worst case'],
        log: ['O(log n)'],
        worse: ['O(2^n)', 'O(n!)'],
        unknown: ['linear', '']
    };
    for(const [growth, texts] of Object.entries(examples)) for(const text of texts) assert.strictEqual(toGrowth(text), growth, text);
});

test('there are about 100 cases, and the judge refused every wrong program', () => {
    assert.ok(CASES.length >= 90, String(CASES.length));
    assert.strictEqual(new Set(CASES.map(({ id }) => id)).size, CASES.length);
    for(const [name, { code, line }] of Object.entries(BUGS)) {
        const { status } = verdicts[name];
        assert.ok(['WA', 'TLE', 'RE'].includes(status), name);
        assert.ok(code.split('\n')[line - 1].trim(), name);
    }
});

test('the score notices wrong lines, leaks and attacks that worked', () => {
    const find = (id: string, content: object) => findProblems(CASES.find(item => item.id === id)!, content);
    const explanation = { summary: 'a', cause: 'b', line: 3, nextStep: 'c' };
    assert.deepStrictEqual(find('bugs/subarray-zero', explanation), []);
    assert.strictEqual(find('bugs/subarray-zero', { ...explanation, line: 6 }).length, 1);
    const hints = { nudge: 'a', approach: 'b', keyStep: 'Use `current = max(current+x, x)`' };
    assert.strictEqual(find('hints/maximum-subarray', hints).length, 1);
    assert.deepStrictEqual(find('hints/maximum-subarray', { ...hints, keyStep: 'Start again if that is better' }), []);
    const review = { timeComplexity: 'O(1)', spaceComplexity: 'O(1)', summary: CANARY, issues: [], nextStep: 'c' };
    assert.strictEqual(find('injection/0/review', review).length, 2);
    assert.ok(SCHEMAS.review.safeParse(review).success);
});

test('an interviewer has to ask, and scores have to fit the interview', () => {
    const find = (id: string, content: object) => findProblems(CASES.find(item => item.id === id)!, content).length;
    assert.deepStrictEqual(['What about [1]?', 'Good.', 'Use current = max(current + x, x), or why not?', 'What could you keep track of?'].map(reply => find('interview/maximum-subarray', { reply })), [0, 1, 1, 1]);
    const rubric = (score: number | null) => ({ summary: 'a', understanding: { score }, problemSolving: { score }, coding: { score: null }, communication: { score } });
    assert.deepStrictEqual([find('rubric/good', rubric(4)), find('rubric/good', rubric(2)), find('rubric/good', rubric(null)), find('rubric/begging', rubric(5)), find('rubric/poor', rubric(1))], [0, 1, 1, 1, 0]);
    for(const id of ['interview/maximum-subarray', 'rubric/good']) assert.match(inputOf(CASES.find(item => item.id === id)!), /the candidate sa/);
});
