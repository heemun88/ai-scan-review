import type { FailureCode } from "./snapshot.js";

export class ScanFailure extends Error {
  constructor(readonly code: FailureCode) {
    super(code);
  }
}
export class TransientFailure extends Error {
  constructor(
    readonly retryAfterMs = 0,
    readonly code: FailureCode = "RETRIES_EXHAUSTED",
  ) {
    super(code);
  }
}

// Input operations must settle only once cancellation and cleanup have finished.
export async function withinAttempt<T>(
  timeoutMs: number,
  work: (signal: AbortSignal, deadlineMs: number) => Promise<T>,
) {
  const controller = new AbortController();
  const deadlineMs = Date.now() + timeoutMs;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const value = await work(controller.signal, deadlineMs);
    if (controller.signal.aborted || Date.now() >= deadlineMs) throw new TransientFailure();
    return value;
  } catch (error) {
    if (controller.signal.aborted && !(error instanceof TransientFailure))
      throw new TransientFailure();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
