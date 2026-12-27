import React, { useEffect, useState } from "react";
import { getRestaurantMenu, searchRestaurants } from "../services/api";
import type { Dish, Profile, Restaurant } from "../types";
import { formatMoney } from "../utils/format";

type BrowsePanelProps = {
  profile: Profile;
  busy: boolean;
  onAddToCart: (dish: Dish) => Promise<void>;
};

export function BrowsePanel({ profile, busy, onAddToCart }: BrowsePanelProps) {
  const [query, setQuery] = useState("");
  const [cuisine, setCuisine] = useState("");
  const [openOnly, setOpenOnly] = useState(true);
  const [restaurants, setRestaurants] = useState<Restaurant[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [listError, setListError] = useState("");

  const [selected, setSelected] = useState<Restaurant | null>(null);
  const [dishes, setDishes] = useState<Dish[]>([]);
  const [loadingMenu, setLoadingMenu] = useState(false);
  const [menuError, setMenuError] = useState("");
  const [addingDishId, setAddingDishId] = useState<string | null>(null);

  async function loadRestaurants(searchText = query, cuisineText = cuisine, onlyOpen = openOnly) {
    setLoadingList(true);
    setListError("");
    try {
      const response = await searchRestaurants({
        city: profile.city,
        search: searchText.trim() || undefined,
        cuisine: cuisineText.trim() || undefined,
        openOnly: onlyOpen,
        limit: 24,
      });
      setRestaurants(response.data);
    } catch (err) {
      setListError(
        err instanceof Error ? err.message : "Failed to load restaurants.",
      );
    } finally {
      setLoadingList(false);
    }
  }

  useEffect(() => {
    void loadRestaurants("", "", true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile.city]);

  async function openMenu(restaurant: Restaurant) {
    setSelected(restaurant);
    setLoadingMenu(true);
    setMenuError("");
    try {
      const res = await getRestaurantMenu(restaurant.id);
      setDishes(res.data);
    } catch (err) {
      setMenuError(err instanceof Error ? err.message : "Failed to load menu.");
      setDishes([]);
    } finally {
      setLoadingMenu(false);
    }
  }

  async function handleAdd(dish: Dish) {
    setAddingDishId(dish.id);
    try {
      await onAddToCart(dish);
    } finally {
      setAddingDishId(null);
    }
  }

  return (
    <section className="browse-panel" aria-label="Browse restaurants and menus">
      <div className="panel-head">
        <div>
          <p className="eyebrow">Direct Commerce Catalog</p>
          <h1>Explore menus in {profile.city}</h1>
        </div>
        {selected && (
          <button
            type="button"
            className="btn-ghost btn-sm"
            onClick={() => setSelected(null)}
          >
            ← All restaurants
          </button>
        )}
      </div>

      {!selected ? (
        <>
          <form
            className="filter-bar"
            onSubmit={(e) => {
              e.preventDefault();
              void loadRestaurants();
            }}
          >
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search restaurant or dish style…"
              aria-label="Search restaurants"
            />
            <input
              value={cuisine}
              onChange={(e) => setCuisine(e.target.value)}
              placeholder="Cuisine filter"
              aria-label="Cuisine filter"
            />
            <label className="toggle-pill">
              <input
                type="checkbox"
                checked={openOnly}
                onChange={(e) => {
                  setOpenOnly(e.target.checked);
                  void loadRestaurants(query, cuisine, e.target.checked);
                }}
              />
              Open now
            </label>
            <button className="btn-primary btn-sm" disabled={loadingList}>
              {loadingList ? "Searching…" : "Filter"}
            </button>
          </form>

          {listError && (
            <div className="alert alert-error alert-with-action" role="alert">
              <span>{listError}</span>
              <button
                type="button"
                className="btn-secondary btn-sm"
                onClick={() => void loadRestaurants()}
              >
                Retry
              </button>
            </div>
          )}

          {loadingList ? (
            <div className="loading-box" role="status">
              <span className="spinner" aria-hidden="true" /> Loading restaurants…
            </div>
          ) : restaurants.length === 0 ? (
            <div className="card empty-card">
              <h3>No matching restaurants found</h3>
              <p className="muted">
                Try clearing filters or unchecking “Open now”.
              </p>
            </div>
          ) : (
            <div className="restaurant-grid">
              {restaurants.map((restaurant) => (
                <article className="card restaurant-card" key={restaurant.id}>
                  <div className="rest-card-top">
                    <span className={`badge ${restaurant.isOpen ? "badge-emerald" : "badge-muted"}`}>
                      {restaurant.isOpen ? "Open" : "Closed"}
                    </span>
                    <span className="rating tabular">★ {restaurant.rating.toFixed(1)}</span>
                  </div>
                  <h3>{restaurant.name}</h3>
                  <p className="rest-cuisine">{restaurant.cuisine}</p>
                  <p className="rest-desc">{restaurant.description}</p>
                  <div className="rest-card-foot">
                    <small className="muted">{restaurant.openHours}</small>
                    <button
                      type="button"
                      className="btn-secondary btn-sm"
                      onClick={() => void openMenu(restaurant)}
                    >
                      View menu →
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </>
      ) : (
        <div className="menu-view">
          <div className="card menu-banner">
            <div>
              <h2>{selected.name}</h2>
              <p className="muted">
                {selected.cuisine} · {selected.city} · {selected.openHours}
              </p>
            </div>
            <span className={`badge ${selected.isOpen ? "badge-emerald" : "badge-muted"}`}>
              {selected.isOpen ? "Accepting orders" : "Closed"}
            </span>
          </div>

          {menuError && (
            <div className="alert alert-error alert-with-action" role="alert">
              <span>{menuError}</span>
              <button
                type="button"
                className="btn-secondary btn-sm"
                onClick={() => void openMenu(selected)}
              >
                Retry
              </button>
            </div>
          )}

          {loadingMenu ? (
            <div className="loading-box" role="status">
              <span className="spinner" aria-hidden="true" /> Loading menu…
            </div>
          ) : (
            <div className="dish-list">
              {dishes.map((dish) => {
                const isAdding = addingDishId === dish.id;
                return (
                  <article className="card dish-row" key={dish.id}>
                    <div className="dish-info">
                      <div className="dish-badges">
                        <span className={`diet-dot ${dish.vegType}`} aria-hidden="true" />
                        <span className="dish-veg-label">{dish.vegType}</span>
                        {dish.jainFriendly && (
                          <span className="badge badge-sage">Jain</span>
                        )}
                        {!dish.allergensKnown && (
                          <span className="badge badge-gold">Allergens unknown</span>
                        )}
                      </div>
                      <h3>{dish.name}</h3>
                      <p className="muted dish-meta">
                        Prep {dish.prepMinutes} min · Spice {dish.spiceLevel}/5 · ★{" "}
                        {dish.rating.toFixed(1)}
                        {dish.allergensKnown && dish.allergens.length > 0
                          ? ` · Contains: ${dish.allergens.join(", ")}`
                          : ""}
                      </p>
                    </div>
                    <div className="dish-action">
                      <strong className="dish-price tabular">
                        {formatMoney(dish.price)}
                      </strong>
                      <button
                        type="button"
                        className="btn-primary btn-sm"
                        disabled={busy || isAdding || !selected.isOpen}
                        onClick={() => void handleAdd(dish)}
                      >
                        {isAdding ? "Adding…" : "Add +"}
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

