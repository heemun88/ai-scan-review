# ADR 003 — Separate API and worker processes

Accepted for local evaluation · 16 December 2026

## Context and decision

GitHub requests and optional AI calls can outlive a browser connection. Run Fastify and a long-lived BullMQ worker in separate Compose containers. Only the API publishes a loopback port. Both use Redis. Only the worker receives the optional OpenAI key.

## Alternatives and consequences

Running jobs inside Fastify would tie their lifetime to API restarts. A shared worker keeps local setup simple and processes two jobs concurrently by default. Restarting it can interrupt both jobs. BullMQ can recover stalled jobs, so an attempt may repeat external work.

The worker downloads one temporary archive per attempt and discards it after simulation. It checks gzip integrity and size without extracting repository files. The temporary mount is cleared on container stop. Compose limits CPU, memory and the shared temporary filesystem for the whole worker. These limits provide no isolation between jobs. A compromised worker could access Redis and the provider key.

## Reconsideration

Keep the service local and single-user. Revisit authentication, secret access and per-job isolation before accepting independent tenants or processing untrusted repository contents.
