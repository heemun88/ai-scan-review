import { element, renderReview } from "./review.js";

const byId = (id) => document.getElementById(id);
const content = byId("content");
const stages = ["Preparing", "Scanning", "Analyzing findings", "Generating review"];
let clock;

if (document.body.hasAttribute("data-preview")) {
  byId("demo").remove();
  document.querySelector(".intro .eyebrow").textContent = "Synthetic preview";
  document.querySelector(".intro h1").textContent = "Explore a sample review";
  document.querySelector(".intro p").textContent =
    "Explore sample Semgrep and Trivy findings and the actions linked to them.";
  byId("hint").textContent = "Use the example URL in the banner above.";
  document.querySelector("aside div").textContent =
    "This preview uses synthetic reports. It makes no requests to GitHub or OpenAI.";
} else {
  byId("demo").addEventListener("submit", (event) => {
    event.preventDefault();
    start("/api/demos", { fixture: byId("fixture").value }, byId("demo-error"));
  });
}

byId("download").addEventListener("submit", (event) => {
  event.preventDefault();
  start("/api/scans", { repositoryUrl: byId("repository").value.trim() }, byId("error"));
});

async function start(url, payload, error) {
  if (document.querySelector("#home button:disabled")) return;
  const buttons = document.querySelectorAll("#home button");
  for (const button of buttons) button.disabled = true;
  for (const alert of document.querySelectorAll("#home [role=alert]")) alert.textContent = "";
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const body = await response.json();
    if (!response.ok) {
      error.textContent = body.detail || "Could not start this scan.";
      return;
    }
    history.pushState(null, "", `/scans/${body.id}`);
    openScan(body.id);
  } catch {
    error.textContent = "Unable to reach the scan service. Try again later.";
  } finally {
    for (const button of buttons) button.disabled = false;
  }
}

function announce(message) {
  if (byId("status").textContent !== message) byId("status").textContent = message;
}
function attemptCaption(scan) {
  const timer = element("span");
  function tick() {
    const elapsed = Math.max(0, Math.floor((Date.now() - Date.parse(scan.createdAt)) / 1000));
    const retry = Math.ceil((Date.parse(scan.nextRetryAt) - Date.now()) / 1000);
    timer.textContent = `${elapsed}s elapsed`;
    if (scan.status === "RETRYING")
      timer.textContent += retry > 0 ? ` · Retry in ${retry}s` : " · Waiting for worker";
  }
  tick();
  clock = setInterval(tick, 1000);
  const limit = scan.attempt > scan.maxAttempts ? "" : ` of ${scan.maxAttempts}`;
  const caption = element("p", scan.attempt ? `Attempt ${scan.attempt}${limit} · ` : "");
  caption.append(timer);
  return caption;
}
function progress(scan) {
  const panel = element("section", "", "card");
  if (scan.mode === "download") {
    const title = {
      QUEUED: "Download queued",
      RUNNING: "Downloading repository",
      RETRYING: "Waiting to retry download",
    }[scan.status];
    announce(title);
    panel.append(
      element("div", "Download only", "eyebrow"),
      element("h2", title),
      attemptCaption(scan),
    );
    content.append(panel, element("p", "You can return to this link to check the download."));
    return;
  }
  const title =
    scan.status === "QUEUED"
      ? "Queued"
      : scan.status === "RETRYING"
        ? "Waiting to retry"
        : scan.stage;
  announce(`${title}. ${scan.completedStages} of 4 stages complete.`);
  const steps = element("ol");
  for (const [index, stage] of stages.entries()) {
    const done = index < scan.completedStages;
    const current = scan.status === "RUNNING" && stage === scan.stage;
    const step = element("li", "", done ? "done" : current ? "current" : "");
    if (current) step.setAttribute("aria-current", "step");
    step.append(element("span", done ? "✓" : String(index + 1)), stage);
    steps.append(step);
  }
  const sources = element("div", "", "sources");
  sources.append(
    element("code", `Semgrep · ${scan.sources.semgrep}`),
    element("code", `Trivy · ${scan.sources.trivy}`),
  );
  panel.append(
    element("div", `${scan.completedStages} of 4 stages complete`, "eyebrow"),
    element("h2", title),
    attemptCaption(scan),
    steps,
    sources,
  );
  content.append(
    panel,
    element("p", "You can close this tab and return to this link while the scan runs."),
  );
}
function downloadReceipt(scan) {
  const panel = element("section", "", "card");
  const metadata = element("dl");
  metadata.append(
    element("dt", "Commit SHA"),
    element("dd", scan.commitSha),
    element("dt", "Archive size"),
    element("dd", `${scan.archiveBytes.toLocaleString("en-US")} bytes`),
  );
  panel.append(
    element("div", "Download only", "eyebrow"),
    element("h2", "Download complete"),
    metadata,
    element(
      "p",
      "The worker verified and deleted the temporary archive. No scan report was generated.",
      "mode",
    ),
  );
  content.append(panel);
  announce("Download complete. No scan report was generated.");
}
function render(scan) {
  clearInterval(clock);
  byId("connection").textContent = "";
  byId("repo").textContent = scan.repository;
  document.title = `${scan.repository} · Scan Review`;
  content.replaceChildren();
  if (scan.repository.startsWith("synthetic:")) {
    content.append(
      element(
        "p",
        "Synthetic verification · Semgrep and Trivy check only toy markers in this built-in repository.",
        "demo-note",
      ),
    );
  }
  if (scan.status === "DOWNLOADED") {
    downloadReceipt(scan);
  } else if (scan.status === "COMPLETED") {
    renderReview(content, scan);
    announce("Review complete");
  } else if (scan.status === "FAILED") {
    const title = scan.mode === "download" ? "Download failed" : "Scan failed";
    content.append(element("h2", title), element("p", scan.error.message));
    announce(`${title}. ${scan.error.message}`);
  } else {
    progress(scan);
    return true;
  }
  return false;
}

function openScan(id) {
  byId("home").hidden = true;
  byId("scan").hidden = false;
  byId("repo").focus();
  const url = `/api/scans/${encodeURIComponent(id)}`;
  async function refresh() {
    try {
      const response = await fetch(url);
      if ([400, 404].includes(response.status)) {
        clearInterval(clock);
        content.replaceChildren();
        byId("connection").textContent = "";
        byId("repo").textContent = "Scan not found or expired";
        announce(byId("repo").textContent);
        return;
      }
      if (!response.ok) throw new Error();
      if (!render(await response.json())) return;
      const stream = new EventSource(`${url}/events`);
      function close() {
        stream.onmessage = null;
        stream.onerror = null;
        stream.close();
      }
      stream.onerror = () => {
        close();
        setTimeout(refresh, 1000);
      };
      stream.onmessage = (event) => {
        try {
          if (!render(JSON.parse(event.data))) close();
        } catch {
          stream.onerror();
        }
      };
    } catch {
      byId("connection").textContent = "Scan service unavailable. Reconnecting…";
      announce(byId("connection").textContent);
      setTimeout(refresh, 4000);
    }
  }
  void refresh();
}
window.addEventListener("popstate", () => location.reload());
if (location.pathname.startsWith("/scans/")) openScan(location.pathname.slice(7));
