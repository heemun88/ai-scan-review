import { parseConfig } from "./config/config.js";
import { downloadRepository } from "./infrastructure/github/download.js";

try {
  const [url, ...extra] = process.argv.slice(2);
  if (!url || extra.length)
    throw new Error("Usage: npm run download -- https://github.com/owner/repo");
  const { MAX_REPOSITORY_SIZE_MB, SCAN_TIMEOUT_SECONDS } = process.env;
  const config = parseConfig({ MAX_REPOSITORY_SIZE_MB, SCAN_TIMEOUT_SECONDS }, "worker");
  const result = await downloadRepository(url, {
    maxBytes: config.maxRepositorySizeMb * 1048576,
    timeoutMs: config.scanTimeoutSeconds * 1000,
  });
  console.log(JSON.stringify(result));
} catch (error) {
  console.error(error instanceof Error ? error.message : "Download failed");
  process.exitCode = 1;
}
