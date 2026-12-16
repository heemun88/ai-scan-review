import { loadConfig } from "./config/config.js";
import { downloadRepository } from "./infrastructure/github/download.js";

const controller = new AbortController();
const cancel = (signal: NodeJS.Signals) => {
  process.exitCode = signal === "SIGINT" ? 130 : 143;
  controller.abort();
};
process.on("SIGINT", cancel);
process.on("SIGTERM", cancel);

try {
  const [url, ...extra] = process.argv.slice(2);
  if (!url || extra.length)
    throw new Error("Usage: npm run download -- https://github.com/owner/repo");
  const config = loadConfig("download");
  const result = await downloadRepository(url, {
    signal: controller.signal,
    maxBytes: config.maxRepositorySizeMb * 1048576,
    timeoutMs: config.scanTimeoutSeconds * 1000,
  });
  console.log(JSON.stringify(result));
} catch (error) {
  console.error(error instanceof Error ? error.message : "Download failed");
  process.exitCode ??= 1;
} finally {
  process.off("SIGINT", cancel);
  process.off("SIGTERM", cancel);
}
