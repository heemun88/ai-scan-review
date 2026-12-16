import { setTimeout as delay } from "node:timers/promises";
import { loadConfig } from "./config/config.js";
import { buildApp } from "./infrastructure/http/app.js";
import { run } from "./infrastructure/process.js";
import { RedisScanEvents } from "./infrastructure/queue/events.js";
import { RedisScanQueue } from "./infrastructure/queue/queue.js";
import { logger } from "./shared/logging.js";

if (import.meta.main)
  await run("api", async () => {
    const config = loadConfig("api");
    const log = logger("api", config.logLevel);
    const unavailable = () => log.warn({ code: "QUEUE_UNAVAILABLE" });
    const queue = new RedisScanQueue(config, "download");
    queue.queue.on("error", unavailable);
    const events = new RedisScanEvents(config.redisUrl, unavailable);
    const app = await buildApp({ queue, events });
    app.addHook("onResponse", async (request, reply) => {
      log.info({ requestId: request.id, status: reply.statusCode, durationMs: reply.elapsedTime });
    });
    await app.listen({
      port: config.port,
      host: process.argv.includes("--container") ? "0.0.0.0" : "127.0.0.1",
    });
    log.info("Listening");
    return {
      async close() {
        try {
          await app.close();
        } finally {
          // QueueEvents may still be awaiting its first Redis connection.
          // Bound that wait after HTTP drains, then exit to release any pending socket.
          const results = await Promise.race([
            Promise.allSettled([events.close(), queue.close()]),
            delay(1500, undefined, { ref: false }),
          ]);
          if (!results || results.some((result) => result.status === "rejected")) unavailable();
        }
      },
    };
  });
