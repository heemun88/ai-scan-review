import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { afterEach, expect, it, vi } from "vitest";
import { buildApp } from "../../src/infrastructure/http/app.js";
import { buildReview } from "../../src/modules/review/index.js";

const id = randomUUID();
const path = `/scans/${id}`;
const createdAt = new Date().toISOString();
const active = {
  id,
  repository: "example/repo",
  status: "RUNNING",
  stage: "Scanning",
  completedStages: 1,
  attempt: 1,
  maxAttempts: 3,
  createdAt,
  sources: { semgrep: "RUNNING", trivy: "RUNNING" },
};
const download = {
  ...active,
  mode: "download",
  stage: "Preparing",
  completedStages: 0,
  sources: { semgrep: "PENDING", trivy: "PENDING" },
};
const receipt = {
  ...download,
  status: "DOWNLOADED",
  commitSha: "a".repeat(40),
  archiveBytes: 12345,
  finishedAt: createdAt,
  completedStages: 1,
};
const empty = {
  ...active,
  status: "COMPLETED",
  result: {
    ...buildReview([]),
    analysis: { mode: "DETERMINISTIC", reason: "disabled" },
    metadata: {
      origin: "Mock scan · sample data",
      reviewedAt: createdAt,
      versions: { semgrep: "simulated", trivy: "simulated" },
      timestamps: { semgrep: createdAt, trivy: createdAt },
    },
  },
};
let dom: JSDOM;
const request = vi.fn<typeof fetch>();
const streams: Stream[] = [];
class Stream {
  constructor(readonly url: string) {
    streams.push(this);
  }
  close = vi.fn();
  onmessage?: (event: { data: string }) => void;
  onerror?: () => void;
}
async function load(url = path, preview = false) {
  vi.useFakeTimers();
  dom = new JSDOM(readFileSync("public/index.html", "utf8"), { url: `http://localhost${url}` });
  if (preview) dom.window.document.body.setAttribute("data-preview", "");
  for (const key of ["document", "location", "history", "window"])
    vi.stubGlobal(key, Reflect.get(dom.window, key));
  vi.stubGlobal("EventSource", Stream);
  vi.stubGlobal("fetch", request);
  const modulePath = "../../public/app.js";
  await import(modulePath);
  await vi.advanceTimersByTimeAsync(0);
}
function get(selector: string) {
  return document.querySelector<HTMLElement>(selector) as HTMLElement;
}
afterEach(() => {
  dom?.window.close();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
  request.mockReset();
  streams.length = 0;
});

it("serves the same shell on refresh and publishes the local assets", async () => {
  const app = await buildApp({ queue: { ready: vi.fn(), submit: vi.fn(), get: vi.fn() } });
  try {
    const home = await app.inject("/");
    expect(home.body).toContain("Start Scan");
    expect((await app.inject(path)).body).toBe(home.body);
    for (const asset of ["styles.css", "app.js", "review.js"])
      expect((await app.inject(`/${asset}`)).statusCode).toBe(200);
  } finally {
    await app.close();
  }
});

it("explains simulation before submission and opens the accepted job after a service error", async () => {
  request
    .mockResolvedValueOnce(Response.json({ detail: "Queue unavailable" }, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ id }, { status: 202 }))
    .mockResolvedValueOnce(
      Response.json({ ...active, status: "QUEUED", attempt: 0, completedStages: 0 }),
    );
  await load("/");
  expect(document.querySelectorAll("form")).toHaveLength(1);
  expect(document.querySelector("#demo")).toBeNull();
  expect(get("#home").textContent).toContain("Simulated scan");
  expect(get("#home").textContent).toContain("default branch");
  expect(get("#home").textContent).toContain("temporary archive");
  expect(get("#home").textContent).toContain("same synthetic findings");
  expect(get("#home").textContent).toContain("No code is analyzed");
  expect(get("#home").textContent).toContain("OpenAI");
  const repositoryUrl = "https://github.com/example/repo";
  (get("input") as HTMLInputElement).value = repositoryUrl;
  get("form button").click();
  await vi.advanceTimersByTimeAsync(0);
  expect(get("[role=alert]").textContent).toContain("Queue unavailable");
  get("form button").click();
  await vi.advanceTimersByTimeAsync(0);
  expect(request).toHaveBeenCalledWith(
    "/api/scans",
    expect.objectContaining({ method: "POST", body: JSON.stringify({ repositoryUrl }) }),
  );
  expect(location.pathname).toBe(path);
  expect(get("#content").textContent).toContain("Queued");
  expect(get("#content").textContent).not.toContain("Attempt 0");
  expect(get(".notice").textContent).toContain("Simulated scan");
  expect(streams[0]?.url).toBe(`/api${path}/events`);
});

