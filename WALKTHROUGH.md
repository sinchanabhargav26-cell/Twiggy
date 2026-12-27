# Twiggy Genie Submission Walkthrough

Copy `.env.example` to an untracked local `.env`; never commit or paste that file. Required service/database variables are `DATABASE_URL`, `JWT_SECRET`, `TOKEN_HASH_SECRET`, `PORT`, `MCP_PORT`, `AGENT_PORT`, `API_BASE_URL`, and `MCP_URL`. Approval configuration uses `APPROVAL_ENCRYPTION_KEY`, `APPROVAL_ENCRYPTION_KEY_VERSION`, `APPROVAL_PROCESSING_LEASE_MS`, and `APPROVAL_RECONCILIATION_LEASE_MS`; commerce uses its documented fee, tax, TTL, and delivery settings.

Generate local secrets in Windows PowerShell:

```powershell
$bytes = [byte[]]::new(32); [System.Security.Cryptography.RandomNumberGenerator]::Fill($bytes); [Convert]::ToBase64String($bytes) # APPROVAL_ENCRYPTION_KEY
[Convert]::ToHexString([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(32)) # generate JWT_SECRET and TOKEN_HASH_SECRET separately
```

Use separate random values, set the approval key version to `1`, and keep all values only in `.env`. Configure `GEMINI_API_KEY` only in that untracked file; without a valid key, Gemini chat is not available and must not be reported as working. `GEMINI_MODEL` defaults to `gemini-2.5-flash`.

Then run:

```powershell
npm run db:generate
npx prisma validate --schema packages/database/prisma/schema.prisma
npx prisma migrate deploy --schema packages/database/prisma/schema.prisma
npm run db:seed
npm test
npm run typecheck
npx tsx evals/run-evals.ts
```

The recorded deterministic evaluation covers official intent IDs 1–25 and reports 25/25 successful checks with zero constraint violations. The reported automated-test result is 46/46; reproduce it with `npm test` in the PostgreSQL-accessible environment.

Start services with `npm run dev` (API 3001), `npm run dev:mcp` (MCP 3002, `/mcp`), `npm run dev:agent` (Agent 3003), and `npm run dev:web` (Vite frontend). Confirm actual ports from startup logs because environment variables can override defaults.

After initialization, verify `tools/list` exposes exactly: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, and `cancel_order`. Use a fresh authenticated user and verify preview-token ownership, expiry, stale-cart, and duplicate-processing rejection. Never document bearer tokens or secret values.

The supplied live integration report separately records 22/22 proxy contract checks, including a real Agent → MCP → API approval flow. The evaluation artifacts are deterministic dataset/guardrail checks only: they do not claim Gemini availability, natural-language model quality, or exactly-once remote execution. A Gemini-powered evaluation requires a valid `GEMINI_API_KEY` and a successful authenticated provider request; none is claimed by `evals/report.json` or `evals/report.md`.
