export function element(tag, text = "", className = "") {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
}
function badge(level) {
  return element("span", level, `badge ${level}`);
}
function details(label, fields) {
  const section = element("details");
  const list = element("dl");
  for (const [name, value] of Object.entries(fields)) {
    if (value !== undefined)
      list.append(element("dt", name), element("dd", value || "Not recorded"));
  }
  section.append(element("summary", label), list);
  return section;
}
function date(value) {
  return Number.isFinite(Date.parse(value)) ? new Date(value).toUTCString() : "Not recorded";
}
function selector(label, values) {
  const select = element("select");
  select.setAttribute("aria-label", label);
  for (const value of ["", ...values]) {
    const option = element("option", value || label);
    option.value = value;
    select.append(option);
  }
  return select;
}
const reasons = {
  disabled: "AI assistance is disabled.",
  "missing-key": "OpenAI credentials are not configured.",
  timeout: "AI assistance timed out.",
  "invalid-output": "The AI response could not be verified.",
  "size-limit": "AI notes exceeded the report size limit.",
  "insufficient-quota": "OpenAI API quota exhausted (insufficient-quota). Check API billing.",
  "provider-error": "OpenAI was unavailable.",
};

export function renderReview(root, { repository, commitSha, result }) {
  const { analysis, metadata, findings, counts, actions } = result;
  const preview = document.body.hasAttribute("data-preview");
  const mock = metadata.origin.startsWith("Mock scan");
  const byId = new Map(findings.map((finding) => [finding.id, finding]));
  const targets = actions.map((action) =>
    action.findingIds
      .map((id) => byId.get(id))
      .find((finding) => finding.severity === action.severity),
  );
  const ai = analysis.mode === "AI_ENRICHED";
  const overview = element("section", "", "card");
  const totals = element("div");
  totals.id = "counts";
  for (const [level, count] of Object.entries(counts)) {
    const cell = element("div", "", level);
    cell.append(element("strong", count), level);
    totals.append(cell);
  }
  overview.append(
    element("div", mock || preview ? "Sample review complete" : "Review complete", "eyebrow"),
    element(
      "h2",
      findings.length
        ? `Highest severity · ${result.highestSeverity}`
        : "No findings in this report.",
    ),
  );
  if (findings.length) {
    const first = actions[0];
    const risk = targets[0];
    const priority = element("div", "", `priority ${first.severity}`);
    priority.append(
      element("b", `Top priority · ${risk.title}`),
      element("p", risk.description),
      element("p", `First step · ${first.remediation}`),
    );
    overview.append(element("p", result.summary), priority, totals);
  }
  overview.append(
    element(
      "p",
      ai
        ? `AI notes by OpenAI · ${analysis.model}. Verify against the evidence.`
        : `Rules-based review · ${reasons[analysis.reason] ?? "AI assistance unavailable."}`,
      "mode",
    ),
  );
  if (ai) overview.append(element("p", `AI summary · ${analysis.summary}`));
  root.append(overview);
  if (findings.length) renderEvidence(root, result, targets);
  const revisionLabel = preview ? "Sample commit" : mock ? "Default branch SHA" : "Commit";
  const info = details("Review details", {
    ...(repository.startsWith("synthetic:")
      ? { "Fixture fingerprint": commitSha || "Not recorded" }
      : { [revisionLabel]: commitSha || "Commit was not recorded" }),
    Origin: metadata.origin,
    Reviewed: date(metadata.reviewedAt),
    Analysis: analysis.mode,
    "Semgrep version": metadata.versions.semgrep,
    "Semgrep evidence": date(metadata.timestamps.semgrep),
    "Trivy version": metadata.versions.trivy,
    "Trivy evidence": date(metadata.timestamps.trivy),
  });
  info.className = "card metadata";
  root.append(info);
}

function renderEvidence(root, { analysis, findings, actions, counts }, targets) {
  const levels = Object.keys(counts);
  const ranked = [...findings].sort(
    (a, b) => levels.indexOf(a.severity) - levels.indexOf(b.severity),
  );
  const section = element("section");
  section.id = "actions";
  section.append(element("h2", `Recommended actions (${actions.length})`));
  const heading = element("h2", "Findings");
  heading.tabIndex = -1;
  const filters = element("div", "", "filters");
  const search = element("input");
  search.type = "search";
  search.placeholder = "Search findings";
  search.setAttribute("aria-label", search.placeholder);
  const severity = selector("All severities", levels);
  const source = selector("All sources", ["semgrep", "trivy"]);
  const clear = element("button", "Clear filters", "secondary");
  clear.id = "clear";
  const count = element("p");
  count.setAttribute("role", "status");
  const list = element("div");
  list.id = "findings";
  let linked;
  function reset() {
    search.value = severity.value = source.value = "";
    linked = null;
  }
  function filter() {
    const query = search.value.trim().toLowerCase();
    const matches = ranked.filter(
      (f) =>
        (!linked || linked.has(f.id)) &&
        (!severity.value || severity.value === f.severity) &&
        (!source.value || source.value === f.source) &&
        Object.values(f).join(" ").toLowerCase().includes(query),
    );
    count.textContent = `${matches.length} of ${findings.length} findings${linked ? " · Linked evidence" : ""}`;
    list.replaceChildren();
    for (const f of matches) {
      const row = details("", {
        "Rule or advisory": f.ruleId,
        "Original severity": f.originalSeverity,
        Component: f.component,
        Version: f.version,
        "Fixed version": f.fixedVersion,
        Evidence: f.evidenceRef,
        Reported: date(f.timestamp),
        Remediation: f.remediation,
      });
      const summary = row.querySelector("summary");
      const title = element("span", f.title);
      title.append(element("code", `${f.source} · ${f.location}`));
      summary.append(badge(f.severity), title);
      if (f.conflict)
        summary.after(
          element("p", "Conflicting reports. Review this finding manually.", "warning"),
        );
      summary.after(element("p", f.description));
      const risk = analysis.risks?.find((item) => item.findingId === f.id);
      if (risk) row.append(element("p", `AI risk note · ${risk.explanation}`));
      row.open = Boolean(linked);
      list.append(row);
    }
  }
  for (const field of [search, severity, source]) field.oninput = filter;
  clear.onclick = () => {
    reset();
    filter();
    search.focus();
  };
  filters.append(search, severity, source, clear);
  for (const [index, action] of actions.entries()) {
    const target = targets[index];
    const row = element("details");
    const summary = element("summary");
    const title = element("span", action.remediation);
    title.append(element("code", target.title));
    summary.append(badge(action.severity), title);
    const button = element("button", "View evidence", "secondary");
    button.onclick = () => {
      reset();
      linked = new Set(action.findingIds);
      filter();
      heading.focus();
    };
    const size = action.findingIds.length;
    row.append(
      summary,
      element("code", `${target.location} · ${size} finding${size === 1 ? "" : "s"}`),
      element("p", target.description),
    );
    const note = analysis.actions?.find((item) => item.actionId === action.id);
    if (note) row.append(element("p", `AI action note · ${note.explanation}`));
    row.append(button);
    row.open = index === 0;
    section.append(row);
  }
  root.append(section, heading, filters, count, list);
  filter();
}
