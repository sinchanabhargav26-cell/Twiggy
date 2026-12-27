import React, { useState } from "react";
import { createDemoProfile, saveAddress } from "../services/api";
import type { Diet, Profile } from "../types";

const COMMON_ALLERGENS = [
  "peanut",
  "dairy",
  "gluten",
  "soy",
  "tree nuts",
  "shellfish",
  "sesame",
];

const POPULAR_CITIES = ["Bengaluru", "Mumbai", "Pune", "Delhi", "Hyderabad", "Chennai"];

const DIET_OPTIONS: Array<{ value: Diet; label: string; hint: string }> = [
  { value: "veg", label: "Vegetarian", hint: "Plant & dairy dishes only" },
  { value: "jain", label: "Jain", hint: "Strictly Jain-friendly dishes" },
  { value: "eggetarian", label: "Eggetarian", hint: "Vegetarian plus egg dishes" },
  { value: "nonveg", label: "Non-veg", hint: "All menu options allowed" },
];

type SetupViewProps = {
  initialProfile?: Profile | null;
  initialAddress?: string;
  onReady: (profile: Profile, address: string) => void;
};

export function SetupView({
  initialProfile,
  initialAddress = "",
  onReady,
}: SetupViewProps) {
  const [diet, setDiet] = useState<Diet>(initialProfile?.diet ?? "veg");
  const [selectedAllergens, setSelectedAllergens] = useState<string[]>(
    initialProfile?.allergens ?? [],
  );
  const [customAllergen, setCustomAllergen] = useState("");
  const [city, setCity] = useState(initialProfile?.city ?? "Bengaluru");
  const [budget, setBudget] = useState(String(initialProfile?.budget ?? 500));
  const [address, setAddress] = useState(initialAddress);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  function toggleAllergen(name: string) {
    setSelectedAllergens((prev) =>
      prev.includes(name) ? prev.filter((item) => item !== name) : [...prev, name],
    );
  }

  function addCustomAllergen() {
    const cleaned = customAllergen.trim().toLowerCase();
    if (!cleaned) return;
    if (!selectedAllergens.includes(cleaned)) {
      setSelectedAllergens((prev) => [...prev, cleaned]);
    }
    setCustomAllergen("");
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");

    const parsedBudget = Number(budget);
    const trimmedCity = city.trim();
    const trimmedAddress = address.trim();

    if (!trimmedCity) {
      setError("Please enter your city.");
      return;
    }

    if (!Number.isInteger(parsedBudget) || parsedBudget <= 0) {
      setError("Budget must be a positive whole rupee amount.");
      return;
    }

    if (trimmedAddress && trimmedAddress.length < 5) {
      setError("Delivery address must be at least 5 characters, or leave it blank for now.");
      return;
    }

    const extraAllergens = customAllergen
      .split(",")
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean);

    const allergens = Array.from(new Set([...selectedAllergens, ...extraAllergens]));

    const profile: Profile = {
      diet,
      allergens,
      city: trimmedCity,
      budget: parsedBudget,
    };

    setBusy(true);
    try {
      await createDemoProfile(profile);
      saveAddress(trimmedAddress);
      onReady(profile, trimmedAddress);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not create your session.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="setup-shell">
      <div className="setup-grid">
        <section className="setup-hero">
          <div className="brand brand-light">
            twiggy<span className="brand-dot">·</span>genie
          </div>
          <p className="eyebrow eyebrow-gold">Botanical Commerce · Verified Safety</p>
          <h1 className="setup-title">
            Thoughtful food ordering, governed by your rules.
          </h1>
          <p className="setup-lead">
            Every menu search, cart addition, price snapshot, and order confirmation
            is enforced by the Commerce API and protected by explicit human approval.
          </p>

          <ul className="guardrail-list">
            <li>
              <span className="guardrail-mark" aria-hidden="true">01</span>
              <div>
                <strong>Server-side dietary enforcement</strong>
                <p>Diet and allergen checks run directly in Commerce, never trusted to the client.</p>
              </div>
            </li>
            <li>
              <span className="guardrail-mark" aria-hidden="true">02</span>
              <div>
                <strong>Persistent approval workflow</strong>
                <p>Short-lived checkout previews require your explicit approval before placing an order.</p>
              </div>
            </li>
            <li>
              <span className="guardrail-mark" aria-hidden="true">03</span>
              <div>
                <strong>Safe failure reconciliation</strong>
                <p>Ambiguous order outcomes are verified cleanly rather than blindly retried.</p>
              </div>
            </li>
          </ul>
        </section>

        <section className="card setup-card">
          <p className="eyebrow">Demo Session Setup</p>
          <h2>Configure your dining profile</h2>
          <p className="muted">
            Creates an isolated, server-authenticated demo session via{" "}
            <code>POST /api/eval/token</code>.
          </p>

          <form onSubmit={handleSubmit} className="setup-form" noValidate>
            <div className="field-group">
              <label className="field-label">Dietary preference</label>
              <div className="diet-grid" role="radiogroup" aria-label="Dietary preference">
                {DIET_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    role="radio"
                    aria-checked={diet === option.value}
                    className={`diet-option ${diet === option.value ? "active" : ""}`}
                    onClick={() => setDiet(option.value)}
                  >
                    <strong>{option.label}</strong>
                    <span>{option.hint}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="field-group">
              <label className="field-label" htmlFor="allergen-input">
                Allergies &amp; restrictions
              </label>
              <div className="chip-row">
                {COMMON_ALLERGENS.map((item) => {
                  const active = selectedAllergens.includes(item);
                  return (
                    <button
                      key={item}
                      type="button"
                      className={`chip ${active ? "active" : ""}`}
                      aria-pressed={active}
                      onClick={() => toggleAllergen(item)}
                    >
                      {active ? "✓ " : "+ "}
                      {item}
                    </button>
                  );
                })}
              </div>
              <div className="inline-add">
                <input
                  id="allergen-input"
                  value={customAllergen}
                  onChange={(e) => setCustomAllergen(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      addCustomAllergen();
                    }
                  }}
                  placeholder="Add custom allergen (e.g. mustard)"
                />
                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  onClick={addCustomAllergen}
                >
                  Add
                </button>
              </div>
              {selectedAllergens.length > 0 && (
                <p className="field-hint">
                  Active restrictions: <strong>{selectedAllergens.join(", ")}</strong>
                </p>
              )}
            </div>

            <div className="field-row">
              <div className="field-group">
                <label className="field-label" htmlFor="city-input">
                  City
                </label>
                <input
                  id="city-input"
                  list="twiggy-cities"
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  placeholder="Bengaluru"
                  required
                />
                <datalist id="twiggy-cities">
                  {POPULAR_CITIES.map((c) => (
                    <option key={c} value={c} />
                  ))}
                </datalist>
              </div>

              <div className="field-group">
                <label className="field-label" htmlFor="budget-input">
                  Budget (₹)
                </label>
                <input
                  id="budget-input"
                  type="number"
                  min={1}
                  step={1}
                  value={budget}
                  onChange={(e) => setBudget(e.target.value)}
                  required
                />
              </div>
            </div>

            <div className="field-group">
              <label className="field-label" htmlFor="address-input">
                Delivery address <span className="optional">(used at checkout preview)</span>
              </label>
              <input
                id="address-input"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="e.g. 42 Indiranagar 100ft Rd, Bengaluru"
              />
            </div>

            {error && (
              <div className="alert alert-error" role="alert">
                {error}
              </div>
            )}

            <button className="btn-primary btn-lg" disabled={busy} aria-busy={busy}>
              {busy ? "Creating secure session…" : "Start Ordering with Genie →"}
            </button>
            <p className="field-hint session-note">
              Your preferences are enforced server-side. Because{" "}
              <code>GET /api/auth/me</code> returns only your user ID, display
              metadata is cached in <code>sessionStorage</code> for this tab.
            </p>
          </form>
        </section>
      </div>
    </main>
  );
}

