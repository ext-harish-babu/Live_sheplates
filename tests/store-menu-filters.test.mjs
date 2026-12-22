import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  MENU_FILTER_CHIP,
  deriveProductFoodPreference,
  deriveProductMealCategory,
  filterStoreProducts,
  getAvailableStoreMenuFilters,
} from "../lib/store-menu-filters.ts";

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

test("derives meal categories and food preferences accurately for Home Chef & standard items", () => {
  assert.equal(deriveProductMealCategory({ id: "1", name: "Veg breakfast plan", category: "Home food" }), "Breakfast");
  assert.equal(deriveProductMealCategory({ id: "2", name: "Non-veg lunch plan", category: "Home food" }), "Lunch");
  assert.equal(deriveProductMealCategory({ id: "3", name: "Chapati dinner", category: "Home food" }), "Dinner");
  assert.equal(deriveProductMealCategory({ id: "4", name: "Idli & Sambar", category: "Home food" }), "Breakfast");
  assert.equal(deriveProductMealCategory({ id: "5", name: "Chicken Biryani", category: "Home food", foodType: "non_veg" }), "Lunch");
  assert.equal(deriveProductMealCategory({ id: "6", name: "Crispy Onion Pakoda", category: "Snacks" }), "Snacks");
  assert.equal(deriveProductMealCategory({ id: "7", name: "Rose Milk", category: "Milk & dairy", skuGroupName: "Flavoured milk" }), "Beverages");

  assert.equal(deriveProductFoodPreference({ id: "1", name: "Idli", category: "Home food", foodType: "veg" }), "veg");
  assert.equal(deriveProductFoodPreference({ id: "2", name: "Non-veg lunch plan", category: "Home food" }), "non_veg");
  assert.equal(deriveProductFoodPreference({ id: "3", name: "Egg puff", category: "Bakery", foodType: "egg" }), "egg");
  assert.equal(deriveProductFoodPreference({ id: "4", name: "Omelette", category: "Home food", dietaryTags: ["Contains egg"] }), "egg");
  assert.equal(deriveProductFoodPreference({ id: "5", name: "Ponni boiled rice", category: "Rice & staples" }), null);
});

test("displays dynamic filters based strictly on available menu items and filters products cleanly", () => {
  const homeChefItems = [
    { id: "p1", name: "Idli & Vada", category: "Home food", foodType: "veg" },
    { id: "p2", name: "Veg lunch plan", category: "Home food", foodType: "veg" },
    { id: "p3", name: "Chicken Biryani", category: "Home food", foodType: "non_veg" },
    { id: "p4", name: "Egg Fried Rice", category: "Home food", foodType: "egg" },
  ];

  const filters = getAvailableStoreMenuFilters(homeChefItems);
  assert.deepEqual(filters.mealCategories, ["Breakfast", "Lunch"]);
  assert.deepEqual(
    filters.foodPreferences.map((p) => p.label),
    ["Veg", "Non-Veg", "Egg"],
  );

  // Only Breakfast + Veg
  const bfVeg = filterStoreProducts(homeChefItems, { mealCategory: "Breakfast", foodPreference: "veg" });
  assert.deepEqual(bfVeg.map((i) => i.id), ["p1"]);

  // Only Lunch + Non-Veg
  const lunchNonVeg = filterStoreProducts(homeChefItems, { mealCategory: "Lunch", foodPreference: "non_veg" });
  assert.deepEqual(lunchNonVeg.map((i) => i.id), ["p3"]);

  // Reset to all
  assert.equal(filterStoreProducts(homeChefItems, { mealCategory: "all", foodPreference: "all" }).length, 4);

  // Pure single-bucket produce store without foodType omits redundant single non-meal category chip
  const singleProduce = [
    { id: "g1", name: "Fresh Tomato", category: "Vegetables" },
    { id: "g2", name: "Fresh Onion", category: "Vegetables" },
  ];
  const produceFilters = getAvailableStoreMenuFilters(singleProduce);
  assert.deepEqual(produceFilters.mealCategories, []);
  assert.deepEqual(produceFilters.foodPreferences, []);
});

test("Menu, Weekly menu, and Schedule share consistent filter design and preserve ordering/scheduling", () => {
  assert.match(MENU_FILTER_CHIP(true), /rounded-full/);
  assert.match(MENU_FILTER_CHIP(true), /#CC3A1E|#202923|#A33F27/);
  assert.match(MENU_FILTER_CHIP(false), /ring-stone-200/);

  const weeklyUi = read("components/weekly-menu.tsx");
  assert.match(weeklyUi, /export function StoreMenuFilterBar/);
  assert.match(weeklyUi, /MENU_FILTER_CHIP/);
  assert.match(weeklyUi, /data-testid="weekly-menu-filters"/);
  assert.match(weeklyUi, /Schedule the whole week/);

  const profileUi = read("components/customer-v2/profile.tsx");
  assert.match(profileUi, /StoreMenuFilterBar/);
  assert.match(profileUi, /getAvailableStoreMenuFilters/);
  assert.match(profileUi, /filterStoreProducts/);
  assert.match(profileUi, /Reset filters/);
  assert.match(profileUi, /WeeklyMenuTab/);
});