it("keeps the developer preview distinct from the GitHub lookup", async () => {
  await load("/", true);
  expect(get("#home").textContent).toContain("Synthetic preview");
  expect(get("#home").textContent).toContain("Semgrep and Trivy");
  expect(get("#home").textContent).not.toContain("Download only");
  expect(document.querySelector("#demo")).toBeNull();
});

it("retains the simulation notice from progress through the prioritized rules-based review", async () => {
  request.mockResolvedValueOnce(Response.json(active));
  await load();
  expect(get(".notice").textContent).toContain("No code is analyzed");
  expect(get("[aria-current]").textContent).toContain("Simulating scan");
  const review = buildReview(
    ["Low", "Critical"].map((level) => ({
      source: "trivy" as const,
      title: `${level} example`,
      description: `${level} risk`,
      remediation: `Update ${level} dependency`,
      ruleId: level,
      location: "example.lock",
      originalSeverity: level,
      evidenceRef: level,
      timestamp: createdAt,
    })),
  );
  const stream = streams[0] as Stream;
  stream.onmessage?.({
    data: JSON.stringify({
      ...empty,
      commitSha: receipt.commitSha,
      result: { ...empty.result, ...review },
    }),
  });
  expect(stream.close).toHaveBeenCalledOnce();
  expect(get(".notice").textContent).toContain("same synthetic findings");
  expect(get(".notice").textContent).toContain("No code is analyzed");
  expect(get(".priority").textContent).toContain("Critical example");
  expect(get(".priority").textContent).toContain("Critical risk");
  expect(get(".priority").textContent).toContain("Update Critical dependency");
  expect(get("#actions summary").textContent).toContain("Critical example");
  expect(get("#findings summary").textContent).toContain("Critical example");
  expect(get(".metadata dt").textContent).toBe("Default branch SHA");
  expect(get(".metadata dd").textContent).toBe(receipt.commitSha);
  expect(get(".metadata").textContent).toContain("simulated");
});

it("tracks download retries and closes the stream with a receipt", async () => {
  request.mockResolvedValueOnce(Response.json(download));
  await load();
  const stream = streams[0] as Stream;
  expect(get("#status").textContent).toContain("Downloading");
  expect(get("#content").textContent).not.toMatch(/Semgrep|Trivy|stages/);
  stream.onmessage?.({
    data: JSON.stringify({
      ...download,
      status: "RETRYING",
      nextRetryAt: new Date(Date.now() + 3000),
    }),
  });
  await vi.advanceTimersByTimeAsync(1000);
  expect(get("#content").textContent).toContain("Retry in 2s");
  expect(get("#status").textContent).toContain("retry download");
  stream.onmessage?.({ data: JSON.stringify(receipt) });
  expect(stream.close).toHaveBeenCalledOnce();
  expect(get("#status").textContent).toContain("Download complete");
  expect(get("#content h2").textContent).toBe("Download complete");
  expect(get("#content").textContent).toContain("temporary archive");
  expect(get("#content").textContent).toContain("No scan report");
  expect(get("#content").textContent).not.toContain("Retry");
});

it("restores the commit and compressed size without reconnecting", async () => {
  request.mockResolvedValueOnce(Response.json(receipt));
  await load();
  expect([...document.querySelectorAll("#content dd")].map((node) => node.textContent)).toEqual([
    receipt.commitSha,
    "12,345 bytes",
  ]);
  expect(streams).toHaveLength(0);
});

