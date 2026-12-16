import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { demoFiles, demoRevision, parseDemoTrivy } from "../modules/scanners/demo.js";
import { parseSemgrep } from "../modules/scanners/semgrep.parser.js";
import { ScanFailure, type ScanInput } from "../modules/scans/index.js";

// The Linux demo container owns a process group per check. Wait for close
// before deleting files, including on timeout or output overflow.
async function execute(
  binary: "/opt/demo/bin/semgrep" | "/usr/local/bin/trivy",
  args: string[],
  {
    cwd,
    env,
    signal,
    maxBuffer,
  }: { cwd: string; env: NodeJS.ProcessEnv; signal: AbortSignal; maxBuffer: number },
) {
  signal.throwIfAborted();
  const child = spawn(binary, args, {
    cwd,
    env,
    detached: true,
    stdio: ["ignore", "pipe", "ignore"],
  });
  const chunks: Buffer[] = [];
  let bytes = 0;
  const stop = () => {
    if (child.pid) {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }
  };
  signal.addEventListener("abort", stop, { once: true });
  try {
    const code = await new Promise<number | null>((resolve) => {
      child.once("error", () => {}); // A failed spawn also emits close.
      child.once("close", resolve);
      child.stdout.on("data", (chunk: Buffer) => {
        if (bytes > maxBuffer) return;
        bytes += chunk.length;
        if (bytes > maxBuffer) stop();
        else chunks.push(chunk);
      });
    });
    signal.throwIfAborted();
    if (bytes > maxBuffer) throw new ScanFailure("SIZE_LIMIT");
    if (code !== 0) throw new ScanFailure("SCAN_FAILED");
    return Buffer.concat(chunks).toString("utf8");
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

const semgrepRules = JSON.stringify({
  rules: [
    {
      id: "demo-notice",
      languages: ["javascript"],
      severity: "INFO",
      message: "Workshop notice",
      pattern: 'demoNotice("TRAINING_ONLY")',
    },
  ],
});
const trivyRules = JSON.stringify({
  rules: [
    {
      id: "demo-token",
      category: "demo",
      title: "Workshop",
      severity: "HIGH",
      regex: "WORKSHOP_SAMPLE_12345678",
    },
  ],
});

// Each tool sees one fixed file. Neither process inherits Redis or provider credentials.
export function demoInput(maxBuffer: number): ScanInput {
  return {
    async resolve(repository) {
      return demoRevision(repository);
    },
    async reports(context, signal) {
      if (demoRevision(context.repository) !== context.commitSha)
        throw new ScanFailure("EVIDENCE_MISMATCH");
      const directory = await mkdtemp(join(tmpdir(), "scan-workshop-"));
      try {
        for (const [name, text] of Object.entries({
          ...demoFiles(context.repository),
          "semgrep.json": semgrepRules,
          "trivy.yaml": trivyRules,
        })) {
          await writeFile(join(directory, name), text, { flag: "wx", mode: 0o600, signal });
        }
        const options = {
          cwd: directory,
          signal,
          maxBuffer,
          env: {
            PATH: "/opt/demo/bin:/usr/local/bin:/usr/bin:/bin",
            HOME: directory,
            LANG: "C.UTF-8",
            SEMGREP_SEND_METRICS: "off",
            TRIVY_CACHE_DIR: join(directory, "cache"),
          },
        };
        const semgrep = await execute(
          "/opt/demo/bin/semgrep",
          [
            "scan",
            "--config",
            "semgrep.json",
            "--disable-version-check",
            "--metrics=off",
            "--no-git-ignore",
            "--jobs=1",
            "--json",
            "app.js",
          ],
          options,
        );
        const first = new Date().toISOString();
        const trivy = await execute(
          "/usr/local/bin/trivy",
          [
            "fs",
            "--scanners",
            "secret",
            "--secret-config",
            "trivy.yaml",
            "--skip-version-check",
            "--format",
            "json",
            "demo.txt",
          ],
          options,
        );
        const second = new Date().toISOString();
        try {
          const a = JSON.parse(semgrep);
          const b = JSON.parse(trivy);
          const expected = context.repository === "synthetic:demo-markers" ? 1 : 0;
          const notices = parseSemgrep(a, first);
          if (
            notices.length !== expected ||
            notices.some((x) => x.ruleId !== "demo-notice") ||
            !a.paths?.scanned?.includes("app.js") ||
            b.ArtifactName !== "demo.txt" ||
            parseDemoTrivy(b, second).length !== expected ||
            typeof a.version !== "string" ||
            typeof b.Trivy?.Version !== "string"
          )
            throw new ScanFailure("INVALID_REPORT");
          return {
            origin: "Synthetic workshop · fixed training markers only",
            versions: { semgrep: a.version, trivy: b.Trivy.Version },
            reports: [
              { ...context, source: "semgrep", json: semgrep, timestamp: first },
              {
                ...context,
                source: "trivy",
                json: trivy,
                timestamp: second,
                format: "workshop-token",
              },
            ],
          };
        } catch {
          throw new ScanFailure("INVALID_REPORT");
        }
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
  };
}
