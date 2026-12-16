import { UnrecoverableError, Worker } from "bullmq";
import type { WorkerConfig } from "../../config/config.js";
import type { LlmProvider } from "../../modules/ai/index.js";
import {
  processScan,
  ScanFailure,
  type ScanInput,
  type ScanResult,
  TransientFailure,
} from "../../modules/scans/index.js";
import { connection, queueName } from "./connection.js";
import type { ScanData } from "./queue.js";

export function createScanWorker(
  config: WorkerConfig,
  input: ScanInput,
  provider?: LlmProvider,
  timings?: { lockDuration: number; stalledInterval: number },
) {
  const lockDuration = timings?.lockDuration ?? 30000;
  return new Worker<ScanData, ScanResult>(
    queueName,
    async (job, token) => {
      if (!job.id || !token) throw new UnrecoverableError("SCAN_FAILED");
      async function checkLock() {
        if (!token || !(await job.extendLock(token, lockDuration)))
          throw new Error("Lost worker lock");
      }
      try {
        return await processScan(
          config,
          {
            scanId: job.id,
            repository: job.data.repository,
            commitSha: job.data.commitSha,
            attempt: job.attemptsStarted,
            async pin(commitSha) {
              await checkLock();
              await job.updateData({ repository: job.data.repository, commitSha });
            },
            async progress(value) {
              await checkLock();
              await job.updateProgress(value);
            },
          },
          input,
          provider,
        );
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
}
