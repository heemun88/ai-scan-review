import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import rateLimit from "@fastify/rate-limit";
import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";
import { Type } from "@sinclair/typebox";
import Fastify, { type FastifyBaseLogger, LogController } from "fastify";
import { registerScanRoutes, type ScanRoutes } from "../../modules/scans/index.js";
import { problem, problemResponse } from "./problem.js";
import { registerStreams, type StreamOptions } from "./sse.js";

export interface AppOptions extends ScanRoutes, StreamOptions {
  logger?: FastifyBaseLogger;
}
export async function buildApp(options: AppOptions) {
  const app = Fastify({
    loggerInstance: options.logger,
    logController: new LogController({ disableRequestLogging: true }),
    genReqId: () => randomUUID(),
    requestIdHeader: false,
    ajv: { customOptions: { removeAdditional: false, coerceTypes: false } },
  });
  app.addHook("onRequest", async (request, reply) => {
    reply.header("x-request-id", request.id);
  });
  app.setNotFoundHandler((_request, reply) => problem(reply, "NOT_FOUND"));
  app.setErrorHandler((error: Error & { statusCode?: number }, _request, reply) => {
    const status = error.statusCode ?? 500;
    if (status === 429) return problem(reply, "RATE_LIMITED");
    return problem(reply, status >= 400 && status < 500 ? "INVALID_REQUEST" : "INTERNAL_ERROR");
  });
  await app.register(swagger, {
    openapi: { openapi: "3.1.0", info: { title: "Scan Review", version: "0.1.0" } },
  });
  await app.register(swaggerUi, { routePrefix: "/docs" });
  await app.register(rateLimit, { global: false });
  app.get(
    "/health",
    {
      schema: {
        response: { 200: Type.Object({ status: Type.Literal("ok") }), 503: problemResponse },
      },
    },
    async (_request, reply) => {
      if (!(await options.queue.ready().catch(() => false)))
        return problem(reply, "QUEUE_UNAVAILABLE");
      return { status: "ok" };
    },
  );
  for (const [file, type, paths] of [
    ["index.html", "text/html", ["/", "/scans/:id"]],
    ["styles.css", "text/css", ["/styles.css"]],
    ["app.js", "text/javascript", ["/app.js"]],
    ["review.js", "text/javascript", ["/review.js"]],
  ] as const) {
    const content = await readFile(`public/${file}`, "utf8");
    for (const path of paths) {
      app.get(path, { schema: { hide: true } }, (_request, reply) =>
        reply.type(`${type}; charset=utf-8`).send(content),
      );
    }
  }
  registerScanRoutes(app, options);
  registerStreams(app, options);
  return app;
}
