import { QueueEvents } from "bullmq";
import type { ScanEventSource } from "../../modules/scans/index.js";
import { connection, type JobMode, queueName } from "./connection.js";

export class RedisScanEvents implements ScanEventSource {
  private readonly source: QueueEvents;
  private readonly listeners = new Map<string, Set<() => void>>();

  constructor(redisUrl: string, onError: () => void = () => {}, mode: JobMode = "review") {
    this.source = new QueueEvents(queueName(mode), { connection: connection(redisUrl, true) });
    this.source.on("error", onError);
    const signal = ({ jobId }: { jobId: string }) => {
      for (const refresh of this.listeners.get(jobId) ?? []) refresh();
    };
    for (const name of [
      "active",
      "waiting",
      "delayed",
      "progress",
      "stalled",
      "completed",
      "failed",
      "removed",
    ] as const) {
      this.source.on(name, signal);
    }
  }
  subscribe(id: string, refresh: () => void) {
    const callbacks = this.listeners.get(id) ?? new Set();
    callbacks.add(refresh);
    this.listeners.set(id, callbacks);
    return () => {
      if (callbacks.delete(refresh) && !callbacks.size) this.listeners.delete(id);
    };
  }
  close() {
    this.listeners.clear();
    return this.source.close();
  }
}
