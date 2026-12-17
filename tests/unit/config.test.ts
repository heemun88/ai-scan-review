import { describe, expect, it } from "vitest";
import { parseConfig } from "../../src/config/config.js";

describe("configuration", () => {
  it("provides queue defaults and excludes worker settings from API", () => {
    expect(parseConfig({ OPENAI_API_KEY: "secret", AI_ENABLED: "invalid" }, "api")).toEqual({
      port: 3000,
      logLevel: "info",
      redisUrl: "redis://redis:6379",
      scanMaxRetries: 2,
      scanBackoffDelayMs: 2000,
      scanRetentionSeconds: 86400,
      scanMaxCompletedJobs: 1000,
      scanMaxFailedJobs: 200,
    });
  });
  it("supports deterministic review without a key", () => {
    expect(parseConfig({}, "worker")).toMatchObject({
      workerConcurrency: 2,
      maxRepositorySizeMb: 100,
      scanTimeoutSeconds: 300,
      maxReportBytes: 2097152,
      aiEnabled: true,
      aiProvider: "openai",
      aiTimeoutMs: 30000,
    });
    expect(parseConfig({ OPENAI_API_KEY: "  " }, "worker").openaiApiKey).toBeUndefined();
  });
  it("accepts explicit overrides and zero retries", () => {
    expect(
      parseConfig(
        { SCAN_MAX_RETRIES: "0", PORT: "65535", REDIS_URL: "rediss://localhost:6380/1" },
        "api",
      ),
    ).toMatchObject({ scanMaxRetries: 0, port: 65535, redisUrl: "rediss://localhost:6380/1" });
    expect(
      parseConfig({ AI_ENABLED: "false", AI_MODEL: "custom", OPENAI_API_KEY: "abc" }, "worker"),
    ).toMatchObject({ aiEnabled: false, aiModel: "custom", openaiApiKey: "abc" });
  });
  it.each([
    ["PORT", "65536"],
    ["PORT", "0"],
    ["SCAN_MAX_RETRIES", "-1"],
    ["SCAN_BACKOFF_DELAY_MS", "0"],
    ["SCAN_RETENTION_SECONDS", "1.5"],
    ["SCAN_MAX_COMPLETED_JOBS", "1e3"],
    ["SCAN_MAX_FAILED_JOBS", ""],
    ["REDIS_URL", "redis://"],
    ["REDIS_URL", "https://example.com"],
    ["REDIS_URL", "redis://host:0"],
    ["LOG_LEVEL", "verbose"],
  ])("rejects %s=%s", (key, value) => {
    expect(() => parseConfig({ [key]: value }, "api")).toThrow(key);
  });
  it.each([
    ["AI_ENABLED", "1"],
    ["AI_PROVIDER", "other"],
    ["AI_MODEL", "  "],
    ["WORKER_CONCURRENCY", "0"],
    ["MAX_REPORT_BYTES", "99999999999999999"],
    ["AI_TIMEOUT_MS", "2147483648"],
    ["SCAN_TIMEOUT_SECONDS", "2147484"],
  ])("rejects %s=%s", (key, value) => {
    expect(() => parseConfig({ [key]: value }, "worker")).toThrow(key);
  });
});

it("loads only download limits independently of worker settings", () => {
  expect(
    parseConfig(
      {
        REDIS_URL: "invalid",
        AI_MODEL: "",
        WORKER_CONCURRENCY: "0",
        MAX_REPOSITORY_SIZE_MB: "4",
        SCAN_TIMEOUT_SECONDS: "7",
      },
      "download",
    ),
  ).toEqual({ maxRepositorySizeMb: 4, scanTimeoutSeconds: 7 });
  expect(() => parseConfig({ MAX_REPOSITORY_SIZE_MB: "10x" }, "worker")).toThrow(
    "MAX_REPOSITORY_SIZE_MB",
  );
  expect(() => parseConfig({ MAX_REPOSITORY_SIZE_MB: "10x" }, "download")).toThrow(
    "MAX_REPOSITORY_SIZE_MB",
  );
  expect(parseConfig({}, "download")).toEqual({
    maxRepositorySizeMb: 100,
    scanTimeoutSeconds: 300,
  });
  expect(() => parseConfig({ SCAN_TIMEOUT_SECONDS: "0" }, "download")).toThrow(
    "SCAN_TIMEOUT_SECONDS",
  );
});
