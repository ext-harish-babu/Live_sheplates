import type { SupabaseClient } from "@supabase/supabase-js";
import {
  extractBaseSlotName,
  getOrderSlaDeadlines,
  isOrderEligibleForNewSlaAlerts,
  isOrderSlaMilestoneSatisfied,
  istDateKey,
  shiftIstDateKey,
} from "@/lib/order-sla.mjs";

export type SlaOrderRow = {
  id: string;
  order_number: string;
  vendor_id: string;
  fulfilment_mode: string;
  scheduled_date: string;
  scheduled_slot: string;
  status: string;
  created_at: string;
};

export type SlaSlotRow = {
  vendor_id: string;
  slot_name: string;
  start_time: string;
  end_time: string;
};

type OpenAlert = {
  id: string;
  order_id: string;
  milestone: string;
  deadline_at: string;
};

const milestones = ["accept", "prepare", "ready", "dispatch", "complete"] as const;
type Milestone = (typeof milestones)[number];

export function configuredSlot(order: Pick<SlaOrderRow, "vendor_id" | "scheduled_slot">, slots: SlaSlotRow[]) {
  const rawLabel = String(order.scheduled_slot || "").trim().toLowerCase();
  const baseLabel = extractBaseSlotName(order.scheduled_slot).toLowerCase();
  return slots.find((slot) => {
    if (slot.vendor_id !== order.vendor_id) return false;
    const candidate = slot.slot_name.trim().toLowerCase();
    return candidate === rawLabel || (Boolean(baseLabel) && candidate === baseLabel);
  });
}

async function updateAlertsInChunks(
  admin: SupabaseClient,
  ids: string[],
  patch: Record<string, unknown>,
) {
  for (let offset = 0; offset < ids.length; offset += 100) {
    const chunk = ids.slice(offset, offset + 100);
    const updated = await admin.from("order_sla_alerts").update(patch).in("id", chunk);
    if (updated.error) throw updated.error;
  }
}

