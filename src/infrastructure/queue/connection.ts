export type JobMode = "download" | "review" | "demo";
export function queueName(mode: JobMode) {
  return mode === "demo" ? "demos" : "scans";
}

export function connection(url: string, blocking = false) {
  return blocking
    ? { url, maxRetriesPerRequest: null }
    : {
        url,
        enableOfflineQueue: false,
        autoResendUnfulfilledCommands: false,
        maxRetriesPerRequest: 1,
        connectTimeout: 2000,
        commandTimeout: 3000,
      };
}
