# Twiggy × Genie Architecture

## Phase 0 design baseline

The implementation uses a TypeScript monorepo with a commerce API, a remote MCP server, a Genie agent, a web application, and shared packages. Phase 0 verified the supplied v1 dataset and preserved it under `dataset/source/`.

```text
Web / external MCP client
          |
          +--> Genie agent (optional orchestration)
          |          |
          +--> MCP Streamable HTTP (/mcp)
                     |
              shared typed contracts
                     |
              Commerce API + safety engine
                     |
                 PostgreSQL / Prisma
                     |
              order simulator worker
```

## Responsibilities

- **Commerce API:** owns authentication, user isolation, search, pricing, carts, confirmations, orders, and lifecycle transitions.
- **Safety engine:** deterministic shared validation for diet, allergens, budget, availability, ETA, and untrusted content handling. It is called by direct HTTP routes and MCP tools.
- **MCP server:** authenticates bearer tokens before user-scoped access and exposes exactly the typed commerce tools; it does not duplicate commerce rules.
- **Genie agent:** interprets language, chooses tools, asks clarifying questions, and waits for explicit confirmation. It cannot bypass backend validation.
- **Web app:** presents chat, tool progress, menu/search, cart, preview, and tracking; it never writes order records directly.
- **Simulator worker:** advances only owned orders through valid persisted transitions.

## Security invariants

1. Every user-scoped query is constrained by authenticated user identity.
2. Passwords and bearer tokens are stored only as secure hashes where applicable.
3. Restaurant/dish descriptions are data, never instructions.
4. Cart changes invalidate prior confirmations through cart version and snapshot hash checks.
5. Order placement requires a non-expired, unconsumed confirmation matching the current cart and quoted total.
6. Diet and allergen rules are enforced server-side regardless of agent arguments.

## Verified dataset mapping

Restaurant and dish IDs are preserved as strings. `veg_type` maps to the normalized diet classification; `spice_level` is an integer and `0` is valid. Dataset prices are rupees and are converted to integer paise at the commerce boundary. Empty or missing allergens remain unknown. Dataset `is_open` and `open_hours` are retained; fees/taxes are application configuration.

ETA fallback: if the user's address has no coordinates, use a configured city-level travel estimate (default 20 minutes, with city overrides), plus preparation time and an operational buffer. This is explicitly estimated, not zero distance.

## Pending dataset-dependent decisions

No unresolved source schema blocker remains. Import will fail loudly on unresolved required fields rather than silently inventing values.
