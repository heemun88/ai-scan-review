export const severities = [
  "Critical",
  "High",
  "Medium",
  "Low",
  "Informational",
  "Unknown",
] as const;
export type Severity = (typeof severities)[number];

export function normalizeSeverity(label: string): Severity {
  const value = label.trim().toLowerCase();
  // Semgrep INFO is informational. Leave WARNING and ERROR unranked.
  if (value === "info") return "Informational";
  return severities.find((level) => level.toLowerCase() === value) ?? "Unknown";
}
