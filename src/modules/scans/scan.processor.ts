import type { WorkerConfig } from "../../config/config.js";
import {
  type EnrichOptions,
  enrichReview,
  type LlmProvider,
  ReportTooLargeError,
} from "../ai/index.js";
import { buildReview } from "../review/index.js";
import { parseReportPair, type ReportContext, type ReportEnvelope } from "../scanners/index.js";
import { ScanFailure, withinAttempt } from "./lifecycle.js";
import { type ScanProgress, type ScanResult, type SourceStatus, stages } from "./snapshot.js";

export interface ScanInput {
  resolve(
    repository: string,
    signal: AbortSignal,
    context: Pick<ReportContext, "scanId" | "attempt">,
  ): Promise<string>;
  prepare?(context: ReportContext, signal: AbortSignal): Promise<AsyncDisposable>;
  reports(
    context: ReportContext,
    signal: AbortSignal,
  ): Promise<{
    guidance?: EnrichOptions["guidance"];
    origin: string;
    versions: { semgrep: string; trivy: string };
    reports: readonly ReportEnvelope[];
  }>;
}
interface Attempt extends Omit<ReportContext, "commitSha"> {
  commitSha?: string;
  pin(sha: string): Promise<void>;
  progress(value: ScanProgress): Promise<void>;
}
export function processScan(
  config: WorkerConfig,
  attempt: Attempt,
  input: ScanInput,
  provider?: LlmProvider,
): Promise<ScanResult> {
  return withinAttempt(config.scanTimeoutSeconds * 1000, async (signal, deadlineMs) => {
    async function stage(
      index: 0 | 1 | 2 | 3,
      semgrep: SourceStatus,
      trivy: SourceStatus = semgrep,
    ) {
      signal.throwIfAborted();
      await attempt.progress({
        completedStages: index,
        stage: stages[index],
        sources: { semgrep, trivy },
      });
      signal.throwIfAborted();
    }
    const { repository, scanId } = attempt;
    await stage(0, "PENDING");
    const commitSha =
      attempt.commitSha ??
      (await input.resolve(repository, signal, { scanId, attempt: attempt.attempt }));
    signal.throwIfAborted();
    if (!/^[a-f0-9]{40}$/.test(commitSha)) throw new ScanFailure("SCAN_FAILED");
    if (!attempt.commitSha) await attempt.pin(commitSha);
    const context = { repository, scanId, commitSha, attempt: attempt.attempt };
    async function collectReports() {
      // Release temporary input before analysis, even on cancellation or loss of the job lock.
      await using _resource = await input.prepare?.({ ...context }, signal);
      await stage(1, "RUNNING");
      return await input.reports({ ...context }, signal);
    }
    const { reports, origin, versions, guidance } = await collectReports();

    const semgrep = reports.find((r) => r.source === "semgrep");
    const trivy = reports.find((r) => r.source === "trivy");
    if (!semgrep || !trivy) {
      await stage(1, semgrep ? "COMPLETED" : "FAILED", trivy ? "COMPLETED" : "FAILED");
      throw new ScanFailure("INVALID_REPORT");
    }
    await stage(2, "COMPLETED");
    let observations: ReturnType<typeof parseReportPair>;
    try {
      observations = parseReportPair(context, reports, config.maxReportBytes);
    } catch (error) {
      if (error instanceof Error && error.message === "Invalid report context")
        throw new ScanFailure("EVIDENCE_MISMATCH");
      if (error instanceof Error && error.message === "Invalid report size")
        throw new ScanFailure("SIZE_LIMIT");
      throw new ScanFailure("INVALID_REPORT");
    }
    const review = buildReview(observations);
    await stage(3, "COMPLETED");
    const metadata = {
      origin,
      versions: { semgrep: versions.semgrep, trivy: versions.trivy },
      timestamps: { semgrep: semgrep.timestamp, trivy: trivy.timestamp },
      reviewedAt: new Date().toISOString(),
    };
    try {
      return await enrichReview(
        { ...review, metadata },
        { ...config, provider, deadlineMs, guidance },
      );
    } catch (error) {
      if (error instanceof ReportTooLargeError) throw new ScanFailure("SIZE_LIMIT");
      throw error;
    }
  });
}
