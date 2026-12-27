# Dataset Validation

Validated from `dataset/source/twiggy_genie_v1`:

- 120 restaurants
- 3,000 dishes
- 40 intents
- Six cities
- 25 dishes per restaurant
- No duplicate IDs or orphan restaurant references
- JSON and CSV sources agree after parsing CSV allergen lists
- Restaurant adversarial records: R023, R058, R118
- Intent 6 references nonexistent “Spice House 7”; application must report no match/clarify

The importer preserves IDs and converts dataset rupee prices to integer paise. Empty allergen metadata is represented as unknown, not allergen-free. Customer coordinates are absent, so checkout ETA uses preparation time plus a configured city-level fallback rather than claiming route accuracy.

Revalidate with:

```powershell
npm run db:seed
```
