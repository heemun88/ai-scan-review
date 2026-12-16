export interface ScanEventSource {
  subscribe(id: string, refresh: () => void): () => void;
}
