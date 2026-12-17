import { type Static, Type } from "@sinclair/typebox";
import type { Review } from "../review/index.js";

const closed = { additionalProperties: false };
const id = Type.String({ pattern: "^[a-f0-9]{64}$" });
const explanation = Type.String({ minLength: 1, maxLength: 500, pattern: "\\S" });
export const proseSchema = Type.Object(
  {
    summary: Type.String({ minLength: 1, maxLength: 1000, pattern: "\\S" }),
    risks: Type.Array(Type.Object({ findingId: id, explanation }, closed), { maxItems: 10 }),
    actions: Type.Array(Type.Object({ actionId: id, explanation }, closed), { maxItems: 10 }),
  },
  closed,
);
export type Prose = Static<typeof proseSchema>;

export interface Guidance {
  title: string;
  description: string;
  impact: string;
  remediation: string;
}

export interface Facts {
  counts: Review["counts"];
  findings: (Pick<Review["findings"][number], "id" | "severity" | "source" | "conflict"> &
    Partial<Guidance>)[];
  actions: Pick<Review["actions"][number], "id" | "severity" | "manualReview" | "findingIds">[];
}

export class InsufficientQuotaError extends Error {}

export interface LlmProvider {
  generate(
    input: Facts,
    request: { model: string; timeoutMs: number; signal: AbortSignal },
  ): Promise<unknown>;
}
