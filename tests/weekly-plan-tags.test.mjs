import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  CUISINE_TAGS,
  HEALTH_TAGS,
  allVendorPlanTags,
  buildWeeklyPlanDraft,
  hasSensitiveMedicalHealthTag,
  normalizeCuisineTags,
  normalizeHealthTags,
  planTagsFor,
  requiresHealthTagVerification,
  visibleCustomerHealthTags,
  weeklyPlanSyncSignature,
} from "../lib/weekly-menu.ts";

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

test("supports all required Cuisine Tags and Health Tags", () => {
  assert.deepEqual([...CUISINE_TAGS], [
    "Chettinad",
    "Kongu Cuisine",
    "Nellai Cuisine",
    "South Indian",
    "North Indian",
    "Kerala Cuisine",
    "Andhra Cuisine",
    "Other",
  ]);
  assert.deepEqual([...HEALTH_TAGS], [
    "Diabetic Friendly",
    "Renal-Friendly",
    "Paleo",
    "Keto",
    "Vegan",
    "Gluten-Free",
    "High Protein",
    "Low Carb",
    "Other",
  ]);

  assert.deepEqual(normalizeCuisineTags(["Chettinad", "Kongu Cuisine", "Chettinad", "Invalid"]), ["Chettinad", "Kongu Cuisine"]);
  assert.deepEqual(normalizeHealthTags(["Diabetic Friendly", "Renal-Friendly", "Bogus", "Keto"]), ["Diabetic Friendly", "Renal-Friendly", "Keto"]);
  assert.equal(requiresHealthTagVerification(["Keto"]), true);
  assert.equal(requiresHealthTagVerification([]), false);
  assert.equal(hasSensitiveMedicalHealthTag(["Diabetic Friendly"]), true);
  assert.equal(hasSensitiveMedicalHealthTag(["Renal-Friendly", "High Protein"]), true);
  assert.equal(hasSensitiveMedicalHealthTag(["High Protein", "Low Carb"]), false);
});

test("aggregates plan tags across weekday cells and enforces non-medical verification labels", () => {
  const menus = [
    {
      vendorId: "hc-1",
      weekday: "Mon",
      meal: "lunch",
      diet: "veg",
      dishes: ["Ragi mudde", "Keerai kootu"],
      open: true,
      cuisineTags: ["Kongu Cuisine", "South Indian"],
      healthTags: ["Diabetic Friendly", "Low Carb"],
      healthTagsStatus: "pending_review",
    },
    {
      vendorId: "hc-1",
      weekday: "Wed",
      meal: "dinner",
      diet: "non_veg",
      dishes: ["Pepper chicken"],
      open: true,
      cuisineTags: ["Chettinad"],
      healthTags: ["High Protein"],
      healthTagsStatus: "verified",
    },
    {
      vendorId: "hc-1",
      weekday: "Fri",
      meal: "breakfast",
      diet: "veg",
      dishes: ["Pongal"],
      open: true,
      cuisineTags: ["Nellai Cuisine"],
      healthTags: ["Renal-Friendly"],
      healthTagsStatus: "rejected",
    },
  ];

  const lunchTags = planTagsFor(menus, "hc-1", "lunch", "veg");
  assert.deepEqual(lunchTags.cuisineTags, ["Kongu Cuisine", "South Indian"]);
  assert.deepEqual(lunchTags.healthTags, ["Diabetic Friendly", "Low Carb"]);
  assert.equal(lunchTags.healthTagsStatus, "pending_review");

  const pendingVis = visibleCustomerHealthTags(lunchTags.healthTags, lunchTags.healthTagsStatus);
  assert.equal(pendingVis.isVerified, false);
  assert.match(pendingVis.label, /not medically certified/i);
  assert.doesNotMatch(pendingVis.label, /^Medically Certified/i);

  const verifiedVis = visibleCustomerHealthTags(["High Protein"], "verified");
  assert.equal(verifiedVis.isVerified, true);
  assert.match(verifiedVis.label, /non-medical/i);

  const rejectedVis = visibleCustomerHealthTags(["Renal-Friendly"], "rejected");
  assert.deepEqual(rejectedVis.tags, []);

  // Vendor aggregate excludes rejected health claims
  const allTags = allVendorPlanTags(menus, "hc-1");
  assert.deepEqual(allTags.cuisineTags, ["Nellai Cuisine", "Kongu Cuisine", "South Indian", "Chettinad"]);
  assert.deepEqual(allTags.healthTags, ["Diabetic Friendly", "Low Carb", "High Protein"]);
});

