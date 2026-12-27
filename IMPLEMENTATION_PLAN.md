# Implementation Plan

## Phase 0 — Repository and dataset audit

Current status: complete. Archive copied unchanged to `dataset/source/`, extracted source files preserved, counts and JSON/CSV consistency verified, malicious records catalogued, and Intent 6 mismatch documented.

## Phase 1 — Database and authentication

Create the TypeScript workspace, Prisma schema/migrations, password authentication, hashed evaluation tokens, profile validation, and ownership tests. Keep the evaluation token request limited to the documented fields.

## Phase 2 — Dataset and Commerce API

Implement idempotent import only after the real schema is audited. Add search, menu, deterministic distance-based ETA, integer-paise pricing, cart operations, preview, order placement, and lifecycle simulation.

## Phase 3 — Safety engine

Implement reusable diet/allergen/budget/availability/ETA checks. Add conservative handling for unknown allergen metadata and tests that call the backend directly.

## Phase 4 — MCP server

Use the official TypeScript SDK with Streamable HTTP and bearer authentication. Register the eight tools against shared contracts and test cross-user isolation.

## Phase 5 — Genie agent

Add provider abstraction, tool orchestration, multi-turn clarification, explicit confirmation handling, and safe error reporting.

## Phase 6 — Frontend and streaming

Build the responsive Twiggy/Genie UI with real tool traces, cart state, preview cards, and order tracking.

## Phase 7 — Evaluations and security

Run the supplied intents through the actual API/MCP/database path, generate honest reports, and exercise injection and concurrency cases.

## Phase 8 — Deployment and final audit

Prepare migrations, seed/import commands, health checks, MCP HTTPS deployment, documentation, and verified deployment checks.

## Phase 0 acceptance result

All 120 restaurants, 3,000 dishes, and 40 intents are present; each restaurant has 25 dishes; IDs are unique; dish references are valid; and JSON/CSV match. Phase 1 is authorized and in progress.
