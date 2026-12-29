// Vectors of the published problems, with which the problem service finds similar ones.
import type { SiteSettings } from 'codedex-shared/contracts';

import logger from './logger';
import { type Embedder, ProviderError } from './providers/provider';
import type { TextServices } from './services';

type Options = { embedder: Embedder, services: TextServices, readSettings(): Promise<SiteSettings> };

/**
 * One batch. The problem service knows what is missing, so nothing has to be remembered here: what
 * fails now, or doesn't fit into the free limit of today, is simply still missing the next time.
 * Returns how many problems got a vector.
 */
export async function embedMissing({ embedder, services, readSettings }: Options) {
    const { name, budget } = embedder;
    if(!(await readSettings()).ai || await budget.isResting() || (await budget.read()).isSpent) return 0;
    const problems = await services.fetchTexts(name);
    if(problems.length === 0) return 0;
    // Each text counts, also in a batch
    if(!await budget.reserve(problems.length)) return 0;
    let vectors: number[][];
    try {
        vectors = await embedder.embed(problems.map(({ text }) => text));
    } catch(error) {
        if(!(error instanceof ProviderError)) throw error;
        // Google has one code for the limits of a minute and of a day. A rest is right for both
        if(error.reason === 'busy' || error.reason === 'spent') await budget.rest();
        logger[error.reason === 'broken' ? 'error' : 'warn']({ model: name, reason: error.reason, detail: error.message }, 'no vectors for problems');
        return 0;
    }
    await services.saveEmbeddings({ model: name, items: problems.map(({ problemId, hash }, i) => ({ problemId, hash, vector: vectors[i] })) });
    logger.info({ model: name, count: problems.length }, 'compared new problems');
    return problems.length;
}
