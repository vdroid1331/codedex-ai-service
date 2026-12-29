// Needs a Redis that may be emptied: see README.md
import { hasDatabases } from './testEnv';

import assert from 'node:assert';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test, { after, before, beforeEach } from 'node:test';

import { DEFAULT_SETTINGS, type SaveEmbeddings, type TextsToEmbed } from 'codedex-shared/contracts';

import { embedMissing } from './embeddings';
import { geminiEmbedder } from './providers/gemini';
import { mockEmbedder } from './providers/mock';
import type { Embedder } from './providers/provider';
import redis from './redis';

if(!hasDatabases) redis.disconnect();

const textsOf = (...texts: string[]): TextsToEmbed => texts.map((text, i) => ({ problemId: String(i).repeat(24), hash: `h${i}`, text }));
const dot = (a: number[], b: number[]) => a.reduce((sum, value, i) => sum + value * b[i], 0);

test('vectors of problems', { skip: !hasDatabases && 'set TEST_DB_URL and TEST_REDIS_PORT' }, async t => {
    // Plays the part of Google
    let requests: { url: string, body: { requests: { content: { parts: { text: string }[] }, outputDimensionality: number }[] } }[] = [];
    let answer: { status: number, body: object } | undefined;
    const google = createServer((request, response) => {
        let text = '';
        request.on('data', chunk => text += chunk).on('end', () => {
            requests.push({ url: request.url!, body: JSON.parse(text) });
            const { status, body } = answer ?? { status: 200, body: { embeddings: requests.at(-1)!.body.requests.map((_, i) => ({ values: new Array(768).fill(0).with(i, 1) })) } };
            response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
        });
    });
    let embedder: Embedder, missing: TextsToEmbed, saved: SaveEmbeddings[], ai: boolean;
    const run = () => embedMissing({
        embedder, readSettings: async () => ({ ...DEFAULT_SETTINGS, ai }),
        services: { fetchTexts: async () => missing, saveEmbeddings: async embeddings => void saved.push(embeddings) }
    });

    before(async () => {
        await new Promise<void>(resolve => void google.listen(0, '127.0.0.1', resolve));
        embedder = geminiEmbedder({ apiKey: 'key', name: 'embed', dailyLimit: 5, baseUrl: `http://127.0.0.1:${(google.address() as AddressInfo).port}` });
    });
    beforeEach(async () => {
        // Not everything: the tests of feedback use the same Redis
        const keys = await redis.keys('ai:*:embed*');
        if(keys.length > 0) await redis.del(keys);
        [requests, answer, missing, saved, ai] = [[], undefined, textsOf('Two Sum', 'Three Sum'), [], true];
    });
    after(async () => {
        await redis.quit();
        await new Promise(resolve => google.close(resolve));
    });

    await t.test('each text gets its own vector, and counts as a request', async () => {
        assert.strictEqual(await run(), 2);
        assert.strictEqual(requests.length, 1);
        assert.match(requests[0].url, /embed:batchEmbedContents/);
        assert.deepStrictEqual(requests[0].body.requests.map(({ content }) => content.parts), [
            [{ text: 'task: sentence similarity | query: Two Sum' }], [{ text: 'task: sentence similarity | query: Three Sum' }]
        ]);
        const [{ model, items }] = saved;
        assert.strictEqual(model, 'embed/768');
        assert.deepStrictEqual(items.map(({ problemId, hash, vector }) => [problemId, hash, vector.indexOf(1)]), [['0'.repeat(24), 'h0', 0], ['1'.repeat(24), 'h1', 1]]);
        assert.strictEqual((await embedder.budget.read()).used, 2);
    });

    await t.test('asks for nothing without new problems, above the limit, or if AI is turned off', async () => {
        missing = [];
        assert.strictEqual(await run(), 0);
        missing = textsOf('1', '2', '3', '4', '5', '6');
        assert.strictEqual(await run(), 0);
        missing = textsOf('1');
        ai = false;
        assert.strictEqual(await run(), 0);
        assert.strictEqual(requests.length, 0);
        assert.strictEqual((await embedder.budget.read()).used, 0);
    });

    await t.test('waits for a while after a limit, and saves nothing', async () => {
        answer = { status: 429, body: { error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'per minute' } } };
        assert.strictEqual(await run(), 0);
        assert.strictEqual(await run(), 0);
        assert.strictEqual(requests.length, 1);
        assert.deepStrictEqual(saved, []);
    });

    await t.test('a single vector for all of them is not taken', async () => {
        answer = { status: 200, body: { embeddings: [{ values: new Array(768).fill(1) }] } };
        assert.strictEqual(await run(), 0);
        assert.deepStrictEqual(saved, []);
    });

    await t.test('made-up vectors are close if the words are', async () => {
        const [a, b, c] = await mockEmbedder().embed(['reverse the linked list', 'reverse every linked list', 'count islands inside water']);
        assert.ok(dot(a, b) > dot(a, c));
        assert.ok(Math.abs(dot(a, a) - 1) < 1e-9);
    });
});
