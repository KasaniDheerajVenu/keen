import { Redis } from 'ioredis';
import type { ContextCache, ContextLimits } from './context.js';

const replaceIfCurrent = `
  local current = redis.call('GET', KEYS[1])
  if current then
    local old = cjson.decode(current)
    local version = tonumber(ARGV[1])
    if old.version > version or (old.version == version and old.before > tonumber(ARGV[2])) then
      return 0
    end
  end
  return redis.call('SET', KEYS[1], ARGV[3], 'EX', ARGV[4])
`;

export function openContextCache(url: string, limits: ContextLimits, timeoutMs: number): ContextCache & { close(): void } {
  const client = new Redis(url, {
    connectTimeout: 500, commandTimeout: timeoutMs, enableOfflineQueue: false,
    maxRetriesPerRequest: 0, retryStrategy: attempt => Math.min(5000, attempt * 200),
  });
  // Node-Redis clients can emit connection errors asynchronously. Request-level status is reported in context telemetry.
  client.on('error', () => {});
  return {
    limits,
    get: async key => {
      if (client.status !== 'ready') throw new Error('Conversation cache unavailable');
      return client.get(key);
    },
    put: async (key, snapshot) => {
      if (client.status !== 'ready') return;
      const value = JSON.stringify(snapshot);
      if (Buffer.byteLength(value) <= limits.bytes) {
        await client.eval(replaceIfCurrent, 1, key, snapshot.version, snapshot.before, value, limits.ttlSeconds);
      }
    },
    close: () => client.disconnect(),
  };
}
