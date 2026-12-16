import { expect, it, vi } from "vitest";
import type { WorkerConfig } from "../../src/config/config.js";
import { buildApp } from "../../src/infrastructure/http/app.js";
import { RedisScanEvents } from "../../src/infrastructure/queue/events.js";
import { RedisScanQueue } from "../../src/infrastructure/queue/queue.js";
import { createScanWorker } from "../../src/infrastructure/queue/worker.js";
import type { LlmProvider } from "../../src/modules/ai/index.js";
import type { ScanSnapshot } from "../../src/modules/scans/index.js";
import { pair, sha } from "../fixtures/input.js";
import { useRedis } from "./redis.js";

const config = useRedis();

async function listen(settings: WorkerConfig) {
  const queue = new RedisScanQueue(settings);
  const events = new RedisScanEvents(settings.redisUrl);
  const app = await buildApp({ queue, events, scanAvailable: true });
  app.addHook("onClose", async () => {
    await Promise.all([events.close(), queue.close()]);
  });
  const base = await app.listen({ host: "127.0.0.1", port: 0 });
  return { base, close: () => app.close() };
}

it.each(["disabled", "missing-key", "invalid-output", "enriched"] as const)(
  "streams an active scan and restores its review after API restart (%s)",
  async (mode) => {
    const settings = config({ AI_ENABLED: String(mode !== "disabled"), LOG_LEVEL: "silent" });
    const provider: LlmProvider = {
      async generate({ actions }) {
        return {
          summary: "Review both groups.",
          risks: [],
          actions: actions.map(({ id }) => ({
            actionId: mode === "invalid-output" ? "f".repeat(64) : id,
            explanation: "Check the linked evidence.",
          })),
        };
      },
    };
    let scanning = false;
    const release = Promise.withResolvers<void>();
    const worker = createScanWorker(
      settings,
      {
        resolve: async () => sha,
        async reports(context) {
          scanning = true;
          await release.promise;
          return pair(context);
        },
      },
      mode === "missing-key" ? undefined : provider,
    );
    let api = await listen(settings);
    try {
      const signal = AbortSignal.timeout(10000);
      async function submit(repositoryUrl: string) {
        const response = await fetch(`${api.base}/api/scans`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ repositoryUrl }),
          signal,
        });
        expect(response.status).toBe(202);
        const accepted = await response.json();
        expect(response.headers.get("location")).toBe(`/api/scans/${accepted.id}`);
        return accepted;
      }
      const accepted = await submit("https://github.com/Test/Project.git");
      expect(accepted.deduplicated).toBe(false);
      const { id } = accepted;
      await vi.waitUntil(() => scanning, { timeout: 5000 });
      expect(await submit("https://github.com/test/project")).toEqual({
        id,
        deduplicated: true,
        status: "RUNNING",
      });
      const path = `/api/scans/${id}`;
      const stream = await fetch(`${api.base}${path}/events`, { signal });
      expect(stream.headers.get("content-type")).toContain("text/event-stream");
      release.resolve();
      const frames = (await stream.text())
        .split("\n\n")
        .filter((frame) => frame.startsWith("data:"))
        .map((frame) => JSON.parse(frame.slice(5)));
      // Intermediate updates may coalesce between snapshot reads.
      expect(frames[0]).toMatchObject({
        id,
        status: "RUNNING",
        stage: "Scanning",
        completedStages: 1,
      });
      await api.close();
      api = await listen(settings);
      const response = await fetch(api.base + path, { signal });
      expect(response.status).toBe(200);
      const snapshot: ScanSnapshot = await response.json();
      expect(snapshot).toEqual(frames.at(-1));
      expect(snapshot).toMatchObject({
        id,
        repository: "test/project",
        commitSha: sha,
        attempt: 1,
        status: "COMPLETED",
        stage: "Generating review",
        completedStages: 4,
        sources: { semgrep: "COMPLETED", trivy: "COMPLETED" },
      });
      if (snapshot.status !== "COMPLETED") throw new Error("Missing review");
      const { counts, findings, actions, analysis } = snapshot.result;
      expect(counts).toEqual({
        Critical: 0,
        High: 0,
        Medium: 0,
        Low: 0,
        Informational: 1,
        Unknown: 1,
      });
      expect(findings).toHaveLength(2);
      expect(actions).toHaveLength(2);
      for (const action of actions) {
        expect(action.findingIds).toHaveLength(1);
        const finding = findings.find((item) => item.id === action.findingIds[0]);
        expect(action.evidenceRefs).toEqual([finding?.evidenceRef]);
      }
      expect(actions.flatMap((action) => action.findingIds).sort()).toEqual(
        findings.map((item) => item.id).sort(),
      );
      if (mode === "enriched") {
        expect(analysis).toEqual({
          mode: "AI_ENRICHED",
          provider: "openai",
          model: settings.aiModel,
          summary: "Review both groups.",
          risks: [],
          actions: actions.map(({ id }) => ({
            actionId: id,
            explanation: "Check the linked evidence.",
          })),
        });
      } else {
        expect(analysis).toEqual({ mode: "DETERMINISTIC", reason: mode });
      }
    } finally {
      release.resolve();
      await Promise.all([api.close(), worker.close()]);
    }
  },
  15000,
);
