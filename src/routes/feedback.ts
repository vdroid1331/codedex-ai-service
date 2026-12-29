import { askAISchema, findAISchema } from 'codedex-shared/contracts';
import { parseBody } from 'codedex-shared/server';
import type { FastifyInstance } from 'fastify';

import type { FeedbackService } from '../feedback';
import { allow, ok } from '../plugins';

/** Everyone only sees their own. */
export default async function feedbackRoutes(fastify: FastifyInstance, { service, authenticate }: { service: FeedbackService, authenticate?: Parameters<typeof allow>[1] }) {
    fastify.addHook('preHandler', allow('ai:use', authenticate));

    fastify.get('/allowance', async request => ok(await service.getAllowance(request.user!)));
    fastify.post('/feedback', async (request, reply) => reply.status(201).send(ok(await service.ask(request.user!, parseBody(askAISchema, request.body)))));
    fastify.get('/feedback', async request => ok(await service.getLatest(request.user!, parseBody(findAISchema, request.query))));
    fastify.get<{ Params: { id: string } }>('/interviews/:id', async request => ok(await service.getInterview(request.user!, request.params.id)));
    fastify.get<{ Params: { id: string } }>('/feedback/:id', async request => ok(await service.get(request.user!, request.params.id)));
}
