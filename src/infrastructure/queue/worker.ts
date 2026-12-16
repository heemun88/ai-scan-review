import { type IRedisClient, UnrecoverableError, Worker } from "bullmq";
import type { WorkerConfig } from "../../config/config.js";
import type { LlmProvider } from "../../modules/ai/index.js";
import {
  processScan,
  ScanFailure,
  type ScanInput,
  TransientFailure,
} from "../../modules/scans/index.js";
import { connection, type JobMode, queueName } from "./connection.js";
import type { JobResult, ScanData } from "./queue.js";

// BullMQ's updateData and updateProgress don't accept lock tokens. Keep the
// Redis-specific hash fields and QueueEvents stream layout together here.
const command = "writeOwnedScan";
const registered = new WeakSet<IRedisClient>();
const script = `
if redis.call("GET", KEYS[2]) ~= ARGV[1] or redis.call("EXISTS", KEYS[1]) == 0 then
  return 0
end
redis.call("HSET", KEYS[1], ARGV[3], ARGV[4])
if ARGV[3] == "progress" then
  local limit = redis.call("HGET", KEYS[4], "opts.maxLenEvents") or 10000
  redis.call("XADD", KEYS[3], "MAXLEN", "~", limit, "*",
    "event", "progress", "jobId", ARGV[2], "data", ARGV[4])
end
return 1
`;

async function writeOwned(
  worker: Worker<ScanData, JobResult>,
  id: string,
  token: string,
  field: "data" | "progress",
  value: object,
) {
  const redis = await worker.backend.client;
  if (!registered.has(redis)) {
    redis.defineCommand(command, { numberOfKeys: 4, lua: script });
    registered.add(redis);
  }
  const key = worker.toKey(id);
  const wrote = await redis.runCommand(command, [
    key,
    `${key}:lock`,
    worker.toKey("events"),
    worker.toKey("meta"),
    token,
    id,
    field,
    JSON.stringify(value),
  ]);
  if (wrote !== 1) throw new Error("Lost worker lock");
}

export function createScanWorker(
  config: WorkerConfig,
  input: ScanInput,
  provider?: LlmProvider,
  timings?: { lockDuration: number; stalledInterval: number },
) {
  return createJobWorker(
    config,
    "review",
    (attempt) => processScan(config, attempt, input, provider),
    timings,
  );
}

export function createJobWorker(
  config: WorkerConfig,
  name: JobMode,
  processAttempt: (attempt: Parameters<typeof processScan>[1]) => Promise<JobResult>,
  timings?: { lockDuration: number; stalledInterval: number },
) {
  const lockDuration = timings?.lockDuration ?? 30000;
  const worker: Worker<ScanData, JobResult> = new Worker<ScanData, JobResult>(
    queueName(name),
    async (job, token) => {
      const id = job.id;
      if (!id || !token || job.name !== name) throw new UnrecoverableError("SCAN_FAILED");
      try {
        return await processAttempt({
          scanId: id,
          repository: job.data.repository,
          commitSha: job.data.commitSha,
          attempt: job.attemptsStarted,
          pin: async (commitSha) => {
            const data = { repository: job.data.repository, commitSha };
            await writeOwned(worker, id, token, "data", data);
            job.data = data;
          },
          progress: async (value) => {
            await writeOwned(worker, id, token, "progress", value);
            job.progress = value;
            worker.emit("progress", job, value);
          },
        });
      } catch (error) {
        if (error instanceof TransientFailure) {
          if (job.attemptsMade + 1 >= (job.opts.attempts ?? 1))
            throw new UnrecoverableError("RETRIES_EXHAUSTED");
          // Override this attempt's local backoff only. The persisted job keeps its original base delay.
          const base =
            typeof job.opts.backoff === "object"
              ? job.opts.backoff.delay
              : config.scanBackoffDelayMs;
          const ceiling = Math.min(
            2147483647,
            (base ?? config.scanBackoffDelayMs) * 2 ** job.attemptsMade,
          );
          const delay = Math.ceil(ceiling * (0.75 + 0.25 * Math.random()));
          job.opts.backoff = { type: "fixed", delay: Math.max(delay, error.retryAfterMs) };
          throw new Error("SCAN_FAILED");
        }
        throw new UnrecoverableError(error instanceof ScanFailure ? error.code : "SCAN_FAILED");
      }
    },
    {
      connection: connection(config.redisUrl, true),
      concurrency: config.workerConcurrency,
      maxStalledCount: 1,
      lockDuration,
      stalledInterval: timings?.stalledInterval ?? 30000,
    },
  );
  return worker;
}
