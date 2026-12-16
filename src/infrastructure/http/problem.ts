import { STATUS_CODES } from "node:http";
import { Type } from "@sinclair/typebox";
import type { FastifyReply } from "fastify";

const problems = {
  INVALID_REQUEST: [400, "Provide a valid scan ID or a public HTTPS GitHub repository URL."],
  SCAN_NOT_FOUND: [404, "This scan does not exist or has expired."],
  NOT_FOUND: [404, "The requested resource does not exist."],
  RATE_LIMITED: [429, "Too many submissions. Try again later."],
  QUEUE_UNAVAILABLE: [503, "The scan queue is unavailable. Try again later."],
  SCAN_UNAVAILABLE: [503, "Live repository scanning is unavailable in this build."],
  INTERNAL_ERROR: [500, "Unable to complete the request."],
} as const;
type Code = keyof typeof problems;

export const problemResponse = {
  content: {
    "application/problem+json": {
      schema: Type.Object({
        type: Type.String(),
        title: Type.String(),
        status: Type.Integer(),
        detail: Type.String(),
        instance: Type.String(),
        code: Type.String({ enum: Object.keys(problems) }),
        requestId: Type.String(),
      }),
    },
  },
};

export function problem(reply: FastifyReply, code: Code) {
  const [status, detail] = problems[code];
  const requestId = reply.request.id;
  return reply
    .code(status)
    .type("application/problem+json")
    .send({
      type: "about:blank",
      title: STATUS_CODES[status],
      status,
      detail,
      instance: `urn:uuid:${requestId}`,
      code,
      requestId,
    });
}
