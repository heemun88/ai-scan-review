export type Environment = Readonly<Record<string, string | undefined>>;

export const maxTimerMs = 2_147_483_647;

export function settings(env: Environment) {
  function integer(key: string, fallback: number, max = Number.MAX_SAFE_INTEGER, min = 1) {
    const raw = env[key] ?? String(fallback);
    const value = Number(raw);
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < min || value > max)
      throw new Error(`Invalid ${key}: expected integer from ${min} to ${max}`);
    return value;
  }
  function choice<const T extends readonly string[]>(
    key: string,
    fallback: T[number],
    allowed: T,
  ): T[number] {
    const value = env[key] ?? fallback;
    if (!allowed.includes(value)) throw new Error(`Invalid ${key}`);
    return value;
  }
  return { integer, choice };
}

export function redisUrl(raw = "redis://redis:6379") {
  const url = URL.parse(raw);
  if (
    !url ||
    !["redis:", "rediss:"].includes(url.protocol) ||
    !url.hostname ||
    url.port === "0" ||
    /\s/.test(raw) ||
    !/^\/?\d*$/.test(url.pathname) ||
    url.search ||
    url.hash
  )
    throw new Error("Invalid REDIS_URL");
  return raw;
}
