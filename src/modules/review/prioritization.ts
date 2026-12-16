import type { ReviewAction } from "./grouping.js";
import { severities } from "./severity.js";

export function compareActions(a: ReviewAction, b: ReviewAction): number {
  return (
    severities.indexOf(a.severity) - severities.indexOf(b.severity) ||
    b.findingIds.length - a.findingIds.length ||
    a.id.localeCompare(b.id)
  );
}
