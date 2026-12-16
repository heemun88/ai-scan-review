import { setTimeout as delay } from "node:timers/promises";
import { type ApiConfig, loadConfig } from "./config/config.js";
import { buildApp } from "./infrastructure/http/app.js";
import { run } from "./infrastructure/process.js";
import { RedisScanEvents } from "./infrastructure/queue/events.js";
import { RedisScanQueue } from "./infrastructure/queue/queue.js";
import { logger } from "./shared/logging.js";

export async function buildRedisApp(config: ApiConfig, unavailable: () => void) {
  const scans = new RedisScanQueue(config, "download");
  const demoQueue = new RedisScanQueue(config, "demo");
  scans.queue.on("error", unavailable);
  demoQueue.queue.on("error", unavailable);
  const scansEvents = new RedisScanEvents(config.redisUrl, unavailable);
  const demoEvents = new RedisScanEvents(config.redisUrl, unavailable, "demo");
  const app = await buildApp({
    queue: {
      submit: (repository) => scans.submit(repository),
      get: async (id) => (await scans.get(id)) ?? demoQueue.get(id),
      ready: async () => (await scans.ready()) && demoQueue.ready(),
    },
    demoQueue,
    events: {
      subscribe(id, refresh) {
        const unsubscribeScans = scansEvents.subscribe(id, refresh);
        const unsubscribeDemos = demoEvents.subscribe(id, refresh);
        return () => {
          unsubscribeScans();
          unsubscribeDemos();
        };
      },
    },
  });
  app.addHook("onClose", async () => {
    // Bound the wait for QueueEvents that are still establishing their first connection.
    const results = await Promise.race([
      Promise.allSettled([
        scansEvents.close(),
        demoEvents.close(),
        scans.close(),
        demoQueue.close(),
      ]),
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
