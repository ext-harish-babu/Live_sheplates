import type { SupabaseClient } from "@supabase/supabase-js";
import { getOrderSlaDeadlines, isOrderSlaMilestoneSatisfied } from "@/lib/order-sla.mjs";

type OrderRow = {
  id: string;
  order_number: string;
  vendor_id: string;
  fulfilment_mode: string;
  scheduled_date: string;
  scheduled_slot: string;
  status: string;
  created_at: string;
};

type SlotRow = {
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

function configuredSlot(order: OrderRow, slots: SlotRow[]) {
  const label = order.scheduled_slot.trim().toLowerCase();
  return slots.find((slot) => slot.vendor_id === order.vendor_id && slot.slot_name.trim().toLowerCase() === label);
}

export async function runOrderSlaCheck(admin: SupabaseClient) {
  const loadOrders = async () => {
    const rows: OrderRow[] = [];
    const statuses = ["awarded", "confirmed", "preparing", "ready", "ready_for_pickup", "out_for_delivery"];
    for (let offset = 0; ; offset += 500) {
      const result = await admin.from("orders")
        .select("id,order_number,vendor_id,fulfilment_mode,scheduled_date,scheduled_slot,status,created_at")
        .in("status", statuses)
        .order("created_at", { ascending: true })
        .range(offset, offset + 499);
      if (result.error) throw result.error;
      const page = (result.data || []) as OrderRow[];
      rows.push(...page);
      if (page.length < 500) break;
    }
    return rows;
  };
  const loadSlots = async () => {
    const rows: SlotRow[] = [];
    for (let offset = 0; ; offset += 500) {
      const result = await admin.from("vendor_delivery_slots").select("vendor_id,slot_name,start_time,end_time")
        .eq("is_active", true).range(offset, offset + 499);
      if (result.error) throw result.error;
      const page = (result.data || []) as SlotRow[];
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
  const deadlinesByOrder = new Map<string, ReturnType<typeof getOrderSlaDeadlines>>();
  const dueAlerts: Array<{ order_id: string; milestone: Milestone; deadline_at: string }> = [];
  let ordersWithoutSlot = 0;
  const now = Date.now();

  for (const order of orders) {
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
    const deadlines = deadlinesByOrder.get(order.id);
    const expected = deadlines?.[alert.milestone as Milestone];
    if (!expected || Math.abs(expected.getTime() - new Date(alert.deadline_at).getTime()) > 1000) {
      alertsToSupersede.push(alert.id);
    } else if (isOrderSlaMilestoneSatisfied(order.status, order.fulfilment_mode, alert.milestone)) {
      alertsToResolve.push(alert.id);
    }
  }

  const nowIso = new Date().toISOString();
  if (alertsToResolve.length) {
    const updated = await admin.from("order_sla_alerts").update({ status: "resolved", resolved_at: nowIso }).in("id", alertsToResolve);
    if (updated.error) throw updated.error;
  }
  if (alertsToSupersede.length) {
    const updated = await admin.from("order_sla_alerts").update({ status: "superseded", resolved_at: nowIso }).in("id", alertsToSupersede);
    if (updated.error) throw updated.error;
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
