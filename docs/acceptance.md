# Acceptance checks

The assignment permits mocked scans. The current PoC uses one Start Scan journey. Earlier design notes about requiring live scanner evidence describe a broader scope.

| Check | Expected outcome |
|---|---|
| Submit a public GitHub URL | 202, scan ID, progress and the actual default branch SHA |
| Submit again while active | Same scan ID |
| Submit an invalid URL or unavailable repository | Validation error or failed job with no fabricated review |
| Open the completed report | Explicit simulation disclosure, six fictional findings, five ranked actions and linked evidence |
| Run without an OpenAI key | Deterministic recommendations with the highest priority first |
| Refresh the scan link | Retained result from Redis |
| Submit again after completion | New scan ID with the same example findings |

See the [integration tests](../tests/integration) for the HTTP journey, UI, retries and worker recovery. Automated tests use controlled GitHub responses and AI doubles.

## Local check on 16 December 2026

A jsdom form submission to the compiled API and worker with a temporary Redis container resolved `octocat/Hello-World` to `7fd1a60b01f91b314f59955a4e4d4e80d8edf11d` via GitHub. The simulated review displayed six findings, five actions and a Critical top priority with AI disabled. Reloading the same link restored the recommendation. This check covered the DOM and network journey. Visual layout and live provider output were outside the check.

The same form and reload check also passed against the Docker Compose stack with healthy API, worker and Redis containers. All 185 automated tests passed across 20 files.
