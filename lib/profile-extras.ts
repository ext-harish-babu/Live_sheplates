"use client";
// Photo, cover photo and gender. They are private to the customer: social_profiles is readable by everyone, so these
// live in their own owner-only table (supabase/migrations/20261223000100_customer_profile_extras.sql). Demo mode keeps
// them in this browser.
import { useCallback, useEffect, useState } from "react";
import { getSupabaseBrowserClient, isLiveSupabaseMode } from "@/lib/supabase";

export type ProfileExtras = { photo: string; cover: string; gender: string };
export const GENDERS = ["Female", "Male", "Other", "Prefer not to say"] as const;
const EMPTY: ProfileExtras = { photo: "", cover: "", gender: "" };
const storageKey = (email: string) => `sheplates-profile-extras-v1:${email.toLowerCase()}`;

async function signedInId() {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) return null;
  const { data } = await supabase.auth.getUser();
  return data.user ? { supabase, id: data.user.id } : null;
}

export function useProfileExtras(email: string) {
  const [extras, setExtras] = useState<ProfileExtras>(EMPTY);
  // False until loaded, and stays false where the table is missing, so the fields are never offered and then lost.
  const [available, setAvailable] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!isLiveSupabaseMode()) {
        let stored = EMPTY;
        try { stored = { ...EMPTY, ...JSON.parse(localStorage.getItem(storageKey(email)) || "{}") }; } catch { /* unreadable: start empty */ }
        if (!cancelled) { setExtras(stored); setAvailable(true); }
        return;
      }
      const me = await signedInId();
      if (!me) return;
      const result = await me.supabase.from("customer_profile_extras").select("photo,cover,gender").eq("user_id", me.id).maybeSingle();
      if (cancelled || result.error) return;
      setExtras({ photo: result.data?.photo || "", cover: result.data?.cover || "", gender: result.data?.gender || "" });
      setAvailable(true);
    })().catch(() => { /* leave the fields off */ });
    return () => { cancelled = true; };
  }, [email]);

  const save = useCallback(async (next: ProfileExtras) => {
    if (!isLiveSupabaseMode()) {
      try { localStorage.setItem(storageKey(email), JSON.stringify(next)); } catch { throw new Error("This browser has no room left for the photos"); }
    } else {
      const me = await signedInId();
      if (!me) throw new Error("Please sign in again");
      const result = await me.supabase.from("customer_profile_extras").upsert({ user_id: me.id, ...next, updated_at: new Date().toISOString() }, { onConflict: "user_id" });
      if (result.error) throw new Error("Your photo and details could not be saved");
    }
    setExtras(next);
  }, [email]);

  return { extras, available, save };
}

export async function saveOwnPhone(phone: string) {
  if (!isLiveSupabaseMode()) return;
  const me = await signedInId();
  if (!me) throw new Error("Please sign in again");
  const result = await me.supabase.from("profiles").update({ phone }).eq("id", me.id);
  if (result.error) throw new Error("Your phone number could not be saved");
}
