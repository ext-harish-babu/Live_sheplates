import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

export const dynamic = "force-dynamic";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function DELETE(request: Request) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "").trim();

  if (!url || !anon || !service || !token) {
    return NextResponse.json({ error: "Sign in again to manage notifications." }, { status: 401 });
  }

  const caller = createClient(url, anon, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false },
  });
  const { data: auth } = await caller.auth.getUser(token);
  if (!auth.user?.id) {
    return NextResponse.json({ error: "Sign in again to manage notifications." }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  let notificationId = searchParams.get("id")?.trim() || "";
  let clearAll = searchParams.get("clearAll") === "true";

  if (!notificationId && !clearAll) {
    const body = (await request.json().catch(() => ({}))) as {
      id?: string;
      clearAll?: boolean;
    };
    if (typeof body.id === "string") notificationId = body.id.trim();
    if (body.clearAll === true) clearAll = true;
  }

  if (!clearAll && !notificationId) {
    return NextResponse.json({ error: "Notification id or clearAll is required." }, { status: 400 });
  }

  const admin = createClient(url, service, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  if (clearAll) {
    const { error } = await admin
      .from("notifications")
      .delete()
      .eq("recipient_id", auth.user.id);
    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    return NextResponse.json({ ok: true, cleared: true });
  }

  // Client-only demo notifications use non-UUID ids (e.g. NOT-...).
  if (!UUID_RE.test(notificationId)) {
    return NextResponse.json({ ok: true, localOnly: true });
  }

  const { error } = await admin
    .from("notifications")
    .delete()
    .eq("id", notificationId)
    .eq("recipient_id", auth.user.id);

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ ok: true, id: notificationId });
}
