import { randomUUID } from "node:crypto";
import fs, { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openAttemptStorage } from "../../src/infrastructure/attempt-storage.js";
import { RedisScanQueue } from "../../src/infrastructure/queue/queue.js";
import { createScanWorker } from "../../src/infrastructure/queue/worker.js";
import { ScanFailure, type ScanInput } from "../../src/modules/scans/index.js";
import { pair, sha } from "../fixtures/input.js";
import { useRedis, waitForStatus } from "./redis.js";

let root: string;
const warn = vi.fn();
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "review-test-"));
  warn.mockClear();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

it("rejects ambiguous ownership and symlink roots before deleting anything", async () => {
  const owner = randomUUID();
  const storage = join(root, "storage");
  const link = join(root, "link");
  const name = `attempt-${owner}-${randomUUID()}`;
  await mkdir(join(storage, name), { recursive: true });
  await symlink(storage, link);
  const abandoned = new Set([owner]);
  await expect(openAttemptStorage(storage, owner, abandoned, warn)).rejects.toThrow(
    "Invalid attempt storage",
  );
  await expect(openAttemptStorage(storage, "../unsafe", abandoned, warn)).rejects.toThrow(
    "Invalid attempt storage",
  );
  await expect(openAttemptStorage(link, randomUUID(), abandoned, warn)).rejects.toThrow(
    "Invalid attempt storage",
  );
  expect(await readdir(storage)).toEqual([name]);
});

it("reclaims only known abandoned attempts and skips symlinks, active and unknown owners", async () => {
  const abandoned = randomUUID();
  const active = await openAttemptStorage(root, randomUUID(), new Set(), warn);
  const stale = join(root, `attempt-${abandoned}-${randomUUID()}`);
  const unknown = join(root, `attempt-${randomUUID()}-${randomUUID()}`);
  const malformed = join(root, `attempt-${abandoned}-other`);
  const link = join(root, `attempt-${abandoned}-${randomUUID()}`);
  await Promise.all([stale, unknown, malformed].map((dir) => mkdir(dir)));
  await writeFile(join(stale, "raw"), "PRIVATE");
  await writeFile(join(unknown, "keep"), "untouched");
  await symlink(unknown, link);
  await active(async (dir) => {
    await writeFile(join(dir, "keep"), "active");
    await openAttemptStorage(root, randomUUID(), new Set([abandoned]), warn);
    await expect(readdir(stale)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(join(dir, "keep"), "utf8")).toBe("active");
    expect(await readFile(join(link, "keep"), "utf8")).toBe("untouched");
    expect(await readdir(malformed)).toEqual([]);
  });
  expect(warn).not.toHaveBeenCalled();
});

it("logs a fixed failure code, preserves the result and retries cleanup on restart", async () => {
  const owner = randomUUID();
  const run = await openAttemptStorage(root, owner, new Set(), warn);
  const failure = vi.spyOn(fs, "rm").mockRejectedValueOnce(new Error("PRIVATE"));
  try {
    expect(
      await run(async (dir) => {
        await writeFile(join(dir, "raw"), "PRIVATE");
        return 42;
      }),
    ).toBe(42);
  } finally {
    failure.mockRestore();
  }
  expect(warn.mock.calls).toEqual([[{ code: "CLEANUP_FAILED" }]]);
  expect(await readdir(root)).toHaveLength(1);
  await openAttemptStorage(root, randomUUID(), new Set([owner]), warn);
  expect(await readdir(root)).toEqual([]);
});

describe("worker input lifetime", () => {
  const config = useRedis();
  let worker: ReturnType<typeof createScanWorker>;
  let queue: RedisScanQueue;
  afterEach(async () => {
    await worker?.close();
    await queue?.close();
  });
  async function start(
    work: (
      dir: string,
      context: Parameters<ScanInput["reports"]>[0],
      signal: AbortSignal,
    ) => Promise<void>,
    timeout = "10",
  ) {
    const settings = config({ WORKER_CONCURRENCY: "2", SCAN_TIMEOUT_SECONDS: timeout });
    queue = new RedisScanQueue(settings);
    const run = await openAttemptStorage(root, randomUUID(), new Set(), warn);
    worker = createScanWorker(settings, {
      resolve: async () => sha,
      reports: (context, signal) =>
        run(async (dir) => {
          await writeFile(join(dir, "raw"), context.scanId);
          await work(dir, context, signal);
          return pair(context);
        }),
    });
  }

  it("isolates overlapping attempts, drains on close and retains the completed review by ID", async () => {
    const release = Promise.withResolvers<void>();
    const paths = new Map<string, string>();
    try {
      await start(async (dir, context) => {
        paths.set(context.scanId, dir);
        if (context.repository === "test/held") await release.promise;
        else throw new ScanFailure("INVALID_REPORT");
      });
      const held = await queue.submit("test/held");
      await vi.waitUntil(() => paths.has(held.id), { timeout: 3000 });
      const failed = await queue.submit("test/fail");
      await waitForStatus(queue, failed.id, "FAILED");
      const heldPath = paths.get(held.id) as string;
      expect(paths.get(failed.id)).toBeDefined();
      expect(paths.get(failed.id)).not.toBe(heldPath);
      expect(await readdir(root)).toHaveLength(1);
      const closing = worker.close();
      expect(await readFile(join(heldPath, "raw"), "utf8")).toBe(held.id);
      release.resolve();
      await closing;
      expect(await readdir(root)).toEqual([]);
      expect(await queue.get(held.id)).toMatchObject({
        status: "COMPLETED",
        result: { metadata: { origin: "synthetic" } },
      });
    } finally {
      release.resolve();
    }
  }, 15000);

  it("waits for timed-out input to stop and removes its data before retry", async () => {
    const release = Promise.withResolvers<void>();
    const paths: string[] = [];
    let cancelled = false;
    let retryEntries: string[] = [];
    try {
      await start(async (dir, context, signal) => {
        paths.push(dir);
        if (context.attempt === 1) {
          signal.addEventListener(
            "abort",
            () => {
              cancelled = true;
            },
            { once: true },
          );
          await release.promise;
        } else retryEntries = await readdir(root);
      }, "1");
      const { id } = await queue.submit("test/timeout");
      await vi.waitUntil(() => cancelled, { timeout: 4000 });
      expect(await readFile(join(paths[0] as string, "raw"), "utf8")).toBe(id);
      release.resolve();
      expect((await waitForStatus(queue, id, "COMPLETED")).attempt).toBe(2);
      expect(new Set(paths).size).toBe(2);
      expect(retryEntries.map((entry) => join(root, entry))).toEqual([paths[1]]);
      expect(await readdir(root)).toEqual([]);
    } finally {
      release.resolve();
    }
  }, 15000);
});
