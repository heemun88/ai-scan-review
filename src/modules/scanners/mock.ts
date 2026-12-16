import { setTimeout as delay } from "node:timers/promises";
import type { Observation } from "../review/index.js";
import type { ScanInput } from "../scans/scan.processor.js";

const code = [
  {
    id: "demo.embedded-payment-key",
    path: "src/config/payments.ts",
    line: 12,
    severity: "CRITICAL",
    title: "Payment API key committed to source",
    description: "Anyone with a copy of the repository could use the key to issue refunds.",
    remediation:
      "Revoke the exposed key, audit recent refunds and load a replacement from a secret manager.",
  },
  {
    id: "demo.invoice-ownership",
    path: "src/routes/invoices.ts",
    line: 48,
    severity: "HIGH",
    title: "Invoice access skips the account check",
    description:
      "A signed-in customer could read another account’s billing address and order history.",
    remediation:
      "Restrict invoice lookups to the current account and test that cross-account reads fail.",
  },
  {
    id: "demo.session-logging",
    path: "src/middleware/logging.ts",
    line: 26,
    severity: "MEDIUM",
    title: "Session cookies written to request logs",
    description: "Support staff with log access could reuse a customer’s active session.",
    remediation:
      "Log only approved headers, expire exposed sessions and verify that logs omit cookies.",
  },
  {
    id: "demo.verbose-errors",
    path: "src/http/errors.ts",
    line: 19,
    severity: "LOW",
    title: "Checkout errors expose internal paths",
    description: "The public error response includes a stack trace and server directory names.",
    remediation:
      "Return a generic error with a request ID and keep stack traces in restricted logs.",
  },
];
const dependencies = [
  {
    id: "DEMO-2026-001",
    severity: "HIGH",
    title: "Archive extraction can overwrite files",
    description:
      "An uploaded product bundle could write outside the import folder and replace application files.",
  },
  {
    id: "DEMO-2026-002",
    severity: "MEDIUM",
    title: "Archive expansion has no memory limit",
    description:
      "A compressed product bundle could exhaust the import worker’s memory and delay other uploads.",
  },
];

// Only attach locally authored guidance to the built-in examples.
export function describeMock(observation: Observation): Observation {
  const sample: { title: string; description: string; remediation?: string } | undefined = (
    observation.source === "semgrep" ? code : dependencies
  ).find((item) => item.id === observation.ruleId);
  if (!sample) throw new Error("Unknown mock finding");
  return {
    ...observation,
    title: sample.title,
    description: sample.description,
    remediation: sample.remediation ?? observation.remediation,
  };
}

export const mockReports: ScanInput["reports"] = async (context, signal) => {
  await delay(900, undefined, { signal });
  const common = { ...context, timestamp: new Date().toISOString(), format: "mock" as const };
  const results = code.map(({ id, path, line, severity }) => ({
    check_id: id,
    path,
    start: { line },
    extra: { severity },
  }));
  const vulnerabilities = dependencies.map(({ id, severity }) => ({
    VulnerabilityID: id,
    Severity: severity,
    PkgName: "@demo/bundle-reader",
    InstalledVersion: "2.3.0",
    FixedVersion: "2.3.2",
  }));
  return {
    origin: "Mock scan · Fixed examples only. No repository files were inspected.",
    versions: { semgrep: "simulated", trivy: "simulated" },
    reports: [
      { ...common, source: "semgrep", json: JSON.stringify({ results, errors: [] }) },
      {
        ...common,
        source: "trivy",
        json: JSON.stringify({
          Results: [{ Target: "package-lock.json", Vulnerabilities: vulnerabilities }],
        }),
      },
    ],
  };
};
