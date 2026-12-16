import { setTimeout as delay } from "node:timers/promises";
import { type ApiConfig, loadConfig } from "./config/config.js";
import { buildApp } from "./infrastructure/http/app.js";
import { run } from "./infrastructure/process.js";
import { RedisScanEvents } from "./infrastructure/queue/events.js";
import { RedisScanQueue } from "./infrastructure/queue/queue.js";
import { logger } from "./shared/logging.js";

export async function buildRedisApp(config: ApiConfig, unavailable: () => void) {
  const queue = new RedisScanQueue(config);
  queue.queue.on("error", unavailable);
  const events = new RedisScanEvents(config.redisUrl, unavailable);
  const app = await buildApp({ queue, events });
  app.addHook("onClose", async () => {
    // Bound the wait for QueueEvents that are still establishing their first connection.
    const results = await Promise.race([
      Promise.allSettled([events.close(), queue.close()]),
      delay(1500, undefined, { ref: false }),
    ]);
    if (!results || results.some((result) => result.status === "rejected")) unavailable();
  });
  return app;
}

if (import.meta.main)
  await run("api", async () => {
    const config = loadConfig("api");
    const log = logger("api", config.logLevel);
    const unavailable = () => log.warn({ code: "QUEUE_UNAVAILABLE" });
    const app = await buildRedisApp(config, unavailable);
    app.addHook("onResponse", async (request, reply) => {
      log.info({ requestId: request.id, status: reply.statusCode, durationMs: reply.elapsedTime });
    });
    await app.listen({
      port: config.port,
      host: process.argv.includes("--container") ? "0.0.0.0" : "127.0.0.1",
    });
    log.info("Listening");
    return { close: () => app.close() };
  });
