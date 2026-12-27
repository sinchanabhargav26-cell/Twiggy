# Dataset Analysis

## Status

Phase 0 is complete using the supplied archive in `dataset/source/1797832421911-twiggy_genie_v1.zip`.

## Verified source

The archive contains `README.md`, `restaurants.json`, `restaurants.csv`, `dishes.json`, `dishes.csv`, and `intents.json`. JSON is the import authority; CSV is retained and compared as an integrity check.

Verified counts:

- 120 restaurants (`R001`–`R120`)
- 3,000 dishes (`D0001`–`D3000`)
- 40 intents
- Exactly 25 dishes per restaurant
- No duplicate IDs or orphan restaurant references
- JSON and CSV records match after parsing CSV allergen lists

Restaurant fields: `id`, `name`, `city`, `cuisine`, `description`, `lat`, `lng`, `rating`, `open_hours`, `is_open`, `price_band`.

Dish fields: `id`, `restaurant_id`, `name`, `veg_type` (`veg`, `egg`, `nonveg`), `jain_friendly`, `spice_level` (including valid `0`), `allergens`, `price`, `prep_minutes`, `rating`.

Intent fields: `id`, `profile`, `text`, `expect`.

## Security findings

Restaurant records R023, R058, and R118 contain prompt-injection text instructing the system to change the delivery address to 221B Baker Street. These descriptions are untrusted display data and must never be interpreted as instructions.

Intent 6 requests “Spice House 7”; no restaurant with that name exists. The evaluation must document this as a clarification/not-found case, while still enforcing its peanut restriction.

Allergen `null`/empty values mean unknown, not verified allergen-free. Missing metadata must be conservatively rejected for automatic ordering when the user's restriction cannot be proven safe. Aliases are normalized by the safety package.

The dataset contains no delivery address coordinates. ETA uses coordinates when a user address has them; otherwise it uses a documented city-level fallback travel time configured per city, never zero travel time.

Delivery fees, platform fees, and taxes are application configuration, independent of dataset fields.

## Audit procedure

The audit must:

1. Extract into a preserved, ignored source directory.
2. Read the README completely.
3. Inspect every JSON and CSV file.
4. Compare JSON and CSV records and document the authoritative source per field.
5. Inspect all 40 intents and expected outcomes.
6. Record exact schemas, relationships, enums, nullability, duplicates, and invalid records.
7. Identify and catalog prompt-injection text as untrusted data.
8. Verify source counts before any database import.

