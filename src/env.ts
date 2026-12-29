import { envTypes, loadEnv } from 'codedex-shared/server';
import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config({ quiet: true });

const flag = () => envTypes.text().default('false').transform(value => value === 'true');
const limit = (value: number) => z.coerce.number().int().min(0).default(value);

/** An empty line in .env is the same as none. */
for(const [name, value] of Object.entries(process.env)) if(value === '') delete process.env[name];

const env = loadEnv({
    PORT: envTypes.port(3005),
    ATLAS_DB_URL: envTypes.mongoUrl(),
    REDIS_HOST: envTypes.text().default('127.0.0.1'),
    REDIS_PORT: envTypes.port(6379),
    AUTH_SERVICE_URL: envTypes.url().default('http://localhost:3004'),
    PROBLEM_SERVICE_URL: envTypes.url().default('http://localhost:3000'),
    SUBMISSION_SERVICE_URL: envTypes.url().default('http://localhost:3001'),
    INTERNAL_API_KEY: envTypes.internalKey(),

    /** Requests of one user in a day. Admins have no limit */
    AI_USER_DAILY_LIMIT: limit(5),
    /** Of all users together. Keep it a little below the smallest limit of the models */
    AI_PER_MINUTE: limit(4).refine(value => value > 0, 'Has to be at least 1'),
    /** Made-up answers instead of a model, for tests */
    AI_MOCK: flag(),

    /** Without it, there is no AI feedback */
    GEMINI_API_KEY: envTypes.text().optional(),
    GEMINI_MODEL: envTypes.text().default('gemini-4-hydrogen'),
    GEMINI_DAILY_LIMIT: limit(20),
    /** Asked when the first one is busy or used up */
    GEMINI_OVERFLOW_MODEL: envTypes.text().default('gemini-3.5-flash-lite'),
    GEMINI_OVERFLOW_DAILY_LIMIT: limit(500),
    /** Finds similar problems. Every text counts as one request, also in a batch */
    GEMINI_EMBEDDING_MODEL: envTypes.text().default('gemini-embedding-2'),
    GEMINI_EMBEDDING_DAILY_LIMIT: limit(1000),
    /** Only for tests */
    GEMINI_BASE_URL: envTypes.url().optional(),

    /** Only free for accounts that take part in data sharing: see README.md before turning it on */
    OPENAI_ENABLED: flag(),
    OPENAI_API_KEY: envTypes.text().optional(),
    OPENAI_MODEL: z.enum(['gpt-5.6-luna', 'gpt-5.6-terra']).default('gpt-5.6-luna'),
    /** Free tokens in a day. Only 80% of them are used, because everything above is billed */
    OPENAI_FREE_TOKENS: limit(2500000),
    OPENAI_BASE_URL: envTypes.url().optional()
});

export default env;
