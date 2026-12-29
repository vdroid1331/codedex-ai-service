import cors from '@fastify/cors';
import { AI_RESULT_CHANNEL, type AIMessage } from 'codedex-shared/contracts';
import { type Authenticate, createSettingsReader, toRequestId } from 'codedex-shared/server';
import Fastify from 'fastify';

import { FeedbackService } from './feedback';
import plugins, { allow, ok } from './plugins';
import { embedder as configuredEmbedder, models as configuredModels } from './providers';
import redis from './redis';
import feedbackRoutes from './routes/feedback';
import { type Services, services as realServices } from './services';

type Options = { addJob(feedbackId: string, canWait: boolean): Promise<unknown>, models?: typeof configuredModels, embedder?: typeof configuredEmbedder, services?: Services, authenticate?: Authenticate };

/** Returns the service too, because the worker needs it. */
export default async function createApp({ addJob, models = configuredModels, embedder = configuredEmbedder, services = realServices, authenticate }: Options) {
    const service = new FeedbackService({
        models, embedder, services, addJob,
        readSettings: createSettingsReader(redis),
        publish: (userId, feedback) => redis.publish(AI_RESULT_CHANNEL, JSON.stringify({ userId, feedback } satisfies AIMessage))
    });
    const fastify = Fastify({ genReqId: request => toRequestId(request.headers['x-request-id']) });
    await fastify.register(plugins);
    // Only for development, where the app has another port
    await fastify.register(cors);
    await fastify.register(feedbackRoutes, { prefix: '/api/v1/ai', service, authenticate });
    fastify.get('/api/v1/admin/ai', { preHandler: allow('queue:manage', authenticate) }, async () => ok(await service.getUsage()));
    return { fastify, service };
}
