# AI Scan Review

Design stage. The intended experience starts with a public GitHub repository URL and ends with a review of prioritized actions and supporting findings. Fresh scan execution remains an open integration.

## Scope and licensing

The planned local, single-user MVP uses a [shared worker container](docs/decisions/003-separate-api-and-worker.md). Concurrent tasks share its environment and have no separate security boundary.

Commercial and hosted use require a separate review of the selected components and rules. [Semgrep's licensing guidance](https://docs.semgrep.dev/licensing) identifies restrictions on vendor use of its maintained rules in competing products or SaaS offerings. No specific ruleset has been cleared for this project. See [Third-party notices](THIRD_PARTY_NOTICES.md) for the inventory and release checklist.

## Project documents

- [Design specification](docs/superpowers/specs/2026-12-16-ai-scan-review-design.md)
- [Implementation plan](docs/superpowers/plans/2026-12-16-ai-scan-review-implementation.md)
