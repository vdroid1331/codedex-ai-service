import env from '../env';
import { geminiEmbedder, geminiModel } from './gemini';
import { mockEmbedder, mockModel } from './mock';
import { openAIModel } from './openai';
import type { Embedder, Model } from './provider';

function configuredModels(): Model[] {
    if(env.AI_MOCK) return [mockModel()];
    const models: Model[] = [];
    if(env.GEMINI_API_KEY) {
        const google = { apiKey: env.GEMINI_API_KEY, baseUrl: env.GEMINI_BASE_URL };
        models.push(geminiModel({ ...google, name: env.GEMINI_MODEL, dailyLimit: env.GEMINI_DAILY_LIMIT }));
        if(env.GEMINI_OVERFLOW_MODEL !== env.GEMINI_MODEL) {
            models.push({ ...geminiModel({ ...google, name: env.GEMINI_OVERFLOW_MODEL, dailyLimit: env.GEMINI_OVERFLOW_DAILY_LIMIT }), isQuick: true });
        }
    }
    if(env.OPENAI_ENABLED && env.OPENAI_API_KEY) {
        models.push(openAIModel({ apiKey: env.OPENAI_API_KEY, name: env.OPENAI_MODEL, freeTokens: env.OPENAI_FREE_TOKENS, baseUrl: env.OPENAI_BASE_URL }));
    }
    return models;
}

function configuredEmbedder(): Embedder | undefined {
    if(env.AI_MOCK) return mockEmbedder();
    if(!env.GEMINI_API_KEY) return undefined;
    return geminiEmbedder({ apiKey: env.GEMINI_API_KEY, baseUrl: env.GEMINI_BASE_URL, name: env.GEMINI_EMBEDDING_MODEL, dailyLimit: env.GEMINI_EMBEDDING_DAILY_LIMIT });
}

/** In the order they are asked. Without any, there is no AI feedback. */
export const models = configuredModels();

/** Without one, similar problems are those with the same tags. */
export const embedder = configuredEmbedder();
