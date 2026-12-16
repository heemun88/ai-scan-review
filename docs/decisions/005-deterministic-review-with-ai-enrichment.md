# ADR 005 — Deterministic review with optional AI

Accepted for local evaluation · 16 December 2026

## Context and decision

A review must remain useful without a provider key. Validate paired evidence, group compatible remedies and rank actions locally. Check the fallback size before permitting one bounded provider call. Accept only schema-valid explanations linked to known IDs. Reserve five seconds for publication.

## Alternatives and consequences

Model-led ranking would make ordering depend on a remote service. Templates alone would avoid external processing but limit explanatory prose. Optional enrichment introduces latency, cost and disclosure of selected metadata. The mock scanner supplies descriptions, impacts and proposed fixes from a fixed catalog. Other reports share only the selected metadata. Invalid or late responses preserve the deterministic result. Even well-formed prose can be inaccurate, so the UI exposes evidence and analysis mode.

## Reconsideration

Disable enrichment where data sharing is prohibited. Reassess the feature if evaluation shows misleading explanations or little user benefit for the latency and cost.
