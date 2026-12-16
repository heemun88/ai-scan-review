import { randomUUID } from "node:crypto";
import { Queue } from "bullmq";
import type { ApiConfig, WorkerConfig } from "../../config/config.js";
import type { ScanQueue, ScanResult } from "../../modules/scans/index.js";
import { connection, queueName } from "./connection.js";
import { readSnapshot } from "./snapshot.js";
export interface ScanData {
  repository: string;
  commitSha?: string;
}
export class RedisScanQueue implements ScanQueue {
  readonly queue: Queue<ScanData, ScanResult>;
  constructor(config: ApiConfig | WorkerConfig) {
    const age = config.scanRetentionSeconds;
    this.queue = new Queue<ScanData, ScanResult>(queueName, {
      connection: connection(config.redisUrl),
      defaultJobOptions: {
        attempts: 1 + config.scanMaxRetries,
        backoff: { type: "exponential", delay: config.scanBackoffDelayMs, jitter: 0.25 },
        removeOnComplete: { age, count: config.scanMaxCompletedJobs },
        removeOnFail: { age, count: config.scanMaxFailedJobs },
      },
    });
  }
  async submit(repository: string) {
    const candidate = randomUUID();
    const { id } = await this.queue.add(
      "review",
      { repository },
      { jobId: candidate, deduplication: { id: repository } },
    );
    if (!id) throw new Error("Missing scan ID");
    const snapshot = await this.get(id);
    if (!snapshot) throw new Error("Scan no longer retained");
    return { id, status: snapshot.status, deduplicated: id !== candidate };
  }
  get(id: string) {
    return readSnapshot(this.queue, id);
  }
  async ready() {
    try {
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
