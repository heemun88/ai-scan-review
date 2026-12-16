import { type Finding, stableId } from "./finding.js";
import { type Severity, severities } from "./severity.js";

export interface ReviewAction {
  id: string;
  severity: Severity;
  findingIds: string[];
  manualReview: boolean;
  remediation: string;
  evidenceRefs: string[];
}

// Input is unique and ordered by finding ID, so members stay in canonical order.
export function groupFindings(findings: readonly Finding[]): ReviewAction[] {
  const actions = new Map<string, ReviewAction>();
  for (const finding of findings) {
    const { component, version, location, remediation, conflict } = finding;
    const remedy = conflict || !remediation?.trim() ? undefined : remediation;
    const manualReview = !remedy;
    const id = manualReview
      ? stableId([finding.id])
      : stableId([component, version, location, remediation]);
    const action: ReviewAction = actions.get(id) ?? {
      id,
      manualReview,
      remediation: remedy ?? "Review the source details manually.",
      findingIds: [],
      evidenceRefs: [],
      severity: finding.severity,
    };
    action.findingIds.push(finding.id);
    action.evidenceRefs.push(finding.evidenceRef);
    if (severities.indexOf(finding.severity) < severities.indexOf(action.severity))
      action.severity = finding.severity;
    actions.set(id, action);
  }
  return [...actions.values()];
}
