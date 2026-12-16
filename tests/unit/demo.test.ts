import { expect, it } from "vitest";
import { demoRevision, parseDemoTrivy } from "../../src/modules/scanners/demo.js";

it("allows only two embedded projects, pinned to distinct revisions", () => {
  const marked = demoRevision("synthetic:demo-markers");
  expect(marked).toMatch(/^[a-f0-9]{40}$/);
  expect(demoRevision("synthetic:demo-clean")).not.toBe(marked);
  for (const name of ["owner/repo", "../demo-clean", "synthetic:demo-clean/..", "toString"]) {
    expect(() => demoRevision(name)).toThrow();
  }
});
it("reads only the expected toy marker and strips raw evidence", () => {
  const report = {
    SchemaVersion: 2,
    ArtifactType: "filesystem",
    Results: [
      {
        Target: "demo.txt",
        Secrets: [{ RuleID: "demo-token", StartLine: 1, Severity: "HIGH", Match: "PRIVATE" }],
      },
    ],
  };
  const findings = parseDemoTrivy(report, "time");
  expect(findings).toMatchObject([
    { source: "trivy", location: "demo.txt:1", originalSeverity: "HIGH" },
  ]);
  expect(JSON.stringify(findings)).not.toContain("PRIVATE");
  expect(parseDemoTrivy({ SchemaVersion: 2, ArtifactType: "filesystem" }, "time")).toEqual([]);
  expect(() => parseDemoTrivy({}, "time")).toThrow();
  expect(() => parseDemoTrivy({ ...report, Results: [{ Target: "other" }] }, "time")).toThrow();
});
