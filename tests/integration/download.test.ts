import { mkdtemp, readdir, rm } from "node:fs/promises";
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
const target = `https://codeload.github.com/test/project/legacy.tar.gz/${sha}`;

it("queues a public archive, retries the pinned SHA and ends SSE after cleanup", async () => {
  const directory = await mkdtemp(join(tmpdir(), "worker-test-"));
  const settings = config({ LOG_LEVEL: "silent" });
  const queue = new RedisScanQueue(settings, "download");
  const events = new RedisScanEvents(settings.redisUrl);
  const app = await buildApp({ queue, events, reconcileMs: 100 });
  const archive = gzipSync("private-marker");
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json([{ sha }]))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.redirect(target))
    .mockResolvedValueOnce(new Response(archive));
  let worker: ReturnType<typeof startWorker> | undefined;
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
    expect((await app.inject(path)).json()).toMatchObject({ mode: "download", status: "QUEUED" });
    expect((await queue.queue.getJob(id))?.name).toBe("download");
    worker = startWorker(settings, { request, directory });
    const snapshot = await waitForStatus(queue, id, "DOWNLOADED");
    expect(snapshot).toMatchObject({
      status: "DOWNLOADED",
      mode: "download",
      repository: "test/project",
      commitSha: sha,
      archiveBytes: archive.length,
      completedStages: 1,
      attempt: 2,
      sources: { semgrep: "PENDING", trivy: "PENDING" },
    });
    expect(snapshot).not.toHaveProperty("result");
    expect((await app.inject(path)).json()).toEqual(snapshot);
    expect(JSON.parse((await app.inject(`${path}/events`)).body.slice(5))).toEqual(snapshot);
    expect(request.mock.calls.map(([url]) => url)).toEqual([
      "https://api.github.com/repos/test/project/commits?per_page=1",
      `https://api.github.com/repos/test/project/tarball/${sha}`,
      `https://api.github.com/repos/test/project/tarball/${sha}`,
      target,
    ]);
    const job = await queue.queue.getJob(id);
    expect(job?.stacktrace).toEqual([]);
    expect(job?.returnvalue).toEqual({ archiveBytes: archive.length });
    expect(job?.data).toEqual({ repository: "test/project", commitSha: sha });
    expect(await readdir(directory)).toEqual([]);
  } finally {
    await worker?.close();
    await app.close();
    await Promise.all([
      events.close(),
      queue.close(),
      rm(directory, { recursive: true, force: true }),
    ]);
  }
}, 15000);

it("does not retry inaccessible repositories or disclose upstream messages", async () => {
  const settings = config({ LOG_LEVEL: "silent" });
  const queue = new RedisScanQueue(settings, "download");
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
