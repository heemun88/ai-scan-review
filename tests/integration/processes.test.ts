import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { expect, it, vi } from "vitest";
import { RedisScanQueue } from "../../src/infrastructure/queue/queue.js";
import { startWorker } from "../../src/worker.js";
import { useRedis, waitForStatus } from "./redis.js";

const config = useRedis();

async function freePort() {
  const socket = createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const address = socket.address();
  socket.close();
  await once(socket, "close");
  if (!address || typeof address === "string") throw Error("No port");
  return address.port;
}

function launch(role: string, redisUrl: string, port: number) {
  const preload = role === "worker" ? ["--import", "./tests/fixtures/github.ts"] : [];
  const child = spawn(process.execPath, ["--import", "tsx", ...preload, `src/${role}.ts`], {
    env: { PATH: process.env.PATH, REDIS_URL: redisUrl, PORT: String(port) },
  });
  let output = "";
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (chunk) => {
      output += chunk;
    });
  const exit = once(child, "exit");
  return {
    output: () => output,
    async stop() {
      child.kill("SIGTERM");
      const timeout = setTimeout(() => child.kill("SIGKILL"), 8500);
      const result = await exit;
      clearTimeout(timeout);
      expect(result, output).toEqual([0, null]);
    },
  };
}

it.each([true, false])(
  "starts keyless and shuts down with Redis online=%s",
  async (online) => {
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    const redis = online
      ? config().redisUrl
      : `redis://:secret-marker@127.0.0.1:${await freePort()}`;
    const api = launch("api", redis, port);
    const worker = launch("worker", redis, port);
    try {
      await vi.waitFor(
        async () => {
          expect(worker.output()).toContain("Review worker started");
          expect((await fetch(`${base}/health`)).status).toBe(online ? 200 : 503);
        },
        { timeout: 20000, interval: 100 },
      );
      const response = await fetch(`${base}/api/scans?secret-marker`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "secret-marker" },
        body: JSON.stringify({ repositoryUrl: "https://github.com/user/secret-marker" }),
      });
      expect(response.status).toBe(online ? 202 : 503);
      if (online) {
        const { id } = await response.json();
        await vi.waitFor(
          async () => {
            const snapshot = await fetch(`${base}/api/scans/${id}`);
            expect(await snapshot.json()).toMatchObject({
              status: "COMPLETED",
              result: {
                metadata: { origin: expect.stringMatching(/^Mock scan/) },
                analysis: { mode: "DETERMINISTIC", reason: "missing-key" },
              },
              commitSha: "a".repeat(40),
            });
          },
          { timeout: 5000 },
        );
        expect(worker.output()).toContain('"githubStatus":200');
        expect(worker.output()).toContain(`"scanId":"${id}"`);
      } else expect(await response.json()).toMatchObject({ code: "QUEUE_UNAVAILABLE" });
      await vi.waitFor(() => expect(api.output()).toContain(response.headers.get("x-request-id")));
    } finally {
      await Promise.all([api.stop(), worker.stop()]);
      expect(api.output() + worker.output()).not.toContain("secret-marker");
    }
  },
  40000,
);

it("drains an active attempt and leaves queued jobs unclaimed", async () => {
  const settings = config({ WORKER_CONCURRENCY: "1", LOG_LEVEL: "silent" });
  const queue = new RedisScanQueue(settings);
  const gate = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  const worker = startWorker(settings, {
    async request() {
      entered.resolve();
      await gate.promise;
      return new Response(null, { status: 404 });
    },
  });
  try {
    const first = await queue.submit("user/first");
    await entered.promise;
    const second = await queue.submit("user/second");
    const closing = worker.close();
    gate.resolve();
    await closing;
    await waitForStatus(queue, first.id, "FAILED");
    expect((await queue.get(second.id))?.status).toBe("QUEUED");
  } finally {
    gate.resolve();
    await worker.close();
    await queue.close();
  }
}, 15000);
