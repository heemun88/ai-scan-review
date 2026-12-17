import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { expect, it, vi } from "vitest";
import { buildApp } from "../../src/infrastructure/http/app.js";
import { RedisScanEvents } from "../../src/infrastructure/queue/events.js";
import { RedisScanQueue } from "../../src/infrastructure/queue/queue.js";
import { startWorker } from "../../src/worker.js";
import { useRedis, waitForStatus } from "./redis.js";

const config = useRedis();
const sha = "a".repeat(40);
const archive = gzipSync(Buffer.alloc(1024));
const target = `https://codeload.github.com/test/project/legacy.tar.gz/${sha}`;
const tarball = `https://api.github.com/repos/test/project/tarball/${sha}`;
const redirect = () => new Response(null, { status: 302, headers: { location: target } });
const endpoint = "https://api.github.com/repos/test/project/commits?per_page=1";

it("honors GitHub retry hints and publishes a mock review over HTTP and SSE after downloading the pinned archive", async () => {
  const directory = await mkdtemp(join(tmpdir(), "worker-test-"));
  const settings = config({ LOG_LEVEL: "silent" });
  const queue = new RedisScanQueue(settings);
  const events = new RedisScanEvents(settings.redisUrl);
  const app = await buildApp({ queue, events, reconcileMs: 100 });
  let worker: ReturnType<typeof startWorker> | undefined;
  let limitedAt = 0;
  const request = vi
    .fn<typeof fetch>()
    .mockImplementationOnce(async () => {
      await worker?.pause(true);
      limitedAt = Date.now();
      return new Response(null, { status: 403, headers: { "retry-after": "1" } });
    })
    .mockResolvedValueOnce(Response.json([{ sha }]))
    .mockResolvedValueOnce(redirect())
    .mockResolvedValueOnce(new Response(archive));
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/scans",
      payload: { repositoryUrl: "https://github.com/Test/Project.git" },
    });
    expect(response.statusCode).toBe(202);
    const { id } = response.json();
    const path = `/api/scans/${id}`;
    expect(response.headers.location).toBe(path);
    expect((await app.inject(path)).json()).toMatchObject({ status: "QUEUED" });
    expect((await queue.queue.getJob(id))?.name).toBe("review");
    worker = startWorker(settings, { request, directory });
    const retry = await waitForStatus(queue, id, "RETRYING");
    expect(Date.parse(retry.nextRetryAt) - limitedAt).toBeGreaterThanOrEqual(1000);
    await worker.resume();
    await vi.waitFor(
      async () => {
        expect((await queue.get(id))?.stage).toBe("Scanning");
        const [folder] = await readdir(directory);
        expect(await readFile(join(directory, folder ?? "", "source.tar.gz"))).toEqual(archive);
      },
      { timeout: 3000, interval: 20 },
    );
    const snapshot = await waitForStatus(queue, id, "COMPLETED");
    expect(snapshot).toMatchObject({
      repository: "test/project",
      commitSha: sha,
      completedStages: 4,
      attempt: 2,
      sources: { semgrep: "COMPLETED", trivy: "COMPLETED" },
      result: {
        highestSeverity: "Critical",
        analysis: { mode: "DETERMINISTIC", reason: "disabled" },
        metadata: { origin: expect.stringMatching(/^Mock scan/) },
      },
    });
    expect(snapshot.result.findings).toHaveLength(6);
    expect(snapshot.result.actions).toHaveLength(5);
    expect((await app.inject(path)).json()).toEqual(snapshot);
    expect(JSON.parse((await app.inject(`${path}/events`)).body.slice(5))).toEqual(snapshot);
    expect(request.mock.calls.map(([url]) => url)).toEqual([endpoint, endpoint, tarball, target]);
    expect(await readdir(directory)).toEqual([]);
    const job = await queue.queue.getJob(id);
    expect(job?.stacktrace).toEqual([]);
    expect(job?.returnvalue).toEqual(snapshot.result);
    expect(job?.data).toEqual({ repository: "test/project", commitSha: sha });
  } finally {
    await worker?.close();
    await rm(directory, { recursive: true, force: true });
    await app.close();
    await Promise.all([events.close(), queue.close()]);
  }
}, 15000);

it("does not retry inaccessible repositories or disclose upstream messages", async () => {
  const settings = config({ LOG_LEVEL: "silent" });
  const queue = new RedisScanQueue(settings);
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response("secret", { status: 404 }));
  const worker = startWorker(settings, { request });
  try {
    const { id } = await queue.submit("owner/private");
    const snapshot = await waitForStatus(queue, id, "FAILED");
    expect(snapshot.error.code).toBe("REPOSITORY_INACCESSIBLE");
    expect(request).toHaveBeenCalledOnce();
    expect(JSON.stringify(snapshot)).not.toContain("secret");
  } finally {
    await worker.close();
    await queue.close();
  }
}, 15000);

