import { createHash } from "node:crypto";
import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import type { Observation } from "../review/index.js";

export function demoFiles(repository: string) {
  switch (repository) {
    case "synthetic:demo-markers":
      return {
        "app.js": 'demoNotice("TRAINING_ONLY");\n',
        "demo.txt": "WORKSHOP_SAMPLE_12345678\n",
      };
    case "synthetic:demo-clean":
      return { "app.js": 'demoNotice("Welcome");\n', "demo.txt": "Welcome to the workshop.\n" };
    default:
      throw new Error("Unknown demo");
  }
}

export function demoRevision(repository: string) {
  return createHash("sha256")
    .update(JSON.stringify(demoFiles(repository)))
    .digest("hex")
    .slice(0, 40);
}

const schema = Type.Object({
  SchemaVersion: Type.Literal(2),
  ArtifactType: Type.Literal("filesystem"),
  Results: Type.Optional(
    Type.Array(
      Type.Object({
        Target: Type.Union([Type.Literal("/demo.txt"), Type.Literal("demo.txt")]),
        Secrets: Type.Array(
          Type.Object({
            RuleID: Type.Literal("demo-token"),
            StartLine: Type.Literal(1),
            Severity: Type.Literal("HIGH"),
          }),
          { minItems: 1, maxItems: 1 },
        ),
      }),
      { maxItems: 1 },
    ),
  ),
});
export function parseDemoTrivy(report: unknown, timestamp: string): Observation[] {
  if (!Value.Check(schema, report)) throw new Error("Unexpected demo report");
  return (report.Results ?? []).flatMap(({ Target, Secrets }) =>
    Secrets.map(
      ({ RuleID, StartLine, Severity }): Observation => ({
        source: "trivy",
        timestamp,
        ruleId: RuleID,
        location: `${Target.replace(/^\//, "")}:${StartLine}`,
        originalSeverity: Severity,
        title: "Training marker",
        description: "The bundled text file contains a fictional workshop token.",
        remediation: "Remove the workshop marker from demo.txt.",
        evidenceRef: "trivy:demo-token:demo.txt:1",
      }),
    ),
  );
}
