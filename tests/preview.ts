// Developer-only browser preview. No Redis, repository access or provider credentials.
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { parseConfig } from "../src/config/config.js";
import { buildApp } from "../src/infrastructure/http/app.js";
import { failureMessages, processScan, type ScanSnapshot } from "../src/modules/scans/index.js";
import { pair, sha } from "./fixtures/input.js";

const repository = "example/scan-review";
const config = parseConfig({ AI_ENABLED: "false" }, "worker");
const scans = new Map<string, ScanSnapshot>();
const events = new Map<string, () => void>();
function publish(snapshot: ScanSnapshot) {
  scans.set(snapshot.id, snapshot);
  events.get(snapshot.id)?.();
}
async function preview(id: string) {
  const base = {
    id,
    repository,
    createdAt: new Date().toISOString(),
    attempt: 1,
    maxAttempts: 1,
    commitSha: sha,
  };
  try {
    const result = await processScan(
      config,
      {
        ...base,
        scanId: id,
        pin: async () => {},
        async progress(progress) {
          publish({ ...base, ...progress, status: "RUNNING" });
          await delay(1400);
        },
      },
      { resolve: async () => sha, reports: async (context) => pair(context) },
    );
    publish({
      ...base,
      status: "COMPLETED",
      completedStages: 4,
      stage: "Generating review",
      sources: { semgrep: "COMPLETED", trivy: "COMPLETED" },
      result,
      finishedAt: new Date().toISOString(),
    });
  } catch {
    publish({
      ...base,
      status: "FAILED",
      completedStages: 0,
      stage: "Preparing",
      sources: { semgrep: "FAILED", trivy: "FAILED" },
      error: { code: "SCAN_FAILED", message: failureMessages.SCAN_FAILED },
      finishedAt: new Date().toISOString(),
    });
  }
}
const app = await buildApp({
  scanAvailable: true,
  queue: {
    ready: async () => true,
    get: async (id) => scans.get(id),
    async submit(name) {
      if (name !== repository) throw new Error("Synthetic preview only");
      const id = randomUUID();
      void preview(id);
      return { id, status: "RUNNING", deduplicated: false };
    },
  },
  events: {
    subscribe(id, refresh) {
      events.set(id, refresh);
      return () => events.delete(id);
    },
  },
});
app.addHook("onSend", async (_request, reply, payload) => {
  if (
    typeof payload === "string" &&
    reply.getHeader("content-type")?.toString().startsWith("text/html")
  ) {
    return payload.replace(
      "<body>",
      `<body data-preview><div style="background:#fff1c8;color:#593700;text-align:center;padding:6px;overflow-wrap:anywhere">Synthetic preview only · https://github.com/${repository}</div>`,
    );
  }
  return payload;
});
console.log(await app.listen({ host: "127.0.0.1", port: 0 }));
