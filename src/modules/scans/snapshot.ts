import type { Analysis } from "../ai/index.js";
import type { Review } from "../review/index.js";

export const failureMessages = {
  REPOSITORY_INACCESSIBLE: "Check the repository URL and public access.",
  SCAN_FAILED: "The scan could not finish. Try a new scan.",
  EVIDENCE_MISMATCH: "The reports belong to different scans or revisions. Start a new scan.",
  INVALID_REPORT: "Both required reports must be valid. Check report coverage.",
  SIZE_LIMIT: "The configured size limit was exceeded.",
  RETRIES_EXHAUSTED: "The scan ran out of retries. Try again later.",
} as const;
export type FailureCode = keyof typeof failureMessages;
export const stages = ["Preparing", "Scanning", "Analyzing findings", "Generating review"] as const;
export type SourceStatus = "PENDING" | "RUNNING" | "COMPLETED" | "FAILED";
type Pair<T> = { semgrep: T; trivy: T };
export type ScanResult = Review & {
  analysis: Analysis;
  metadata: {
    origin: string;
    versions: Pair<string>;
    timestamps: Pair<string>;
    reviewedAt: string;
  };
};
export interface ScanProgress {
  stage: (typeof stages)[number];
  completedStages: number;
  sources: Pair<SourceStatus>;
}
interface Base extends ScanProgress {
  id: string;
  repository: string;
  mode?: "download";
  commitSha?: string;
  attempt: number;
  maxAttempts: number;
  createdAt: string;
  startedAt?: string;
}
export type ScanSnapshot = Base &
  (
    | { status: "QUEUED" }
    | { status: "RUNNING" }
    | { status: "RETRYING"; nextRetryAt: string }
    | {
        status: "DOWNLOADED";
        mode: "download";
        finishedAt: string;
        commitSha: string;
        archiveBytes: number;
      }
    | { status: "COMPLETED"; finishedAt: string; result: ScanResult }
    | { status: "FAILED"; finishedAt: string; error: { code: FailureCode; message: string } }
  );
