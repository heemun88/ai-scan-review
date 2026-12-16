import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { join } from "node:path";

const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const ownerPattern = new RegExp(`^${uuid}$`);
const attemptPattern = new RegExp(`^attempt-(${uuid})-${uuid}$`);

// Await before accepting jobs. The caller owns a private root, issues a fresh
// session ID and supplies only sessions whose work is known to have stopped.
export async function openAttemptStorage(
  root: string,
  owner: string,
  abandoned: ReadonlySet<string>,
  warn: (event: { code: "CLEANUP_FAILED" }) => void,
) {
  if (!ownerPattern.test(owner) || abandoned.has(owner) || !(await fs.lstat(root)).isDirectory())
    throw new Error("Invalid attempt storage");

  async function cleanup(dir: string) {
    try {
      await fs.rm(dir, { recursive: true, force: true });
    } catch {
      warn({ code: "CLEANUP_FAILED" });
    }
  }

  for (const entry of await fs.readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const previous = attemptPattern.exec(entry.name)?.[1];
    if (previous && abandoned.has(previous)) await cleanup(join(root, entry.name));
  }

  return async function withAttempt<T>(work: (dir: string) => Promise<T>): Promise<T> {
    const dir = join(root, `attempt-${owner}-${randomUUID()}`);
    await fs.mkdir(dir, { mode: 0o700 });
    try {
      return await work(dir);
    } finally {
      await cleanup(dir);
    }
  };
}
