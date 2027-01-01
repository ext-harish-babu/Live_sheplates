import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { passwordProblem } from "@/lib/password-rules";

/** Replaces a one-time password with the user's own. Works only while the account is flagged. */
export async function POST(request: Request) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !anonKey || !serviceRoleKey) {
    return NextResponse.json({ error: "Password change is unavailable in this deployment." }, { status: 500 });
  }

  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") || "";
  const options = { auth: { persistSession: false, autoRefreshToken: false } };
  const admin = createClient(url, serviceRoleKey, options);
  const { data, error } = token ? await admin.auth.getUser(token) : { data: { user: null }, error: null };
  const user = data.user;
  if (error || !user?.email) return NextResponse.json({ error: "Please sign in again." }, { status: 401 });
  if (user.app_metadata?.must_change_password !== true) {
    return NextResponse.json({ error: "This account does not need a new password." }, { status: 409 });
  }

  const body = (await request.json().catch(() => ({}))) as { password?: unknown };
  const password = typeof body.password === "string" ? body.password : "";
  const problem = passwordProblem(password);
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });

  // The new password must not be the one-time password itself.
  const same = await createClient(url, anonKey, options).auth.signInWithPassword({ email: user.email, password });
  if (!same.error) {
    return NextResponse.json({ error: "Choose a password different from the one you were given." }, { status: 400 });
  }

  const updated = await admin.auth.admin.updateUserById(user.id, {
    password,
    app_metadata: { ...user.app_metadata, must_change_password: false },
  });
  if (updated.error) {
    return NextResponse.json({ error: updated.error.message || "Could not save the new password." }, { status: 400 });
  }
  return NextResponse.json({ ok: true });
}
