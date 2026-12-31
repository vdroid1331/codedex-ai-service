import { TIME_ZONE } from 'codedex-shared/contracts';

import env from './env';
import redis from './redis';

const TWO_DAYS = 2 * 24 * 60 * 60;
const REST_SECONDS = 5 * 60;

/** When the free limits start again: Google counts in Pacific time, OpenAI in UTC. What a user may ask starts again at midnight in India. */
export type Zone = 'America/Los_Angeles' | 'UTC' | typeof TIME_ZONE;
export const GOOGLE_ZONE: Zone = 'America/Los_Angeles';

/** Such as 2026-12-29 */
export const dayIn = (zone: Zone, now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);

/** The next midnight there. Also right on days when the clocks change. */
export function nextDay(zone: Zone, now = new Date()) {
    const today = dayIn(zone, now);
    let [low, high] = [now.getTime(), now.getTime() + 26 * 60 * 60 * 1000];
    while(high - low > 1000) {
        const middle = Math.floor((low + high) / 2);
        if(dayIn(zone, new Date(middle)) === today) low = middle;
        else high = middle;
    }
    return new Date(Math.floor(high / 1000) * 1000);
}

/** Adds to a number, unless it would get too high. Returns whether it did. */
async function take(key: string, amount: number, limit: number) {
    const results = await redis.multi().incrby(key, amount).expire(key, TWO_DAYS).exec();
    const total = results?.[0]?.[1];
    if(typeof total !== 'number') throw new Error('Could not count a request');
    if(total <= limit) return true;
    await redis.decrby(key, amount);
    return false;
}

/** What one model may still do today, for all users together. If Redis is gone, it may do nothing. */
export class Budget {
    constructor(private readonly name: string, readonly limit: number, private readonly zone: Zone) {}

    #key = (day: string) => `ai:used:${this.name}:${day}`;
    #spentKey = (day: string) => `ai:spent:${this.name}:${day}`;

    /** Returns a function that corrects the amount later, or null if there isn't enough left. */
    async reserve(amount: number) {
        const day = dayIn(this.zone); // the answer can arrive on the next one
        if(await redis.exists(this.#spentKey(day))) return null;
        if(!await take(this.#key(day), amount, this.limit)) return null;
        return async (actual: number) => void await redis.incrby(this.#key(day), Math.round(actual) - amount);
    }

    /** The provider says that today's limit is used up, whatever we have counted. */
    async markSpent() {
        await redis.set(this.#spentKey(dayIn(this.zone)), '1', 'EX', TWO_DAYS);
    }

    /** The provider has too much to do right now, so others are asked first for a while. */
    async rest() {
        await redis.set(`ai:resting:${this.name}`, '1', 'EX', REST_SECONDS);
    }

    async isResting() {
        return await redis.exists(`ai:resting:${this.name}`) === 1;
    }

    async read() {
        const day = dayIn(this.zone);
        const [used, spent] = await redis.mget(this.#key(day), this.#spentKey(day));
        return { used: Number(used ?? 0), isSpent: spent !== null || Number(used ?? 0) >= this.limit };
    }
}

const userKey = (userId: string, day: string) => `ai:user:${userId}:${day}`;

/** Returns the day it counts for, or null if the user has none left today. */
export async function takeFromUser(userId: string) {
    const day = dayIn(TIME_ZONE);
    return await take(userKey(userId, day), 1, env.AI_USER_DAILY_LIMIT) ? day : null;
}

/** When there was no answer. */
export const giveBack = (userId: string, day: string) => redis.decr(userKey(userId, day));

export async function leftForUser(userId: string) {
    const used = Number(await redis.get(userKey(userId, dayIn(TIME_ZONE))) ?? 0);
    return Math.max(env.AI_USER_DAILY_LIMIT - used, 0);
}
