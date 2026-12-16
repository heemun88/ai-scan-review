import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { buildReview, normalizeFindings } from "../../src/modules/review/index.js";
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

function parseRanges(...ends: unknown[]) {
  const results = ends.map((end) => ({
    check_id: "rule",
    path: "a",
    start: { line: 3, col: 2 },
    end,
    extra: { severity: "INFO" },
  }));
  return parse(
    { ...semgrep, json: JSON.stringify({ results }) },
    { ...trivy, json: '{"Results":[]}' },
  );
}
it("keeps Semgrep ranges distinct when only the end differs", () => {
  const findings = normalizeFindings(
    parseRanges({ line: 3, col: 4 }, { line: 3, col: 5 }, { line: 4 }),
  );
  expect(findings.map((f) => f.location).sort()).toEqual(["a:3:2-3:4", "a:3:2-3:5", "a:3:2-4"]);
  expect(new Set(findings.map((f) => f.evidenceRef)).size).toBe(3);
});
it.each([null, {}, { line: 2 }, { line: 3, col: 1 }, { line: 4, col: 0 }, { line: 3.1 }])(
  "rejects malformed or reversed end %o",
  (end) => expect(() => parseRanges(end)).toThrow(),
);
it.each(["2.0, 3.0", "2.0 or 3.0", "2.0|3.0"])(
  "keeps ambiguous versions %s as separate evidence for manual review",
  (fix) => {
    const Vulnerabilities = ["a", "b"].map((VulnerabilityID) => ({
      VulnerabilityID,
      PkgName: "widget",
      InstalledVersion: "1",
      Severity: "HIGH",
      FixedVersion: fix,
    }));
    const json = JSON.stringify({ Results: [{ Target: "example.lock", Vulnerabilities }] });
    const review = buildReview(parse({ ...semgrep, json: '{"results":[]}' }, { ...trivy, json }));
    expect(review.actions).toHaveLength(2);
    expect(review.actions.every((a) => a.manualReview && a.findingIds.length === 1)).toBe(true);
    for (const finding of review.findings) expect(finding.description).toContain(fix);
  },
);
it("flags conflicting ambiguous fix lists for the same advisory", () => {
  const Vulnerabilities = ["2, 3", "2, 4"].map((FixedVersion) => ({
    VulnerabilityID: "a",
    PkgName: "widget",
    InstalledVersion: "1",
    Severity: "HIGH",
    FixedVersion,
  }));
  const json = JSON.stringify({ Results: [{ Target: "example.lock", Vulnerabilities }] });
  const review = buildReview(parse({ ...semgrep, json: '{"results":[]}' }, { ...trivy, json }));
  expect(review.findings.map((f) => f.conflict)).toEqual([true, true]);
});
