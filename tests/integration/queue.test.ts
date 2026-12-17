import { once } from "node:events";
import { createConnection, createServer, type Socket } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { UnrecoverableError, Worker } from "bullmq";
import { expect, it, vi } from "vitest";
import { RedisScanQueue } from "../../src/infrastructure/queue/queue.js";
import { canonicalRepository, isScanId } from "../../src/modules/scans/index.js";
import { useRedis, waitForStatus } from "./redis.js";

const config = useRedis();

it("elects a single winner, including active and delayed work, and releases terminal keys", async () => {
  const settings = config({ SCAN_BACKOFF_DELAY_MS: "1000" });
  const queue = new RedisScanQueue(settings);
  const gate = Promise.withResolvers<void>();
  const worker = new Worker(
    queue.queue.name,
    async (job) => {
      await gate.promise;
      if (job.data.repository === "foo/fail") throw new UnrecoverableError("sensitive info");
      if (job.attemptsMade === 0) throw new Error("sensitive info");
      return { summary: "success" };
    },
    { connection: { url: settings.redisUrl } },
  );
  try {
    expect(await queue.ready()).toBe(true);
    const submissions = await Promise.all(
      Array.from({ length: 10 }, (_, i) => {
        const url = i % 2 ? "https://github.com/Foo/Bar.GIT/" : "https://github.com/foo/bar";
        return queue.submit(canonicalRepository(url) ?? "");
      }),
    );
    const id = submissions[0]?.id ?? "";
    expect(isScanId(id)).toBe(true);
    expect(new Set(submissions.map((s) => s.id)).size).toBe(1);
    expect(submissions.filter((s) => s.deduplicated)).toHaveLength(9);
    await waitForStatus(queue, id, "RUNNING");
    expect(await queue.submit("foo/bar")).toEqual({ id, status: "RUNNING", deduplicated: true });
    gate.resolve();
    const retry = await waitForStatus(queue, id, "RETRYING");
    expect(Date.parse(retry.nextRetryAt)).toBeGreaterThan(Date.now());
    expect(JSON.stringify(retry)).not.toContain("sensitive");
    expect(await queue.submit("foo/bar")).toEqual({ id, status: "RETRYING", deduplicated: true });
    expect((await waitForStatus(queue, id, "COMPLETED")).result.summary).toBe("success");
    expect((await queue.submit("foo/bar")).id).not.toBe(id);
    expect(await queue.get(id)).toMatchObject({ status: "COMPLETED" });
    const failed = await queue.submit("foo/fail");
    const snapshot = await waitForStatus(queue, failed.id, "FAILED");
    expect(snapshot.error.code).toBe("SCAN_FAILED");
    expect(snapshot).not.toHaveProperty("result");
    expect(JSON.stringify(snapshot)).not.toContain("sensitive");
    expect((await queue.submit("foo/fail")).id).not.toBe(failed.id);
  } finally {
    gate.resolve();
    await worker.close();
    await queue.close();
  }
}, 15000);

it("enforces separate count caps and lazy age cleanup", async () => {
  const settings = config({
    SCAN_RETENTION_SECONDS: "2",
    SCAN_MAX_COMPLETED_JOBS: "1",
    SCAN_MAX_FAILED_JOBS: "2",
    REDIS_URL: `${config().redisUrl}/1`,
  });
  const queue = new RedisScanQueue(settings);
  const worker = new Worker(
    queue.queue.name,
    async (job) => {
      if (job.data.repository === "test/failure") throw new UnrecoverableError("hidden");
      return { summary: "ok" };
    },
    { connection: { url: settings.redisUrl } },
  );
  async function finish(fail = false) {
    const { id } = await queue.submit(fail ? "test/failure" : "test/success");
    await waitForStatus(queue, id, fail ? "FAILED" : "COMPLETED");
    return id;
  }
  try {
    const first = await finish();
    const second = await finish();
    expect(await queue.get(first)).toBeUndefined();
    const failure = await finish(true);
    const retained = await finish(true);
    expect(await queue.get(failure)).toBeDefined();
    const newest = await finish(true);
    expect(await queue.get(failure)).toBeUndefined();
    await delay(2100);
    await finish();
    await finish(true);
    expect(await queue.get(second)).toBeUndefined();
    expect(await queue.get(retained)).toBeUndefined();
    expect(await queue.get(newest)).toBeUndefined();
  } finally {
    await worker.close();
    await queue.close();
  }
}, 15000);

