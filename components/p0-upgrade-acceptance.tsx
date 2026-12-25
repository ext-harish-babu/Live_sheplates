"use client";

import { useEffect, useState } from "react";
import { errorMessage } from "@/lib/error-message";
import Link from "next/link";
import { getAccessToken, getSupabaseBrowserClient } from "@/lib/supabase";
import type { P0UpgradeOnboardingContext } from "@/lib/p0-upgrade-onboarding";

export function P0UpgradeAcceptance({ invitationId: initialInvitationId }: { invitationId?: string }) {
  const [invitationId] = useState(() => {
    if (initialInvitationId) return initialInvitationId;
    return typeof window === "undefined"
      ? ""
      : new URL(window.location.href).searchParams.get("invitation") || "";
  });
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [signedInAs, setSignedInAs] = useState("");
  const [accountMismatch, setAccountMismatch] = useState<{ signedInEmail: string; invitedEmailMasked: string } | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [upgradePreview, setUpgradePreview] = useState<P0UpgradeOnboardingContext | null>(null);

  async function loadUpgradePreview(token: string) {
    if (!invitationId) return;
    const res = await fetch(`/api/p0/upgrade/complete?invitation=${encodeURIComponent(invitationId)}`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    }).catch(() => null);
    if (!res) return;
    const json = (await res.json().catch(() => ({}))) as {
      upgradeContext?: P0UpgradeOnboardingContext | null;
      mismatch?: boolean;
      signedInEmail?: string;
      invitedEmailMasked?: string;
      error?: string;
    };
    if (res.ok && json.upgradeContext) {
      setAccountMismatch(null);
      setError("");
      setUpgradePreview(json.upgradeContext);
      return;
    }
    if (json.mismatch && json.invitedEmailMasked) {
      setUpgradePreview(null);
      setAccountMismatch({
        signedInEmail: json.signedInEmail || "",
        invitedEmailMasked: json.invitedEmailMasked,
      });
      setError(json.error || "Sign out and sign in with the invited vendor account.");
      return;
    }
    if (json.error) {
      setUpgradePreview(null);
      setAccountMismatch(null);
      setError(json.error);
    }
  }

  useEffect(() => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase) {
      window.setTimeout(() => setError("Account sign-in is unavailable in this deployment."), 0);
      return;
    }
    void supabase.auth.getSession().then(async ({ data, error: sessionError }) => {
      if (sessionError) {
        setError(sessionError.message);
        return;
      }
      if (data.session) {
        setReady(true);
        setSignedInAs(data.session.user.email || "");
        await loadUpgradePreview(data.session.access_token);
      }
    });
  }, [invitationId]);

  async function signIn(event: React.FormEvent) {
    event.preventDefault();
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;
    setBusy(true);
    setError("");
    const { data, error: signInError } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
    setBusy(false);
    if (signInError || !data.session) return setError("That email and password did not match. Check them and try again.");
    setReady(true);
    setSignedInAs(data.session.user.email || "");
    setPassword("");
    await loadUpgradePreview(data.session.access_token);
  }

  async function switchAccount() {
    await getSupabaseBrowserClient()?.auth.signOut();
    setReady(false);
    setSignedInAs("");
    setAccountMismatch(null);
    setUpgradePreview(null);
    setError("");
    setMessage("");
  }

  async function startOnboarding() {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      if (!invitationId) throw new Error("The invitation link is missing its invitation ID.");
      const token = await getAccessToken();
      if (!token) throw new Error("Sign in with the invited vendor account, then reopen this invitation link.");
      const response = await fetch("/api/p0/upgrade/complete", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ invitationId }),
      });
      const result = (await response.json()) as {
        ok?: boolean;
        onboardingRequired?: boolean;
        invitationId?: string;
        upgradeContext?: P0UpgradeOnboardingContext | null;
        error?: string;
      };
      if (!response.ok || (!result.ok && !result.onboardingRequired)) {
        throw new Error(result.error || "The upgrade invitation could not be verified.");
      }
      setMessage(
        "Account ownership confirmed. Opening the full Vendor Onboarding wizard so you can complete your compliance documents and Partnership Agreement…",
      );
      try {
        const supabase = getSupabaseBrowserClient();
        if (!supabase) throw new Error("Account sign-in is unavailable.");
        const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
        const user = sessionData.session?.user;
        if (sessionError || !user?.email) throw sessionError || new Error("The authenticated account could not be loaded.");
        const fullName = user.user_metadata?.full_name;
        window.localStorage.setItem(
          "sheplates-v3-session",
          JSON.stringify({
            email: user.email,
            name:
              (typeof fullName === "string" && fullName) ||
              result.upgradeContext?.prefill.ownerName ||
              user.email.split("@")[0],
            role: "vendor",
            userId: user.id,
            p0UpgradeInvitationId: result.invitationId || invitationId,
            p0UpgradeOnboardingStarted: true,
            toursCompleted: [],
          }),
        );
        window.setTimeout(() => window.location.assign("/"), 700);
      } catch {
        setError("Account verified, but the onboarding session could not be prepared. Sign out and sign in again to continue.");
      }
    } catch (caught) {
      setError(errorMessage(caught, "The upgrade invitation could not be started."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="grid min-h-screen place-items-center bg-[var(--s-f3ebda,#EAEAEA)] p-5">
      <section className="w-full max-w-lg rounded-3xl border border-stone-200 bg-white p-6 shadow-xl sm:p-8">
        <p className="text-xs font-black uppercase tracking-[.15em] text-[var(--s-a33f27,#174C3C)]">
          Sheplates Taster Upgrade Onboarding
        </p>
        <h1 className="mt-2 text-2xl font-black">Complete Subscription Vendor Onboarding</h1>
        <p className="mt-3 text-sm leading-6 text-stone-600">
          To upgrade from a <b>Taster</b> listing to a subscription plan{upgradePreview ? ` (${upgradePreview.targetPlanName})` : ""}, you must submit all required business details, compliance documents, and the signed Vendor Partnership Agreement.
        </p>
        <div className="mt-3 rounded-2xl border border-emerald-200 bg-emerald-50/70 p-3 text-xs text-emerald-950 space-y-1">
          <p className="font-bold">How the upgrade transition works:</p>
          <p>1. Existing verified Taster details &amp; documents are pre-filled (you may replace any file).</p>
          <p>2. Submit remaining mandatory documents (PAN, entity docs, GST/FSSAI, bank &amp; address proofs) and sign the Partnership Agreement.</p>
          <p>3. Operations verifies your documents and sends a Razorpay subscription payment link.</p>
          <p>4. Your current Taster listing stays live on Customer Marketplace until Operations confirms payment and activates your upgraded store.</p>
        </div>
        {upgradePreview && (
          <div className="mt-4 rounded-2xl border border-stone-200 bg-[#FBF7EE] p-3 text-xs text-stone-700">
            <div><b>Business:</b> {upgradePreview.prefill.businessName}</div>
            <div><b>Target Plan:</b> {upgradePreview.targetPlanName}</div>
            <div><b>Pre-verified documents carried forward:</b> {upgradePreview.reusableDocs.length}</div>
          </div>
        )}
        {ready && signedInAs && (
          <p className="mt-5 text-sm text-stone-700">
            Signed in as <b>{signedInAs}</b>. This must be the account the invitation was sent to.{" "}
            <button type="button" onClick={() => void switchAccount()} className="font-black text-[var(--s-a33f27,#174C3C)] underline">
              Use another account
            </button>
          </p>
        )}
        {!ready && (
          <form onSubmit={(event) => void signIn(event)} className="mt-5 grid gap-3" aria-label="Sign in to accept the invitation">
            <p className="text-sm text-stone-700">Sign in with the vendor account this invitation was sent to. You will return to this page.</p>
            <input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Vendor account email" className="h-11 rounded-xl border border-stone-300 px-3 text-sm" />
            <input type="password" required autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Password" className="h-11 rounded-xl border border-stone-300 px-3 text-sm" />
            <button type="submit" disabled={busy} className="rounded-xl bg-[var(--s-cc3a1e,#174C3C)] px-5 py-3 text-sm font-black text-white disabled:opacity-50">
              {busy ? "Signing in…" : "Sign in"}
            </button>
          </form>
        )}
        {accountMismatch && (
          <div role="alert" className="mt-4 rounded-2xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-950 space-y-2">
            <p className="font-bold">Wrong account signed in</p>
            <p>
              You are currently signed in as <b>{accountMismatch.signedInEmail || signedInAs}</b>, but this upgrade invitation was sent to <b>{accountMismatch.invitedEmailMasked}</b>.
            </p>
            <button
              type="button"
              onClick={() => void switchAccount()}
              className="rounded-lg bg-amber-900 px-3 py-1.5 text-xs font-bold text-white hover:bg-amber-950"
            >
              Sign out &amp; sign in as vendor
            </button>
          </div>
        )}
        {message && <p role="status" className="mt-5 rounded-xl bg-emerald-50 p-3 text-sm font-semibold text-emerald-800">{message}</p>}
        {error && !accountMismatch && <p role="alert" className="mt-5 rounded-xl bg-red-50 p-3 text-sm font-semibold text-red-800">{error}</p>}
        <div className="mt-6 flex flex-wrap gap-3">
          <button type="button" onClick={() => void startOnboarding()} disabled={!ready || busy || Boolean(message) || Boolean(accountMismatch)} className="rounded-xl bg-[var(--s-cc3a1e,#174C3C)] px-5 py-3 text-sm font-black text-white disabled:opacity-50">
            {busy
              ? "Validating invitation…"
              : upgradePreview?.invitationStatus === "onboarding_in_progress"
                ? "Resume Vendor Onboarding"
                : "Continue to Vendor Onboarding"}
          </button>
          <Link href="/" className="rounded-xl border border-stone-200 px-5 py-3 text-sm font-black text-stone-700">Back to Sheplates</Link>
        </div>
        <p className="mt-5 text-xs leading-5 text-stone-500">
          The server checks account identity, invitation expiry, and Taster store eligibility before starting full subscription onboarding.
        </p>
      </section>
    </main>
  );
}
