import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import type { Observation } from "../review/index.js";

const field = Type.String({ pattern: "^(?=.*\\S)[^<>\\x00-\\x1f]+$", maxLength: 512 });
const schema = Type.Object({
  Results: Type.Array(
    Type.Object({
      Target: field,
      Vulnerabilities: Type.Array(
        Type.Object({
          VulnerabilityID: field,
          PkgName: field,
          InstalledVersion: field,
          Severity: field,
          FixedVersion: Type.Optional(Type.Union([Type.Literal(""), field])),
        }),
      ),
    }),
  ),
});

export function parseTrivy(report: unknown, timestamp: string): Observation[] {
  if (!Value.Check(schema, report)) throw new Error("Invalid Trivy report");
  return report.Results.flatMap(({ Target: location, Vulnerabilities }) =>
    Vulnerabilities.map(
      ({
        VulnerabilityID: ruleId,
        PkgName: component,
        InstalledVersion: version,
        Severity: originalSeverity,
        FixedVersion: fix,
      }): Observation => ({
        source: "trivy",
        timestamp,
        ruleId,
        location,
        component,
        version,
        originalSeverity,
        title: ruleId,
        description: `Trivy reported an advisory for ${component} ${version}.`,
        evidenceRef: `trivy:${ruleId}:${location}:${component}@${version}`,
        remediation: fix?.trim() ? `Update ${component} to ${fix.trim()}` : undefined,
      }),
    ),
  );
}
