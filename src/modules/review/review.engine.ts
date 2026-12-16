import { normalizeFindings, type Observation } from "./finding.js";
import { groupFindings } from "./grouping.js";
import { compareActions } from "./prioritization.js";
import type { Severity } from "./severity.js";

function summarize(
  total: number,
  actions: number,
  highest: Severity | null,
  unknown: number,
): string {
  if (!highest) return "The reports contain no findings.";
  const totals = `The reports contain ${total} unique finding${total === 1 ? "" : "s"} requiring ${actions} action${actions === 1 ? "" : "s"}.`;
  if (highest === "Unknown") return `${totals} All reported severities are unknown.`;
  return `${totals} The highest reported severity is ${highest}.${unknown ? ` The reports include ${unknown} unknown severity label${unknown === 1 ? "" : "s"}.` : ""}`;
}

export function buildReview(observations: readonly Observation[]) {
  const findings = normalizeFindings(observations);
  const actions = groupFindings(findings).sort(compareActions);
  const counts: Record<Severity, number> = {
    Critical: 0,
    High: 0,
    Medium: 0,
    Low: 0,
    Informational: 0,
    Unknown: 0,
  };
  for (const finding of findings) counts[finding.severity]++;
  const highestSeverity = actions[0]?.severity ?? null;
  return {
    findings,
    actions,
    counts,
    highestSeverity,
    summary: summarize(findings.length, actions.length, highestSeverity, counts.Unknown),
  };
}

export type Review = ReturnType<typeof buildReview>;
