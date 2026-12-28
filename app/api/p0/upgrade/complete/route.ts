import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { loadActiveP0UpgradeContextForUser } from "@/lib/p0-upgrade-onboarding";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function maskEmail(email: string): string {
  const clean = email.trim().toLowerCase();
  const [local, domain] = clean.split("@");
  if (!local || !domain) return "the invited email";
  const prefix = local.slice(0, Math.min(2, local.length));
  return `${prefix}${"*".repeat(Math.max(2, local.length - prefix.length))}@${domain}`;
}

function createClients(request: Request) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");

  if (!url || !anonKey || !serviceRoleKey || !token) return null;

  const caller = createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  const admin = createClient(url, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  return { caller, admin, token };
}

export async function GET(request: Request) {
  const clients = createClients(request);
  if (!clients) {
    return NextResponse.json({ error: "Sign in with the invited vendor account first." }, { status: 401 });
  }

  const { data: authData, error: authError } = await clients.caller.auth.getUser(clients.token);
  if (authError || !authData.user) {
    return NextResponse.json({ error: "Please sign in again to load your upgrade invitation." }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const invitationId = searchParams.get("invitation")?.trim() || undefined;
  if (invitationId && !UUID_RE.test(invitationId)) {
    return NextResponse.json({ error: "The invitation link is invalid." }, { status: 400 });
  }

  const upgradeContext = await loadActiveP0UpgradeContextForUser(
    clients.admin,
    authData.user.id,
    authData.user.email || null,
    invitationId,
  );
  if (!upgradeContext) {
    if (invitationId) {
      const { data: rawInvite } = await clients.admin
        .from("p0_upgrade_invitations")
        .select("id,invited_email,provider_user_id,status,expires_at")
        .eq("id", invitationId)
        .maybeSingle();
      if (rawInvite) {
        const signedInEmail = String(authData.user.email || "").trim().toLowerCase();
        const invitedEmail = String(rawInvite.invited_email || "").trim().toLowerCase();
        if (invitedEmail && signedInEmail !== invitedEmail) {
          return NextResponse.json(
            {
              error: `You are signed in as ${signedInEmail || "another account"}. Sign out and sign in with the invited vendor account (${maskEmail(invitedEmail)}).`,
              mismatch: true,
              signedInEmail,
              invitedEmailMasked: maskEmail(invitedEmail),
            },
            { status: 409 },
          );
        }
        if (rawInvite.expires_at && new Date(String(rawInvite.expires_at)).getTime() <= Date.now()) {
          return NextResponse.json(
            { error: "This upgrade invitation link has expired. Ask Operations or Admin to resend the invite." },
            { status: 410 },
          );
        }
        if (rawInvite.status === "completed") {
          return NextResponse.json(
            { error: "This upgrade invitation has already been completed." },
            { status: 409 },
          );
        }
        if (rawInvite.status === "onboarding_submitted") {
          return NextResponse.json(
            { error: "Upgrade onboarding has already been submitted and is awaiting Operations verification." },
            { status: 409 },
          );
        }
        if (rawInvite.status === "revoked") {
          return NextResponse.json(
            { error: "This upgrade invitation was revoked. Ask Operations or Admin for a new invite." },
            { status: 410 },
          );
        }
      }
    }
    return NextResponse.json({ error: "No active Taster upgrade invitation was found for this account." }, { status: 404 });
  }

  return NextResponse.json({
    ok: true,
    mode: "onboarding_required",
    onboardingRequired: true,
    upgradeContext,
  });
}

export async function POST(request: Request) {
  const clients = createClients(request);
  if (!clients) {
    return NextResponse.json({ error: "Sign in with the invited vendor account first." }, { status: 401 });
  }

  let invitationId = "";
  try {
    const body = (await request.json()) as { invitationId?: string };
    invitationId = String(body.invitationId || "").trim();
    if (!UUID_RE.test(invitationId)) {
      return NextResponse.json({ error: "The invitation link is invalid." }, { status: 400 });
    }
  } catch {
    return NextResponse.json({ error: "The invitation request is invalid." }, { status: 400 });
  }

  const { data: authData, error: authError } = await clients.caller.auth.getUser(clients.token);
  if (authError || !authData.user) {
    return NextResponse.json(
      { error: "The authenticated vendor account could not be verified. Please sign in again." },
      { status: 401 },
    );
  }

  const { data: p0VendorId, error: upgradeError } = await clients.admin.rpc("p0_complete_upgrade", {
    p_invitation: invitationId,
    p_invitee: authData.user.id,
  });

  if (upgradeError) {
    const message = /p0_upgrade_invitations|p0_vendor_history|p0_complete_upgrade/i.test(upgradeError.message)
      ? "Taster upgrade onboarding is unavailable until the reviewed lifecycle migration is applied."
      : upgradeError.message;
    return NextResponse.json({ error: message }, { status: 409 });
  }

  const upgradeContext = await loadActiveP0UpgradeContextForUser(
    clients.admin,
    authData.user.id,
    authData.user.email || null,
    invitationId,
  );

  return NextResponse.json({
    ok: true,
    mode: "onboarding_required",
    completed: false,
    onboardingRequired: true,
    invitationId,
    p0VendorId: String(p0VendorId || upgradeContext?.p0VendorId || ""),
    upgradeContext,
  });
}
