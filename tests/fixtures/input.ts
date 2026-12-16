import { readFileSync } from "node:fs";
import type { ReportContext } from "../../src/modules/scanners/index.js";
export const sha = "a".repeat(40);
export function pair(context: ReportContext) {
  return {
    origin: "synthetic",
    versions: { semgrep: "1", trivy: "2" },
    reports: (["semgrep", "trivy"] as const).map((source) => ({
      ...context,
      source,
      timestamp: "2026-01-01T12:00:00Z",
      json: readFileSync(new URL(`./${source}.json`, import.meta.url), "utf8"),
    })),
  };
}
