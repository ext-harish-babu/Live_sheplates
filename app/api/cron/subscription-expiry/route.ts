import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { runVendorSubscriptionExpiryReminders } from "@/lib/vendor-subscription-expiry";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function sameSecret(given: string | null, secret: string) {
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Daily cron job (and manual Staff/Ops trigger with CRON_SECRET):
 * Sends registered-email + in-app renewal reminders to active paid vendors 3 days before subscription expiry.
 * Safe to run multiple times per day (idempotent per vendor and expiry cycle).
 */
async function run(request: Request) {
  const secret = process.env.CRON_SECRET;
  const authorizationSecret = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") || null;
  const supplied = request.headers.get("x-cron-secret") || authorizationSecret;
  if (!secret) return NextResponse.json({ error: "CRON_SECRET is not configured." }, { status: 503 });
  if (!sameSecret(supplied, secret)) return NextResponse.json({ error: "Not allowed" }, { status: 401 });

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) return NextResponse.json({ error: "Supabase not configured." }, { status: 503 });

  const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const params = new URL(request.url).searchParams;
  const vendorId = params.get("vendorId") || undefined;

  try {
    const result = await runVendorSubscriptionExpiryReminders(admin, { vendorId });
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Subscription expiry reminder check failed." },
      { status: 500 },
    );
  }
}

export async function GET(request: Request) {
  return run(request);
}

export async function POST(request: Request) {
  return run(request);
}
