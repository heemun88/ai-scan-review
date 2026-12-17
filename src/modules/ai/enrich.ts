import { Value } from "@sinclair/typebox/value";
import type { Review } from "../review/index.js";
import {
  type Facts,
  type Guidance,
  InsufficientQuotaError,
  type LlmProvider,
  type Prose,
  proseSchema,
} from "./llm-provider.js";

export interface EnrichOptions {
  aiEnabled: boolean;
  aiModel: string;
  aiTimeoutMs: number;
  deadlineMs: number;
  maxReportBytes: number;
  provider?: LlmProvider;
  guidance?: (finding: Pick<Review["findings"][number], "source" | "ruleId">) => Guidance;
  now?: () => number;
}
type Reason =
  | "disabled"
  | "missing-key"
  | "timeout"
  | "provider-error"
  | "insufficient-quota"
  | "invalid-output"
  | "size-limit";
export type Analysis =
  | { mode: "DETERMINISTIC"; reason: Reason }
  | ({ mode: "AI_ENRICHED"; provider: "openai"; model: string } & Prose);

export class ReportTooLargeError extends Error {
  constructor() {
    super("Report exceeds the configured byte limit");
  }
}

function selectFacts(review: Review, guidance: EnrichOptions["guidance"]): Facts {
  const actions = review.actions.slice(0, 10).map(({ id, severity, manualReview, findingIds }) => ({
    id,
    severity,
    manualReview,
    findingIds: findingIds.slice(0, 5),
  }));
  const selected = new Set(actions.flatMap((a) => a.findingIds));
  const findings = review.findings
    .filter((f) => selected.has(f.id))
    .map(({ id, severity, source, conflict, ruleId }) => {
      const facts = { id, severity, source, conflict };
      if (!guidance || conflict) return facts;
      const { title, description, impact, remediation } = guidance({ source, ruleId });
      return { ...facts, title, description, impact, remediation };
    });
  const { Critical, High, Medium, Low, Informational, Unknown } = review.counts;
  return { counts: { Critical, High, Medium, Low, Informational, Unknown }, actions, findings };
}

function isGrounded(value: unknown, facts: Facts): value is Prose {
  return (
    Value.Check(proseSchema, value) &&
    value.risks.every((r) => facts.findings.some((f) => f.id === r.findingId)) &&
    value.actions.every((a) => facts.actions.some((f) => f.id === a.actionId))
  );
}

export async function enrichReview<T extends Review>(
  review: T,
  options: EnrichOptions,
): Promise<T & { analysis: Analysis }> {
  const { provider, now = Date.now, maxReportBytes, aiModel } = options;
  const fallback = (reason: Reason) => ({
    ...review,
    analysis: { mode: "DETERMINISTIC" as const, reason },
  });
  // Reserve space for the longest reason before starting any external work.
  if (Buffer.byteLength(JSON.stringify(fallback("insufficient-quota"))) > maxReportBytes)
    throw new ReportTooLargeError();
  if (!options.aiEnabled) return fallback("disabled");
  if (!provider) return fallback("missing-key");
  const facts = selectFacts(review, options.guidance);
  const start = now();
  const timeoutMs = Math.min(options.aiTimeoutMs, options.deadlineMs - start - 5000);
  if (timeoutMs <= 0) return fallback("timeout");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const expired = () => controller.signal.aborted || now() >= start + timeoutMs;
  try {
    const aborted = new Promise<void>((resolve) =>
      controller.signal.addEventListener("abort", () => resolve(), { once: true }),
    );
    const answer = await Promise.race([
      provider.generate(facts, { model: aiModel, timeoutMs, signal: controller.signal }),
      aborted,
    ]);
    if (expired()) return fallback("timeout");
    if (!isGrounded(answer, facts)) return fallback("invalid-output");
    const analysis: Analysis = {
      mode: "AI_ENRICHED",
      provider: "openai",
      model: aiModel,
      ...answer,
    };
    const result = { ...review, analysis };
    if (Buffer.byteLength(JSON.stringify(result)) > maxReportBytes) return fallback("size-limit");
    return expired() ? fallback("timeout") : result;
  } catch (error) {
    if (expired()) return fallback("timeout");
    return fallback(
      error instanceof InsufficientQuotaError ? "insufficient-quota" : "provider-error",
    );
  } finally {
    clearTimeout(timer);
  }
}
