import { gzipSync } from "node:zlib";

// Preloaded only by the worker process test. Never delegate unknown URLs to fetch.
const sha = "a".repeat(40);
const api = "https://api.github.com/repos/user/secret-marker";
globalThis.fetch = async (url) => {
  if (url === `${api}/commits?per_page=1`) return Response.json([{ sha }]);
  const location = `https://codeload.github.com/user/secret-marker/legacy.tar.gz/${sha}`;
  if (url === `${api}/tarball/${sha}`)
    return new Response(null, { status: 302, headers: { location } });
  if (url === location) return new Response(gzipSync(Buffer.alloc(1024)));
  throw new Error("Unexpected request");
};
