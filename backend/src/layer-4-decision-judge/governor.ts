
export type JudgeTraffic = 'live' | 'background';

export interface ModelQuota {
  requestsPerMinute: number;
  inputTokensPerMinute: number;
  liveConcurrency: number;
  backgroundConcurrency: number;
}

export const defaultModelQuota: ModelQuota = {
  requestsPerMinute: 120, inputTokensPerMinute: 300_000, liveConcurrency: 16, backgroundConcurrency: 2,
};

export function createModelGovernor(quota: ModelQuota, now = () => performance.now()) {
  const windowMs = 60_000;
  const usage: { at: number; tokens: number; background: boolean }[] = [];
  const active = { live: 0, background: 0 };
  const capacity = { live: quota.liveConcurrency, background: quota.backgroundConcurrency };
  let cooldownUntil = 0;
  let tokensInWindow = 0;
  let backgroundRequests = 0;
  let backgroundTokens = 0;

  function acquire(traffic: JudgeTraffic, tokens: number): ((actualTokens?: number) => void) | undefined {
    const time = now();
    if (time < cooldownUntil || active[traffic] >= capacity[traffic]) return undefined;
    while (usage[0] && time - usage[0].at >= windowMs) {
      const expired = usage.shift()!;
      tokensInWindow -= expired.tokens;
      if (expired.background) {
        backgroundRequests--;
        backgroundTokens -= expired.tokens;
      }
    }

    const background = traffic === 'background';
    if (usage.length >= quota.requestsPerMinute || tokensInWindow + tokens > quota.inputTokensPerMinute) return undefined;
    // Reserve at least 80% of the rolling provider budget for live traffic.
    if (background && (backgroundRequests >= Math.floor(quota.requestsPerMinute / 5) ||
      backgroundTokens + tokens > Math.floor(quota.inputTokensPerMinute / 5))) return undefined;

    const reservation = { at: time, tokens, background };
    usage.push(reservation);
    tokensInWindow += tokens;
    active[traffic]++;
    if (background) {
      backgroundRequests++;
      backgroundTokens += tokens;
    }
    return actualTokens => {
      active[traffic]--;
      if (actualTokens === undefined || !Number.isSafeInteger(actualTokens) || actualTokens < 0 ||
        now() - reservation.at >= windowMs) return;
      const delta = actualTokens - reservation.tokens;
      tokensInWindow += delta;
      if (background) backgroundTokens += delta;
      reservation.tokens = actualTokens;
    };
  }

  function throttle(retryAfter: string | null) {
    const numeric = retryAfter === null ? NaN : Number(retryAfter);
    const delay = Number.isFinite(numeric) ? numeric * 1000 : Date.parse(retryAfter ?? '') - Date.now();
    cooldownUntil = Math.max(cooldownUntil, now() + (Number.isFinite(delay) && delay > 0 ? delay : 2_000));
  }
  return { acquire, throttle };
}
