import { createSettingsReader } from 'codedex-shared/server';
import mongoose from 'mongoose';

import createApp from './app';
import { embedMissing } from './embeddings';
import env from './env';
import logger from './logger';
import { embedder, models } from './providers';
import { addJobTo, createQueue, startEmbedding, startWorker } from './queue';
import redis from './redis';
import { services } from './services';

async function start() {
    await mongoose.connect(env.ATLAS_DB_URL);
    const { fastify, service } = await createApp({ addJob: addJobTo(createQueue()) });
    // Every interface: in a container, localhost can't be reached from outside
    await fastify.listen({ port: env.PORT, host: '0.0.0.0' });
    startWorker(service);
    if(embedder) {
        const options = { embedder, services, readSettings: createSettingsReader(redis) };
        await startEmbedding(() => embedMissing(options));
    }
    logger.info({ models: models.map(({ name }) => name) }, `Listening on port ${env.PORT}`);
    if(models.length === 0) logger.warn('No GEMINI_API_KEY, so there is no AI feedback');
}

start().catch(error => {
    logger.error({ err: error }, 'Could not start');
    process.exit(1);
});
