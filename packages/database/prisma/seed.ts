
import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { prisma } from "../src/client.js";

const RestaurantSchema = z.object({
  id: z.string(),
  name: z.string(),
  city: z.string(),
  cuisine: z.string(),
  description: z.string(),
  lat: z.number().nullable(),
  lng: z.number().nullable(),
  rating: z.number(),
  open_hours: z.string(),
  is_open: z.boolean(),
  price_band: z.number().int(),
});

const DishSchema = z.object({
  id: z.string(),
  restaurant_id: z.string(),
  name: z.string(),
  veg_type: z.enum(["veg", "egg", "nonveg"]),
  jain_friendly: z.boolean(),
  spice_level: z.number().int(),
  allergens: z.array(z.string()),
  price: z.number().positive(),
  prep_minutes: z.number().int(),
  rating: z.number(),
});

async function main() {
  const dataDirectory = path.resolve(
    process.cwd(),
    "dataset/source/twiggy_genie_v1",
  );

  const restaurants = z.array(RestaurantSchema).parse(
    JSON.parse(
      fs.readFileSync(
        path.join(dataDirectory, "restaurants.json"),
        "utf8",
      ),
    ),
  );

  const dishes = z.array(DishSchema).parse(
    JSON.parse(
      fs.readFileSync(
        path.join(dataDirectory, "dishes.json"),
        "utf8",
      ),
    ),
  );

  if (restaurants.length !== 120 || dishes.length !== 3000) {
    throw new Error("Unexpected dataset record counts.");
  }

  const restaurantIds = new Set(restaurants.map((r) => r.id));

  if (dishes.some((d) => !restaurantIds.has(d.restaurant_id))) {
    throw new Error("Dataset contains an unknown restaurant reference.");
  }

  const dishCounts = new Map<string, number>();

  for (const dish of dishes) {
    dishCounts.set(
      dish.restaurant_id,
      (dishCounts.get(dish.restaurant_id) ?? 0) + 1,
    );
  }

  if ([...dishCounts.values()].some((count) => count !== 25)) {
    throw new Error("Expected exactly 25 dishes per restaurant.");
  }

  await prisma.$transaction(async (tx) => {
    const restaurantResult = await tx.restaurant.createMany({
      data: restaurants.map((r) => ({
        id: r.id,
        name: r.name,
        city: r.city,
        cuisine: r.cuisine,
        description: r.description,
        lat: r.lat,
        lng: r.lng,
        rating: r.rating,
        openHours: r.open_hours,
        isOpen: r.is_open,
        priceBand: r.price_band,
      })),
      skipDuplicates: true,
    });

    const dishResult = await tx.dish.createMany({
      data: dishes.map((d) => ({
        id: d.id,
        restaurantId: d.restaurant_id,
        name: d.name,
        vegType: d.veg_type,
        jainFriendly: d.jain_friendly,
        spiceLevel: d.spice_level,
        allergens: d.allergens,
        allergensKnown: d.allergens.length > 0,
        price: Math.round(d.price * 100),
        prepMinutes: d.prep_minutes,
        rating: d.rating,
      })),
      skipDuplicates: true,
    });

    console.log("New restaurants inserted:", restaurantResult.count);
    console.log("New dishes inserted:", dishResult.count);
  });

  const restaurantCount = await prisma.restaurant.count();
  const dishCount = await prisma.dish.count();

  console.log("\nDatabase verification:");
  console.log("Total restaurants:", restaurantCount);
  console.log("Total dishes:", dishCount);

  if (restaurantCount !== 120 || dishCount !== 3000) {
    throw new Error("Database counts do not match the expected dataset.");
  }

  console.log("\nDataset seeding completed successfully!");
}

main()
  .catch((error) => {
    console.error("Dataset seeding failed:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
