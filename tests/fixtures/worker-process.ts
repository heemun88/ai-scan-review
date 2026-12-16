import { parseConfig } from "../../src/config/config.js";
import { createScanWorker } from "../../src/infrastructure/queue/worker.js";
import { pair, sha } from "./input.js";

const block = process.argv[2] === "block";
const config = parseConfig(
  { REDIS_URL: process.env.REDIS_URL, AI_ENABLED: "false", SCAN_MAX_RETRIES: "0" },
  "worker",
);
const worker = createScanWorker(
  config,
  {
    async resolve() {
      return block ? sha : "b".repeat(40);
    },
    async reports(context) {
      if (block) {
        process.send?.("barrier");
        await new Promise<void>(() => {});
      }
      return pair(context);
    },
  },
  undefined,
  { lockDuration: 1000, stalledInterval: 500 },
);
worker.on("completed", async () => {
  await worker.close();
  process.disconnect();
});
