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
const empty = {
  ...active,
  status: "COMPLETED",
  result: {
    ...buildReview([]),
    analysis: { mode: "DETERMINISTIC", reason: "disabled" },
    metadata: {
      origin: "synthetic",
      reviewedAt: createdAt,
      versions: { semgrep: "1", trivy: "2" },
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
async function load(url = path) {
  vi.useFakeTimers();
  dom = new JSDOM(readFileSync("public/index.html", "utf8"), { url: `http://localhost${url}` });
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

it("discloses AI before submission, reports unavailable service and opens the accepted scan", async () => {
  request
    .mockResolvedValueOnce(Response.json({ detail: "Scanning unavailable" }, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ id }, { status: 202 }))
    .mockResolvedValueOnce(Response.json(active));
  await load("/");
  expect(document.body.textContent).toContain("OpenAI");
  const repositoryUrl = "https://github.com/example/repo";
  (get("input") as HTMLInputElement).value = repositoryUrl;
  get("form button").click();
  await vi.advanceTimersByTimeAsync(0);
  expect(get("[role=alert]").textContent).toContain("Scanning unavailable");
  get("form button").click();
  await vi.advanceTimersByTimeAsync(0);
  expect(request).toHaveBeenCalledWith(
    "/api/scans",
    expect.objectContaining({ method: "POST", body: JSON.stringify({ repositoryUrl }) }),
  );
  expect(location.pathname).toBe(path);
  expect(streams[0]?.url).toBe(`/api${path}/events`);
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
    "Semgrep · RUNNING",
    "Trivy · RUNNING",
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
it("distinguishes an empty review from a failed scan", async () => {
  request.mockResolvedValueOnce(Response.json(empty));
  await load();
  expect(get("main").textContent).toContain("No findings reported by these checks.");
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
