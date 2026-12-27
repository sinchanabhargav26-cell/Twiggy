# Evaluation Report

## Deterministic dataset/guardrail evaluation

Command:

```powershell
npx tsx evals/run-evals.ts
```

The runner evaluates the first 25 official intents in `dataset/source/twiggy_genie_v1/intents.json` against the verified restaurant/dish catalog. It covers diet compatibility, allergen restrictions and aliases, budget candidate filtering, city availability, clarification expectations, prompt-injection records R023/R058/R118, refusal expectations, confirmation-before-order expectations, and deterministic planned tool traces.

Results from the recorded run:

- Intents: 25/25
- Successful deterministic checks: 25/25 (100.0%)
- Constraint violations: 0
- Average planned tool calls: 2.88
- Average evaluator latency: 1.06 ms
- LLM cost: not measured
- LLM latency: not measured

Artifacts:

- `evals/run-evals.ts`
- `evals/report.json`
- `evals/report.md`

## Interpretation and limitations

This is a deterministic dataset/guardrail evaluation, not a Gemini or AI-agent evaluation. No Gemini API request was made. It does not measure natural-language interpretation, model tool selection, real MCP latency, or live order-placement success. Budget checks use catalog dish prices; final fees and taxes remain authoritative only through the Commerce checkout preview. Live Gemini evaluation remains unavailable until an API key and reachable Agent/MCP/API runtime are provided.

Existing backend tests and the externally reported 22/22 proxy contract checks remain separate evidence and are not counted as intent-evaluation results here.
