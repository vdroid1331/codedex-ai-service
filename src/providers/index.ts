import env from '../env';
import { geminiModel } from './gemini';
import { mockModel } from './mock';
import { openAIModel } from './openai';
import type { Model } from './provider';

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

/** In the order they are asked. Without any, there is no AI feedback. */
export const models = configuredModels();
