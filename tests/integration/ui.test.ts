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

it("explains download only before submission and opens the accepted job after a service error", async () => {
  request
    .mockResolvedValueOnce(Response.json({ detail: "Queue unavailable" }, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ id }, { status: 202 }))
    .mockResolvedValueOnce(Response.json({ ...download, status: "QUEUED", attempt: 0 }));
  await load("/");
  expect(get("#home").textContent).toContain("Download only");
  expect(get("#home").textContent).toContain("No security scan");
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
  expect(get("#content").textContent).toContain("Download queued");
  expect(get("#content").textContent).not.toMatch(/Attempt 0|Semgrep|Trivy|stages/);
  expect(streams[0]?.url).toBe(`/api${path}/events`);
});

it("keeps the synthetic review preview distinct from the download form", async () => {
  await load("/", true);
  expect(get("#home").textContent).toContain("Synthetic preview");
  expect(get("#home").textContent).toContain("Semgrep and Trivy");
  expect(get("#home").textContent).not.toContain("Download only");
  expect(document.querySelector("#demo")).toBeNull();
});

it.each(["demo-markers", "demo-clean"])(
  "runs %s independently of GitHub and streams the review",
  async (fixture) => {
    const repository = `synthetic:${fixture}`;
    request
      .mockResolvedValueOnce(Response.json({ detail: "Demo unavailable" }, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ id }, { status: 202 }))
      .mockResolvedValueOnce(Response.json({ ...active, repository }));
    await load("/");
    expect(get("#demo").textContent).toContain("toy markers only");
    (get("#repository") as HTMLInputElement).value = "invalid";
    (get("#fixture") as HTMLSelectElement).value = fixture;
    get("#demo button").click();
    expect((get("#download button") as HTMLButtonElement).disabled).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(get("#demo-error").textContent).toBe("Demo unavailable");
    expect(get("#error").textContent).toBe("");
    get("#demo button").click();
    await vi.advanceTimersByTimeAsync(0);
    expect(request).toHaveBeenNthCalledWith(
      2,
      "/api/demos",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ fixture }) }),
    );
    expect(location.pathname).toBe(path);
    expect(get("#repo").textContent).toBe(repository);
    expect(get("#content").textContent).toContain("Synthetic verification");
    const stream = streams[0] as Stream;
    expect(stream.url).toBe(`/api${path}/events`);
    stream.onmessage?.({
      data: JSON.stringify({ ...empty, repository, commitSha: receipt.commitSha }),
    });
    expect(stream.close).toHaveBeenCalledOnce();
    expect(get("#content").textContent).toContain("toy markers");
    expect(get(".metadata dt").textContent).toBe("Fixture fingerprint");
    expect(get(".metadata dd").textContent).toBe(receipt.commitSha);
  },
);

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
