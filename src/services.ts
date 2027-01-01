// What this service needs from the others.
import { type AnswerSource, answerSourceSchema, type Help, helpSchema, type InterviewSource, interviewSourceSchema, type MatchSource, matchSourceSchema, type ProblemSource, problemSourceSchema, REQUEST_ID_HEADER, type SaveEmbeddings, type StorySource, storySourceSchema, type TextsToEmbed, textsToEmbedSchema } from 'codedex-shared/contracts';
import { ConflictError, currentRequestId, NotFoundError, type ServiceName, ServiceUnavailableError, serviceTokenHeader } from 'codedex-shared/server';
import { z } from 'zod';

import env from './env';
import logger from './logger';
import type { Problem } from './prompts';

const problemSchema = z.object({
    title: z.string(), difficulty: z.string(), description: z.string(), editorial: z.string().optional(),
    testCases: z.array(z.object({ input: z.string(), output: z.string() })).default([])
});

async function get(service: ServiceName, url: string, what: string, id: string, sent?: object) {
    const requestId = currentRequestId();
    let response: Response, body: { message?: string, data?: unknown };
    try {
        response = await fetch(url, {
            headers: { ...await serviceTokenHeader(env.INTERNAL_API_KEY, service), ...(requestId && { [REQUEST_ID_HEADER]: requestId }), ...(sent && { 'content-type': 'application/json' }) },
            ...(sent && { method: 'POST', body: JSON.stringify(sent) }),
            signal: AbortSignal.timeout(5000)
        });
        body = await response.json() as typeof body;
    } catch(error) {
        logger.error({ err: error, service }, 'could not reach a service');
        throw new ServiceUnavailableError(`${service} service`);
    }
    if(response.ok) return body.data;
    if(response.status === 404) throw new NotFoundError(what, id);
    // Such as a contest that is running. The message is for the user
    if(response.status === 409) throw new ConflictError(String(body.message));
    logger.error({ service, status: response.status }, 'a service refused a request');
    throw new ServiceUnavailableError(`${service} service`);
}

export type Services = {
    /** Throws if the user may not get help with this right now. */
    fetchHelp(userId: string, about: { submissionId: string } | { problemId: string }): Promise<Help>;
    /** How an interview of this user goes. Throws if one of its problems, or this one, may not be talked about. */
    fetchInterview(userId: string, interviewId: string, problemId?: string): Promise<InterviewSource>;
    /** What this user wrote. Throws if they may not get help with it right now. */
    fetchAnswer(userId: string, attemptId: string): Promise<AnswerSource>;
    fetchStory(userId: string, storyId: string): Promise<StorySource>;
    /** What everyone can read about it. The problem service never sends hidden tests here. */
    fetchProblem(problemId: string): Promise<Problem>;
    /** The newest version, with a reference solution. It may be a secret, so check who asks. */
    fetchSource(problemId: string): Promise<ProblemSource>;
    /** Two solutions that look alike. Has no names. */
    fetchMatch(contestId: string, matchId: string): Promise<MatchSource>;
};

/** For similar problems. */
export type TextServices = {
    /** Published problems without a vector of this model, or with one from an older text. */
    fetchTexts(model: string): Promise<TextsToEmbed>;
    saveEmbeddings(embeddings: SaveEmbeddings): Promise<void>;
};

export const services: Services & TextServices = {
    async fetchHelp(userId, about) {
        const [name, id] = Object.entries(about)[0];
        const url = `${env.SUBMISSION_SERVICE_URL}/internal/users/${encodeURIComponent(userId)}/help?${new URLSearchParams(about)}`;
        return helpSchema.parse(await get('submission', url, name === 'submissionId' ? 'Submission' : 'Problem', id));
    },
    async fetchInterview(userId, interviewId, problemId) {
        const url = `${env.SUBMISSION_SERVICE_URL}/internal/users/${encodeURIComponent(userId)}/interviews/${encodeURIComponent(interviewId)}`;
        return interviewSourceSchema.parse(await get('submission', problemId ? `${url}?${new URLSearchParams({ problemId })}` : url, 'Interview', interviewId));
    },
    async fetchAnswer(userId, attemptId) {
        const url = `${env.SUBMISSION_SERVICE_URL}/internal/users/${encodeURIComponent(userId)}/attempts/${encodeURIComponent(attemptId)}`;
        return answerSourceSchema.parse(await get('submission', url, 'Answer', attemptId));
    },
    async fetchStory(userId, storyId) {
        const url = `${env.SUBMISSION_SERVICE_URL}/internal/users/${encodeURIComponent(userId)}/stories/${encodeURIComponent(storyId)}`;
        return storySourceSchema.parse(await get('submission', url, 'Story', storyId));
    },
    async fetchProblem(problemId) {
        const url = `${env.PROBLEM_SERVICE_URL}/internal/problems/${encodeURIComponent(problemId)}/public`;
        return problemSchema.parse(await get('problem', url, 'Problem', problemId));
    },
    async fetchSource(problemId) {
        const url = `${env.PROBLEM_SERVICE_URL}/internal/problems/${encodeURIComponent(problemId)}/source`;
        return problemSourceSchema.parse(await get('problem', url, 'Problem', problemId));
    },
    async fetchMatch(contestId, matchId) {
        const url = `${env.SUBMISSION_SERVICE_URL}/internal/contests/${encodeURIComponent(contestId)}/matches/${encodeURIComponent(matchId)}`;
        return matchSourceSchema.parse(await get('submission', url, 'Match', matchId));
    },
    async fetchTexts(model) {
        const url = `${env.PROBLEM_SERVICE_URL}/internal/embeddings/missing?${new URLSearchParams({ model })}`;
        return textsToEmbedSchema.parse(await get('problem', url, 'Texts', model));
    },
    async saveEmbeddings(embeddings) {
        await get('problem', `${env.PROBLEM_SERVICE_URL}/internal/embeddings`, 'Problems', embeddings.model, embeddings);
    }
};
