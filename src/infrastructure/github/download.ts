import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Transform, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { ReadableStream } from "node:stream/web";
import { createGunzip } from "node:zlib";
import { canonicalRepository } from "../../modules/scans/repository-url.js";

interface DownloadOptions {
  request?: typeof fetch;
  directory?: string;
  maxBytes: number;
  timeoutMs: number;
  signal?: AbortSignal;
}

class DownloadError extends Error {}

function limit(bytes: number) {
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      bytes -= chunk.length;
      if (bytes < 0) return done(new DownloadError("Download exceeded size limit"));
      done(null, chunk);
    },
  });
}

async function body(response: Response) {
  if (response.status !== 200 || !(response.body instanceof ReadableStream)) {
    await response.body?.cancel();
    throw new DownloadError(`GitHub download failed (HTTP ${response.status})`);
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
  const url = URL.parse(response.headers.get("location") ?? "");
  if (
    response.status !== 302 ||
    url?.origin !== "https://codeload.github.com" ||
    url.protocol !== "https:" ||
    url.username ||
    url.password
  )
    throw new DownloadError("Invalid archive redirect");
  return url.href;
}

export async function downloadRepository(
  url: string,
  { request = fetch, directory = tmpdir(), maxBytes, timeoutMs, signal: external }: DownloadOptions,
) {
  const repository = canonicalRepository(url);
  if (!repository) throw new DownloadError("Invalid GitHub repository URL");
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = external ? AbortSignal.any([external, timeout]) : timeout;
  const api = `https://api.github.com/repos/${repository}`;
  const get = (endpoint: string) =>
    request(endpoint, {
      redirect: "manual",
      signal,
      credentials: "omit",
      headers: { "User-Agent": "ai-scan-review" },
    });
  let folder: string | undefined;
  try {
    const sha = await commit(await get(`${api}/commits?per_page=1`), signal);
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
      );
    if (error instanceof DownloadError) throw error;
    throw new DownloadError("Download failed or invalid gzip archive");
  }
}