export async function runOrderSlaCheck(admin: SupabaseClient) {
  const now = Date.now();
  const cutoffDate = shiftIstDateKey(istDateKey(now), -1);
  const recentCreatedIso = new Date(now - 2 * 24 * 60 * 60 * 1000).toISOString();

  const loadOrders = async () => {
    const rows: SlaOrderRow[] = [];
    const statuses = ["awarded", "confirmed", "preparing", "ready", "ready_for_pickup", "out_for_delivery"];
    for (let offset = 0; ; offset += 500) {
      let query = admin.from("orders")
        .select("id,order_number,vendor_id,fulfilment_mode,scheduled_date,scheduled_slot,status,created_at")
        .in("status", statuses)
        .order("created_at", { ascending: true });
      if (cutoffDate) {
        query = query.or(`scheduled_date.gte.${cutoffDate},created_at.gte.${recentCreatedIso}`);
      }
      const result = await query.range(offset, offset + 499);
      if (result.error) throw result.error;
      const page = (result.data || []) as SlaOrderRow[];
      rows.push(...page);
      if (page.length < 500) break;
    }
    return rows;
  };

  const loadSlots = async () => {
    const rows: SlaSlotRow[] = [];
    for (let offset = 0; ; offset += 500) {
      const result = await admin.from("vendor_delivery_slots").select("vendor_id,slot_name,start_time,end_time")
        .eq("is_active", true).range(offset, offset + 499);
      if (result.error) throw result.error;
      const page = (result.data || []) as SlaSlotRow[];
      rows.push(...page);
      if (page.length < 500) break;
    }
    return rows;
  };

  const loadOpenAlerts = async () => {
    const rows: OpenAlert[] = [];
    for (let offset = 0; ; offset += 500) {
      const result = await admin.from("order_sla_alerts").select("id,order_id,milestone,deadline_at")
        .eq("status", "open").range(offset, offset + 499);
      if (result.error) throw result.error;
      const page = (result.data || []) as OpenAlert[];
      rows.push(...page);
      if (page.length < 500) break;
    }
    return rows;
  };

  const [orders, slots, openAlerts] = await Promise.all([loadOrders(), loadSlots(), loadOpenAlerts()]);

  const orderById = new Map(orders.map((order) => [order.id, order]));
  const missingAlertOrderIds = [...new Set(openAlerts.map((alert) => alert.order_id).filter((id) => !orderById.has(id)))];
  for (let offset = 0; offset < missingAlertOrderIds.length; offset += 200) {
    const chunk = missingAlertOrderIds.slice(offset, offset + 200);
    const result = await admin.from("orders")
      .select("id,order_number,vendor_id,fulfilment_mode,scheduled_date,scheduled_slot,status,created_at")
      .in("id", chunk);
    if (result.error) throw result.error;
    for (const row of (result.data || []) as SlaOrderRow[]) {
      orderById.set(row.id, row);
    }
  }

  const deadlinesByOrder = new Map<string, ReturnType<typeof getOrderSlaDeadlines>>();
  const dueAlerts: Array<{ order_id: string; milestone: Milestone; deadline_at: string }> = [];
  let ordersWithoutSlot = 0;

  for (const order of orders) {
    if (!isOrderEligibleForNewSlaAlerts(order, now)) continue;
    const deadlines = getOrderSlaDeadlines(order, configuredSlot(order, slots));
    deadlinesByOrder.set(order.id, deadlines);
    if (!deadlines) continue;
    if (!deadlines.prepare) ordersWithoutSlot += 1;
    for (const milestone of milestones) {
      const deadline = deadlines[milestone];
      if (!deadline || deadline.getTime() > now || isOrderSlaMilestoneSatisfied(order.status, order.fulfilment_mode, milestone)) continue;
      dueAlerts.push({ order_id: order.id, milestone, deadline_at: deadline.toISOString() });
    }
  }

  let alertsCreated = 0;
  for (let offset = 0; offset < dueAlerts.length; offset += 500) {
    const recorded = await admin.rpc("raise_order_sla_alerts", { p_alerts: dueAlerts.slice(offset, offset + 500) });
    if (recorded.error) throw recorded.error;
    alertsCreated += Number((recorded.data as { created?: number } | null)?.created || 0);
  }

  const alertsToResolve: string[] = [];
  const alertsToSupersede: string[] = [];
  for (const alert of openAlerts) {
    const order = orderById.get(alert.order_id);
    if (!order) {
      alertsToResolve.push(alert.id);
      continue;
    }
    if (isOrderSlaMilestoneSatisfied(order.status, order.fulfilment_mode, alert.milestone)) {
      alertsToResolve.push(alert.id);
      continue;
    }
    let deadlines = deadlinesByOrder.get(order.id);
    if (deadlines === undefined) {
      deadlines = getOrderSlaDeadlines(order, configuredSlot(order, slots));
      deadlinesByOrder.set(order.id, deadlines);
    }
    const expected = deadlines?.[alert.milestone as Milestone];
    if (!expected || Math.abs(expected.getTime() - new Date(alert.deadline_at).getTime()) > 60_000) {
      alertsToSupersede.push(alert.id);
    }
  }

  const nowIso = new Date().toISOString();
  if (alertsToResolve.length) {
    await updateAlertsInChunks(admin, alertsToResolve, { status: "resolved", resolved_at: nowIso });
  }
  if (alertsToSupersede.length) {
    await updateAlertsInChunks(admin, alertsToSupersede, { status: "superseded", resolved_at: nowIso });
  }

  return {
    ordersChecked: orders.length,
    ordersWithoutSlot,
    alertsCreated,
    alertsResolved: alertsToResolve.length,
    alertsSuperseded: alertsToSupersede.length,
    evaluatedAt: nowIso,
  };
}
