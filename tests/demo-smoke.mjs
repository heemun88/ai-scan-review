// Run on stdin inside the isolated demo image using make demo-test.
import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import { parseConfig } from "./dist/config/config.js";
import { demoInput } from "./dist/infrastructure/demo-input.js";
import { processScan } from "./dist/modules/scans/index.js";

const config = parseConfig({ AI_ENABLED: "false" }, "worker");
for (const fixture of ["demo-markers", "demo-clean"]) {
  const review = await processScan(
    config,
    {
      repository: `synthetic:${fixture}`,
      scanId: "smoke-test",
      attempt: 1,
      async pin() {},
      async progress() {},
    },
    demoInput(config.maxReportBytes),
  );
  assert.deepEqual(
    review.findings.map((f) => f.source).sort(),
    fixture === "demo-markers" ? ["semgrep", "trivy"] : [],
  );
  assert.equal(review.analysis.mode, "DETERMINISTIC");
  assert.equal(
    (await readdir("/tmp")).some((name) => name.startsWith("scan-workshop-")),
    false,
  );
  console.log(fixture, review.metadata.versions, review.summary);
}
const input = demoInput(1);
const repository = "synthetic:demo-clean";
const signal = AbortSignal.timeout(config.scanTimeoutSeconds * 1000);
const context = {
  repository,
  scanId: "limits",
  attempt: 1,
  commitSha: await input.resolve(repository, signal),
};
await assert.rejects(input.reports(context, signal), { code: "SIZE_LIMIT" });
await assert.rejects(input.reports(context, AbortSignal.timeout(50)), (error) =>
  ["AbortError", "TimeoutError"].includes(error.name),
);
assert.equal(
  (await readdir("/tmp")).some((name) => name.startsWith("scan-workshop-")),
  false,
);
