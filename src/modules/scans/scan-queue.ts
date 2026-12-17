import type { ScanSnapshot } from "./snapshot.js";
export interface Submission {
  id: string;
  status: Exclude<ScanSnapshot["status"], "DOWNLOADED">;
  deduplicated: boolean;
}
export interface ScanQueue {
  submit(repository: string): Promise<Submission>;
  get(id: string): Promise<ScanSnapshot | undefined>;
  ready(): Promise<boolean>;
}
