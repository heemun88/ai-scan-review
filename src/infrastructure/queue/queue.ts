import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { Queue } from "bullmq";
import type { ApiConfig, WorkerConfig } from "../../config/config.js";
import type { ScanQueue, ScanResult } from "../../modules/scans/index.js";
import { connection, queueName } from "./connection.js";
import { readSnapshot } from "./snapshot.js";
export type JobResult = ScanResult | { archiveBytes: number };
export interface ScanData {
  repository: string;
  commitSha?: string;
}
export class RedisScanQueue implements ScanQueue {
  private readonly startup: Promise<void>;
  private initialized = false;
  readonly queue: Queue<ScanData, JobResult>;
  constructor(
    config: ApiConfig | WorkerConfig,
    private readonly mode: "download" | "review" = "review",
  ) {
    const age = config.scanRetentionSeconds;
    this.queue = new Queue<ScanData, JobResult>(queueName, {
      connection: connection(config.redisUrl),
      defaultJobOptions: {
        stackTraceLimit: 0,
        attempts: 1 + config.scanMaxRetries,
        backoff: { type: "exponential", delay: config.scanBackoffDelayMs, jitter: 0.25 },
        removeOnComplete: { age, count: config.scanMaxCompletedJobs },
        removeOnFail: { age, count: config.scanMaxFailedJobs },
      },
    });
    // Bound the initial handshake once, before dispatch. Racing queue.add itself
    // would leave a pending submission that could run after the caller sees 503.
    const connected = this.queue.waitUntilReady().then(
      () => {
        this.initialized = true;
      },
      () => {},
    );
    this.startup = Promise.race([connected, delay(1000, undefined, { ref: false })]);
  }
  private async requireConnection() {
    await this.startup;
    if (!this.initialized || this.queue.closing) throw new Error("Queue unavailable");
  }
  async submit(repository: string) {
    await this.requireConnection();
    const candidate = randomUUID();
    const { id } = await this.queue.add(
      this.mode,
      { repository },
      { jobId: candidate, deduplication: { id: repository } },
    );
    if (!id) throw new Error("Missing scan ID");
    const snapshot = await this.get(id);
    if (!snapshot) throw new Error("Scan no longer retained");
    return { id, status: snapshot.status, deduplicated: id !== candidate };
  }
  async get(id: string) {
    await this.requireConnection();
    return readSnapshot(this.queue, id);
  }
  async ready() {
    try {
      await this.requireConnection();
      await this.queue.isPaused();
      return true;
    } catch {
      return false;
    }
  }
  close() {
    return this.queue.close();
  }
}
