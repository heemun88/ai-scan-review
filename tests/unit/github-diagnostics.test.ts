import { expect, it, vi } from "vitest";
import { githubResolver } from "../../src/worker.js";

const context = { scanId: "scan-id", attempt: 2 };
const repository = "secret-marker/repo";
const signal = new AbortController().signal;
it.each([
  [404, {}, "REPOSITORY_INACCESSIBLE"],
  [403, {}, "GITHUB_ACCESS_DENIED"],
  [403, { "x-ratelimit-remaining": "0" }, "GITHUB_RATE_LIMITED"],
  [429, { "retry-after": "3" }, "GITHUB_RATE_LIMITED"],
  [503, {}, "GITHUB_UNAVAILABLE"],
  [409, {}, "GITHUB_CONFLICT"],
  [301, {}, "GITHUB_REDIRECT"],
  [200, {}, "GITHUB_INVALID_RESPONSE"],
] as const)("logs HTTP %i with a safe reason %s", async (status, headers, code) => {
  const log = { info: vi.fn(), warn: vi.fn() };
  const resolve = githubResolver(
    log,
    async () => new Response("secret-marker", { status, headers }),
  );
  await expect(resolve(repository, signal, context)).rejects.toMatchObject({ code });
  expect(log.warn).toHaveBeenCalledWith(
    expect.objectContaining({ ...context, githubStatus: status, code }),
  );
  expect(JSON.stringify(log.warn.mock.calls)).not.toContain("secret-marker");
});
it("distinguishes a missing HTTP response from a successful lookup", async () => {
  const log = { info: vi.fn(), warn: vi.fn() };
  const resolve = githubResolver(log, async () => {
    throw new Error("secret-marker");
  });
  await expect(resolve(repository, signal, context)).rejects.toMatchObject({
    code: "GITHUB_UNAVAILABLE",
  });
  expect(log.warn).toHaveBeenCalledWith(
    expect.objectContaining({ ...context, githubStatus: null }),
  );
  const sha = "a".repeat(40);
  expect(
    await githubResolver(log, async () => Response.json([{ sha }]))(repository, signal, context),
  ).toBe(sha);
  expect(log.info).toHaveBeenCalledWith(expect.objectContaining({ ...context, githubStatus: 200 }));
});