it("cancels a stalled metadata response on shutdown as a transient failure", async () => {
  const settings = config({ LOG_LEVEL: "silent", SCAN_MAX_RETRIES: "0" });
  const queue = new RedisScanQueue(settings);
  const controller = new AbortController();
  const reading = Promise.withResolvers<void>();
  const cancel = vi.fn();
  const worker = startWorker(settings, {
    signal: controller.signal,
    async request() {
      return new Response(
        new ReadableStream(
          {
            pull() {
              reading.resolve();
            },
            cancel,
          },
          { highWaterMark: 0 },
        ),
      );
    },
  });
  try {
    const { id } = await queue.submit("owner/stalled");
    await reading.promise;
    controller.abort();
    const snapshot = await waitForStatus(queue, id, "FAILED");
    expect(snapshot.error.code).toBe("RETRIES_EXHAUSTED");
    expect(cancel).toHaveBeenCalledOnce();
  } finally {
    controller.abort();
    await worker.close();
    await queue.close();
  }
}, 15000);

it.each([
  [429, "GITHUB_RATE_LIMITED"],
  [503, "GITHUB_UNAVAILABLE"],
] as const)(
  "retains the GitHub failure after HTTP %i retries",
  async (status, code) => {
    const settings = config({ LOG_LEVEL: "silent", SCAN_MAX_RETRIES: "1" });
    const queue = new RedisScanQueue(settings);
    const request = vi.fn(async () => new Response("secret", { status }));
    const worker = startWorker(settings, { request });
    try {
      const { id } = await queue.submit("owner/retrying");
      const snapshot = await waitForStatus(queue, id, "FAILED");
      expect(snapshot.error.code).toBe(code);
      expect(request).toHaveBeenCalledTimes(2);
      expect(JSON.stringify(snapshot)).not.toContain("secret");
    } finally {
      await worker.close();
      await queue.close();
    }
  },
  15000,
);

it("preserves the GitHub timeout after retrying a stalled request", async () => {
  const settings = config({
    LOG_LEVEL: "silent",
    SCAN_MAX_RETRIES: "1",
    SCAN_TIMEOUT_SECONDS: "1",
  });
  const queue = new RedisScanQueue(settings);
  const request = vi.fn<typeof fetch>(
    async (_, init) =>
      new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      }),
  );
  const worker = startWorker(settings, { request });
  try {
    const { id } = await queue.submit("owner/timeout");
    expect(await waitForStatus(queue, id, "FAILED")).toMatchObject({
      attempt: 2,
      error: { code: "GITHUB_TIMEOUT" },
    });
    expect(request).toHaveBeenCalledTimes(2);
  } finally {
    await worker.close();
    await queue.close();
  }
}, 15000);

it("retries the pinned archive and cleans both failed downloads before publishing failure", async () => {
  const directory = await mkdtemp(join(tmpdir(), "worker-test-"));
  const settings = config({
    LOG_LEVEL: "silent",
    SCAN_MAX_RETRIES: "1",
    MAX_REPOSITORY_SIZE_MB: "1",
  });
  const queue = new RedisScanQueue(settings);
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json([{ sha }]))
    .mockResolvedValueOnce(redirect())
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(redirect())
    .mockResolvedValueOnce(new Response(gzipSync(Buffer.alloc(1048577))));
  const worker = startWorker(settings, { request, directory });
  try {
    const { id } = await queue.submit("test/project");
    expect(await waitForStatus(queue, id, "FAILED")).toMatchObject({
      commitSha: sha,
      attempt: 2,
      stage: "Preparing",
      error: { code: "SIZE_LIMIT" },
    });
    expect(request.mock.calls.map(([url]) => url)).toEqual([
      endpoint,
      tarball,
      target,
      tarball,
      target,
    ]);
    expect(await readdir(directory)).toEqual([]);
  } finally {
    await worker.close();
    await queue.close();
    await rm(directory, { recursive: true, force: true });
  }
}, 15000);

it("removes the verified archive when shutdown interrupts simulation", async () => {
  const directory = await mkdtemp(join(tmpdir(), "worker-test-"));
  const settings = config({ LOG_LEVEL: "silent", SCAN_MAX_RETRIES: "0" });
  const queue = new RedisScanQueue(settings);
  const controller = new AbortController();
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json([{ sha }]))
    .mockResolvedValueOnce(redirect())
    .mockResolvedValueOnce(new Response(archive));
  const worker = startWorker(settings, { request, directory, signal: controller.signal });
  try {
    const { id } = await queue.submit("test/project");
    await vi.waitUntil(async () => (await queue.get(id))?.stage === "Scanning", {
      interval: 10,
      timeout: 3000,
    });
    expect(await readdir(directory)).toHaveLength(1);
    controller.abort();
    expect((await waitForStatus(queue, id, "FAILED")).error.code).toBe("RETRIES_EXHAUSTED");
    expect(await readdir(directory)).toEqual([]);
  } finally {
    controller.abort();
    await worker.close();
    await queue.close();
    await rm(directory, { recursive: true, force: true });
  }
}, 15000);
