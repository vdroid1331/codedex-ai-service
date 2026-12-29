import { Queue, Worker } from 'bullmq';
import { AI_JOB, AI_QUEUE, aiJobSchema } from 'codedex-shared/contracts';
import { currentRequestId, withRequestId } from 'codedex-shared/server';

import env from './env';
import type { FeedbackService } from './feedback';
import logger from './logger';

const connection = { host: env.REDIS_HOST, port: env.REDIS_PORT };
const TRIES = 4;

const EMBEDDING_QUEUE = 'EmbeddingQueue';
// Made-up vectors are quick, and tests wait for them
const EMBED_EVERY_MS = env.AI_MOCK ? 3000 : 60 * 1000;

export function createQueue() {
    const queue = new Queue(AI_QUEUE, {
        // Without Redis, a request has to fail instead of waiting for it
        connection: { ...connection, maxRetriesPerRequest: 2 },
        // Tries again after 10, 20 and 40 seconds, because limits are per minute
        defaultJobOptions: { attempts: TRIES, backoff: { type: 'exponential', delay: 10000 }, removeOnComplete: true, removeOnFail: { age: 7 * 24 * 60 * 60, count: 1000 } }
    });
    queue.on('error', error => logger.error({ err: error }, 'AI queue'));
    return queue;
}

/** Those without a priority go first, so users don't wait for what admins ask. */
const LATER = { priority: 10 };

export const addJobTo = (queue: Queue) => (feedbackId: string, canWait: boolean) =>
    queue.add(AI_JOB, { feedbackId, requestId: currentRequestId() }, { jobId: feedbackId, ...(canWait && LATER) });

/** Bursts wait here instead of going over the limit per minute. */
export function startWorker(service: FeedbackService) {
    const worker = new Worker(AI_QUEUE, async job => {
        const { feedbackId, requestId } = aiJobSchema.parse(job.data);
        await withRequestId(requestId, () => service.answer(feedbackId, job.attemptsMade + 1 >= TRIES));
    }, {
        connection: { ...connection, maxRetriesPerRequest: null },
        concurrency: 3,
        // Made-up answers have no limit that has to be protected
        limiter: { max: env.AI_MOCK ? 1000 : env.AI_PER_MINUTE, duration: 60000 }
    });
    worker.on('failed', (job, error) => logger.warn({ jobId: job?.id, tries: job?.attemptsMade, reason: error.message }, 'a question has to wait'));
    worker.on('error', error => logger.error({ err: error }, 'AI worker'));
    return worker;
}

/** Looks for new problems again and again. Redis keeps the schedule, so that with several instances, only one does it. */
export async function startEmbedding(embedMissing: () => Promise<unknown>) {
    const queue = new Queue(EMBEDDING_QUEUE, { connection: { ...connection, maxRetriesPerRequest: null }, defaultJobOptions: { removeOnComplete: true, removeOnFail: { count: 100 } } });
    const worker = new Worker(EMBEDDING_QUEUE, embedMissing, { connection: { ...connection, maxRetriesPerRequest: null } });
    // Such as the problem service, which may still be starting. The next try comes anyway
    worker.on('failed', (_job, error) => logger.warn({ reason: error.message }, 'could not compare new problems'));
    worker.on('error', error => logger.error({ err: error }, 'embedding worker'));
    queue.on('error', error => logger.error({ err: error }, 'embedding queue'));
    await queue.upsertJobScheduler('look', { every: EMBED_EVERY_MS });
    return { queue, worker };
}
