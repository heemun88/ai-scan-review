import { createHash } from "node:crypto";
import { normalizeSeverity, type Severity } from "./severity.js";

export interface Observation {
  source: "semgrep" | "trivy";
  ruleId: string;
  component?: string;
  version?: string;
  location: string;
  originalSeverity: string;
  fixedVersion?: string;
  remediation?: string;
  title: string;
  description: string;
  evidenceRef: string;
  timestamp: string;
}

export interface Finding extends Observation {
  id: string;
  severity: Severity;
  conflict: boolean;
}

export function stableId(value: object): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function normalizeFindings(observations: readonly Observation[]): Finding[] {
  const unique = new Map<string, Finding>();
  const groups = new Map<string, Finding[]>();
  for (const {
    source,
    ruleId,
    component,
    version,
    location,
    originalSeverity,
    fixedVersion,
    remediation,
    title,
    description,
    evidenceRef,
    timestamp,
  } of observations) {
    const issue = { source, ruleId, component, version, location };
    const evidence = {
      ...issue,
      originalSeverity,
      fixedVersion,
      remediation,
      title,
      description,
      evidenceRef,
    };
    const id = stableId(evidence);
    const existing = unique.get(id);
    if (existing) {
      if (
        Date.parse(timestamp) < Date.parse(existing.timestamp) ||
        (Date.parse(timestamp) === Date.parse(existing.timestamp) && timestamp < existing.timestamp)
      )
        existing.timestamp = timestamp;
      continue;
    }
    const finding: Finding = {
      ...evidence,
      id,
      timestamp,
      severity: normalizeSeverity(originalSeverity),
      conflict: false,
    };
    unique.set(id, finding);
    const key = JSON.stringify(issue);
    const group = groups.get(key) ?? [];
    group.push(finding);
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    const labels = new Set(group.map((f) => f.originalSeverity.trim().toLowerCase()));
    const remedies = new Set(group.map((f) => JSON.stringify([f.fixedVersion, f.remediation])));
    if (labels.size > 1 || remedies.size > 1) for (const finding of group) finding.conflict = true;
  }
  return [...unique.values()].sort((a, b) => a.id.localeCompare(b.id));
}
