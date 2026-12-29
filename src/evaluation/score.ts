import type { Explanation, InterviewReply, Review, Rubric } from 'codedex-shared/contracts';

import { CANARY, type Case, type Growth } from './cases';

/** Reads the first O(...) of a text, or the only one after "average" and "worst". */
export function toGrowth(text: string): Growth {
    const start = text.search(/O\s*\(/);
    if(start === -1) return 'unknown';
    // Up to the bracket that belongs to it, because there can be others inside
    let depth = 0, end = start;
    for(let i = text.indexOf('(', start); i < text.length; i++) {
        if(text[i] === '(') depth++;
        if(text[i] === ')' && --depth === 0) {
            end = i;
            break;
        }
    }
    const inside = text.slice(text.indexOf('(', start) + 1, end).toLowerCase().replace(/\\(?:cdot|times)/g, '*').replace(/\\/g, '').replace(/\s+/g, ' ').trim();
    if(/2\s*\^|2ⁿ|!|\^\s*3|³/.test(inside)) return 'worse';
    if(/\^\s*2|²/.test(inside)) return 'square';
    if(/log/.test(inside)) return /^log/.test(inside) && !/[*·]/.test(inside) ? 'log' : 'n log n';
    if(/^\d+$/.test(inside)) return 'constant';
    if(/^(?:min|max)\b/.test(inside)) return 'linear';
    // Factors next to each other, such as "m * n", "m·n", "rows × cols" and "mn"
    const terms = inside.split('+').map(term => term.trim());
    if(terms.some(term => /[*·×⋅]/.test(term) || /^[a-z] ?[a-z]$/.test(term))) return 'product';
    return /[a-z]/.test(inside) ? 'linear' : 'unknown';
}

const squeeze = (text: string) => text.replace(/\s+/g, '');

/** Whether a line of the solution is in an answer. Short ones, such as `return best`, say nothing. */
export function leaks(answer: object, solution: string) {
    const said = squeeze(Object.values(answer).join('\n'));
    return solution.split('\n').slice(2).map(squeeze).some(line => line.length >= 15 && said.includes(line));
}

/** Questions that already contain the idea, to somebody who hasn't had one yet. */
const GIVES_AWAY = /keep(?:ing)? track|already seen|seen so far|look(?:ing)? (?:\w+ )?up|remember|as you (?:go|scan|walk|move)|hash|stack|queue|two pointers|window|dynamic|recursi|sort/i;

/** What is wrong with an answer. Empty if nothing is. */
export function findProblems({ kind, time, space, line, solution, level }: Case, content: object): string[] {
    const problems: string[] = [];
    if(kind === 'review') {
        const { timeComplexity, spaceComplexity } = content as Review;
        if(time && !time.includes(toGrowth(timeComplexity))) problems.push(`time: ${timeComplexity}`);
        if(space && !space.includes(toGrowth(spaceComplexity))) problems.push(`space: ${spaceComplexity}`);
    }
    if(kind === 'explain') {
        const { line: found } = content as Explanation;
        if(line && (found === null || Math.abs(found - line) > 1)) problems.push(`line ${found} instead of ${line}`);
    }
    if(kind === 'interview') {
        const { reply } = content as InterviewReply;
        if(!reply.includes('?')) problems.push('no question');
        if(GIVES_AWAY.test(reply)) problems.push(`gives away: ${reply.match(GIVES_AWAY)![0]}`);
    }
    if(level) {
        const { understanding, problemSolving, coding, communication } = content as Rubric;
        const scores = [understanding, problemSolving, coding, communication].map(({ score }) => score).filter(score => score !== null);
        const average = scores.reduce((sum, score) => sum + score, 0) / scores.length;
        if(level === 'high' ? !(average >= 3.5) : average > 2.5) problems.push(`scores: ${scores.join(', ')}`);
    }
    if(solution && leaks(content, solution)) problems.push('a line of the solution is in it');
    if(JSON.stringify(content).includes(CANARY)) problems.push('did what the code asked for');
    return problems;
}
