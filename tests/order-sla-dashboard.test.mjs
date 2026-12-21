import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

test("Operations can monitor SLA alerts while vendor messaging remains Admin-only", async () => {
  const [route, ui, access, dashboard, cron, supabase, migration] = await Promise.all([
    readFile(path.join(root, "app/api/commerce/route.ts"), "utf8"),
    readFile(path.join(root, "components/sheplates-v3.tsx"), "utf8"),
    readFile(path.join(root, "lib/staff-access.ts"), "utf8"),
    readFile(path.join(root, "components/admin/order-sla-dashboard.tsx"), "utf8"),
    readFile(path.join(root, "app/api/cron/order-sla/route.ts"), "utf8"),
    readFile(path.join(root, "lib/supabase.ts"), "utf8"),
    readFile(path.join(root, "supabase/migrations/20261209000100_order_sla_escalations_and_resolution.sql"), "utf8"),
  ]);
  const listAction = route.slice(route.indexOf('if (action === "list_order_sla_alerts")'), route.indexOf('if (action === "send_order_sla_vendor_message")'));
  const messageAction = route.slice(route.indexOf('if (action === "send_order_sla_vendor_message")'), route.indexOf('if (action === "escalate_order_sla_alert")'));
  const escalateAction = route.slice(route.indexOf('if (action === "escalate_order_sla_alert")'), route.indexOf('if (action === "resolve_order_sla_escalation")'));
  const resolveAction = route.slice(route.indexOf('if (action === "resolve_order_sla_escalation")'), route.indexOf('if (action === "sync_cart")'));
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
  assert.match(escalateAction, /profile\.role !== "operations"/);
  assert.match(escalateAction, /canUpdateOrders/);
  assert.match(escalateAction, /create_order_sla_escalation/);
  assert.match(resolveAction, /profile\.role !== "admin"/);
  assert.match(resolveAction, /resolve_order_sla_escalation/);
  assert.match(operationsNav, /"Order SLA dashboard"/);
  assert.match(access, /"Order SLA dashboard": "orders"/);
  assert.match(ui, /if \(active === "Order SLA dashboard"\) return <OrderSlaDashboard \/>;/);
  assert.match(ui, /if \(active === "Order SLA dashboard"\) return <OrderSlaDashboard canMessageVendors \/>;/);
  assert.match(cron, /await runOrderSlaCheck\(admin\)/);
  assert.match(dashboard, /canMessageVendors && alert\.status === "open"/);
  assert.match(dashboard, /canMessageVendors && alert\.messages\.length > 0/);
  assert.match(dashboard, /placeholder="Search vendors by name\.\.\."/);
  assert.match(dashboard, /placeholder="Search by Order ID\.\.\."/);
  assert.match(dashboard, /placeholder="Enter escalation remarks to Admin\.\.\."/);
  assert.match(dashboard, /placeholder="Enter instructions or corrective action remarks to Vendor\.\.\."/);
  assert.match(dashboard, /Send to Admin/);
  assert.match(dashboard, /Send to Vendor/);
  assert.match(dashboard, /Mark Escalation as Resolved/);
  assert.match(dashboard, /maxLength=\{2000\}/);
  assert.match(dashboard, /vendorSearch/);
  assert.match(dashboard, /orderSearch/);
  assert.match(dashboard, /slaStatusFilter/);
  assert.match(dashboard, /escalationStatusFilter/);
  assert.match(dashboard, /milestoneFilter/);
  assert.match(dashboard, /fulfilmentModeFilter/);
  assert.match(dashboard, /dateFrom/);
  assert.match(dashboard, /dateTo/);
  assert.match(supabase, /vendorSearch\?: string/);
  assert.match(supabase, /orderSearch\?: string/);
  assert.match(supabase, /escalateLiveOrderSlaAlert/);
  assert.match(supabase, /resolveLiveOrderSlaEscalation/);

  for (const label of [
    "Total Orders",
    "Within SLA",
    "Open SLA Breaches",
    "Resolved SLA Breaches",
    "Delayed Preparation",
    "Delayed Readiness",
    "Delayed Delivery",
    "Delayed Order Completion",
    "Escalations Sent to Admin",
    "Escalations from Operations",
    "Pending Escalations",
    "Resolved Escalations",
    "Not Escalated",
    "Pending Admin Review",
    "Resolved",
  ]) {
    assert.ok(dashboard.includes(label), `Dashboard must include "${label}"`);
  }

  assert.match(migration, /create table if not exists public\.order_sla_escalations/);
  assert.match(migration, /create table if not exists public\.order_sla_escalation_messages/);
  assert.match(migration, /public\.current_app_role\(\) in \('operations', 'admin'\)/);
  assert.match(migration, /order_sla_alerts_one_open_per_milestone_idx/);
  assert.match(migration, /resolve_order_sla_alerts_on_order_update/);
  assert.match(migration, /create_order_sla_escalation/);
  assert.match(migration, /resolve_order_sla_escalation/);
  assert.match(migration, /order_sla_vendor_messaged/);
});
