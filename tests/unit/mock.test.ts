import { expect, it } from "vitest";
import { buildReview } from "../../src/modules/review/index.js";
import { mockReports } from "../../src/modules/scanners/mock.js";
import { parseReportPair } from "../../src/modules/scanners/report-pair.js";

const context = { repository: "example/shop", scanId: "id", attempt: 1, commitSha: "a".repeat(40) };

it("builds a clearly simulated review and groups both advisories into one upgrade", async () => {
  const batch = await mockReports(context, new AbortController().signal);
  expect(batch.origin).toMatch(/^Mock scan/);
  expect(batch.versions).toEqual({ semgrep: "simulated", trivy: "simulated" });
  const review = buildReview(parseReportPair(context, batch.reports, 10000));
  expect(review.findings).toHaveLength(6);
  expect(review.actions).toHaveLength(5);
  expect(review.actions[0]).toMatchObject({
    severity: "Critical",
    remediation: expect.stringMatching(/Revoke/),
  });
  expect(review.actions[1]?.findingIds).toHaveLength(2);
  expect(review.actions.every((action) => !action.manualReview)).toBe(true);
  expect(review.findings.every((f) => f.title !== f.ruleId)).toBe(true);
});

it("cancels the simulated scan on timeout", async () => {
  await expect(mockReports(context, AbortSignal.abort())).rejects.toMatchObject({
    name: "AbortError",
  });
});
