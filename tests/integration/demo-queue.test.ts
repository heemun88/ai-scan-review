import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { buildRedisApp } from "../../src/api.js";
import { buildApp } from "../../src/infrastructure/http/app.js";
import { createJobWorker } from "../../src/infrastructure/queue/worker.js";
import { buildReview } from "../../src/modules/review/index.js";
import type { ScanQueue } from "../../src/modules/scans/index.js";
import { useRedis } from "./redis.js";

const demo = { method: "POST", url: "/api/demos" } as const;

it("allows only named fixtures and never sends them to the download queue", async () => {
  const queue = { submit: vi.fn(), get: vi.fn(), ready: vi.fn() };
  const submit = vi.fn<ScanQueue["submit"]>();
  const app = await buildApp({ queue, demoQueue: { ...queue, submit } });
  try {
    for (const payload of [
      {},
      { fixture: "demo-clean", repositoryUrl: "https://github.com/x/y" },
      { fixture: "../demo-clean" },
      { fixture: ["demo-clean"] },
      { fixture: "https://github.com/x/y" },
    ]) {
      expect((await app.inject({ ...demo, payload })).statusCode).toBe(400);
    }
    expect(submit).not.toHaveBeenCalled();
    for (const fixture of ["demo-clean", "demo-markers"]) {
      const job = { id: randomUUID(), status: "QUEUED", deduplicated: false } as const;
      submit.mockResolvedValueOnce(job);
      const response = await app.inject({ ...demo, payload: { fixture } });
      expect(response.statusCode).toBe(202);
      expect(response.headers.location).toBe(`/api/scans/${job.id}`);
      expect(response.json()).toEqual(job);
      expect(submit).toHaveBeenLastCalledWith(`synthetic:${fixture}`);
    }
    submit.mockRejectedValueOnce(new Error("offline"));
    const failed = await app.inject({ ...demo, payload: { fixture: "demo-clean" } });
    expect(failed.statusCode).toBe(503);
    expect(queue.submit).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
});

describe("Redis demo lifecycle", () => {
  const config = useRedis();
  it("isolates demo jobs, deduplicates them and streams their reviews via the scan URL", async () => {
    const settings = config();
    const app = await buildRedisApp({ ...settings, port: 3000 }, vi.fn());
    const base = await app.listen({ host: "127.0.0.1", port: 0 });
    const download = createJobWorker(settings, "download", async () => ({ archiveBytes: 1 }));
    let worker: ReturnType<typeof createJobWorker> | undefined;
    try {
      await download.waitUntilReady();
      const request = { ...demo, payload: { fixture: "demo-clean" } };
      const { id } = (await app.inject(request)).json();
      const path = `/api/scans/${id}`;
      expect((await app.inject(request)).json()).toEqual({
        id,
        status: "QUEUED",
        deduplicated: true,
      });
      expect((await app.inject(path)).json()).toMatchObject({
        repository: "synthetic:demo-clean",
        status: "QUEUED",
      });
      const events = await fetch(`${base}${path}/events`, { signal: AbortSignal.timeout(4000) });
      const now = new Date().toISOString();
      worker = createJobWorker(settings, "demo", async ({ repository }) => ({
        ...buildReview([]),
        metadata: {
          versions: { semgrep: "1", trivy: "2" },
          timestamps: { semgrep: now, trivy: now },
          origin: repository,
          reviewedAt: now,
        },
        analysis: { mode: "DETERMINISTIC", reason: "disabled" },
      }));
      expect(download.name).toBe("scans");
      expect(worker.name).toBe("demos");
      const frames = await events.text();
      expect(frames).toContain('"status":"QUEUED"');
      expect(frames).toContain('"status":"COMPLETED"');
      expect((await app.inject(path)).json()).toMatchObject({
        status: "COMPLETED",
        result: { metadata: { origin: "synthetic:demo-clean" } },
      });
    } finally {
      await Promise.all([worker?.close(), download.close(), app.close()]);
    }
  }, 10000);
});
