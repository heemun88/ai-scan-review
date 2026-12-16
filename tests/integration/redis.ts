import { GenericContainer } from "testcontainers";
import { afterAll, beforeAll, vi } from "vitest";
import { parseConfig } from "../../src/config/config.js";
import type { ScanQueue, ScanSnapshot } from "../../src/modules/scans/index.js";

export function useRedis() {
  let container: Awaited<ReturnType<GenericContainer["start"]>>;
  let redisUrl: string;
  beforeAll(async () => {
    container = await new GenericContainer("redis:7-alpine").withExposedPorts(6379).start();
    redisUrl = `redis://${container.getHost()}:${container.getMappedPort(6379)}`;
  }, 60000);
  afterAll(async () => {
    await container?.stop();
  }, 30000);
  return (env: Record<string, string> = {}) =>
    parseConfig(
      { REDIS_URL: redisUrl, AI_ENABLED: "false", SCAN_BACKOFF_DELAY_MS: "50", ...env },
      "worker",
    );
}

export function waitForStatus<S extends ScanSnapshot["status"]>(
  queue: ScanQueue,
  id: string,
  status: S,
) {
  return vi.waitUntil(
    async () => {
      const snapshot = await queue.get(id);
      return snapshot?.status === status
        ? (snapshot as Extract<ScanSnapshot, { status: S }>)
        : undefined;
    },
    { timeout: 10000, interval: 20 },
  );
}
