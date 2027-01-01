import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const readSql = (name) => fs.readFileSync(path.join(root, "supabase/migrations", name), "utf8");

const reconcileSql = readSql("20261231000400_reconcile_vendor_activation.sql");
const p0UpgradeSql = readSql("20261225000100_p0_upgrade_full_onboarding.sql");
const goLiveSql = readSql("20261228000200_vendor_go_live.sql");
const storeHoldSql = readSql("20261225000200_vendor_store_hold.sql");
const mediaSql = readSql("20261228000100_product_media_gallery_360.sql");

test("20261231000400 version is unique and wraps function replacement in an explicit transaction", () => {
  const files = fs.readdirSync(path.join(root, "supabase/migrations"));
  const matches = files.filter((f) => f.startsWith("20261231000400_"));
  assert.deepEqual(matches, ["20261231000400_reconcile_vendor_activation.sql"]);
  assert.match(reconcileSql, /^BEGIN;/m);
  assert.match(reconcileSql, /^COMMIT;\s*$/m);
  assert.match(reconcileSql, /NOTIFY pgrst, 'reload schema';/);
});

test("reconciled activate_verified_paid_vendor enforces authorization and locks rows atomically", () => {
  assert.match(reconcileSql, /SECURITY DEFINER/);
  assert.match(reconcileSql, /SET search_path = pg_catalog, public/);
  assert.match(reconcileSql, /IF actor IS NULL OR actor_role IS NULL OR actor_role NOT IN \('operations', 'admin'\)/);
  assert.match(reconcileSql, /FOR UPDATE OF v;/);
  assert.match(reconcileSql, /REVOKE ALL ON FUNCTION public\.activate_verified_paid_vendor\(uuid\) FROM PUBLIC, anon;/);
  assert.match(reconcileSql, /GRANT EXECUTE ON FUNCTION public\.activate_verified_paid_vendor\(uuid\) TO authenticated, service_role;/);
});

test("reconciled activate_verified_paid_vendor rejects unapproved, unsigned, rejected-doc, and unpaid vendors", () => {
  assert.match(reconcileSql, /v_rec\.verification_status <> 'verified'/);
  assert.match(reconcileSql, /v_rec\.terms_accepted IS NOT TRUE/);
  assert.match(reconcileSql, /v_rec\.admin_review_required IS TRUE AND v_rec\.admin_review_status <> 'approved'/);
  assert.match(reconcileSql, /document_status = 'rejected'/);
  assert.match(reconcileSql, /IF NOT is_taster AND NOT has_paid THEN/);
  assert.match(reconcileSql, /Subscription payment must be confirmed before activating vendor/);
});

test("reconciled activate_verified_paid_vendor prevents duplicate activation and duplicate P0 conversion", () => {
  assert.match(reconcileSql, /FROM public\.vendor_go_live[\s\S]*approved_at IS NOT NULL/);
  assert.match(reconcileSql, /Already activated\. Use the store hold and release controls\./);
  assert.match(reconcileSql, /p0_row\.p0_upgraded_to_vendor_id IS DISTINCT FROM target_vendor/);
  assert.match(reconcileSql, /This Taster vendor has already been upgraded to another subscription store/);
});

test("reconciled activate_verified_paid_vendor preserves P0 upgrade cutover, history, retirement, invitation closure, and audit logging", () => {
  assert.match(reconcileSql, /v\.upgraded_from_p0_vendor_id/);
  assert.match(reconcileSql, /v\.p0_upgrade_invitation_id/);
  assert.match(reconcileSql, /INSERT INTO public\.p0_vendor_history/);
  assert.match(reconcileSql, /'p0_to_subscription_upgrade'/);
  assert.match(reconcileSql, /operational_status = 'inactive'::public\.operational_status/);
  assert.match(reconcileSql, /connect_enabled = false/);
  assert.match(reconcileSql, /p0_upgraded_to_vendor_id = target_vendor/);
  assert.match(reconcileSql, /UPDATE public\.p0_upgrade_invitations[\s\S]*SET status = 'completed'/);
  assert.match(reconcileSql, /'p0_vendor_upgraded_and_activated'/);
  assert.match(reconcileSql, /'vendor_activated'/);
});

test("reconciled activate_verified_paid_vendor preserves vendor_go_live setup hold and never auto-opens store", () => {
  assert.match(reconcileSql, /UPDATE public\.vendor_go_live[\s\S]*training_at = coalesce\(training_at, now\(\)\)/);
  assert.match(reconcileSql, /marketplace_visible = NOT is_go_live_held/);
  assert.match(reconcileSql, /store_open_today = false/);
  assert.match(reconcileSql, /Account activated for setup/);
  assert.match(reconcileSql, /Your store is now Active/);
  assert.match(reconcileSql, /'go_live_held', is_go_live_held/);
});

test("prior shared migrations remain unmodified (reconciliation is forward-only)", () => {
  assert.match(p0UpgradeSql, /p0_vendor_history/);
  assert.match(goLiveSql, /vendor_go_live/);
  assert.doesNotMatch(goLiveSql, /p0_vendor_history/);
});

test("get_guest_vendor_store preserves store_on_hold, gallery_images, spin_video_url, and visibility gates in order", () => {
  // 20261225000200 adds store_on_hold check
  assert.match(storeHoldSql, /coalesce\(store_on_hold, false\) = false/);
  assert.match(storeHoldSql, /enforce_vendor_store_hold_gate/);
  assert.match(storeHoldSql, /set_vendor_store_hold/);
  assert.match(storeHoldSql, /release_vendor_store_hold/);

  // 20261228000100_product_media_gallery_360 MUST keep every visibility gate AND add media fields
  const fnStart = mediaSql.indexOf("CREATE OR REPLACE FUNCTION public.get_guest_vendor_store");
  assert.ok(fnStart >= 0, "get_guest_vendor_store defined in 20261228000100_product_media_gallery_360.sql");
  const fnBody = mediaSql.slice(fnStart);
  assert.match(fnBody, /vendor_kind = 'subscription'/);
  assert.match(fnBody, /verification_status = 'verified'/);
  assert.match(fnBody, /operational_status = 'active'/);
  assert.match(fnBody, /marketplace_visible = true/);
  assert.match(fnBody, /coalesce\(store_on_hold, false\) = false/);
  assert.match(fnBody, /coalesce\(admin_suspended, false\) = false/);
  assert.match(fnBody, /coalesce\(subscription_status, 'active'\) NOT IN \('grace_period', 'expired'\)/);
  assert.match(fnBody, /'gallery_images', coalesce\(i\.gallery_images, '\[\]'::jsonb\)/);
  assert.match(fnBody, /'spin_video_url', i\.spin_video_url/);
  assert.match(mediaSql, /CREATE OR REPLACE FUNCTION public\.product_media_details/);
  assert.match(mediaSql, /GRANT EXECUTE ON FUNCTION public\.product_media_details\(uuid\[\]\) TO anon, authenticated;/);
});
