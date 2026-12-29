// How texts are put together for a model.
import { randomBytes } from 'node:crypto';

import type { VERDICTS } from 'codedex-shared/contracts';

export const newMarker = () => randomBytes(6).toString('hex');
/** Nobody can end a section early, because the marker is random and removed from the text. */
export const sectionsWith = (marker: string) => (name: string, text: string) => `=== ${name.replaceAll(marker, '')} ${marker} ===\n${text.replaceAll(marker, '')}\n=== end ${marker} ===`;
/** Titles are written by people, too. */
export const titleOf = ({ title, difficulty }: { title: string, difficulty: string }) => `problem "${title.replace(/["\n]/g, ' ')}" (${difficulty})`;

export const MAX_STATEMENT = 15000;
export const cut = (text: string, length: number) => text.length > length ? `${text.slice(0, length)}\n(cut off)` : text;
/** Pictures are of no use to it, and are long. */
export const withoutImages = (text: string) => text.replace(/!\[([^\]]*)\]\([^)]*\)/g, '[picture: $1]');

/** Numbers make lines easier to find for the model. */
export const withNumbers = (code: string) => code.split('\n').map((line, i) => `${i + 1}| ${line}`).join('\n');

export const VERDICT_TEXTS: Partial<Record<(typeof VERDICTS)[number], string>> = {
    AC: 'Accepted: all tests passed',
    WA: 'Wrong answer',
    TLE: 'Time limit exceeded: too slow, or it never ends',
    MLE: 'Memory limit exceeded',
    RE: 'Runtime error: the program crashed',
    CE: 'Compile error'
};
