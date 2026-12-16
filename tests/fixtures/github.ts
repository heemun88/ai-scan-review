import { gzipSync } from "node:zlib";

// Preloaded only by the worker process test. Never delegate unknown URLs to fetch.
const sha = "a".repeat(40);
const api = "https://api.github.com/repos/user/secret-marker";
const target = `https://codeload.github.com/user/secret-marker/legacy.tar.gz/${sha}`;
globalThis.fetch = async (url) => {
  if (url === `${api}/commits?per_page=1`) return Response.json([{ sha }]);
  if (url === `${api}/tarball/${sha}`) return Response.redirect(target);
  if (url === target) return new Response(gzipSync("secret-marker"));
  throw new Error("Unexpected request");
};
