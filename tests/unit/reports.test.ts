import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { normalizeFindings } from "../../src/modules/review/index.js";
import { parseReportPair, type ReportEnvelope } from "../../src/modules/scanners/index.js";

const expected = {
  scanId: "scan",
  repository: "owner/repo",
  commitSha: "a".repeat(40),
  attempt: 1,
};
function report(source: ReportEnvelope["source"]): ReportEnvelope {
  return {
    ...expected,
    source,
    timestamp: "2026-01-01T00:00:00Z",
    json: readFileSync(new URL(`../fixtures/${source}.json`, import.meta.url), "utf8"),
  };
}
const semgrep = report("semgrep"),
  trivy = report("trivy");
const parse = (...reports: ReportEnvelope[]) => parseReportPair(expected, reports, 4096);

it("projects only allowed evidence and keeps provenance", () => {
  const findings = normalizeFindings(parse(trivy, semgrep));
  expect(findings).toHaveLength(2);
  expect(findings.find((f) => f.source === "semgrep")).toMatchObject({
    severity: "Informational",
    location: "src/example.ts:3:1",
    timestamp: semgrep.timestamp,
    ruleId: "example.rule",
  });
  expect(findings.find((f) => f.source === "trivy")).toMatchObject({
    severity: "Unknown",
    originalSeverity: "CUSTOM",
    component: "widget",
    version: "1.0",
    remediation: "Update widget to 2.0",
  });
  expect(JSON.stringify(findings)).not.toContain("PRIVATE");
});
it("distinguishes empty coverage from absent or duplicate reports", () => {
  expect(
    parse({ ...semgrep, json: '{"results":[]}' }, { ...trivy, json: '{"Results":[]}' }),
  ).toEqual([]);
  for (const pair of [
    [],
    [semgrep],
    [trivy],
    [trivy, trivy],
    [semgrep, semgrep],
    [semgrep, trivy, trivy],
  ])
    expect(() => parse(...pair)).toThrow();
});
it.each([
  { scanId: "other" },
  { repository: "other" },
  { attempt: 2 },
  { commitSha: "b".repeat(40) },
  { timestamp: "invalid" },
])("rejects mismatched or invalid envelope %o", (change) => {
  expect(() => parse(semgrep, { ...trivy, ...change })).toThrow();
  expect(() => parse({ ...semgrep, ...change }, trivy)).toThrow();
});
it.each([
  "{",
  "null",
  "{}",
  '{"errors":[{}],"results":[]}',
  '{"results":[{}]}',
  '{"results":null}',
])("rejects malformed or partial Semgrep %s", (json) =>
  expect(() => parse({ ...semgrep, json }, trivy)).toThrow(),
);
it.each([
  "{",
  "null",
  "{}",
  '{"Results":[{}]}',
  '{"Results":[{"Target":"x","Vulnerabilities":[{}]}]}',
  '{"Results":[{"Target":"x","Vulnerabilities":null}]}',
])("rejects invalid Trivy %s", (json) =>
  expect(() => parse(semgrep, { ...trivy, json })).toThrow(),
);
it("checks both UTF-8 byte lengths before parsing either report", () => {
  expect(() =>
    parseReportPair(
      expected,
      [
        { ...semgrep, json: "{" },
        { ...trivy, json: "ééé" },
      ],
      5,
    ),
  ).toThrow(/size/i);
});
it.each([" ", "<tag>"])("rejects unsafe or blank fields %s", (value) => {
  expect(() =>
    parse({ ...semgrep, json: semgrep.json.replace("example.rule", value) }, trivy),
  ).toThrow();
  expect(() => parse(semgrep, { ...trivy, json: trivy.json.replace("widget", value) })).toThrow();
});
it("distinguishes colon-bearing paths from line and column delimiters", () => {
  const results = [
    { path: "a:3", start: { line: 1 } },
    { path: "a", start: { line: 3, col: 1 } },
  ].map((location) => ({ ...location, check_id: "rule", extra: { severity: "INFO" } }));
  const observations = parse(
    { ...semgrep, json: JSON.stringify({ results }) },
    { ...trivy, json: '{"Results":[]}' },
  );
  expect(new Set(observations.map((o) => o.evidenceRef)).size).toBe(2);
  expect(new Set(observations.map((o) => o.location)).size).toBe(2);
  expect(normalizeFindings(observations)).toHaveLength(2);
});
