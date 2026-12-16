import type { Queue } from "bullmq";
import {
  type FailureCode,
  failureMessages,
  type ScanProgress,
  type ScanSnapshot,
  type SourceStatus,
  stages,
} from "../../modules/scans/index.js";
import type { JobResult, ScanData } from "./queue.js";

const iso = (ms: number) => new Date(ms).toISOString();
export async function readSnapshot(
  queue: Queue<ScanData, JobResult>,
  id: string,
): Promise<ScanSnapshot | undefined> {
  // Retry a torn read if a worker transitioned while we read the job hash.
  for (let read = 0; read < 5; read++) {
    const state = await queue.getJobState(id);
    if (state === "unknown") return;
    const job = await queue.getJob(id);
    if (!job) return;
    // BullMQ uses the low 12 bits of the delayed score to order equal timestamps.
    const score =
      state === "delayed"
        ? await (await queue.backend.client).zscore(queue.toKey("delayed"), id)
        : null;
    if (state !== (await queue.getJobState(id))) continue;
    const progress = job.progress as Partial<ScanProgress>;
    function sourceStatus(value: SourceStatus = "PENDING"): SourceStatus {
      if (value !== "RUNNING" || state === "active") return value;
      if (state === "failed") return "FAILED";
      if (state === "completed") return "COMPLETED";
      return "PENDING";
    }
    const base = {
      id,
      repository: job.data.repository,
      mode: job.name === "download" ? ("download" as const) : undefined,
      commitSha: job.data.commitSha,
      attempt: job.attemptsStarted,
      maxAttempts: job.opts.attempts ?? 1,
      createdAt: iso(job.timestamp),
      startedAt: job.processedOn ? iso(job.processedOn) : undefined,
      stage: progress.stage ?? stages[0],
      completedStages: progress.completedStages ?? 0,
      sources: {
        semgrep: sourceStatus(progress.sources?.semgrep),
        trivy: sourceStatus(progress.sources?.trivy),
      },
    };
    switch (state) {
      case "completed":
        if ("archiveBytes" in job.returnvalue) {
          if (!job.data.commitSha) throw new Error("Missing pinned commit");
          return {
            ...base,
            mode: "download",
            status: "DOWNLOADED",
            commitSha: job.data.commitSha,
            completedStages: 1,
            finishedAt: iso(job.finishedOn ?? job.timestamp),
            archiveBytes: job.returnvalue.archiveBytes,
          };
        }
        return {
          ...base,
          status: "COMPLETED",
          completedStages: 4,
          finishedAt: iso(job.finishedOn ?? job.timestamp),
          result: job.returnvalue,
        };
      case "failed": {
        const code = Object.hasOwn(failureMessages, job.failedReason)
          ? (job.failedReason as FailureCode)
          : "SCAN_FAILED";
        return {
          ...base,
          status: "FAILED",
          finishedAt: iso(job.finishedOn ?? job.timestamp),
          error: { code, message: failureMessages[code] },
        };
      }
      case "active":
        return { ...base, status: "RUNNING" };
      case "delayed":
        if (!score) continue;
        return { ...base, status: "RETRYING", nextRetryAt: iso(Math.floor(Number(score) / 4096)) };
      default:
        return { ...base, status: "QUEUED" };
    }
  }
  throw new Error("Scan state changed during read");
}
