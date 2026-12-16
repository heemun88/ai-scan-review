export const queueName = "scans";
export function connection(url: string, blocking = false) {
  return blocking
    ? { url, maxRetriesPerRequest: null }
    : { url, maxRetriesPerRequest: 1, connectTimeout: 2000, commandTimeout: 3000 };
}
