import { logger } from "../shared/logging.js";

export async function run(
  role: "api" | "worker",
  start: () => Promise<{ close(): Promise<unknown> }>,
) {
  const log = logger(role);
  try {
    const runtime = await start();
    let closing = false;
    const shutdown = async () => {
      if (closing) return;
      closing = true;
      const timer = setTimeout(() => {
        log.error({ code: "SHUTDOWN_TIMEOUT" });
        process.exit(1);
      }, 5000);
      try {
        await runtime.close();
        clearTimeout(timer);
        process.exit(0);
      } catch {
        log.error({ code: "SHUTDOWN_FAILED" });
        process.exit(1);
      }
    };
    process.on("SIGTERM", shutdown);
    process.on("SIGINT", shutdown);
  } catch {
    log.fatal({ code: "STARTUP_FAILED" });
    process.exit(1);
  }
}
