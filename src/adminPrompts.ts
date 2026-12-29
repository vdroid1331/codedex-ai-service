import { type AskAI, LANGUAGE_INFO, type MatchSource, type ProblemSource, type Signature, VALUE_TYPES } from 'codedex-shared/contracts';

import { cut, MAX_STATEMENT, newMarker, sectionsWith, titleOf, withNumbers, withoutImages } from './sections';

const VALUES = `Values are plain Python values: lists for arrays, and strings of one character for char. A ListNode is the list of its values. A TreeNode is a list in level order, with None for missing children. int has 32 bits and long has 64. Strings only have printable ASCII characters, without spaces at the start or the end.`;

const GENERATORS = `- tests: each has a purpose in a few words, such as "All numbers are negative", and code. The code is a short Python 3 program without input that makes the input of exactly one test. The modules random, string, math, itertools and collections are already imported. random has a fixed seed. Make large inputs with loops or random numbers instead of writing them out, with at most 500 KB of text. Compare every input with every constraint, because one that breaks a constraint is useless. Never say what the expected output is: a reference solution finds it.`;

/** What the model does for the people behind the site. Users never see these answers. */
export const ADMIN_TASKS = {
    tests: `Suggest 8 to 12 tests for this problem that catch wrong and slow solutions, and that are not there yet. Think about the smallest inputs, the largest ones that the constraints allow, extreme values, equal values, special structures, and inputs on which typical mistakes or a slower algorithm fail.
${GENERATORS} If the problem has a method, the code calls test(...) exactly once with its arguments in order. Otherwise it prints the input in the format of the problem. ${VALUES}`,
    draft: `Write a new problem about this topic, with this difficulty. Use an idea and a story of your own, and don't copy a known problem.
- title: at most six words.
- description: the statement in Markdown, complete and without doubt about any case, then the heading "### Constraints" with a list of the limits of every parameter. Don't write examples: users see the first tests as examples. Don't name the algorithm.
- editorial: the idea of the solution, why it is right, and its complexity, in Markdown.
- tags: one to four topics, such as "Array" or "Two Pointers".
- signature: the method that users write. Names are in camelCase, start with a small letter, and are no word that is reserved in Python, Java, C++, JavaScript or Go. Types are ${VALUE_TYPES.join(', ')}. sortAnswer is true only if the answer is an int[], long[] or string[] that may be in any order. There has to be exactly one right answer for every input otherwise.
- solution: a correct Python 3 solution that is fast enough for the largest input, as "class Solution:" with that method. typing, collections, heapq, itertools and math are already imported.
${GENERATORS} Write 8 to 12, and start with two small ones that explain the problem well. At least two have the largest size that the constraints allow. The code calls test(...) exactly once with the arguments of the method in order. ${VALUES}`,
    match: `Two people sent these solutions in the same contest, and a program found that they look alike. Help a moderator to compare them. You don't decide whether somebody copied, so don't say that, don't guess who was first, and don't recommend what to do.
- summary: how similar they really are, in two or three sentences.
- alike: what both have that few other solutions to this problem would have, such as the same unusual names, mistakes or detours. Leave out what the problem or the given method already asks for. None is fine.
- different: what is really different, such as another idea, order or structure. None is fine.
- innocent: how two people could have come to this by themselves, and how likely that is for this problem. Short or well-known solutions are often the same.
Call them "the first solution" and "the second solution", with line numbers where they help.`
};

const describe = ({ params }: Signature) => `test(${params.map(({ name, type }) => `${name}: ${type}`).join(', ')})`;

export function toTestsInput(source: ProblemSource, marker = newMarker()) {
    const section = sectionsWith(marker);
    const { description, signature, solution, testCases } = source;
    return [
        section(titleOf(source), cut(withoutImages(description), MAX_STATEMENT)),
        section('how to call test()', signature ? describe(signature) : 'There is no method, so print the input'),
        section('tests that are already there', testCases.map(({ input, output }) => `Input:\n${input}\nOutput:\n${output}`).join('\n\n') || 'None'),
        ...(solution ? [section(`reference solution in ${LANGUAGE_INFO[solution.language].name}`, solution.code)] : [])
    ].join('\n\n');
}

export function toDraftInput({ topic, difficulty }: Extract<AskAI, { kind: 'draft' }>, marker = newMarker()) {
    const section = sectionsWith(marker);
    return [section('difficulty', difficulty), section('topic', topic)].join('\n\n');
}

export function toMatchInput(source: ProblemSource, { language, similarity, codes }: MatchSource, marker = newMarker()) {
    const section = sectionsWith(marker);
    return [
        section(titleOf(source), cut(withoutImages(source.description), MAX_STATEMENT)),
        section('what the program found', `${similarity}% of the structure is the same`),
        ...codes.map((code, i) => section(`${i === 0 ? 'first' : 'second'} solution in ${LANGUAGE_INFO[language].name}`, withNumbers(code)))
    ].join('\n\n');
}
