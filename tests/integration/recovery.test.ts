import { type ChildProcess, fork } from "node:child_process";
import { once } from "node:events";
import { expect, it } from "vitest";
import { RedisScanQueue } from "../../src/infrastructure/queue/queue.js";
import { sha } from "../fixtures/input.js";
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
