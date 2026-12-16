import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import type { Observation } from "../review/index.js";

const field = Type.String({ pattern: "^(?=.*\\S)[^<>\\x00-\\x1f]+$", maxLength: 512 });
const position = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
const coordinate = Type.Object({ line: position, col: Type.Optional(position) });
const schema = Type.Object({
  errors: Type.Optional(Type.Array(Type.Unknown(), { maxItems: 0 })),
  results: Type.Array(
    Type.Object({
      check_id: field,
      path: field,
      start: coordinate,
      end: Type.Optional(coordinate),
      extra: Type.Object({ severity: field }),
    }),
  ),
});

export function parseSemgrep(report: unknown, timestamp: string): Observation[] {
  if (!Value.Check(schema, report)) throw new Error("Invalid Semgrep report");
  return report.results.map(({ check_id: ruleId, path, start, end, extra }) => {
    if (
      end &&
      (end.line < start.line ||
        (end.line === start.line &&
          end.col !== undefined &&
          start.col !== undefined &&
          end.col < start.col))
    )
      throw new Error("Reversed Semgrep range");
    const suffix = end
      ? `-${[end.line, end.col].filter((value) => value !== undefined).join(":")}`
      : "";
    const encodedPath = path.split("/").map(encodeURIComponent).join("/");
    const location =
      [encodedPath, start.line, start.col].filter((value) => value !== undefined).join(":") +
      suffix;
    return {
      source: "semgrep",
      timestamp,
      ruleId,
      location,
      originalSeverity: extra.severity,
      title: ruleId,
      description: `Semgrep reported a rule match at ${location}.`,
      evidenceRef: `semgrep:${encodeURIComponent(ruleId)}:${encodedPath}:${start.line}:${start.col ?? ""}${suffix}`,
    };
  });
}