it("bounds cold requests and never dispatches rejected submissions after Redis recovers", async () => {
  const target = new URL(config().redisUrl);
  const online = Promise.withResolvers<void>();
  const sockets = new Set<Socket>();
  const proxy = createServer(async (socket) => {
    sockets.add(socket);
    await online.promise;
    if (socket.destroyed) return;
    const remote = createConnection(Number(target.port), target.hostname);
    sockets.add(remote);
    socket.pipe(remote).pipe(socket);
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  const address = proxy.address();
  if (!address || typeof address === "string") throw new Error("Missing test listener");
  const queue = new RedisScanQueue(config({ REDIS_URL: `redis://127.0.0.1:${address.port}/2` }));
  try {
    const calls = Promise.allSettled([
      queue.ready(),
      queue.get("unknown"),
      queue.submit("test/cold"),
    ]);
    const result = await Promise.race([calls, delay(1800, null, { ref: false })]);
    expect(result).toMatchObject([
      { status: "fulfilled", value: false },
      { status: "rejected" },
      { status: "rejected" },
    ]);
    online.resolve();
    await vi.waitUntil(() => queue.ready(), { timeout: 5000 });
    expect(await queue.queue.getWaitingCount()).toBe(0);
    const accepted = await queue.submit("test/cold");
    expect(accepted.deduplicated).toBe(false);
    expect(await queue.get(accepted.id)).toMatchObject({ status: "QUEUED" });
  } finally {
    await queue.close();
    for (const socket of sockets) socket.destroy();
    online.resolve();
    proxy.close();
  }
}, 10000);

it("acknowledges accepted work from one state read even during rapid transitions", async () => {
  const queue = new RedisScanQueue(config({ REDIS_URL: `${config().redisUrl}/3` }));
  try {
    let running = false;
    const state = vi.spyOn(queue.queue, "getJobState").mockImplementation(async () => {
      running = !running;
      return running ? "active" : "waiting";
    });
    const first = await queue.submit("test/race");
    expect(first).toMatchObject({ status: "RUNNING", deduplicated: false });
    expect(state).toHaveBeenCalledExactlyOnceWith(first.id);
    state.mockResolvedValueOnce("completed");
    expect(await queue.submit("test/race")).toEqual({
      id: first.id,
      status: "COMPLETED",
      deduplicated: true,
    });
    state.mockResolvedValueOnce("failed");
    expect((await queue.submit("test/race")).status).toBe("FAILED");
    state.mockResolvedValueOnce("unknown");
    await expect(queue.submit("test/race")).rejects.toThrow("Scan no longer retained");
  } finally {
    await queue.close();
  }
});

it("still reads retained download receipts from earlier versions", async () => {
  const settings = config({ REDIS_URL: `${config().redisUrl}/4` });
  const queue = new RedisScanQueue(settings);
  const worker = new Worker(queue.queue.name, async () => ({ archiveBytes: 123 }), {
    connection: { url: settings.redisUrl },
  });
  try {
    const job = await queue.queue.add("download", {
      repository: "test/download",
      commitSha: "a".repeat(40),
    });
    expect(await waitForStatus(queue, String(job.id), "DOWNLOADED")).toMatchObject({
      mode: "download",
      archiveBytes: 123,
    });
  } finally {
    await worker.close();
    await queue.close();
  }
});