it("explains download failure without presenting a review", async () => {
  request.mockResolvedValueOnce(
    Response.json({
      ...download,
      status: "FAILED",
      error: { message: "Check public access." },
    }),
  );
  await load();
  expect(get("#status").textContent).toContain("Download failed. Check public access.");
  expect(get("#content").textContent).toContain("Check public access.");
  expect(streams).toHaveLength(0);
});

it("omits the retry limit when stall recovery starts an extra attempt", async () => {
  request.mockResolvedValueOnce(Response.json({ ...active, maxAttempts: 1 }));
  await load();
  expect(get("#content").textContent).toContain("Attempt 1 of 1 ·");
  streams[0]?.onmessage?.({
    data: JSON.stringify({ ...active, attempt: 2, maxAttempts: 1 }),
  });
  expect(get("#content").textContent).toContain("Attempt 2 ·");
});

it("restores progress, counts down retries and closes on failure", async () => {
  request.mockResolvedValueOnce(Response.json(active));
  await load();
  expect(get("main").textContent).toContain("1 of 4");
  expect([...document.querySelectorAll("#content code")].map((node) => node.textContent)).toEqual([
    "Simulated Semgrep · RUNNING",
    "Simulated Trivy · RUNNING",
  ]);
  const stream = streams[0] as Stream;
  stream.onmessage?.({
    data: JSON.stringify({
      ...active,
      status: "RETRYING",
      nextRetryAt: new Date(Date.now() + 3000),
    }),
  });
  expect(get("main").textContent).toContain("Retry in 3s");
  await vi.advanceTimersByTimeAsync(1000);
  expect(get("main").textContent).toContain("Retry in 2s");
  stream.onmessage?.({
    data: JSON.stringify({ ...active, status: "FAILED", error: { message: "Try again later." } }),
  });
  expect(get("main").textContent).toContain("Try again later.");
  expect(stream.close).toHaveBeenCalled();
});
it("resyncs through REST on disconnect and stops on expiry", async () => {
  request
    .mockResolvedValueOnce(Response.json(active))
    .mockResolvedValueOnce(new Response(null, { status: 404 }));
  await load();
  streams[0]?.onerror?.();
  await vi.advanceTimersByTimeAsync(10000);
  expect(streams[0]?.close).toHaveBeenCalled();
  expect(request).toHaveBeenCalledTimes(2);
  expect(get("main").textContent).toContain("expired");
  expect(streams).toHaveLength(1);
});
it("explains exhausted OpenAI quota in the rules-based review", async () => {
  const analysis = { mode: "DETERMINISTIC", reason: "insufficient-quota" };
  request.mockResolvedValueOnce(Response.json({ ...empty, result: { ...empty.result, analysis } }));
  await load();
  expect(get(".mode").textContent).toContain("insufficient-quota");
});

it("distinguishes an empty review from a failed scan", async () => {
  request.mockResolvedValueOnce(Response.json(empty));
  await load();
  expect(get("main").textContent).toContain("No findings in this report.");
  expect(streams).toHaveLength(0);
});
it("links actions to evidence, keeps totals stable and treats AI and report text as plain text", async () => {
  const title = "<img src=x>";
  const review = buildReview(
    (["semgrep", "trivy"] as const).map((source) => ({
      source,
      title,
      description: "Details",
      ruleId: source,
      location: source,
      originalSeverity: "High",
      evidenceRef: source,
      timestamp: createdAt,
    })),
  );
  request.mockResolvedValueOnce(
    Response.json({
      ...empty,
      result: {
        ...empty.result,
        ...review,
        analysis: {
          mode: "AI_ENRICHED",
          model: "model",
          provider: "openai",
          summary: "<script>bad()</script>",
          risks: [],
          actions: [],
        },
      },
    }),
  );
  await load();
  expect(get("main").textContent).toContain(title);
  expect(get("main").textContent).toContain("<script>bad()</script>");
  expect(document.querySelector("main img, main script")).toBeNull();
  const counts = get("#counts").textContent;
  expect(counts).toContain("2");
  get("#actions button").click();
  expect(document.querySelectorAll("#findings details")).toHaveLength(1);
  expect(get("#counts").textContent).toBe(counts);
  get("#clear").click();
  expect(document.querySelectorAll("#findings details")).toHaveLength(2);
});
