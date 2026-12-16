import { expect, it } from "vitest";
import {
  normalizeFindings,
  normalizeSeverity,
  type Observation,
} from "../../src/modules/review/index.js";

const sample: Observation = {
  source: "trivy",
  ruleId: "example",
  component: "widget",
  version: "1",
  location: "lock.json",
  originalSeverity: "HIGH",
  remediation: "2",
  title: "Example",
  description: "Example finding",
  evidenceRef: "widget/example",
  timestamp: "2026-01-01T00:00:00Z",
};

it.each([
  ["CRITICAL", "Critical"],
  ["high", "High"],
  ["Medium", "Medium"],
  ["low", "Low"],
  ["INFO", "Informational"],
  ["Informational", "Informational"],
  ["Warning", "Unknown"],
])("normalizes %s", (raw, expected) => expect(normalizeSeverity(raw)).toBe(expected));

it("retains unmatched labels", () => {
  expect(normalizeFindings([{ ...sample, originalSeverity: "custom" }])).toMatchObject([
    { originalSeverity: "custom", severity: "Unknown" },
  ]);
});

it("uses evidence alone for identity and keeps the earliest timestamp", () => {
  const later = {
    timestamp: "2026-02-01T00:00:00Z",
    ...Object.fromEntries(
      Object.entries(sample)
        .reverse()
        .filter(([key]) => key !== "timestamp"),
    ),
  } as Observation;
  const [first] = normalizeFindings([sample]);
  expect(first?.id).toMatch(/^[a-f0-9]{64}$/);
  expect(normalizeFindings([later])[0]?.id).toBe(first?.id);
  expect(normalizeFindings([later, sample])).toEqual([first]);
});

it("preserves each distinct field and flags conflicting labels and remedies only for the same issue", () => {
  const others: Partial<Observation>[] = [
    { source: "semgrep" },
    { ruleId: "other" },
    { component: "other" },
    { version: "3" },
    { location: "other" },
  ];
  const inputs = [
    sample,
    { ...sample, originalSeverity: "LOW" },
    { ...sample, remediation: "4" },
    ...others.map((change) => ({ ...sample, ...change })),
  ];
  const results = normalizeFindings(inputs);
  expect(new Set(results.map((f) => f.id)).size).toBe(inputs.length);
  expect(results.filter((f) => f.conflict)).toHaveLength(3);
  expect(normalizeFindings(inputs.reverse())).toEqual(results);
  for (const key of ["title", "description", "evidenceRef"] as const) {
    expect(normalizeFindings([sample, { ...sample, [key]: "other" }])).toHaveLength(2);
  }
});
