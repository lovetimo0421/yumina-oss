import type { Redis } from "ioredis";
import type { LaterStore } from "./edge-purge.js";

const KEY = "edge-purge:later";
// Take and remove in one step, so two replicas never purge the same address twice.
const TAKE = `
local due = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', ARGV[1], 'LIMIT', 0, ARGV[2])
if #due > 0 then redis.call('ZREM', KEYS[1], unpack(due)) end
return due`;

/** Source addresses waiting for their second purge, kept in Redis so a deploy
 *  between the delete and the second round does not lose them. An address
 *  booked twice keeps the later time. */
export function redisLaterStore(redis: Redis): LaterStore {
  return {
    add: async (urls, dueAt) => {
      if (urls.length) await redis.zadd(KEY, ...urls.flatMap(url => [dueAt, url]));
    },
    takeDue: async (now, limit) => (await redis.eval(TAKE, 1, KEY, now, limit)) as string[],
  };
}
