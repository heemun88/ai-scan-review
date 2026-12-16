# ADR 001 — Modular monolith

Accepted for local evaluation · 16 December 2026

## Context and decision

Submission, evidence parsing and review share a small set of contracts that change together. Keep a single TypeScript project with explicit scans, scanners, review and AI modules. Infrastructure adapters handle HTTP, queueing and provider calls. Build the API and worker from the same revision.

## Alternatives and consequences

Independent services would add deployment and compatibility work for each schema change. A single route handler would tie analysis tests to HTTP. Module boundaries let the review engine run in isolation, though both images share dependencies and changes need coordinated releases.

## Reconsideration

Split a module when an independent release cycle, security boundary or separate team justifies versioning its external contract.
