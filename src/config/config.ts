import { type Environment, maxTimerMs, redisUrl, settings } from "./config.schema.js";

function common(env: Environment) {
  const { integer, choice } = settings(env);
  return {
    logLevel: choice("LOG_LEVEL", "info", [
      "silent",
      "fatal",
      "error",
      "warn",
      "info",
      "debug",
      "trace",
    ]),
    redisUrl: redisUrl(env.REDIS_URL),
    scanMaxRetries: integer("SCAN_MAX_RETRIES", 2, Number.MAX_SAFE_INTEGER - 1, 0),
    scanBackoffDelayMs: integer("SCAN_BACKOFF_DELAY_MS", 2000, maxTimerMs),
    scanRetentionSeconds: integer(
      "SCAN_RETENTION_SECONDS",
      86400,
      Math.floor(Number.MAX_SAFE_INTEGER / 1000),
    ),
    scanMaxCompletedJobs: integer("SCAN_MAX_COMPLETED_JOBS", 1000),
    scanMaxFailedJobs: integer("SCAN_MAX_FAILED_JOBS", 200),
  };
}

function api(env: Environment) {
  return { ...common(env), port: settings(env).integer("PORT", 3000, 65535) };
}

function scanTimeoutSeconds(env: Environment) {
  return settings(env).integer("SCAN_TIMEOUT_SECONDS", 300, Math.floor(maxTimerMs / 1000));
}

function download(env: Environment) {
  const { integer } = settings(env);
  return {
    scanTimeoutSeconds: scanTimeoutSeconds(env),
    maxRepositorySizeMb: integer(
      "MAX_REPOSITORY_SIZE_MB",
      100,
      Math.floor(Number.MAX_SAFE_INTEGER / 1048576),
    ),
  };
}

function worker(env: Environment) {
  const { integer, choice } = settings(env);
  const aiModel = (env.AI_MODEL ?? "gpt-4.1-mini").trim();
  if (!aiModel) throw new Error("Invalid AI_MODEL");
  return {
    ...common(env),
    workerConcurrency: integer("WORKER_CONCURRENCY", 2),
    scanTimeoutSeconds: scanTimeoutSeconds(env),
    maxReportBytes: integer("MAX_REPORT_BYTES", 2097152),
    aiEnabled: choice("AI_ENABLED", "true", ["true", "false"]) === "true",
    aiProvider: choice("AI_PROVIDER", "openai", ["openai"]),
    aiModel,
    openaiApiKey: env.OPENAI_API_KEY?.trim() || undefined,
    aiTimeoutMs: integer("AI_TIMEOUT_MS", 30000, maxTimerMs),
  };
}

export type ApiConfig = ReturnType<typeof api>;
export type WorkerConfig = ReturnType<typeof worker>;
const parsers = { api, worker, download };
type Role = keyof typeof parsers;

export function parseConfig<R extends Role>(
  env: Environment,
  role: R,
): ReturnType<(typeof parsers)[R]>;
export function parseConfig(env: Environment, role: Role) {
  return parsers[role](env);
}

export function loadConfig<R extends Role>(role: R) {
  return parseConfig(process.env, role);
}
