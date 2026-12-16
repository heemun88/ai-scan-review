import { setTimeout as delay } from "node:timers/promises";
import { UnrecoverableError, Worker } from "bullmq";
import { expect, it } from "vitest";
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
