import { gzipSync } from "node:zlib";
import { expect, it, vi } from "vitest";
import { buildRedisApp } from "../../src/api.js";
import { startWorker } from "../../src/worker.js";
import { useRedis } from "./redis.js";

const config = useRedis();
it("streams a single mock review for a public URL and retains the result for REST", async () => {
  const settings = config();
  const app = await buildRedisApp({ ...settings, port: 3000 }, vi.fn());
  const base = await app.listen({ host: "127.0.0.1", port: 0 });
  const sha = "a".repeat(40);
  const location = `https://codeload.github.com/example/shop/legacy.tar.gz/${sha}`;
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json([{ sha }]))
    .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location } }))
    .mockResolvedValueOnce(new Response(gzipSync(Buffer.alloc(1024))));
  let worker: ReturnType<typeof startWorker> | undefined;
  try {
    const fixture = { fixture: "demo-clean" };
    const post = { method: "POST", url: "/api/scans" } as const;
    expect((await app.inject({ ...post, url: "/api/demos", payload: fixture })).statusCode).toBe(
      404,
    );
    expect((await app.inject({ ...post, payload: fixture })).statusCode).toBe(400);
    const submission = { ...post, payload: { repositoryUrl: "https://github.com/Example/Shop" } };
    const accepted = await app.inject(submission);
    expect(accepted.statusCode).toBe(202);
    const { id } = accepted.json();
    const path = `/api/scans/${id}`;
    expect((await app.inject(submission)).json()).toEqual({
      id,
      status: "QUEUED",
      deduplicated: true,
    });
    const stream = await fetch(`${base}${path}/events`, { signal: AbortSignal.timeout(10000) });
    worker = startWorker(settings, { request });
    const frames = await stream.text();
    expect(frames).toContain('"status":"QUEUED"');
    expect(frames).toContain('"status":"RUNNING"');
    const snapshot = (await app.inject(path)).json();
    expect(snapshot).toMatchObject({
      status: "COMPLETED",
      repository: "example/shop",
      commitSha: sha,
      result: {
        metadata: {
          origin: expect.stringMatching(/^Mock scan/),
          versions: { semgrep: "simulated", trivy: "simulated" },
        },
        analysis: { mode: "DETERMINISTIC" },
      },
    });
    expect(snapshot.result.findings).toHaveLength(6);
    expect(snapshot.result.actions).toHaveLength(5);
    expect(frames).toContain(snapshot.result.findings[0].title);
    expect(request).toHaveBeenCalledTimes(3);
  } finally {
    await Promise.all([worker?.close(), app.close()]);
  }
}, 15000);