test("database migration, Vendor multi-select dropdowns, Ops verification and Customer filtering are wired", () => {
  const sql = read("supabase/migrations/20261211000150_weekly_plan_cuisine_health_tags.sql");
  assert.match(sql, /ALTER TABLE public\.home_menu_days/);
  assert.match(sql, /ALTER TABLE public\.vendor_menu_items/);
  assert.match(sql, /enforce_weekly_health_tags_verification/);
  assert.match(sql, /review_weekly_plan_health_tags/);

  const weeklyUi = read("components/weekly-menu.tsx");
  assert.match(weeklyUi, /data-testid=\{testId\}/);
  assert.match(weeklyUi, /weekly-cuisine-tags-select/);
  assert.match(weeklyUi, /weekly-health-tags-select/);
  assert.match(weeklyUi, /WeeklyPlanTagBadges/);
  assert.match(weeklyUi, /weekly-cuisine-health-filters/);

  const v3Ui = read("components/sheplates-v3.tsx");
  assert.match(v3Ui, /marketplace-homechef-tag-filters/);
  assert.match(v3Ui, /ops-weekly-health-tag-review/);
  assert.match(v3Ui, /reviewLiveWeeklyPlanHealthTags/);
});

test("Home chef weekly menu supports editing saved plans and deleting individual days or full plans", () => {
  const weeklyUi = read("components/weekly-menu.tsx");
  assert.match(weeklyUi, /saved-weekly-plans/);
  assert.match(weeklyUi, /deleteLiveWeeklyMenuPlan/);
  assert.match(weeklyUi, /deleteLiveWeeklyMenuDay/);
  assert.match(weeklyUi, /Delete plan/);
  assert.match(weeklyUi, /Delete day/);

  const lib = read("lib/supabase.ts");
  assert.match(lib, /export async function deleteLiveWeeklyMenuDay/);
  assert.match(lib, /export async function deleteLiveWeeklyMenuPlan/);
});

test("WeeklyPlan editor syncs when saved weekly menus hydrate and responds to saved-card Edit clicks", () => {
  const emptySig = weeklyPlanSyncSignature([], "hc-1", "lunch", "veg", { id: "p-1", vendorPrice: 100 });
  const hydratedMenus = [
    { vendorId: "hc-1", weekday: "Mon", meal: "lunch", diet: "veg", dishes: ["Sambar Rice", "Poriyal"], open: true, price: 100, cuisineTags: ["South Indian"], healthTags: ["High Protein"], healthTagsStatus: "verified" },
    { vendorId: "hc-1", weekday: "Tue", meal: "lunch", diet: "veg", dishes: ["Curd Rice"], open: true, price: 100 },
  ];
  const hydratedSig = weeklyPlanSyncSignature(hydratedMenus, "hc-1", "lunch", "veg", { id: "p-1", vendorPrice: 100 });
  assert.notEqual(emptySig, hydratedSig);

  const emptyDraft = buildWeeklyPlanDraft([], "hc-1", "lunch", "veg", { id: "p-1", vendorPrice: 100 });
  assert.equal(emptyDraft.Mon.text, "");

  const hydratedDraft = buildWeeklyPlanDraft(hydratedMenus, "hc-1", "lunch", "veg", { id: "p-1", vendorPrice: 100 });
  assert.equal(hydratedDraft.Mon.text, "Sambar Rice\nPoriyal");
  assert.equal(hydratedDraft.Mon.price, "100");
  assert.equal(hydratedDraft.Mon.open, true);
  assert.equal(hydratedDraft.Tue.text, "Curd Rice");

  const weeklyUi = read("components/weekly-menu.tsx");
  assert.match(weeklyUi, /openPlanInEditor/);
  assert.match(weeklyUi, /setEditorRevision\(\(r\) => r \+ 1\)/);
  assert.match(weeklyUi, /scrollIntoView/);
  assert.match(weeklyUi, /Edit plan/);
});

