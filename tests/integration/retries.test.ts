import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, expect, it, vi } from "vitest";
import { RedisScanQueue } from "../../src/infrastructure/queue/queue.js";
import { createScanWorker } from "../../src/infrastructure/queue/worker.js";
import { ScanFailure, type ScanInput, TransientFailure } from "../../src/modules/scans/index.js";
import { pair, sha } from "../fixtures/input.js";
import { useRedis, waitForStatus } from "./redis.js";

const config = useRedis();
let queue: RedisScanQueue;
let worker: ReturnType<typeof createScanWorker>;
afterEach(async () => {
  await worker?.close();
  try {
    await queue?.queue.drain(true);
  } finally {
    await queue?.close();
  }
});
async function start(reports: ScanInput["reports"], env: Record<string, string> = {}) {
  const settings = config({ AI_ENABLED: "true", ...env });
  queue = new RedisScanQueue(settings);
  const resolve = vi.fn().mockResolvedValueOnce(sha).mockResolvedValue("b".repeat(40));
  const generate = vi.fn().mockRejectedValue(new Error("provider unavailable"));
  worker = createScanWorker(settings, { resolve, reports }, { generate });
  const { id } = await queue.submit(`test/${randomUUID()}`);
  return { id, resolve, generate };
}
it("retries twice, honors retry hints, pins the first SHA and publishes one review", async () => {
  const revisions: string[] = [];
  const retryAfterMs = 400;
  let firstFailureAt = Number.NaN;
  const { id, resolve, generate } = await start(
    async (context) => {
      revisions.push(context.commitSha);
      if (context.attempt === 1) {
        // Keep the delayed job observable even if the test resumes after the retry is due.
        await worker.pause(true);
        firstFailureAt = Date.now();
      }
      if (context.attempt < 3) throw new TransientFailure(retryAfterMs);
      return pair(context);
    },
    { WORKER_CONCURRENCY: "1" },
  );
  const retry = await waitForStatus(queue, id, "RETRYING");
  expect(retry.sources).toEqual({ semgrep: "PENDING", trivy: "PENDING" });
  expect(Date.parse(retry.nextRetryAt) - firstFailureAt).toBeGreaterThanOrEqual(retryAfterMs);
  await worker.resume();
  const result = await waitForStatus(queue, id, "COMPLETED");
  expect(resolve).toHaveBeenCalledTimes(1);
  expect(revisions).toEqual([sha, sha, sha]);
  expect(generate).toHaveBeenCalledTimes(1);
  expect(result).toMatchObject({
    attempt: 3,
    maxAttempts: 3,
    commitSha: sha,
    completedStages: 4,
    result: {
      analysis: { mode: "DETERMINISTIC", reason: "provider-error" },
      metadata: { origin: "synthetic", versions: { semgrep: "1", trivy: "2" } },
    },
  });
  expect(result.result.findings).toHaveLength(2);
  expect(JSON.stringify(result)).not.toContain("PRIVATE");
});
it.each([0, 2])("exhausts exactly %s retries", async (retries) => {
  const { id } = await start(
    async () => {
      throw new TransientFailure();
    },
    { SCAN_MAX_RETRIES: String(retries) },
  );
  expect(await waitForStatus(queue, id, "FAILED")).toMatchObject({
    attempt: retries + 1,
    sources: { semgrep: "FAILED", trivy: "FAILED" },
    error: { code: "RETRIES_EXHAUSTED" },
  });
});
it.each(["REPOSITORY_INACCESSIBLE", "INVALID_REPORT", "EVIDENCE_MISMATCH", "SIZE_LIMIT"] as const)(
  "fails permanently on %s without provider work",
  async (code) => {
    const { id, generate } = await start(
      async (context) => {
        if (code === "REPOSITORY_INACCESSIBLE") throw new ScanFailure(code);
        const data = pair(context);
        if (code === "INVALID_REPORT") data.reports.pop();
        if (code === "EVIDENCE_MISMATCH" && data.reports[0]) data.reports[0].attempt = 0;
        return data;
      },
      code === "SIZE_LIMIT" ? { MAX_REPORT_BYTES: "600" } : {},
    );
    const failure = await waitForStatus(queue, id, "FAILED");
    expect(failure).toMatchObject({ attempt: 1, error: { code } });
    expect(failure).not.toHaveProperty("result");
    if (code === "INVALID_REPORT") expect(failure.sources.trivy).toBe("FAILED");
    expect(generate).not.toHaveBeenCalled();
  },
);
it("waits for timed-out work to terminate and discards late results", async () => {
  const release = Promise.withResolvers<void>();
  const cancelled = vi.fn();
  const attempts: number[] = [];
  try {
    const { id } = await start(
      async (context, signal) => {
        attempts.push(context.attempt);
        if (context.attempt === 1) {
          signal.addEventListener("abort", () => cancelled(), { once: true });
          await release.promise;
        }
        return pair(context);
      },
      { SCAN_TIMEOUT_SECONDS: "1" },
    );
    await vi.waitFor(() => expect(cancelled).toHaveBeenCalledOnce(), { timeout: 4000 });
    await delay(200);
    expect(attempts).toEqual([1]);
    expect((await queue.get(id))?.status).toBe("RUNNING");
    release.resolve();
    expect((await waitForStatus(queue, id, "COMPLETED")).attempt).toBe(2);
  } finally {
    release.resolve();
  }
}, 10000);

it("drains an active review on shutdown even when a concurrent review fails", async () => {
  const release = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  try {
    const { id } = await start(
      async (context) => {
        if (context.repository === "test/fail") throw new ScanFailure("INVALID_REPORT");
        started.resolve();
        await release.promise;
        return pair(context);
      },
      { WORKER_CONCURRENCY: "2" },
    );
    await started.promise;
    const failed = await queue.submit("test/fail");
    await waitForStatus(queue, failed.id, "FAILED");
    const closing = worker.close();
    expect((await queue.get(id))?.status).toBe("RUNNING");
    release.resolve();
    await closing;
    expect(await queue.get(id)).toMatchObject({
      status: "COMPLETED",
      result: { metadata: { origin: "synthetic" } },
    });
  } finally {
    release.resolve();
  }
}, 15000);
