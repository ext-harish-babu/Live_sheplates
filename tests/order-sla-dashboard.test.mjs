import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

test("Operations can monitor SLA alerts while vendor messaging remains Admin-only", async () => {
  const [route, ui, access, dashboard, cron, supabase] = await Promise.all([
    readFile(path.join(root, "app/api/commerce/route.ts"), "utf8"),
    readFile(path.join(root, "components/sheplates-v3.tsx"), "utf8"),
    readFile(path.join(root, "lib/staff-access.ts"), "utf8"),
    readFile(path.join(root, "components/admin/order-sla-dashboard.tsx"), "utf8"),
    readFile(path.join(root, "app/api/cron/order-sla/route.ts"), "utf8"),
    readFile(path.join(root, "lib/supabase.ts"), "utf8"),
  ]);
  const listAction = route.slice(route.indexOf('if (action === "list_order_sla_alerts")'), route.indexOf('if (action === "send_order_sla_vendor_message")'));
  const messageAction = route.slice(route.indexOf('if (action === "send_order_sla_vendor_message")'), route.indexOf('if (action === "sync_cart")'));
  const operationsNav = ui.match(/operations: \[[^\]]+\]/)?.[0] || "";

  assert.match(listAction, /profile\.role !== "admin" && profile\.role !== "operations"/);
  assert.match(listAction, /canRead\(\{ role: profile\.role, team: profile\.staff_team, active: profile\.staff_active \}, "orders"\)/);
  assert.match(listAction, /const includeMessages = profile\.role === "admin"/);
  assert.match(listAction, /await runOrderSlaCheck\(admin\)/);
  assert.match(listAction, /body\.vendorSearch/);
  assert.match(listAction, /\.ilike\("name", `%\$\{searchPattern\}%`\)/);
  assert.match(listAction, /alertsQuery = alertsQuery\.in\("vendor_id", matchingVendorIds\)/);
  assert.match(listAction, /openCountQuery = openCountQuery\.in\("vendor_id", matchingVendorIds\)/);
  assert.match(listAction, /\.select\("id,order_id,vendor_id,milestone,deadline_at,current_status,status,breached_at,resolved_at", \{ count: "exact" \}\)/);
  assert.match(messageAction, /profile\.role !== "admin"/);
  assert.match(operationsNav, /"Order SLA dashboard"/);
  assert.match(access, /"Order SLA dashboard": "orders"/);
  assert.match(ui, /if \(active === "Order SLA dashboard"\) return <OrderSlaDashboard \/>;/);
  assert.match(ui, /if \(active === "Order SLA dashboard"\) return <OrderSlaDashboard canMessageVendors \/>;/);
  assert.match(cron, /await runOrderSlaCheck\(admin\)/);
  assert.match(dashboard, /canMessageVendors && alert\.status === "open"/);
  assert.match(dashboard, /canMessageVendors && alert\.messages\.length > 0/);
  assert.match(dashboard, /placeholder="Search vendors by name\.\.\."/);
  assert.match(dashboard, /vendorSearch/);
  assert.match(supabase, /vendorSearch\?: string/);
});
