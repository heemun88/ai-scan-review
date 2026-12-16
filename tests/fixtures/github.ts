// Preloaded only by the worker process test. Never delegate unknown URLs to fetch.
const sha = "a".repeat(40);
const api = "https://api.github.com/repos/user/secret-marker";
globalThis.fetch = async (url) => {
  if (url === `${api}/commits?per_page=1`) return Response.json([{ sha }]);
  throw new Error("Unexpected request");
};
