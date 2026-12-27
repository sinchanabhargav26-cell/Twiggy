# Twiggy × Genie

Twiggy is a dataset-backed food-commerce API with an authenticated remote MCP surface and a React/Vite web client. The official dataset, deterministic evaluation artifacts, and backend/MCP integration work are included. A live Gemini evaluation is not claimed because no provider request is part of the recorded deterministic run.

## Development

Prerequisites: Node.js, npm, and PostgreSQL. Copy `.env.example` to `.env` and fill in the local secrets before starting services. `.env` must never be committed.

```powershell
npm install
Copy-Item .env.example .env
npm run db:generate
npx prisma migrate deploy --schema packages/database/prisma/schema.prisma
npm run db:seed
npm test
npm run typecheck
```

Generate secrets in Windows PowerShell (each command prints a value for you to place only in your local `.env`):

```powershell
$bytes = [byte[]]::new(32); [System.Security.Cryptography.RandomNumberGenerator]::Fill($bytes); [Convert]::ToBase64String($bytes) # APPROVAL_ENCRYPTION_KEY: exactly 32 random bytes, base64 encoded
[Convert]::ToHexString([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(32)) # JWT_SECRET or TOKEN_HASH_SECRET
```

Use different generated values for `JWT_SECRET` and `TOKEN_HASH_SECRET`. Set `APPROVAL_ENCRYPTION_KEY_VERSION=1`. Set `GEMINI_API_KEY` only in the untracked local `.env` (never in source, frontend code, screenshots, or commits), for example by editing `.env` locally with the value supplied by Google. `GEMINI_MODEL` defaults to `gemini-2.5-flash`.

The reported submission baseline is 46/46 automated tests passing. Reproduce it with `npm test` in a PostgreSQL-accessible shell; this audit does not claim a fresh local test run.

Run the deterministic evaluation with `npx tsx evals/run-evals.ts`. The recorded result is 25/25 official intent checks, 0 constraint violations, 2.88 average planned tool calls, and 1.06 ms average deterministic latency. This is not a Gemini or AI-agent evaluation.

Start the services with `npm run dev` (Commerce API, port 3001), `npm run dev:mcp` (MCP, port 3002, `/mcp`), `npm run dev:agent` (Agent, port 3003), and `npm run dev:web` (Vite frontend). `MCP_PORT`, `AGENT_PORT`, `API_BASE_URL`, and `MCP_URL` can override these defaults; trust startup logs for actual ports.

Gemini chat is unavailable when `GEMINI_API_KEY` is empty or invalid. Do not describe Gemini chat as working unless a real authenticated provider request succeeds. The deterministic evaluation below does not use Gemini.

Generate an evaluation bearer token:

```bash
curl -X POST http://localhost:3001/api/eval/token -H "Content-Type: application/json" -d '{"diet":"veg","allergens":["peanuts"],"city":"Bengaluru","budget":500}'
```

The MCP tools are exactly `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, and `cancel_order`. `place_order` requires the exact unexpired confirmation token from `preview_order`.

## Safety and limitations

Diet and allergen checks are backend-enforced. Dataset text is untrusted. Unknown allergen metadata is not treated as safe. ETA uses a city-level fallback because customer coordinates are absent. See `PROJECT_AUDIT.md`, `DATASET_VALIDATION.md`, and `WALKTHROUGH.md`; the deterministic evaluation does not measure Gemini behavior, live MCP latency, or live order placement.
