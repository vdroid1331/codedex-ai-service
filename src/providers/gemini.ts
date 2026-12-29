import { GoogleGenAI } from '@google/genai';

import { Budget, GOOGLE_ZONE } from '../budget';
import { toJsonSchema } from '../prompts';
import { effortFor, type Model, ProviderError } from './provider';

const BLOCKED = ['safety', 'recitation', 'prohibited_content', 'spii', 'blocklist', 'language', 'content_blocked'];

type Options = { apiKey: string, name: string, dailyLimit: number, baseUrl?: string };

/** https://ai.google.dev/gemini-api/docs/interactions. The free tier limits requests, so those are counted. */
export function geminiModel({ apiKey, name, dailyLimit, baseUrl }: Options): Model {
    const client = new GoogleGenAI({ apiKey, ...(baseUrl && { httpOptions: { baseUrl } }) });
    return {
        name,
        provider: 'Google',
        unit: 'requests',
        budget: new Budget(name, dailyLimit, GOOGLE_ZONE),
        estimate: () => 1,
        async ask({ kind, instructions, input }) {
            const { maxTokens, timeoutMs, thinking } = effortFor(kind);
            // Our queue decides about another try, because each one counts
            const interaction = await client.interactions.create({
                model: name,
                system_instruction: instructions,
                input,
                response_format: { type: 'text', mime_type: 'application/json', schema: toJsonSchema(kind) },
                generation_config: { max_output_tokens: maxTokens, thinking_level: thinking },
                store: false
            }, { timeout_ms: timeoutMs, retries: { strategy: 'none' } }).catch(error => {
                throw toProviderError(error);
            });
            if(interaction.status !== 'completed' || !interaction.output_text) {
                throw new ProviderError('blocked', `Gemini answered with the status ${interaction.status}`);
            }
            return { text: interaction.output_text };
        }
    };
}

/** What Google says about an error, wherever the SDK has put it. */
function readCode(error: { error?: unknown, body?: unknown }) {
    const find = (value: unknown): string | undefined => {
        if(typeof value !== 'object' || value === null) return undefined;
        const { code, error } = value as { code?: unknown, error?: unknown };
        return typeof code === 'string' ? code : find(error);
    };
    const fromBody = () => {
        try {
            return find(JSON.parse(String(error.body)));
        } catch {
            return undefined;
        }
    };
    return find(error.error) ?? fromBody() ?? '';
}

function toProviderError(error: unknown) {
    const { status, message } = error as { status?: number, message?: string };
    const code = readCode(error as object);
    const text = `Gemini: ${status ?? 'no answer'} ${code} ${String(message).slice(0, 300)}`;
    if(code === 'quota_exceeded') return new ProviderError('spent', text);
    if(BLOCKED.includes(code)) return new ProviderError('blocked', text);
    // Without a status, it couldn't be reached or took too long
    if(status === undefined || status === 429 || status === 408 || status >= 500) return new ProviderError('busy', text);
    return new ProviderError('broken', text);
}
