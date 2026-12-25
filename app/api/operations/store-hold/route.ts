import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { staffGuard } from "@/lib/staff-guard";
import {
  normalizeStoreHoldChecklist,
  validateStoreHoldRequest,
  validateStoreReleaseRequest,
  type StoreHoldLogEntry,
} from "@/lib/store-hold";

export const dynamic = "force-dynamic";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function getClients(request: Request) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!url || !anon || !service || !token) return null;

  const caller = createClient(url, anon, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const admin = createClient(url, service, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return { caller, admin, token };
}

function mapLogRow(row: Record<string, unknown>): StoreHoldLogEntry {
  return {
    id: String(row.id),
    vendorId: String(row.vendor_id),
    action: (row.action === "release" || row.action === "checklist_updated" ? row.action : "hold"),
    reason: row.reason ? String(row.reason) : null,
    remarks: String(row.remarks || ""),
    checklist: normalizeStoreHoldChecklist(row.checklist),
    actorId: row.actor_id ? String(row.actor_id) : null,
    actorName: String(row.actor_name || "Sheplates Staff"),
    actorRole: String(row.actor_role || "operations"),
    previousOpenToday: typeof row.previous_open_today === "boolean" ? row.previous_open_today : null,
    createdAt: String(row.created_at || new Date().toISOString()),
  };
}

export async function GET(request: Request) {
  const clients = getClients(request);
  if (!clients) {
    return NextResponse.json({ error: "Sign in again." }, { status: 401 });
  }

  const { data: authData, error: authErr } = await clients.caller.auth.getUser(clients.token);
  if (authErr || !authData.user) {
    return NextResponse.json({ error: "Sign in again." }, { status: 401 });
  }

  const { data: profile } = await clients.admin
    .from("profiles")
    .select("id,full_name,role,vendor_id")
    .eq("id", authData.user.id)
    .maybeSingle();

  if (!profile || !["vendor", "operations", "admin"].includes(profile.role)) {
    return NextResponse.json({ error: "Not authorized." }, { status: 403 });
  }

  const { searchParams } = new URL(request.url);
  const vendorId = String(searchParams.get("vendorId") || (profile.role === "vendor" ? profile.vendor_id : "") || "").trim();
  if (!vendorId || !UUID_RE.test(vendorId)) {
    return NextResponse.json({ error: "Valid vendorId is required." }, { status: 400 });
  }

  if (profile.role === "vendor") {
    if (profile.vendor_id !== vendorId) {
      return NextResponse.json({ error: "You can only view hold status for your own store." }, { status: 403 });
    }
  } else {
    const denied = await staffGuard(clients.caller, { module: "store_radius", need: "read" });
    if (denied) return denied;
  }

  const vendorRes = await clients.admin
    .from("vendors")
    .select(
      "id,name,store_on_hold,store_hold_reason,store_hold_remarks,store_hold_at,store_hold_by_name,store_hold_checklist,store_hold_released_at,store_hold_released_by_name,store_hold_release_remarks,store_open_today",
    )
    .eq("id", vendorId)
    .maybeSingle();

  if (vendorRes.error) {
    if (/store_on_hold|store_hold_/i.test(vendorRes.error.message || "")) {
      return NextResponse.json({
        migrationPending: true,
        vendorId,
        storeOnHold: false,
        checklist: normalizeStoreHoldChecklist({}),
        logs: [],
      });
    }
    return NextResponse.json({ error: vendorRes.error.message }, { status: 500 });
  }

  if (!vendorRes.data) {
    return NextResponse.json({ error: "Vendor not found." }, { status: 404 });
  }

  const logsRes = await clients.admin
    .from("vendor_store_hold_logs")
    .select("id,vendor_id,action,reason,remarks,checklist,actor_id,actor_name,actor_role,previous_open_today,created_at")
    .eq("vendor_id", vendorId)
    .order("created_at", { ascending: false })
    .limit(50);

  const logs = logsRes.error ? [] : ((logsRes.data || []) as Array<Record<string, unknown>>).map(mapLogRow);
  const v = vendorRes.data;

  return NextResponse.json({
    ok: true,
    vendorId: v.id,
    storeOnHold: v.store_on_hold === true,
    storeHoldReason: v.store_hold_reason || null,
    storeHoldRemarks: v.store_hold_remarks || null,
    storeHoldAt: v.store_hold_at || null,
    storeHoldByName: v.store_hold_by_name || null,
    checklist: normalizeStoreHoldChecklist(v.store_hold_checklist),
    storeHoldReleasedAt: v.store_hold_released_at || null,
    storeHoldReleasedByName: v.store_hold_released_by_name || null,
    storeHoldReleaseRemarks: v.store_hold_release_remarks || null,
    storeOpenToday: v.store_open_today === true,
    logs,
  });
}

export async function POST(request: Request) {
  const clients = getClients(request);
  if (!clients) {
    return NextResponse.json({ error: "Sign in again." }, { status: 401 });
  }

  const { data: authData, error: authErr } = await clients.caller.auth.getUser(clients.token);
  if (authErr || !authData.user) {
    return NextResponse.json({ error: "Sign in again." }, { status: 401 });
  }

  const { data: profile } = await clients.admin
    .from("profiles")
    .select("id,full_name,role")
    .eq("id", authData.user.id)
    .maybeSingle();

  if (!profile || !["operations", "admin"].includes(profile.role)) {
    return NextResponse.json({ error: "Only authorized Admin or Operations users can manage Store Hold controls." }, { status: 403 });
  }

  const denied = await staffGuard(clients.caller, { module: "store_radius", need: "write" });
  if (denied) return denied;

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid request payload." }, { status: 400 });
  }

  const action = String(body.action || "").trim();
  const vendorId = String(body.vendorId || "").trim();
  if (!vendorId || !UUID_RE.test(vendorId)) {
    return NextResponse.json({ error: "Valid vendorId is required." }, { status: 400 });
  }

  const actorName = String(profile.full_name || authData.user.email || "Sheplates Staff").trim();
  const actorRole = String(profile.role);

  if (action === "hold") {
    const check = validateStoreHoldRequest({ reason: body.reason, remarks: body.remarks });
    if (!check.ok) {
      return NextResponse.json({ error: check.error }, { status: 400 });
    }
    const { data, error } = await clients.admin.rpc("set_vendor_store_hold", {
      p_vendor: vendorId,
      p_reason: check.reason,
      p_remarks: check.remarks,
      p_actor: profile.id,
      p_actor_name: actorName,
      p_actor_role: actorRole,
    });
    if (error) {
      const msg = /set_vendor_store_hold|PGRST202/i.test(error.message || "")
        ? "Store Hold migration has not been applied yet. Run supabase/migrations/20261225000200_vendor_store_hold.sql first."
        : error.message;
      return NextResponse.json({ error: msg }, { status: 400 });
    }
    return NextResponse.json({ ok: true, action: "hold", state: data });
  }

  if (action === "release") {
    const check = validateStoreReleaseRequest({ remarks: body.remarks, checklist: body.checklist });
    if (!check.ok) {
      return NextResponse.json({ error: check.error, missingItems: check.missingItems }, { status: 400 });
    }
    const { data, error } = await clients.admin.rpc("release_vendor_store_hold", {
      p_vendor: vendorId,
      p_remarks: check.remarks,
      p_checklist: check.checklist,
      p_actor: profile.id,
      p_actor_name: actorName,
      p_actor_role: actorRole,
    });
    if (error) {
      const msg = /release_vendor_store_hold|PGRST202/i.test(error.message || "")
        ? "Store Hold migration has not been applied yet. Run supabase/migrations/20261225000200_vendor_store_hold.sql first."
        : error.message;
      return NextResponse.json({ error: msg }, { status: 400 });
    }
    return NextResponse.json({ ok: true, action: "release", state: data });
  }

  if (action === "save_checklist") {
    const checklist = normalizeStoreHoldChecklist(body.checklist);
    const nowIso = new Date().toISOString();
    const { error: updErr } = await clients.admin
      .from("vendors")
      .update({ store_hold_checklist: checklist, updated_at: nowIso })
      .eq("id", vendorId);
    if (updErr) {
      const msg = /store_hold_checklist/i.test(updErr.message || "")
        ? "Store Hold migration has not been applied yet. Run supabase/migrations/20261225000200_vendor_store_hold.sql first."
        : updErr.message;
      return NextResponse.json({ error: msg }, { status: 400 });
    }
    await clients.admin.from("vendor_store_hold_logs").insert({
      vendor_id: vendorId,
      action: "checklist_updated",
      remarks: String(body.remarks || "Vendor readiness checklist updated.").trim() || "Vendor readiness checklist updated.",
      checklist,
      actor_id: profile.id,
      actor_name: actorName,
      actor_role: actorRole,
      created_at: nowIso,
    }).then(() => null, () => null);

    return NextResponse.json({ ok: true, action: "save_checklist", checklist });
  }

  return NextResponse.json({ error: "Unsupported action." }, { status: 400 });
}
