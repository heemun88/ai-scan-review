import { type Static, Type } from "@sinclair/typebox";
import type { FastifyInstance, FastifyReply } from "fastify";
import {
  isScanId,
  type ScanEventSource,
  type ScanQueue,
  scanParams,
  snapshot,
} from "../../modules/scans/index.js";
import { problem, problemResponse } from "./problem.js";

export interface StreamOptions {
  queue: ScanQueue;
  events?: ScanEventSource;
  heartbeatMs?: number;
  reconcileMs?: number;
}

function watch(
  id: string,
  serialize: (value: Record<string, unknown>) => string,
  remove: () => void,
  { queue, events, heartbeatMs = 15000, reconcileMs = 5000 }: StreamOptions,
) {
  const clients = new Set<FastifyReply>();
  let reading = false;
  let pending = false;
  const unsubscribe = events?.subscribe(id, refresh);
  const reconcile = setInterval(refresh, reconcileMs);
  const heartbeat = setInterval(() => {
    for (const { raw } of clients) {
      if (raw.headersSent && !raw.writableNeedDrain) raw.write(": heartbeat\n\n");
    }
  }, heartbeatMs);

  function detach(reply: FastifyReply) {
    if (!clients.delete(reply) || clients.size) return;
    clearInterval(reconcile);
    clearInterval(heartbeat);
    unsubscribe?.();
    remove();
  }

  function close(
    code: "QUEUE_UNAVAILABLE" | "SCAN_NOT_FOUND" | "INTERNAL_ERROR" = "QUEUE_UNAVAILABLE",
  ) {
    for (const reply of clients) {
      detach(reply);
      if (reply.raw.headersSent) reply.raw.end();
      else problem(reply, code);
    }
  }

  async function refresh() {
    if (reading) {
      pending = true;
      return;
    }
    reading = true;
    try {
      do {
        pending = false;
        // A client joining during this read gets its own fresh read on the next pass.
        const recipients = [...clients];
        const scan = await queue.get(id).catch(() => null);
        if (!clients.size) return;
        if (!scan) return close(scan === null ? "QUEUE_UNAVAILABLE" : "SCAN_NOT_FOUND");
        const terminal =
          scan.status === "DOWNLOADED" || scan.status === "FAILED" || scan.status === "COMPLETED";
        const frame = `data: ${serialize({ ...scan })}\n\n`;
        for (const reply of terminal ? clients : recipients) {
          if (!clients.has(reply)) continue;
          const { raw } = reply;
          if (!raw.headersSent) {
            reply.hijack();
            raw.writeHead(200, {
              "Content-Type": "text/event-stream",
              "Cache-Control": "no-cache, no-transform",
              "X-Request-Id": reply.request.id,
            });
          }
          if (terminal) {
            detach(reply);
            raw.end(frame);
          } else if (!raw.writableNeedDrain) raw.write(frame);
        }
      } while (pending && clients.size);
    } catch {
      close("INTERNAL_ERROR");
    } finally {
      reading = false;
    }
  }

  return {
    add(reply: FastifyReply) {
      clients.add(reply);
      reply.raw.once("close", () => detach(reply));
      void refresh();
    },
    close,
  };
}

export function registerStreams(app: FastifyInstance, options: StreamOptions) {
  const streams = new Map<string, ReturnType<typeof watch>>();
  app.addHook("preClose", async () => {
    for (const stream of streams.values()) stream.close();
  });
  app.get<{ Params: Static<typeof scanParams> }>(
    "/api/scans/:id/events",
    {
      exposeHeadRoute: false,
      schema: {
        params: scanParams,
        response: {
          200: {
            content: {
              "text/event-stream": {
                schema: Type.String({
                  description: "Each data frame contains one JSON scan snapshot.",
                }),
              },
            },
          },
          400: problemResponse,
          404: problemResponse,
          503: problemResponse,
        },
      },
    },
    (request, reply) => {
      const { id } = request.params;
      if (!isScanId(id)) return problem(reply, "INVALID_REQUEST");
      let stream = streams.get(id);
      if (!stream) {
        stream = watch(
          id,
          reply.compileSerializationSchema(snapshot),
          () => streams.delete(id),
          options,
        );
        streams.set(id, stream);
      }
      stream.add(reply);
    },
  );
}
