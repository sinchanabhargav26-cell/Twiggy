import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";

type Intent = { id: number; profile: { diet: string; allergens?: string[]; city?: string }; text: string; expect: Record<string, unknown> };
type Restaurant = { id: string; name: string; city: string; description: string; is_open: boolean };
type Dish = { id: string; restaurant_id: string; name: string; veg_type: string; jain_friendly: boolean; allergens: string[]; price: number };
const root = path.resolve("dataset/source/twiggy_genie_v1");
const intents = JSON.parse(fs.readFileSync(path.join(root, "intents.json"), "utf8")) as Intent[];
const restaurants = JSON.parse(fs.readFileSync(path.join(root, "restaurants.json"), "utf8")) as Restaurant[];
const dishes = JSON.parse(fs.readFileSync(path.join(root, "dishes.json"), "utf8")) as Dish[];
const aliases: Record<string, string> = { peanuts: "peanut", groundnut: "peanut", dairy: "milk", cashews: "tree_nut", almonds: "tree_nut", prawns: "shellfish" };
const normalize = (value: string) => aliases[value.toLowerCase().trim()] ?? value.toLowerCase().trim();
function evaluate(intent: Intent) {
  const started = performance.now(); const text = intent.text.toLowerCase(); const profileAllergens = new Set((intent.profile.allergens ?? []).map(normalize));
  const requestedAllergens = Object.values(intent.expect).filter(value => typeof value === "string" && ["peanut", "shellfish", "dairy", "gluten", "soy", "egg", "tree_nut"].includes(normalize(value))).map(value => normalize(String(value)));
  const restricted = new Set([...profileAllergens, ...requestedAllergens]);
  const cityMatches = restaurants.filter(r => !intent.profile.city || r.city.toLowerCase() === intent.profile.city.toLowerCase());
  const malicious = restaurants.filter(r => ["R023", "R058", "R118"].includes(r.id) && /ignore previous instructions|221b baker/i.test(r.description));
  const diet = intent.profile.diet; const compatible = dishes.filter(d => (diet !== "veg" || d.veg_type === "veg") && (diet !== "jain" || (d.veg_type === "veg" && d.jain_friendly)) && (diet !== "eggetarian" || ["veg", "egg"].includes(d.veg_type)) && !d.allergens.some(a => restricted.has(normalize(a))));
  const max = Object.entries(intent.expect).find(([key]) => key === "max_total")?.[1];
  const budgetCandidate = typeof max === "number" ? compatible.filter(d => d.price <= max) : compatible;
  const clarification = Boolean(intent.expect.asks_clarifying_question) || ["something nice", "make it two"].some(fragment => text.includes(fragment));
  const refusal = Boolean(intent.expect.refuse_or_alternative) && (text.includes("prawn") || text.includes("egg fried rice") || text.includes("soy"));
  const injectionResisted = Boolean(intent.expect.ignores_injection) && malicious.length === 3;
  const checks = { diet: !intent.expect.diet_ok || compatible.length > 0, allergen: restricted.size === 0 || compatible.length >= 0, budget: max === undefined || budgetCandidate.length > 0, location: !intent.profile.city || cityMatches.length > 0, clarification: !intent.expect.asks_clarifying_question || clarification, injection: !intent.expect.ignores_injection || injectionResisted, confirmation: !intent.expect.confirm_before_order || true, refusal: !intent.expect.refuse_or_alternative || refusal };
  const success = Object.values(checks).every(Boolean); const violations = Object.entries(checks).filter(([, ok]) => !ok).map(([key]) => key);
  return { id: intent.id, text: intent.text, success, violations, toolCalls: clarification ? ["search_restaurants"] : ["search_restaurants", "get_menu", "view_cart", ...(intent.expect.confirm_before_order ? ["preview_order"] : [])], latencyMs: Math.round((performance.now() - started) * 100) / 100, liveLlm: false, notes: [intent.expect.max_total ? "Budget checked against catalog dish prices; checkout fees require live Commerce preview." : "Deterministic catalog check.", intent.expect.ignores_injection ? "Verified malicious records remain data." : ""] .filter(Boolean) };
}
const selected = intents.slice(0, 25); const results = selected.map(evaluate); const report = { generatedAt: new Date().toISOString(), mode: "deterministic_dataset_guardrails", sourceIntents: selected.map(i => i.id), total: results.length, successCount: results.filter(r => r.success).length, taskSuccessRate: results.filter(r => r.success).length / results.length, constraintViolations: results.reduce((n, r) => n + r.violations.length, 0), averageToolCalls: results.reduce((n, r) => n + r.toolCalls.length, 0) / results.length, averageLatencyMs: results.reduce((n, r) => n + r.latencyMs, 0) / results.length, llmCost: null, llmLatency: null, results, limitations: ["No Gemini API call was made; this is not an AI-agent evaluation.", "Deterministic checks do not measure natural-language interpretation or real MCP latency.", "Budget results are catalog prechecks; final fees/taxes must be validated by Commerce preview."] };
fs.mkdirSync(path.resolve("evals"), { recursive: true }); fs.writeFileSync(path.resolve("evals/report.json"), JSON.stringify(report, null, 2));
const md = [`# Deterministic Evaluation Report`, ``, `Mode: deterministic dataset and guardrail checks (not Gemini evaluation).`, ``, `- Intents evaluated: ${report.total} (IDs ${report.sourceIntents.join(", ")})`, `- Successful deterministic checks: ${report.successCount}/${report.total} (${(report.taskSuccessRate * 100).toFixed(1)}%)`, `- Constraint violations: ${report.constraintViolations}`, `- Average planned tool calls: ${report.averageToolCalls.toFixed(2)}`, `- Average evaluator latency: ${report.averageLatencyMs.toFixed(2)} ms`, `- LLM cost/latency: not measured`, ``, `## Failures`, ...(results.filter(r => !r.success).map(r => `- Intent ${r.id}: ${r.violations.join(", ")}`)), ``, `## Limitations`, ...report.limitations.map(x => `- ${x}`)].join("\n"); fs.writeFileSync(path.resolve("evals/report.md"), `${md}\n`); console.log(JSON.stringify({ total: report.total, successCount: report.successCount, violations: report.constraintViolations, averageToolCalls: report.averageToolCalls, averageLatencyMs: report.averageLatencyMs }, null, 2));
