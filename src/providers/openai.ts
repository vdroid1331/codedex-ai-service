import OpenAI from 'openai';

import { Budget } from '../budget';
import { toJsonSchema } from '../prompts';
import { effortFor, type Model, ProviderError } from './provider';

/** Tokens above the free ones are billed, not refused, so stay well below. */
const SAFE_SHARE = 0.8;

type Options = { apiKey: string, name: string, freeTokens: number, baseUrl?: string };

/** Counts tokens, and reserves the most that a request can use before it is sent. */
export function openAIModel({ apiKey, name, freeTokens, baseUrl }: Options): Model {
    const client = new OpenAI({ apiKey, baseURL: baseUrl, maxRetries: 0 });
    return {
        name,
        provider: 'OpenAI',
        unit: 'tokens',
        budget: new Budget(name, Math.floor(freeTokens * SAFE_SHARE), 'UTC'),
        // A token is at least one byte. The rest is for what is added around the texts
        estimate: ({ kind, instructions, input }) =>
            Buffer.byteLength(instructions + input + JSON.stringify(toJsonSchema(kind))) + 1000 + effortFor(kind).maxTokens,
        async ask({ kind, instructions, input }) {
            const response = await client.responses.create({
                model: name,
                instructions,
                input,
                text: { format: { type: 'json_schema', name: kind, schema: toJsonSchema(kind), strict: true } },
                max_output_tokens: effortFor(kind).maxTokens
            }, { timeout: effortFor(kind).timeoutMs }).catch(error => {
                throw toProviderError(error);
            });
            if(response.status !== 'completed' || !response.output_text) {
                throw new ProviderError('blocked', `OpenAI answered with the status ${response.status}`);
            }
            return { text: response.output_text, used: response.usage?.total_tokens };
        }
    };
}

function toProviderError(error: unknown) {
    const { status, code, message } = error as { status?: number, code?: string | null, message?: string };
    const text = `OpenAI: ${status ?? 'no answer'} ${code ?? ''} ${String(message).slice(0, 300)}`;
    if(code === 'insufficient_quota') return new ProviderError('spent', text);
    if(status === undefined || status === 429 || status === 408 || status >= 500) return new ProviderError('busy', text);
    return new ProviderError('broken', text);
}
