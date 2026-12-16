import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { buildApp } from "../../src/infrastructure/http/app.js";
import { buildReview } from "../../src/modules/review/index.js";
import {
  failureMessages,
  type ScanQueue,
  type ScanSnapshot,
} from "../../src/modules/scans/index.js";

const id = randomUUID();
const path = `/api/scans/${id}`;
const request = {
  method: "POST",
  url: "/api/scans",
  payload: { repositoryUrl: "https://github.com/Test/Repo.git" },
} as const;
const createdAt = new Date().toISOString();
const base = {
  id,
  repository: "test/repo",
  createdAt,
  attempt: 1,
  maxAttempts: 3,
  stage: "Scanning",
  sources: { semgrep: "COMPLETED", trivy: "FAILED" },
  completedStages: 1,
} as const;
const failed = {
  ...base,
  status: "FAILED",
  finishedAt: createdAt,
  error: { code: "SCAN_FAILED", message: failureMessages.SCAN_FAILED },
} as const;
const submit = vi.fn<ScanQueue["submit"]>();
const get = vi.fn<ScanQueue["get"]>();
const ready = vi.fn<ScanQueue["ready"]>();
const queue = { submit, get, ready };
let app: Awaited<ReturnType<typeof buildApp>>;
afterEach(async () => {
  await app?.close();
  vi.resetAllMocks();
});

function problem(
  response: { body: string; statusCode: number; headers: Record<string, unknown> },
  status: number,
  code: string,
) {
  expect(response.statusCode).toBe(status);
  expect(response.headers["content-type"]).toMatch(/^application\/problem\+json/);
  expect(response.body).not.toContain("secret");
  expect(JSON.parse(response.body)).toEqual({
    status,
    code,
    type: expect.any(String),
    title: expect.any(String),
    detail: expect.any(String),
    instance: expect.any(String),
    requestId: response.headers["x-request-id"],
  });
}

it("returns the winning job and Location, limits submissions only and serves terminal failures", async () => {
  app = await buildApp({ queue, submissionLimit: 1 });
  const winning = { id, deduplicated: true, status: "RUNNING" } as const;
  submit.mockResolvedValue(winning);
  const accepted = await app.inject(request);
  expect(accepted.statusCode).toBe(202);
  expect(accepted.headers.location).toBe(path);
  expect(accepted.json()).toEqual(winning);
  expect(submit).toHaveBeenCalledWith("test/repo");
  problem(await app.inject(request), 429, "RATE_LIMITED");
  expect(submit).toHaveBeenCalledTimes(1);
  get.mockResolvedValue({ ...failed, ...{ stack: "secret" } });
  const response = await app.inject(path);
  expect(response.statusCode).toBe(200);
  expect(response.json()).toEqual(failed);
});

it("preserves completed metadata and review fields while removing private properties", async () => {
  app = await buildApp({ queue });
  const snapshot: ScanSnapshot = {
    ...base,
    status: "COMPLETED",
    finishedAt: createdAt,
    result: {
      ...buildReview([]),
      metadata: {
        versions: { semgrep: "1", trivy: "2" },
        timestamps: { semgrep: createdAt, trivy: createdAt },
        origin: "test",
        reviewedAt: createdAt,
      },
      analysis: { mode: "DETERMINISTIC", reason: "disabled" },
    },
  };
  get.mockResolvedValue({ ...snapshot, result: { ...snapshot.result, ...{ raw: "secret" } } });
  expect((await app.inject(path)).json()).toEqual(snapshot);
});

it("rejects malformed, unsupported and unavailable submissions without dispatching", async () => {
  app = await buildApp({ queue, scanAvailable: false });
  for (const payload of [
    {},
    { repositoryUrl: ["secret"] },
    { ...request.payload, branch: "secret" },
    { repositoryUrl: "https://secret.com/test/repo" },
  ]) {
    problem(await app.inject({ ...request, payload }), 400, "INVALID_REQUEST");
  }
  problem(
    await app.inject({
      ...request,
      payload: "{secret",
      headers: { "content-type": "application/json" },
    }),
    400,
    "INVALID_REQUEST",
  );
  problem(await app.inject(request), 503, "SCAN_UNAVAILABLE");
  expect(submit).not.toHaveBeenCalled();
  problem(await app.inject("/api/scans/secret"), 400, "INVALID_REQUEST");
  expect(get).not.toHaveBeenCalled();
  get.mockResolvedValue(undefined);
  problem(await app.inject(path), 404, "SCAN_NOT_FOUND");
});

it("reflects queue readiness and conceals queue exceptions", async () => {
  app = await buildApp({ queue, scanAvailable: true });
  ready.mockResolvedValueOnce(true).mockResolvedValue(false);
  expect((await app.inject("/health")).statusCode).toBe(200);
  problem(await app.inject("/health"), 503, "QUEUE_UNAVAILABLE");
  get.mockRejectedValue(new Error("secret"));
  submit.mockRejectedValue(new Error("secret"));
  problem(await app.inject(path), 503, "QUEUE_UNAVAILABLE");
  problem(await app.inject(request), 503, "QUEUE_UNAVAILABLE");
});

it("serves generated OpenAPI and Swagger UI", async () => {
  app = await buildApp({ queue });
  const docs = await app.inject("/docs");
  const ui = docs.statusCode === 302 ? await app.inject("/docs/") : docs;
  expect(ui.headers["content-type"]).toContain("text/html");
  const spec = await app.inject("/docs/json");
  expect(spec.headers["content-type"]).toContain("application/json");
  const { paths } = spec.json();
  expect(paths["/health"].get).toBeDefined();
  const post = paths["/api/scans"].post;
  expect(post.requestBody.content["application/json"].schema.required).toContain("repositoryUrl");
  expect(post.responses[202].content["application/json"].schema.required).toContain("id");
  expect(
    paths["/api/scans/{id}"].get.responses[404].content["application/problem+json"],
  ).toBeDefined();
});
