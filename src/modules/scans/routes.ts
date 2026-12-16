import type { Static } from "@sinclair/typebox";
import type { FastifyInstance, FastifyReply } from "fastify";
import { problem, problemResponse } from "../../infrastructure/http/problem.js";
import { canonicalRepository, isScanId } from "./repository-url.js";
import type { ScanQueue } from "./scan-queue.js";
import { accepted, demoBody, scanParams, snapshot, submissionBody } from "./schema.js";

export interface ScanRoutes {
  queue: ScanQueue;
  demoQueue?: ScanQueue;
  scanAvailable?: boolean;
  submissionLimit?: number;
}

export function registerScanRoutes(
  app: FastifyInstance,
  { queue, demoQueue, scanAvailable = true, submissionLimit = 10 }: ScanRoutes,
) {
  const config = { rateLimit: { max: submissionLimit, timeWindow: "1 minute" } };
  const response = {
    202: accepted,
    400: problemResponse,
    429: problemResponse,
    503: problemResponse,
  };
  async function submit(reply: FastifyReply, target: ScanQueue, repository: string) {
    const submission = await target.submit(repository).catch(() => undefined);
    if (!submission) return problem(reply, "QUEUE_UNAVAILABLE");
    return reply.code(202).header("Location", `/api/scans/${submission.id}`).send(submission);
  }

  if (demoQueue) {
    app.post<{ Body: Static<typeof demoBody> }>(
      "/api/demos",
      { config, schema: { body: demoBody, response } },
      (request, reply) => submit(reply, demoQueue, `synthetic:${request.body.fixture}`),
    );
  }

  app.post<{ Body: Static<typeof submissionBody> }>(
    "/api/scans",
    { config, schema: { body: submissionBody, response } },
    async (request, reply) => {
      const repository = canonicalRepository(request.body.repositoryUrl);
      if (!repository) return problem(reply, "INVALID_REQUEST");
      if (!scanAvailable) return problem(reply, "SCAN_UNAVAILABLE");
      return submit(reply, queue, repository);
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
