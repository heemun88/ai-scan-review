import { expect, it } from "vitest";
import { buildReview, type Observation } from "../../src/modules/review/index.js";

function observation(ruleId: string, change: Partial<Observation> = {}): Observation {
  return {
    source: "trivy",
    ruleId,
    component: "widget",
    version: "1",
    location: "example.lock",
    originalSeverity: "HIGH",
    remediation: "Update widget to 2",
    title: ruleId,
    description: "Sample",
    evidenceRef: ruleId,
    timestamp: "2026-01-01T00:00:00Z",
    ...change,
  };
}

it("ranks shared actions by unique findings, putting critical actions first", () => {
  const inputs = [
    observation("a"),
    observation("b"),
    observation("a"),
    observation("c", { remediation: "Update widget to 3" }),
  ];
  const review = buildReview(inputs);
  expect(review.findings).toHaveLength(3);
  expect(review.counts.High).toBe(3);
  expect(review.actions.map((a) => a.findingIds.length)).toEqual([2, 1]);
  inputs.push(observation("d", { originalSeverity: "Critical", location: "other.lock" }));
  const ranked = buildReview(inputs);
  expect(ranked.actions.map((a) => a.severity)).toEqual(["Critical", "High", "High"]);
  expect(ranked.highestSeverity).toBe("Critical");
  expect(JSON.stringify(buildReview(inputs.reverse()))).toBe(JSON.stringify(ranked));
});

it("orders ties by stable action ID and separates distinct targets", () => {
  const { actions } = buildReview([
    observation("a"),
    observation("b", { component: "other" }),
    observation("c", { version: "0" }),
  ]);
  expect(actions).toHaveLength(3);
  const ids = actions.map((a) => a.id);
  expect(ids).toEqual([...ids].sort());
});

it("preserves conflicts and missing remedies as individual manual actions", () => {
  const inputs = [
    observation("a"),
    observation("a", { originalSeverity: "Low" }),
    observation("b"),
    observation("c", { remediation: undefined }),
    observation("d", { remediation: " " }),
  ];
  const { actions } = buildReview(inputs);
  expect(actions).toHaveLength(5);
  const manual = actions.filter((a) => a.manualReview);
  expect(manual).toHaveLength(4);
  expect(manual.flatMap((a) => a.evidenceRefs).sort()).toEqual(["a", "a", "c", "d"]);
  expect(manual.every((a) => a.remediation.includes("Review"))).toBe(true);
});

it("retains separate unknown counts and uses the highest known severity", () => {
  const unknown = observation("a", { originalSeverity: "OTHER" });
  const only = buildReview([unknown]);
  expect(only.highestSeverity).toBe("Unknown");
  expect(only.summary).toMatch(/all.*unknown/i);
  const mixed = buildReview([
    unknown,
    observation("b", { originalSeverity: "INFO" }),
    observation("c", { originalSeverity: "LOW" }),
  ]);
  expect(mixed.counts).toMatchObject({ Unknown: 1, Informational: 1, Low: 1 });
  expect(mixed.highestSeverity).toBe("Low");
  expect(mixed.actions.map((a) => a.severity)).toEqual(["Low"]);
  expect(mixed.summary).toMatch(/1 unknown/i);
});
it("reports zero findings with no actions or highest severity", () => {
  expect(buildReview([])).toMatchObject({
    actions: [],
    findings: [],
    highestSeverity: null,
    summary: expect.stringMatching(/no findings/i),
  });
});
