import { Type } from "@sinclair/typebox";
import { proseSchema } from "../ai/index.js";
import { severities } from "../review/index.js";
import { failureMessages, stages } from "./snapshot.js";

const text = Type.String();
const optional = Type.Optional(text);
const number = Type.Integer({ minimum: 0 });
const time = Type.String({ format: "date-time" });
const id = Type.String({ format: "uuid" });
const pair = (value: typeof text) => Type.Object({ semgrep: value, trivy: value });
const severity = Type.String({ enum: severities });
const finding = Type.Object({
  id: text,
  source: Type.String({ enum: ["semgrep", "trivy"] }),
  ruleId: text,
  component: optional,
  version: optional,
  location: text,
  originalSeverity: text,
  fixedVersion: optional,
  remediation: optional,
  title: text,
  description: text,
  evidenceRef: text,
  timestamp: text,
  severity,
  conflict: Type.Boolean(),
});
const action = Type.Object({
  id: text,
  severity,
  findingIds: Type.Array(text),
  manualReview: Type.Boolean(),
  remediation: text,
  evidenceRefs: Type.Array(text),
});
const result = Type.Object({
  findings: Type.Array(finding),
  actions: Type.Array(action),
  counts: Type.Object(Object.fromEntries(severities.map((key) => [key, number]))),
  highestSeverity: Type.Union([severity, Type.Null()]),
  summary: text,
  analysis: Type.Union([
    Type.Object({ mode: Type.Literal("DETERMINISTIC"), reason: text }),
    Type.Object({
      mode: Type.Literal("AI_ENRICHED"),
      provider: Type.Literal("openai"),
      model: text,
      ...proseSchema.properties,
    }),
  ]),
  metadata: Type.Object({
    origin: text,
    versions: pair(text),
    timestamps: pair(text),
    reviewedAt: time,
  }),
});

export const submissionBody = Type.Object(
  { repositoryUrl: Type.String({ maxLength: 200 }) },
  { additionalProperties: false },
);
export const demoBody = Type.Object(
  { fixture: Type.Union([Type.Literal("demo-markers"), Type.Literal("demo-clean")]) },
  { additionalProperties: false },
);
export const scanParams = Type.Object({ id });
export const accepted = Type.Object({
  id,
  status: Type.String({
    enum: ["QUEUED", "RUNNING", "RETRYING", "DOWNLOADED", "COMPLETED", "FAILED"],
  }),
  deduplicated: Type.Boolean(),
});
const base = {
  id,
  repository: text,
  mode: Type.Optional(Type.Literal("download")),
  commitSha: optional,
  attempt: number,
  maxAttempts: number,
  createdAt: time,
  startedAt: Type.Optional(time),
  stage: Type.String({ enum: stages }),
  completedStages: number,
  sources: pair(Type.String({ enum: ["PENDING", "RUNNING", "COMPLETED", "FAILED"] })),
};
export const snapshot = Type.Union([
  Type.Object({ ...base, status: Type.String({ enum: ["QUEUED", "RUNNING"] }) }),
  Type.Object({ ...base, status: Type.Literal("RETRYING"), nextRetryAt: time }),
  Type.Object({
    ...base,
    status: Type.Literal("FAILED"),
    finishedAt: time,
    error: Type.Object({
      code: Type.String({ enum: Object.keys(failureMessages) }),
      message: text,
    }),
  }),
  Type.Object({
    ...base,
    mode: Type.Literal("download"),
    status: Type.Literal("DOWNLOADED"),
    commitSha: Type.String({ pattern: "^[0-9a-f]{40}$" }),
    archiveBytes: number,
    finishedAt: time,
  }),
  Type.Object({ ...base, status: Type.Literal("COMPLETED"), finishedAt: time, result }),
]);
