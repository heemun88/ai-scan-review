import type { ScanSnapshot } from "./snapshot.js";
export interface Submission {
  id: string;
  status: ScanSnapshot["status"];
  deduplicated: boolean;
}
export interface ScanQueue {
  submit(repository: string): Promise<Submission>;
  get(id: string): Promise<ScanSnapshot | undefined>;
  ready(): Promise<boolean>;
}
