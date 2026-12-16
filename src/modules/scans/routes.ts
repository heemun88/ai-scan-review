import type { Static } from "@sinclair/typebox";
import type { FastifyInstance } from "fastify";
import { problem, problemResponse } from "../../infrastructure/http/problem.js";
import { canonicalRepository, isScanId } from "./repository-url.js";
import type { ScanQueue } from "./scan-queue.js";
import { accepted, scanParams, snapshot, submissionBody } from "./schema.js";

export interface ScanRoutes {
  queue: ScanQueue;
  scanAvailable?: boolean;
  submissionLimit?: number;
}

export function registerScanRoutes(
  app: FastifyInstance,
  { queue, scanAvailable = false, submissionLimit = 10 }: ScanRoutes,
) {
  app.post<{ Body: Static<typeof submissionBody> }>(
    "/api/scans",
    {
      config: { rateLimit: { max: submissionLimit, timeWindow: "1 minute" } },
      schema: {
        body: submissionBody,
        response: {
          202: accepted,
          400: problemResponse,
          429: problemResponse,
          503: problemResponse,
        },
      },
    },
    async (request, reply) => {
      const repository = canonicalRepository(request.body.repositoryUrl);
      if (!repository) return problem(reply, "INVALID_REQUEST");
      if (!scanAvailable) return problem(reply, "SCAN_UNAVAILABLE");
      const submission = await queue.submit(repository).catch(() => undefined);
      if (!submission) return problem(reply, "QUEUE_UNAVAILABLE");
      return reply.code(202).header("Location", `/api/scans/${submission.id}`).send(submission);
    },
  );

  app.get<{ Params: Static<typeof scanParams> }>(
    "/api/scans/:id",
    {
      schema: {
        params: scanParams,
        response: {
          200: snapshot,
          400: problemResponse,
          404: problemResponse,
          503: problemResponse,
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      if (!isScanId(id)) return problem(reply, "INVALID_REQUEST");
      const scan = await queue.get(id).catch(() => null);
      if (scan === null) return problem(reply, "QUEUE_UNAVAILABLE");
      if (!scan) return problem(reply, "SCAN_NOT_FOUND");
      return reply.send(scan);
    },
  );
}
