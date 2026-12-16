import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../../src/infrastructure/http/app.js";
import { RedisScanEvents } from "../../src/infrastructure/queue/events.js";
import { RedisScanQueue } from "../../src/infrastructure/queue/queue.js";
import {
  failureMessages,
  type ScanQueue,
  type ScanSnapshot,
} from "../../src/modules/scans/index.js";
import { useRedis } from "./redis.js";

const id = randomUUID();
const createdAt = new Date().toISOString();
const queued = {
  id,
  createdAt,
  repository: "owner/name",
  stage: "Preparing",
  sources: { semgrep: "PENDING", trivy: "PENDING" },
  attempt: 0,
  maxAttempts: 3,
  completedStages: 0,
  status: "QUEUED",
} as const;
const running = { ...queued, status: "RUNNING", attempt: 1 } as const;
const failed = {
  ...running,
  status: "FAILED",
  finishedAt: createdAt,
  error: { code: "SCAN_FAILED", message: failureMessages.SCAN_FAILED },
} as const;
const listeners = new Map<string, () => void>();
const subscribe = vi.fn((key: string, refresh: () => void) => {
  listeners.set(key, refresh);
  return () => {
    listeners.delete(key);
  };
});
const get = vi.fn<ScanQueue["get"]>();
let app: Awaited<ReturnType<typeof buildApp>> | undefined;
async function start(reconcileMs = 30000) {
  app = await buildApp({
    queue: { get, submit: vi.fn(), ready: vi.fn() },
    events: { subscribe },
    reconcileMs,
    heartbeatMs: 25,
  });
  const base = await app.listen({ host: "127.0.0.1", port: 0 });
  return () => fetch(`${base}/api/scans/${id}/events`, { signal: AbortSignal.timeout(3000) });
}
afterEach(async () => {
  await app?.close();
  vi.useRealTimers();
  app = undefined;
  expect(listeners.size).toBe(0);
  vi.resetAllMocks();
});

function read(response: Response) {
  const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader();
  if (!reader) throw new Error("Missing body");
  let buffer = "";
  return {
    async frame() {
      while (!buffer.includes("\n\n")) {
        const chunk = await reader.read();
        if (chunk.done) return;
        buffer += chunk.value;
      }
      const split = buffer.indexOf("\n\n");
      const frame = buffer.slice(0, split);
      buffer = buffer.slice(split + 2);
      return frame;
    },
    async snapshot(): Promise<ScanSnapshot | undefined> {
      for (let frame = await this.frame(); frame; frame = await this.frame()) {
        if (frame.startsWith("data:")) return JSON.parse(frame.slice(5));
      }
    },
    cancel: () => reader.cancel(),
  };
}

it("subscribes before reading and coalesces signals while a snapshot is pending", async () => {
  const connect = await start();
  const first = Promise.withResolvers<ScanSnapshot>();
  get.mockReturnValueOnce(first.promise).mockResolvedValue(failed);
  const response = connect();
  await vi.waitUntil(() => get.mock.calls.length > 0);
  const refresh = listeners.get(id);
  expect(refresh).toBeDefined();
  refresh?.();
  refresh?.();
  refresh?.();
  expect(get).toHaveBeenCalledTimes(1);
  first.resolve({ ...queued, ...{ stack: "secret" } });
  const stream = await response;
  expect(stream.headers.get("content-type")).toContain("text/event-stream");
  const client = read(stream);
  expect(await client.snapshot()).toEqual(queued);
  expect(await client.snapshot()).toEqual(failed);
  expect(await client.frame()).toBeUndefined();
  expect(get).toHaveBeenCalledTimes(2);
});

it("reconciles dropped events, ends after the terminal snapshot and reads anew on reconnect", async () => {
  const connect = await start(80);
  get.mockResolvedValueOnce(running).mockResolvedValue(failed);
  const client = read(await connect());
  expect(await client.snapshot()).toEqual(running);
  expect(await client.snapshot()).toEqual(failed);
  expect(await client.frame()).toBeUndefined();
  const next = read(await connect());
  expect(await next.snapshot()).toEqual(failed);
  expect(await next.frame()).toBeUndefined();
});

it("shares an ID subscription, heartbeats and clears idle work on client close", async () => {
  // Slow HTTP handshakes must not let reconciliation race the first heartbeat.
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const connect = await start(300);
  get.mockResolvedValue(running);
  const one = read(await connect());
  const two = read(await connect());
  expect(await one.snapshot()).toEqual(running);
  expect(await two.snapshot()).toEqual(running);
  expect(subscribe).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(25);
  expect(await two.frame()).toMatch(/^:/);
  expect(get).toHaveBeenCalledTimes(2);
  await one.cancel();
  await two.cancel();
  await vi.waitUntil(() => listeners.size === 0);
  const reads = get.mock.calls.length;
  await vi.advanceTimersByTimeAsync(350);
  expect(get).toHaveBeenCalledTimes(reads);
});

it("returns problems before opening the stream and closes active clients on shutdown", async () => {
  const connect = await start();
  get
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error("secret"))
    .mockResolvedValue(running);
  const missing = await connect();
  expect(missing.status).toBe(404);
  expect(missing.headers.get("content-type")).toContain("application/problem+json");
  const unavailable = await connect();
  expect(unavailable.status).toBe(503);
  expect(await unavailable.text()).not.toContain("secret");
  const client = read(await connect());
  expect(await client.snapshot()).toEqual(running);
  await app?.close();
  expect(await client.snapshot()).toBeUndefined();
});

describe("Redis event routing", () => {
  const config = useRedis();
  it("signals only subscribers of the changed job and honors unsubscribe", async () => {
    const settings = config();
    const queue = new RedisScanQueue(settings);
    const events = new RedisScanEvents(settings.redisUrl);
    try {
      const first = await queue.submit("test/first");
      const second = await queue.submit("test/second");
      const firstJob = await queue.queue.getJob(first.id);
      const secondJob = await queue.queue.getJob(second.id);
      if (!firstJob || !secondJob) throw new Error("Missing test jobs");
      const refresh = vi.fn();
      const stop = events.subscribe(first.id, refresh);
      // QueueEvents starts at the current stream head, so signal until connected.
      await vi.waitUntil(
        async () => {
          await firstJob.updateProgress(1);
          return refresh.mock.calls.length > 0;
        },
        { timeout: 3000 },
      );
      stop();
      const other = vi.fn();
      events.subscribe(second.id, other);
      const unrelated = vi.fn();
      events.subscribe(randomUUID(), unrelated);
      const calls = refresh.mock.calls.length;
      await firstJob.updateProgress(2);
      await secondJob.updateProgress(2);
      await vi.waitUntil(() => other.mock.calls.length > 0);
      expect(refresh).toHaveBeenCalledTimes(calls);
      expect(unrelated).not.toHaveBeenCalled();
    } finally {
      await events.close();
      await queue.close();
    }
  });
});
