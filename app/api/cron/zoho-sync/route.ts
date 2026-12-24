import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { getZohoConfig, sanitizeZohoError } from "@/lib/zoho-config";
import { getRuntimeZohoRefreshToken } from "@/lib/zoho-oauth";
import { processZohoSyncOutbox } from "@/lib/zoho-books-sync";

export const dynamic = "force-dynamic";

function sameSecret(given: string | null, secret: string) {
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * POST /api/cron/zoho-sync
 * Scheduled worker endpoint protected by `x-cron-secret`.
 * Only runs live Zoho sync when `ZOHO_SYNC_ENABLED=true`.
 * When `ZOHO_SYNC_ENABLED=false` (default in Phase 2), returns `{ ok: true, skipped: true }` without touching Zoho.
 */
export async function POST(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || !sameSecret(request.headers.get("x-cron-secret"), secret)) {
    return NextResponse.json({ error: "Not allowed" }, { status: 401 });
  }

  const config = getZohoConfig({
    runtimeRefreshToken: getRuntimeZohoRefreshToken(),
  });

  if (!config.syncEnabled) {
    return NextResponse.json(
      {
        ok: true,
        skipped: true,
        reason: "ZOHO_SYNC_ENABLED is false; accounting sync remains disabled until approval.",
        syncMode: config.syncMode,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  }

  if (config.syncMode === "live" && !config.autoLiveBatchEnabled) {
    return NextResponse.json(
      {
        ok: true,
        skipped: true,
        reason:
          "Phase 3 keeps automatic batch/scheduled live Zoho sync disabled (ZOHO_AUTO_LIVE_BATCH_SYNC=false). Use Super Admin single-invoice approval.",
        syncMode: config.syncMode,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !service) {
    return NextResponse.json({ error: "Supabase service credentials not configured" }, { status: 503 });
  }

  const admin = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });

  try {
    const result = await processZohoSyncOutbox(admin, { config, limit: 25 });
    return NextResponse.json({ ok: true, ...result }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: sanitizeZohoError(err, [config.clientSecret, config.refreshToken]) },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
