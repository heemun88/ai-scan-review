import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Transform, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { ReadableStream } from "node:stream/web";
import { createGunzip } from "node:zlib";
import { maxTimerMs } from "../../config/config.schema.js";
import { canonicalRepository } from "../../modules/scans/repository-url.js";

interface DownloadOptions {
  request?: typeof fetch;
  directory?: string;
  maxBytes: number;
  timeoutMs: number;
  signal?: AbortSignal;
  commitSha?: string;
  pin?: (sha: string) => Promise<void>;
}

export class DownloadError extends Error {
  constructor(
    message: string,
    readonly kind: "invalid" | "transient" | "inaccessible" | "size" = "invalid",
    readonly retryAfterMs = 0,
  ) {
    super(message);
  }
}

function httpError(response: Response) {
  const { status, headers } = response;
  const seconds = Number(headers.get("retry-after"));
  const exhausted = headers.get("x-ratelimit-remaining") === "0";
  const limited = status === 403 && (headers.has("retry-after") || exhausted);
  if (limited || status === 429 || status === 408 || status >= 500) {
    const reset = Number(headers.get("x-ratelimit-reset"));
    const resetDelay = exhausted && Number.isSafeInteger(reset) ? reset * 1000 - Date.now() : 0;
    const retryDelay = Number.isFinite(seconds) ? seconds * 1000 : 0;
    const retryAfterMs = Math.min(maxTimerMs, Math.max(0, retryDelay, resetDelay));
    return new DownloadError("GitHub download unavailable", "transient", retryAfterMs);
  }
  return new DownloadError(
    `GitHub download failed (HTTP ${status})`,
    status >= 400 ? "inaccessible" : "invalid",
  );
}

function limit(bytes: number) {
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      bytes -= chunk.length;
      if (bytes < 0) return done(new DownloadError("Download exceeded size limit", "size"));
      done(null, chunk);
    },
  });
}

async function body(response: Response) {
  if (response.status !== 200 || !(response.body instanceof ReadableStream)) {
    await response.body?.cancel();
    throw httpError(response);
  }
  return Readable.fromWeb(response.body);
}

async function commit(response: Response, signal: AbortSignal) {
  const chunks: Buffer[] = [];
  await pipeline(
    await body(response),
    limit(1024 * 1024),
    new Writable({
      write(chunk: Buffer, _encoding, done) {
        chunks.push(chunk);
        done();
      },
    }),
    { signal },
  );
  const data: unknown = JSON.parse(Buffer.concat(chunks).toString());
  const sha: unknown = Array.isArray(data) ? data[0]?.sha : undefined;
  if (typeof sha !== "string" || !/^[0-9a-f]{40}$/.test(sha))
    throw new DownloadError("Invalid GitHub commit");
  return sha;
}

async function archiveUrl(response: Response) {
  await response.body?.cancel();
  if (response.status !== 302) throw httpError(response);
  const url = URL.parse(response.headers.get("location") ?? "");
  if (
    url?.origin !== "https://codeload.github.com" ||
    url.protocol !== "https:" ||
    url.username ||
    url.password
  )
    throw new DownloadError("Invalid archive redirect");
  return url.href;
}

function githubClient(url: string, signal: AbortSignal, request: typeof fetch) {
  const repository = canonicalRepository(url);
  if (!repository) throw new DownloadError("Invalid GitHub repository URL");
  const api = `https://api.github.com/repos/${repository}`;
  const get = async (endpoint: string) => {
    signal.throwIfAborted();
    try {
      return await request(endpoint, {
        redirect: "manual",
        signal,
        credentials: "omit",
        headers: { "User-Agent": "ai-scan-review" },
      });
    } catch {
      throw new DownloadError("GitHub download unavailable", "transient");
    }
  };
  return {
    api,
    get,
    async resolve() {
      try {
        return await commit(await get(`${api}/commits?per_page=1`), signal);
      } catch (error) {
        if (error instanceof DownloadError) throw error;
        if (error instanceof SyntaxError) throw new DownloadError("Invalid GitHub commit");
        throw new DownloadError("GitHub metadata interrupted", "transient");
      }
    },
  };
}

export function resolveCommit(url: string, signal: AbortSignal, request = fetch) {
  return githubClient(url, signal, request).resolve();
}

export async function downloadRepository(
  url: string,
  {
    request = fetch,
    directory = tmpdir(),
    maxBytes,
    timeoutMs,
    signal: external,
    commitSha,
    pin,
  }: DownloadOptions,
) {
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = external ? AbortSignal.any([external, timeout]) : timeout;
  const { api, get, resolve } = githubClient(url, signal, request);
  if (commitSha !== undefined && !/^[0-9a-f]{40}$/.test(commitSha))
    throw new DownloadError("Invalid GitHub commit");
  let folder: string | undefined;
  try {
    const sha = commitSha ?? (await resolve());
    if (!commitSha) await pin?.(sha);
    const target = await archiveUrl(await get(`${api}/tarball/${sha}`));
    folder = await mkdtemp(join(directory, "github-download-"));
    const path = join(folder, "source.tar.gz");
    await pipeline(
      await body(await get(target)),
      limit(maxBytes),
      createWriteStream(path, { flags: "wx", mode: 0o600 }),
      { signal },
    );
    // Verify the gzip checksum and expanded size without writing expanded data.
    await pipeline(
      createReadStream(path),
      createGunzip(),
      limit(maxBytes),
      new Writable({
        write(_chunk, _encoding, done) {
          done();
        },
      }),
      { signal },
    );
    return { sha, path };
  } catch (error) {
    if (folder) await rm(folder, { recursive: true, force: true });
    if (signal.aborted)
      throw new DownloadError(
        signal.reason === timeout.reason ? "Download timed out" : "Download cancelled",
        "transient",
      );
    if (error instanceof DownloadError) throw error;
    if (
      error instanceof TypeError ||
      (error instanceof Error && "code" in error && error.code === "ECONNRESET")
    )
      throw new DownloadError("GitHub download interrupted", "transient");
    throw new DownloadError("Download failed or invalid gzip archive");
  }
}
