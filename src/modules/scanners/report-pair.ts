import type { Observation } from "../review/index.js";
import { parseDemoTrivy } from "./demo.js";
import { describeMock } from "./mock.js";
import { parseSemgrep } from "./semgrep.parser.js";
import { parseTrivy } from "./trivy.parser.js";

export interface ReportContext {
  scanId: string;
  attempt: number;
  repository: string;
  commitSha: string;
}

export interface ReportEnvelope extends ReportContext {
  source: Observation["source"];
  timestamp: string;
  json: string;
  format?: "workshop-token" | "mock";
}

export function parseReportPair(
  expected: ReportContext,
  reports: readonly ReportEnvelope[],
  maxBytes: number,
): Observation[] {
  const semgrep = reports.find((r) => r.source === "semgrep");
  const trivy = reports.find((r) => r.source === "trivy");
  if (reports.length !== 2 || !semgrep || !trivy) throw new Error("Missing required report");
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new Error("Invalid report size limit");
  for (const report of reports) {
    if (typeof report.json !== "string" || Buffer.byteLength(report.json) > maxBytes)
      throw new Error("Invalid report size");
    if (
      report.scanId !== expected.scanId ||
      report.attempt !== expected.attempt ||
      report.repository !== expected.repository ||
      report.commitSha !== expected.commitSha ||
      typeof report.timestamp !== "string" ||
      !Number.isFinite(Date.parse(report.timestamp))
    )
      throw new Error("Invalid report context");
  }
  try {
    const observations = [
      ...parseSemgrep(JSON.parse(semgrep.json), semgrep.timestamp),
      ...(trivy.format === "workshop-token" ? parseDemoTrivy : parseTrivy)(
        JSON.parse(trivy.json),
        trivy.timestamp,
      ),
    ];
    return semgrep.format === "mock" && trivy.format === "mock"
      ? observations.map(describeMock)
      : observations;
  } catch {
    // JSON syntax errors can include the original payload.
    throw new Error("Invalid report coverage");
  }
}
