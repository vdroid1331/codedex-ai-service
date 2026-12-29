// Import this before anything else in a test: other files read these when they are imported
process.env.INTERNAL_API_KEY = 'only-for-tests-only-for-tests';
process.env.ATLAS_DB_URL = process.env.TEST_DB_URL ?? 'mongodb://127.0.0.1:1/unused';
process.env.REDIS_HOST = '127.0.0.1';
process.env.REDIS_PORT = process.env.TEST_REDIS_PORT ?? '1';
process.env.AI_USER_DAILY_LIMIT = '2';

// Not from a .env file, so that a test never asks a real model
process.env.AI_MOCK = 'false';
process.env.GEMINI_API_KEY = '';
process.env.OPENAI_API_KEY = '';

export const hasDatabases = Boolean(process.env.TEST_DB_URL && process.env.TEST_REDIS_PORT);
