"use client";

import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Wordmark } from "@/components/brand";
import { passwordProblem } from "@/lib/password-rules";
import { getSupabaseBrowserClient } from "@/lib/supabase";

/**
 * An account that was given a one-time password (app_metadata.must_change_password) has to set
 * its own before anything else in the app is shown.
 */
export function FirstPasswordGate({ children }: { children: ReactNode }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [show, setShow] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;
    const read = (user?: { email?: string; app_metadata?: Record<string, unknown> } | null) =>
      setEmail(user?.app_metadata?.must_change_password === true ? user.email || "" : "");
    void supabase.auth.getSession().then(({ data }) => read(data.session?.user));
    const { data } = supabase.auth.onAuthStateChange((_event, session) => read(session?.user));
    return () => data.subscription.unsubscribe();
  }, []);

  if (!email) return <>{children}</>;

  async function save(event: FormEvent) {
    event.preventDefault();
    const problem = passwordProblem(password) || (password !== confirm ? "The two passwords do not match." : null);
    if (problem) { setError(problem); return; }
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;
    setBusy(true);
    setError("");
    try {
      const { data } = await supabase.auth.getSession();
      const response = await fetch("/api/auth/first-password", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${data.session?.access_token || ""}` },
        body: JSON.stringify({ password }),
      });
      const result = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) throw new Error(result.error || "Could not save the new password. Please try again.");
      const signedIn = await supabase.auth.signInWithPassword({ email, password });
      if (signedIn.error) throw new Error("Your password was saved. Please sign out and sign in with it.");
      window.location.reload();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not save the new password. Please try again.");
      setBusy(false);
    }
  }

  async function signOut() {
    await getSupabaseBrowserClient()?.auth.signOut();
    window.location.assign("/?login=team");
  }

  const field = "w-full rounded-2xl border border-[#DDE3E4] bg-white px-4 py-3 text-base text-[#202827] outline-none focus:border-[#174C3C]";

  return (
    <main className="flex min-h-screen items-center justify-center bg-[#EEF2F2] px-4 py-10 text-[#202827]">
      <form onSubmit={save} className="w-full max-w-md rounded-3xl border border-[#DDE3E4] bg-[#FFFFFF] p-6 sm:p-8">
        <Wordmark height={30} />
        <h1 className="mt-5 text-2xl font-black">Set your new password</h1>
        <p className="mt-2 text-sm text-stone-600">
          You signed in with a one-time password. Choose your own password to continue as <b className="break-all">{email}</b>.
        </p>
        <label className="mt-5 block text-sm font-bold">
          New password
          <input className={`${field} mt-1.5`} type={show ? "text" : "password"} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        <label className="mt-4 block text-sm font-bold">
          Type it again
          <input className={`${field} mt-1.5`} type={show ? "text" : "password"} autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        </label>
        <label className="mt-3 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} /> Show password
        </label>
        <p className="mt-2 text-xs text-stone-500">At least 8 characters, not only numbers.</p>
        {error && <p role="alert" className="mt-3 rounded-2xl bg-red-50 px-4 py-3 text-sm font-bold text-red-800">{error}</p>}
        <button type="submit" disabled={busy} className="mt-5 w-full rounded-full bg-[#174C3C] px-5 py-3 text-base font-black text-white disabled:opacity-60">
          {busy ? "Saving…" : "Save password"}
        </button>
        <button type="button" onClick={signOut} className="mt-3 w-full py-2 text-sm font-bold text-stone-600 underline">
          Sign out
        </button>
      </form>
    </main>
  );
}
