import { askAISchema } from 'codedex-shared/contracts';
import { parseBody } from 'codedex-shared/server';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import type { FeedbackService } from '../feedback';
import { allow, ok } from '../plugins';

const id = z.string().regex(/^[0-9a-f]{24}$/);
const querySchema = z.union([z.object({ submissionId: id }), z.object({ problemId: id })]);

/** Everyone only sees their own. */
export default async function feedbackRoutes(fastify: FastifyInstance, { service, authenticate }: { service: FeedbackService, authenticate?: Parameters<typeof allow>[1] }) {
    fastify.addHook('preHandler', allow('ai:use', authenticate));

    fastify.get('/allowance', async request => ok(await service.getAllowance(request.user!)));
    fastify.post('/feedback', async (request, reply) => reply.status(201).send(ok(await service.ask(request.user!, parseBody(askAISchema, request.body)))));
    fastify.get('/feedback', async request => ok(await service.getLatest(request.user!, parseBody(querySchema, request.query))));
    fastify.get<{ Params: { id: string } }>('/feedback/:id', async request => ok(await service.get(request.user!, request.params.id)));
}
