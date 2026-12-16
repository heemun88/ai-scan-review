import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { downloadRepository } from "../../src/infrastructure/github/download.js";

const sha = "a".repeat(40);
const url = "https://github.com/Owner/Project.git";
const target = `https://codeload.github.com/owner/project/legacy.tar.gz/${sha}`;
const contents = gzipSync(Buffer.alloc(1024));
let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "download-test-"));
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

function setup(
  archive = new Response(contents),
  location = target,
  metadata = Response.json([{ sha }]),
) {
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(metadata)
    .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location } }))
    .mockResolvedValueOnce(archive);
  return { request, directory, maxBytes: 1024, timeoutMs: 5000 };
}

it("pins the default branch and keeps a private gzip archive", async () => {
  const options = setup();
  const result = await downloadRepository(url, options);
  expect(result.sha).toBe(sha);
  expect(options.request.mock.calls.map(([endpoint]) => String(endpoint))).toEqual([
    "https://api.github.com/repos/owner/project/commits?per_page=1",
    `https://api.github.com/repos/owner/project/tarball/${sha}`,
    target,
  ]);
  for (const [, init] of options.request.mock.calls) expect(init?.redirect).toBe("manual");
  expect(dirname(dirname(result.path))).toBe(directory);
  expect((await stat(dirname(result.path))).mode & 0o077).toBe(0);
  expect(await readFile(result.path)).toEqual(contents);
});

it("rejects invalid URLs before making requests", async () => {
  const options = setup();
  await expect(downloadRepository(`${url}/issues`, options)).rejects.toThrow(/URL/);
  expect(options.request).not.toHaveBeenCalled();
});

it.each([
  "http://codeload.github.com",
  "https://codeload.github.com.example",
  "https://user@codeload.github.com",
  "https://codeload.github.com:444",
])("rejects %s", async (location) => {
  const options = setup(undefined, location);
  await expect(downloadRepository(url, options)).rejects.toThrow();
  expect(options.request).toHaveBeenCalledTimes(2);
});

it.each([
  Response.json([{ sha: "bad" }]),
  Response.json([{ sha, extra: "x".repeat(1048576) }]),
  Response.redirect(target),
])("requires bounded commit metadata %#", async (metadata) => {
  const options = setup(undefined, undefined, metadata);
  await expect(downloadRepository(url, options)).rejects.toThrow();
  expect(options.request).toHaveBeenCalledTimes(1);
});

it.each([
  Response.redirect(target),
  new Response(contents.subarray(0, -2)),
  new Response(gzipSync(Buffer.alloc(1024), { level: 0 })),
  new Response(gzipSync(Buffer.alloc(1025))),
  new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(contents);
        controller.error(new Error("secret"));
      },
    }),
  ),
])("cleans up after invalid, oversized or interrupted downloads %#", async (archive) => {
  const options = setup(archive);
  await expect(downloadRepository(url, options)).rejects.toThrow(/download|archive|limit/i);
  expect(await readdir(directory)).toEqual([]);
});

it("cancels stalled streams and removes partial files", async () => {
  const options = setup(
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(contents);
        },
      }),
    ),
  );
  await expect(downloadRepository(url, { ...options, timeoutMs: 50 })).rejects.toThrow(/time/i);
  expect(await readdir(directory)).toEqual([]);
});

it("cancels the stream and removes a partially written archive on external abort", async () => {
  const controller = new AbortController();
  const cancel = vi.fn();
  const options = setup(
    new Response(
      new ReadableStream({
        start(stream) {
          stream.enqueue(contents);
        },
        cancel,
      }),
    ),
  );
  const download = downloadRepository(url, {
    ...options,
    signal: controller.signal,
    timeoutMs: 2000,
  });
  await vi.waitFor(async () => {
    const [folder] = await readdir(directory);
    if (!folder) throw new Error("Waiting for temporary directory");
    expect(await readFile(join(directory, folder, "source.tar.gz"))).toEqual(contents);
  });
  controller.abort();
  await expect(download).rejects.toThrow(/cancelled/i);
  expect(cancel).toHaveBeenCalledOnce();
  expect(await readdir(directory)).toEqual([]);
});

it.each([
  ["1800000060", 59500],
  ["1799999999", 0],
  ["invalid", 0],
  ["9999999999", 2147483647],
] as const)("bounds GitHub's exhausted quota reset %s", async (reset, retryAfterMs) => {
  const now = vi.spyOn(Date, "now").mockReturnValue(1800000000500);
  try {
    const metadata = new Response(null, {
      status: 403,
      headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": reset },
    });
    await expect(downloadRepository(url, setup(undefined, target, metadata))).rejects.toMatchObject(
      {
        kind: "transient",
        retryAfterMs,
      },
    );
  } finally {
    now.mockRestore();
  }
});
