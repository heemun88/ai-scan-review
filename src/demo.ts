import { loadConfig } from "./config/config.js";
import { demoInput } from "./infrastructure/demo-input.js";
import { createOpenAIProvider } from "./infrastructure/openai/provider.js";
import { run } from "./infrastructure/process.js";
import { createJobWorker } from "./infrastructure/queue/worker.js";
import { processScan } from "./modules/scans/index.js";
import { logger } from "./shared/logging.js";

if (import.meta.main)
  await run("worker", async () => {
    const config = loadConfig("worker");
    const log = logger("worker", config.logLevel);
    const input = demoInput(config.maxReportBytes);
    const provider =
      config.aiEnabled && config.openaiApiKey
        ? createOpenAIProvider(config.openaiApiKey)
        : undefined;
    const worker = createJobWorker(config, "demo", (attempt) =>
      processScan(config, attempt, input, provider),
    );
    worker.on("error", () => log.warn({ code: "QUEUE_UNAVAILABLE" }));
    worker.on("failed", (job) => log.warn({ code: "DEMO_FAILED", scanId: job?.id }));
    return { close: () => worker.close() };
  });
