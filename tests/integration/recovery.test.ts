import { type ChildProcess, fork } from "node:child_process";
import { once } from "node:events";
import { expect, it, vi } from "vitest";
import { RedisScanQueue } from "../../src/infrastructure/queue/queue.js";
import { createScanWorker } from "../../src/infrastructure/queue/worker.js";
import { pair, sha } from "../fixtures/input.js";
import { useRedis, waitForStatus } from "./redis.js";

const config = useRedis();
it("recovers a stalled attempt with no ordinary retries and preserves the original revision", async () => {
  const settings = config({ SCAN_MAX_RETRIES: "0" });
  const queue = new RedisScanQueue(settings);
  const children: ChildProcess[] = [];
  function launch(mode: string) {
    const child = fork(new URL("../fixtures/worker-process.ts", import.meta.url), [mode], {
      execArgv: ["--import", "tsx"],
      env: { REDIS_URL: settings.redisUrl, PATH: process.env.PATH },
    });
    children.push(child);
    return child;
  }
  async function stop(child: ChildProcess) {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, "exit", { signal: AbortSignal.timeout(3000) });
    child.kill("SIGKILL");
    await exited;
  }
  try {
    const { id } = await queue.submit("test/project");
    const first = launch("block");
    const [message] = await once(first, "message", { signal: AbortSignal.timeout(10000) });
    expect(message).toBe("barrier");
    expect(await queue.get(id)).toMatchObject({ status: "RUNNING", commitSha: sha, attempt: 1 });
    await stop(first);
    expect(first.signalCode).toBe("SIGKILL");
    launch("replace");
    const result = await waitForStatus(queue, id, "COMPLETED");
    expect(result).toMatchObject({ id, commitSha: sha, attempt: 2 });
    expect(result.result.findings).toHaveLength(2);
    expect(await queue.queue.getCompletedCount()).toBe(1);
  } finally {
    await Promise.allSettled(children.map(stop));
    await queue.close();
  }
}, 30000);

it.each(["data", "progress"] as const)(
  "rejects a stale %s write if ownership changes just before Redis executes it",
  async (field) => {
    const settings = config();
    const queue = new RedisScanQueue(settings);
    const worker = createScanWorker(settings, {
      resolve: async () => sha,
      reports: async (context) => pair(context),
    });
    try {
      const redis = await worker.backend.client;
      const run = redis.runCommand.bind(redis);
      const payload = field === "data" ? '"commitSha"' : '"stage":"Scanning"';
      let attempted = false;
      // Simulate a handoff after any preflight check, immediately before dispatch.
      redis.runCommand = async (name, args) => {
        if (attempted || !String(args.at(-1)).includes(payload)) return run(name, args);
        attempted = true;
        const key = args[0];
        const lock = `${key}:lock`;
        const token = await redis.get(lock);
        if (!token) throw new Error("Missing test lock");
        await redis.set(lock, "replacement", { PX: 30000 });
        try {
          return await run(name, args);
        } finally {
          // Allow the real worker to finish the test job and drain normally.
          await redis.set(lock, token, { PX: 30000 });
        }
      };
      const { id } = await queue.submit("test/handoff");
      const result = await vi.waitUntil(
        async () => {
          const snapshot = await queue.get(id);
          return snapshot?.status === "FAILED" || snapshot?.status === "COMPLETED"
            ? snapshot
            : undefined;
        },
        { timeout: 4000 },
      );
      expect(attempted).toBe(true);
      if (field === "data") expect(result.commitSha).toBeUndefined();
      else expect(result.stage).toBe("Preparing");
      expect(result.status).toBe("FAILED");
    } finally {
      await worker.close();
      await queue.close();
    }
  },
  10000,
);
