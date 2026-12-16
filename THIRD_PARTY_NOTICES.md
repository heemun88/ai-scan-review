# Third-party notices and license review

**Local inventory · 16 December 2026 · Distribution review open**

Direct dependencies and license identifiers below come from [package-lock.json](package-lock.json). The [Dockerfile](Dockerfile) builds on `node:24-bookworm-slim` and [Compose](docker-compose.yml) uses `redis:7-alpine`. Both tags can move. Capture exact image digests, operating-system packages, transitive dependencies and their notices before distribution. The table records metadata only and grants no clearance.

| Use | Package | Locked version | Declared license |
|---|---|---|---|
| Runtime | `@fastify/rate-limit` | 11.3.0 | MIT |
| Runtime | `@fastify/static` | 11.0.0 | MIT |
| Runtime | `@fastify/swagger` | 9.10.0 | MIT |
| Runtime | `@fastify/swagger-ui` | 6.1.5 | MIT |
| Runtime | `@sinclair/typebox` | 0.34.52 | MIT |
| Runtime | `bullmq` | 6.7.15 | MIT |
| Runtime | `fastify` | 5.12.10 | MIT |
| Runtime | `ioredis` | 6.2.0 | MIT |
| Runtime | `openai` | 7.76.0 | Apache-2.0 |
| Runtime | `pino` | 10.4.0 | MIT |
| Development | `@biomejs/biome` | 2.6.11 | MIT OR Apache-2.0 |
| Development | `@types/jsdom` | 30.0.0 | MIT |
| Development | `@types/node` | 24.19.5 | MIT |
| Development | `jsdom` | 31.3.0 | MIT |
| Development | `testcontainers` | 12.2.3 | MIT |
| Development | `tsx` | 4.23.16 | MIT |
| Development | `typescript` | 6.0.3 | Apache-2.0 |
| Development | `vitest` | 5.1.2 | MIT |

## Demo tools

The optional offline test image alone includes both tools. The application defines the two marker rules in src/infrastructure/demo-input.ts. Include the Python environment and bundled Trivy checks in any distribution review.

| Component | Selected release or revision | Upstream terms |
|---|---|---|
| Trivy | 0.76.2 (image digest in Dockerfile) | [Apache License 2.0](https://github.com/aquasecurity/trivy/blob/main/LICENSE) |
| Semgrep Community Edition engine | 1.125.0 | [LGPL 2.1](https://docs.semgrep.dev/licensing) |
| Rules maintained in semgrep/semgrep-rules | No rules selected | [Semgrep Rules License 1.0](https://docs.semgrep.dev/licensing) |
| Rules from other publishers | No rules selected | Check the [originating repository's license](https://docs.semgrep.dev/licensing) for each selection |

## Rules and intended use

Track rule rights separately from engine rights. Semgrep describes its maintained rules as limited to internal business use and restricts vendor use in competing products or SaaS offerings. Whether the intended evaluation, distribution or commercial deployment is covered remains unverified. Local execution alone does not establish permission.

## Release checklist

- [ ] Match each component to the exact shipped version and immutable source reference. Check license files at that revision whenever a pin changes.
- [ ] For each ruleset record the publisher, source URL, revision, applicable terms, modifications and intended use. Include separately licensed data and bundled dependencies in the inventory.
- [ ] Collect the license texts, copyright notices, attributions and any source availability information required for the actual distribution.
- [ ] Before sharing a build or deploying to production, document the review date, reviewer, intended audience, distribution model and evidence of applicable rights. Resolve unclear permissions or exclude the affected material.
- [ ] Compare the final artifacts against this inventory and update the README if the permitted scope changes.
