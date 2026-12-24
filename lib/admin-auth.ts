import { NextResponse } from "next/server";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export type AdminAuthSuccess = {
  caller: SupabaseClient;
  admin: SupabaseClient;
  userId: string;
  email: string;
  fullName: string;
};

/**
 * Verifies the incoming Bearer token belongs to an active Super Admin (`profiles.role === 'admin'` and `staff_active !== false`).
 * Fails closed when Supabase keys are absent or the caller lacks Super Admin privileges.
 */
export async function requireSuperAdmin(
  request: Request,
): Promise<AdminAuthSuccess | { error: NextResponse }> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !anon || !service) {
    return {
      error: NextResponse.json(
        { error: "Supabase authentication is not configured in this environment." },
        { status: 503 },
      ),
    };
  }

  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "").trim();
  if (!token) {
    return {
      error: NextResponse.json({ error: "Sign in as Super Admin." }, { status: 401 }),
    };
  }

  const caller = createClient(url, anon, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false },
  });
  const { data: authData, error: authError } = await caller.auth.getUser(token);
  if (authError || !authData.user) {
    return {
      error: NextResponse.json({ error: "Unauthorised." }, { status: 401 }),
    };
  }

  const { data: profile } = await caller
    .from("profiles")
    .select("id,full_name,role,staff_active")
    .eq("id", authData.user.id)
    .maybeSingle();

  if (!profile || profile.role !== "admin" || profile.staff_active === false) {
    return {
      error: NextResponse.json(
        { error: "Only active Super Admin users can manage Zoho Books settings." },
        { status: 403 },
      ),
    };
  }

  const admin = createClient(url, service, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  return {
    caller,
    admin,
    userId: authData.user.id,
    email: authData.user.email || "",
    fullName: String(profile.full_name || "Super Admin"),
  };
}
