import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  STORE_HOLD_CHECKLIST_ITEMS,
  STORE_HOLD_CUSTOMER_ERROR,
  STORE_HOLD_REASONS,
  STORE_HOLD_STATUS_LABEL,
  STORE_HOLD_VENDOR_ERROR,
  countCompletedStoreHoldChecks,
  formatStoreHoldReason,
  isStoreHoldChecklistComplete,
  isValidStoreHoldReason,
  missingStoreHoldChecklistItems,
  validateStoreHoldRequest,
  validateStoreReleaseRequest,
} from "../lib/store-hold.ts";

const migration = await readFile(
  new URL("../supabase/migrations/20261225000200_vendor_store_hold.sql", import.meta.url),
  "utf8",
);
const api = await readFile(
  new URL("../app/api/operations/store-hold/route.ts", import.meta.url),
  "utf8",
);
const orderGuard = await readFile(
  new URL("../lib/vendor-subscription-guard.ts", import.meta.url),
  "utf8",
);
const supabaseLib = await readFile(
  new URL("../lib/supabase.ts", import.meta.url),
  "utf8",
);
const panelUi = await readFile(
  new URL("../components/staff/store-hold-panel.tsx", import.meta.url),
  "utf8",
);
const appUi = await readFile(
  new URL("../components/sheplates-v3.tsx", import.meta.url),
  "utf8",
);

const allChecked = {
  catalogue_pricing: true,
  images_descriptions: true,
  delivery_coverage: true,
  food_shorts: true,
  food_drops: true,
  store_info: true,
};

test("Store Hold defines all 4 required reasons and all 6 Vendor Readiness Checklist items", () => {
  assert.deepEqual(
    STORE_HOLD_REASONS.map((r) => r.code),
    ["emergency", "onboarding_sop", "catalogue_review", "first_order_readiness"],
  );
  assert.deepEqual(
    STORE_HOLD_CHECKLIST_ITEMS.map((i) => i.key),
    ["catalogue_pricing", "images_descriptions", "delivery_coverage", "food_shorts", "food_drops", "store_info"],
  );
  assert.equal(isValidStoreHoldReason("emergency"), true);
  assert.equal(isValidStoreHoldReason("invalid_reason"), false);
  assert.equal(formatStoreHoldReason("catalogue_review"), "Catalogue and content review");
  assert.equal(STORE_HOLD_STATUS_LABEL, "On Hold by Sheplates");
});

test("validateStoreHoldRequest enforces valid reason and mandatory remarks", () => {
  assert.equal(validateStoreHoldRequest({ reason: "bad", remarks: "Checking" }).ok, false);
  assert.equal(validateStoreHoldRequest({ reason: "emergency", remarks: " " }).ok, false);
  assert.equal(validateStoreHoldRequest({ reason: "emergency", remarks: "ok" }).ok, false);

  const ok = validateStoreHoldRequest({ reason: "first_order_readiness", remarks: "Reviewing first order SOP" });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.reason, "first_order_readiness");
    assert.equal(ok.remarks, "Reviewing first order SOP");
  }
});

test("validateStoreReleaseRequest requires all 6 checklist items AND mandatory remarks", () => {
  assert.equal(countCompletedStoreHoldChecks({ catalogue_pricing: true, food_shorts: true }), 2);
  assert.equal(isStoreHoldChecklistComplete(allChecked), true);
  assert.equal(isStoreHoldChecklistComplete({ ...allChecked, food_drops: false }), false);
  assert.deepEqual(missingStoreHoldChecklistItems({ ...allChecked, food_drops: false }), ["Food Drops"]);

  assert.equal(
    validateStoreReleaseRequest({ remarks: "All verified and ready", checklist: { ...allChecked, store_info: false } }).ok,
    false,
  );
  assert.equal(validateStoreReleaseRequest({ remarks: " ", checklist: allChecked }).ok, false);

  const ok = validateStoreReleaseRequest({ remarks: "Checklist complete; ready for first order.", checklist: allChecked });
  assert.equal(ok.ok, true);
});

test("SQL migration keeps Store Hold independent, audited, trigger-guarded, and hides held stores from customers", () => {
  assert.match(migration, /ADD COLUMN IF NOT EXISTS store_on_hold boolean NOT NULL DEFAULT false/i);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS public\.vendor_store_hold_logs/i);
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.enforce_vendor_store_hold_gate/i);
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.set_vendor_store_hold/i);
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.release_vendor_store_hold/i);
  assert.match(migration, /coalesce\(vendor\.store_on_hold, false\) = false/i);
  assert.match(migration, /coalesce\(store_on_hold, false\) = false/i);

  const holdFn = migration.slice(
    migration.indexOf("CREATE OR REPLACE FUNCTION public.set_vendor_store_hold"),
    migration.indexOf("CREATE OR REPLACE FUNCTION public.release_vendor_store_hold"),
  );
  const releaseFn = migration.slice(
    migration.indexOf("CREATE OR REPLACE FUNCTION public.release_vendor_store_hold"),
    migration.indexOf("REVOKE ALL ON FUNCTION public.set_vendor_store_hold"),
  );
  assert.doesNotMatch(holdFn, /verification_status\s*=/i);
  assert.doesNotMatch(holdFn, /operational_status\s*=/i);
  assert.doesNotMatch(holdFn, /subscription_status\s*=/i);
  assert.match(holdFn, /v_actor_role\s+public\.app_role/i);
  assert.match(releaseFn, /v_actor_role\s+public\.app_role/i);
  assert.match(holdFn, /VALUES\s*\(\s*p_actor,\s*v_actor_role,\s*'vendor_store_hold'/i);
  assert.match(releaseFn, /VALUES\s*\(\s*p_actor,\s*v_actor_role,\s*'vendor_store_released'/i);
});

test("Backend API, order guard, vendor reopen guard, and Admin/Ops/Vendor UI enforce Store Hold end-to-end", () => {
  assert.match(api, /module:\s*"store_radius",\s*need:\s*"write"/);
  assert.match(api, /set_vendor_store_hold/);
  assert.match(api, /release_vendor_store_hold/);
  assert.match(orderGuard, /vendor\.store_on_hold === true/);
  assert.match(orderGuard, /STORE_HOLD_CUSTOMER_ERROR/);
  assert.match(supabaseLib, /v\.store_on_hold === true/);
  assert.match(STORE_HOLD_CUSTOMER_ERROR, /On Hold by Sheplates/i);
  assert.match(STORE_HOLD_VENDOR_ERROR, /On Hold by Sheplates/i);

  assert.match(panelUi, /Place Store on Hold/);
  assert.match(panelUi, /Release Store/);
  assert.match(panelUi, /Vendor Readiness Checklist/);
  assert.match(panelUi, /Store Hold Audit History/);

  assert.match(appUi, /<StoreHoldPanel/);
  assert.match(appUi, /vendor-store-hold-banner/);
  assert.match(appUi, /disabled=\{!vendorActivated \|\| Boolean\(vendor\.storeOnHold\)\}/);
  assert.match(appUi, /!vendor\.storeOnHold/);
});
