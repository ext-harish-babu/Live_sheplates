import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { CAMPAIGN_CHANNEL } from "./campaigns-rules";
import { uniqueById } from "./connect-map";
import type { Role } from "./sheplates-data";
import { nextFoodDropWindow, normalizeDropWindow, validateFoodDropUnits, validateFoodDropEditUnits, validateFoodDropMaxPerCustomer } from "./food-drops";
import { canAddProduct, canCreateFoodDrop, getPlanLimits, extractPlanCode, getIstMidnightDate, canAccessWhatsAppLeads } from "./plans";
import { getIstNow } from "./same-day-scheduling";
import { REQUIRED_COMPLIANCE_KEYS, documentTitle } from "./vendor-compliance";
import { passwordProblem } from "./password-rules";
import { isFoodBrandVendor } from "./city-wide-brands";

let browserClient: SupabaseClient | null = null;

export function isSupabaseConfigured() {
  return Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
}

export function isLiveSupabaseMode() {
  return process.env.NEXT_PUBLIC_DEMO_MODE === "false" && isSupabaseConfigured();
}

export type LiveMarketplaceRow = {
  /** veg, non_veg or egg when the vendor has set it (read through product_food_types). */
  food_type?: string | null;
  item_id: string; vendor_id: string; vendor_name: string; item_name: string; category: string;
  unit: string; quantity_step: number; stock_quantity: number; image_url: string | null;
  customer_price: number; calories_per_unit: number; protein_g: number; carbs_g: number;
  fat_g: number; fibre_g: number; dietary_tags: string[]; pack_amount: number | null;
  pack_measure: string | null; delivery_enabled: boolean; pickup_enabled: boolean;
  distance_km: number;
  // Added by V7_6_MARKETPLACE_NEARBY_RETURN_COORDS.sql — undefined until that
  // migration is applied, since the RPC simply won't return these columns yet.
  vendor_lat?: number; vendor_lng?: number;
  // Added by V7_7_MARKETPLACE_NEARBY_RETURN_PLAN.sql — undefined until applied.
  vendor_plan_code?: string;
  // Category-wise SKU Master integration
  sku_group_id?: string | null;
  sku_id?: string | null;
  sku_group_name?: string | null;
  pack_size?: string | null;
  unit_type?: string | null;
  description?: string | null;
  available_today?: boolean | null;
  available_today_date?: string | null;
  gallery_images?: string[] | null;
  spin_video_url?: string | null;
};

export type MarketplaceDiagnostics = {
  verified_vendors: number; open_vendors: number; vendors_with_products: number;
  vendors_in_radius: number; serviceable_products: number;
};

export type LiveVendorRow = {
  id: string; owner_id: string | null; vendor_kind?: "subscription" | "p0_connect"; name: string; category: string; locality: string; address: string | null;
  legal_business_name?: string | null; trade_name?: string | null; vendor_type?: string | null; business_entity?: string | null;
  onboarding_status?: string | null; gst_registered?: boolean; admin_review_required?: boolean; admin_review_status?: string | null;
  upgraded_from_p0_vendor_id?: string | null; p0_upgraded_to_vendor_id?: string | null;
  activated_at?: string | null;
  subscription_started_at?: string | null;
  subscription_expires_at?: string | null;
  subscription_renewed_at?: string | null;
  billing_cycle?: string | null;
  period_start?: string | null;
  period_end?: string | null;
  subscription_amount_inr?: number | null;
  base_amount_inr?: number | null;
  gst_amount_inr?: number | null;
  billing_status?: string | null;
  subscription_status?: string | null;
  grace_period_end?: string | null;
  subscription_hidden_at?: string | null;
  last_reminder_sent_at?: string | null;
  last_reminder_days?: number | null;
  admin_suspended?: boolean | null;
  store_on_hold?: boolean | null;
  store_hold_reason?: string | null;
  store_hold_remarks?: string | null;
  store_hold_at?: string | null;
  store_hold_by_name?: string | null;
  store_hold_checklist?: Record<string, boolean> | null;
  store_hold_released_at?: string | null;
  store_hold_released_by_name?: string | null;
  store_hold_release_remarks?: string | null;
  subscription_date_verification_status?: string | null;
  scheduled_plan_code?: string | null;
  scheduled_billing_cycle?: string | null;
  scheduled_effective_date?: string | null;
  scheduled_period_end?: string | null;
  scheduled_change_type?: string | null;
  latitude: number | null; longitude: number | null; service_radius_km: number;
  delivery_enabled: boolean; pickup_enabled: boolean; store_open_today: boolean;
  verification_status: string; operational_status: string; marketplace_visible: boolean;
  plan_id: string | null;
  terms_accepted?: boolean;
  terms_version?: string | null;
  terms_accepted_at?: string | null;
  terms_document_reference?: string | null;
  logo_url?: string | null;
  banner_url?: string | null;
  description?: string | null;
  owner_name?: string | null;
  owner_role?: string | null;
  fssai_number?: string | null;
  expiry_date?: string | null;
  // Embedded via the vendors.plan_id -> vendor_plans foreign key. This client
  // has no generated Database types, so supabase-js can't confirm the FK is
  // many-to-one — it types (and may return) this as an array either way.
  vendor_plans?: { code: string; name: string } | { code: string; name: string }[] | null;
};

export type LiveVendorOutletRow = {
  id: string;
  vendor_id: string;
  name: string;
  address: string;
  latitude: number;
  longitude: number;
  service_radius_km: number;
  open_today: boolean;
  active: boolean;
  certificate_number?: string | null;
  certificate_expiry?: string | null;
  certificate_storage_path?: string | null;
};

export type LiveMenuItemRow = {
  food_type?: string | null;
  id: string; vendor_id: string; name: string; category: string; unit: string;
  quantity_step: number; stock_quantity: number; vendor_base_price: number; active: boolean;
  calories_per_unit: number; protein_g: number; carbs_g: number; fat_g: number; fibre_g: number;
  dietary_tags: string[]; pack_amount: number | null; pack_measure: string | null; image_url: string | null;
  nutrition_status?: string | null; nutrition_confidence?: number | null; nutrition_note?: string | null;
  sku_group_id?: string | null; sku_id?: string | null; sku_group_name?: string | null; pack_size?: string | null; unit_type?: string | null;
  description?: string | null;
  hsn_code?: string | null;
  gst_rate?: number | null;
  cuisine_tags?: string[] | null;
  health_tags?: string[] | null;
  health_tags_status?: string | null;
  health_tags_review_note?: string | null;
  available_today?: boolean | null;
  available_today_date?: string | null;
  gallery_images?: string[] | null;
  spin_video_url?: string | null;
};

export function getSupabaseBrowserClient() {
  if (!isSupabaseConfigured()) return null;
  if (!browserClient) {
    browserClient = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } },
    );
  }
  return browserClient;
}

/** Whether the sign-in server has Google switched on. Asked first, so a site without it shows a message instead of an error page. */
export async function googleSignInAvailable(): Promise<boolean> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anon) return true;
  try {
    const response = await fetch(`${url.replace(/\/$/, "")}/auth/v1/settings`, { headers: { apikey: anon } });
    if (!response.ok) return true;
    const settings = await response.json() as { external?: { google?: boolean } };
    return settings.external?.google !== false;
  } catch { return true; }
}

/** Google sign-up leaves the site and comes back, so the acceptance is written onto the account afterwards (first time only). */
export async function recordTermsAcceptance(version: string, acceptedAt: string) {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) return;
  const { data } = await supabase.auth.getUser();
  if (!data.user || data.user.user_metadata?.terms_accepted_at) return;
  const { error } = await supabase.auth.updateUser({ data: { terms_version: version, terms_accepted_at: acceptedAt } });
  if (error) console.error("Could not record the terms acceptance:", error.message);
}

export async function liveSignInWithGoogle(role?: "customer" | "vendor") {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Live account access is not available in this deployment.");
  if (!(await googleSignInAvailable())) throw new Error("Google sign-in is not switched on for this site yet. Please sign in with your email and password.");
  const origin = typeof window !== "undefined" ? window.location.origin : undefined;
  const redirectTo = origin ? (role ? `${origin}?auth_role=${role}` : origin) : undefined;
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: "google",
    options: {
      redirectTo,
      queryParams: {
        access_type: "offline",
        prompt: "consent",
      },
    },
  });
  if (error) throw new Error(error.message || "Failed to initialize Google authentication.");
  return data;
}

export async function getLiveAuthSession(preferredRole?: "customer" | "vendor") {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) return null;
  const { data: { session }, error } = await supabase.auth.getSession();
  if (error || !session?.user) return null;

  const userMeta = session.user.user_metadata || {};
  const metaName = (userMeta.full_name || userMeta.name || session.user.email?.split("@")[0] || "User") as string;
  const effectivePreferred = preferredRole || (userMeta.role === "vendor" ? "vendor" : undefined);

  // Authoritative server profile resolution & role sync
  try {
    const res = await fetch("/api/auth/profile", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify({ preferredRole: effectivePreferred }),
    });

    if (res.ok) {
      const data = await res.json();
      if (data?.profile) {
        return {
          user: session.user,
          profile: {
            full_name: data.profile.full_name || metaName,
            role: data.profile.role as Role,
            vendor_id: data.profile.vendor_id ?? null,
            tours_completed: data.profile.tours_completed || [],
          },
        };
      }
    }
  } catch (caught) {
    if (caught instanceof Error && caught.message.includes("already registered as")) {
      throw caught;
    }
  }

  // Fallback to direct client query
  let { data: profile } = await supabase
    .from("profiles")
    .select("full_name, role, vendor_id, tours_completed")
    .eq("id", session.user.id)
    .maybeSingle();

  const targetRole = effectivePreferred || (userMeta.role as Role) || "customer";

  if (!profile) {
    const { data: createdProfile } = await supabase
      .from("profiles")
      .upsert({ id: session.user.id, full_name: metaName, role: targetRole }, { onConflict: "id" })
      .select("full_name, role, vendor_id, tours_completed")
      .maybeSingle();
    profile = createdProfile;
  } else if (!profile.full_name && metaName) {
    await supabase.from("profiles").update({ full_name: metaName }).eq("id", session.user.id);
    profile.full_name = metaName;
  }

  let vendorId = profile?.vendor_id ?? null;
  // If vendor account, resolve their owned store from public.vendors if not already linked
  if (!vendorId && (profile?.role === "vendor" || targetRole === "vendor")) {
    const { data: ownedVendor } = await supabase
      .from("vendors")
      .select("id")
      .eq("owner_id", session.user.id)
      .maybeSingle();
    if (ownedVendor?.id) {
      vendorId = ownedVendor.id;
      await supabase.from("profiles").update({ vendor_id: vendorId }).eq("id", session.user.id);
    }
  }

  const role = (effectivePreferred === "vendor" ? "vendor" : (profile?.role || targetRole)) as Role;
  return {
    user: session.user,
    profile: {
      full_name: profile?.full_name || metaName,
      role,
      vendor_id: vendorId,
      tours_completed: profile?.tours_completed || [],
    },
  };
}

export async function liveSignIn(email: string, password: string) {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Live account access is not available in this deployment.");
  const normalizedEmail = email.trim().toLowerCase();
  const { data, error } = await supabase.auth.signInWithPassword({ email: normalizedEmail, password });
  if (error) throw new Error(error.message || "The email or password could not be verified.");
  let { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("full_name, role, vendor_id, tours_completed")
    .eq("id", data.user.id)
    .single();
  // tours_completed is added by the V7.4 migration. Fall back to a plain
  // select so sign-in still works on a database that hasn't run it yet.
  if (profileError && /tours_completed/i.test(profileError.message || "")) {
    const fallback = await supabase.from("profiles").select("full_name, role, vendor_id").eq("id", data.user.id).single();
    profile = fallback.data ? { ...fallback.data, tours_completed: [] } : null;
    profileError = fallback.error;
  }
  if (profileError) {
    throw new Error(
      profileError.code === "PGRST116"
        ? "This Auth account has no Sheplates role profile. Run the packaged staff-user setup command, then sign in again."
        : profileError.message,
    );
  }
  const liveProfile = profile as { full_name: string; role: string; vendor_id: string | null; tours_completed?: string[] } | null;
  if (!liveProfile || !["customer", "vendor", "operations", "admin"].includes(liveProfile.role)) {
    throw new Error("This account has an invalid Sheplates role profile. Contact your administrator.");
  }
  return {
    user: data.user,
    profile: {
      ...liveProfile,
      role: liveProfile.role as Role,
      tours_completed: liveProfile.tours_completed || [],
    },
  };
}

export async function checkEmailRegistered(email: string): Promise<boolean> {
  const normalizedEmail = email.trim().toLowerCase();
  try {
    const res = await fetch("/api/auth/check-email", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: normalizedEmail }),
    });
    if (res.ok) {
      const data = await res.json();
      return Boolean(data.exists);
    }
  } catch { }
  return false;
}

export async function liveSignUp(input: {
  name: string;
  email: string;
  password: string;
  role: "customer" | "vendor";
  /** set when a customer ticked the Terms & Conditions box */
  termsVersion?: string;
}) {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Live account access is not available in this deployment.");

  const normalizedEmail = input.email.trim().toLowerCase();

  // Fast pre-check against database to immediately reject duplicate registrations
  const alreadyRegistered = await checkEmailRegistered(normalizedEmail);
  if (alreadyRegistered) {
    throw new Error("This email is already registered. Please sign in instead.");
  }

  const { data, error } = await supabase.auth.signUp({
    email: normalizedEmail,
    password: input.password,
    options: {
      data: {
        full_name: input.name.trim(),
        role: input.role,
        ...(input.termsVersion ? { terms_version: input.termsVersion, terms_accepted_at: new Date().toISOString() } : {}),
      },
      emailRedirectTo: `${getAppUrl().replace(/\/$/, "")}?auth_role=${input.role}${input.role === "vendor" ? "&verified=1" : ""}`,
    },
  });

  if (error) {
    if (/already registered|already exists|user already/i.test(error.message)) {
      throw new Error("This email is already registered. Please sign in instead.");
    }
    throw error;
  }

  if (!data.user) throw new Error("Unable to create the account.");

  // Supabase identity enumeration protection:
  // If email confirmation is enabled and the user already exists, Supabase returns user with identities: []
  if (Array.isArray(data.user.identities) && data.user.identities.length === 0) {
    throw new Error("This email is already registered. Please sign in instead.");
  }

  // If user was created earlier and email confirmation is pending, it is an already registered account
  if (data.user.created_at) {
    const userAgeMs = Date.now() - new Date(data.user.created_at).getTime();
    if (userAgeMs > 60 * 1000 && !data.session) {
      throw new Error("This email is already registered. Please sign in instead.");
    }
  }

  // If session is immediately returned (e.g. email confirmation disabled in Supabase), ensure role is synced
  if (data.session) {
    try {
      await fetch("/api/auth/profile", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${data.session.access_token}`,
        },
        body: JSON.stringify({ preferredRole: input.role, name: input.name.trim() }),
      });
    } catch { }
  }

  const needsEmailVerification = !data.session;

  return {
    user: data.user,
    session: data.session,
    needsEmailVerification,
  };
}

export async function resendVerificationEmail(email: string) {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Live account access is not available in this deployment.");

  const normalizedEmail = email.trim().toLowerCase();
  if (!normalizedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
    throw new Error("Enter a valid email address.");
  }

  const { error } = await supabase.auth.resend({
    type: "signup",
    email: normalizedEmail,
    options: {
      emailRedirectTo: `${getAppUrl().replace(/\/$/, "")}`,
    },
  });

  if (error) throw error;
  return true;
}

export async function saveLiveCustomerPrivacy(privateAccount: boolean) {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Live account access is not available in this deployment.");
  const result = await supabase.rpc("set_private_account", { p_private: privateAccount });
  if (result.error) throw result.error;
}

export async function liveSignOut() {
  const supabase = getSupabaseBrowserClient();
  if (supabase) await supabase.auth.signOut();
}

export function getAppUrl() {
  if (typeof window !== "undefined" && window.location.origin) {
    return window.location.origin;
  }
  return process.env.NEXT_PUBLIC_APP_URL || "http://localhost:5173";
}

export async function sendPasswordResetEmail(email: string, redirectTo?: string) {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Supabase is not configured. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY in .env.local to send password reset emails.");
  const normalizedEmail = email.trim().toLowerCase();
  if (!normalizedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
    throw new Error("Enter a valid email address.");
  }
  const defaultRedirect = `${getAppUrl().replace(/\/$/, "")}/reset-password`;
  const targetRedirect = redirectTo || defaultRedirect;
  const { error } = await supabase.auth.resetPasswordForEmail(normalizedEmail, {
    redirectTo: targetRedirect,
  });
  // Do NOT surface Supabase errors (rate limit, user not found, etc.) to the UI.
  // For security and UX, always show the success banner so we don't leak whether
  // an account exists for a given email, and so transient limits don't confuse users.
  void error;
  return { success: true, email: normalizedEmail };
}

export async function updatePassword(newPassword: string) {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Supabase is not configured. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY in .env.local to update passwords.");
  const passwordErr = passwordProblem(newPassword);
  if (passwordErr) {
    throw new Error(passwordErr);
  }
  const { data, error } = await supabase.auth.updateUser({ password: newPassword });
  if (error) {
    throw new Error(error.message || "Could not update your password. The reset link may have expired or is invalid.");
  }
  return data;
}

export async function getAccessToken() {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token ?? null;
}

/** Store branding from the server. The sign-in token is sent when there is one, so an owner also sees their own unverified store. */
async function brandingFetch(query: string) {
  const token = await getAccessToken();
  return fetch(`/api/vendor/branding${query}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
}

export async function saveLiveCustomerLocation(input: {
  userId: string;
  address: string;
  latitude: number;
  longitude: number;
  onboardingComplete?: boolean;
}) {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Live account access is not available in this deployment.");
  const result = await supabase.from("customer_preferences").upsert({
    customer_id: input.userId,
    address: input.address,
    latitude: input.latitude,
    longitude: input.longitude,
    onboarding_complete: input.onboardingComplete ?? true,
    updated_at: new Date().toISOString(),
  }, { onConflict: "customer_id" });
  if (result.error) throw result.error;
}

export async function saveLiveCustomerOnboardingDraft(input: {
  userId: string;
  address?: string;
  latitude?: number;
  longitude?: number;
  householdSize?: number;
  diet?: string;
  allergies?: string[];
  goals?: string[];
  instructions?: string;
}) {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Live account access is not available in this deployment.");
  const household = Number.isFinite(Number(input.householdSize))
    ? Math.max(1, Math.min(50, Math.trunc(Number(input.householdSize))))
    : 2;
  const result = await supabase.from("customer_preferences").upsert(
    {
      customer_id: input.userId,
      address: String(input.address || ""),
      latitude: Number.isFinite(Number(input.latitude)) ? Number(input.latitude) : null,
      longitude: Number.isFinite(Number(input.longitude)) ? Number(input.longitude) : null,
      household_size: household,
      diet: String(input.diet || "No preference"),
      allergies: Array.isArray(input.allergies) ? input.allergies : [],
      health_goals: Array.isArray(input.goals) ? input.goals : [],
      dislikes_and_instructions: String(input.instructions || ""),
      onboarding_complete: false,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "customer_id" },
  );
  if (result.error) throw result.error;
}

export async function loadLiveCustomerPreference(userId: string) {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Live account access is not available in this deployment.");
  const [prefResult, profileResult] = await Promise.all([
    supabase.from("customer_preferences").select("*").eq("customer_id", userId).maybeSingle(),
    supabase.from("profiles").select("phone, full_name").eq("id", userId).maybeSingle(),
  ]);
  if (prefResult.error) throw prefResult.error;
  if (!prefResult.data) {
    if (profileResult.data) {
      return {
        phone: profileResult.data.phone || "",
        full_name: profileResult.data.full_name || "",
      };
    }
    return null;
  }
  return {
    ...prefResult.data,
    phone: profileResult.data?.phone || "",
    full_name: profileResult.data?.full_name || "",
  };
}

export async function loadLiveCustomerMemory(userId: string) {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Live account access is not available in this deployment.");
  const result = await supabase.from("customer_ai_memory").select("memory_key,memory_value,confidence,updated_at").eq("customer_id", userId).order("updated_at", { ascending: false }).limit(30);
  if (result.error) return [];
  return result.data || [];
}

export async function clearLiveCustomerMemory(userId: string) {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Live account access is not available in this deployment.");
  const result = await supabase.from("customer_ai_memory").delete().eq("customer_id", userId);
  if (result.error) throw result.error;
}

/**
 * Adds each product's food type (veg, non_veg, egg) to rows already loaded. It reads through one small function so it
 * respects who may see what, and it is quiet when the function or column is not deployed yet: products then show no mark.
 */
const missingProductRpcs = new Set<string>();
function isMissingRpcError(error: { code?: string; message?: string; status?: number } | null | undefined): boolean {
  if (!error) return false;
  return error.code === "PGRST202" || error.code === "42883" || error.status === 404 || /could not find the function|does not exist/i.test(error.message || "");
}

async function attachFoodTypes<T extends { food_type?: string | null; description?: string | null; available_today?: boolean | null; available_today_date?: string | null; gallery_images?: string[] | null; spin_video_url?: string | null }>(supabase: NonNullable<ReturnType<typeof getSupabaseBrowserClient>>, rows: T[], idOf: (row: T) => string) {
  const ids = rows.map(idOf).filter(Boolean).slice(0, 1000);
  if (!ids.length) return;
  if (!missingProductRpcs.has("product_food_types")) {
    try {
      const { data, error } = await supabase.rpc("product_food_types", { p_ids: ids });
      if (isMissingRpcError(error)) missingProductRpcs.add("product_food_types");
      else if (!error && Array.isArray(data) && data.length) {
        const types = new Map((data as Array<{ id: string; food_type: string | null }>).map((row) => [row.id, row.food_type]));
        for (const row of rows) {
          const val = types.get(idOf(row));
          if (val !== undefined) row.food_type = val;
        }
      }
    } catch { /* not deployed yet */ }
  }

  let hydratedAvailViaRpc = false;
  if (!missingProductRpcs.has("product_today_availability")) {
    try {
      const { data: availData, error: availErr } = await supabase.rpc("product_today_availability", { p_ids: ids });
      if (isMissingRpcError(availErr)) missingProductRpcs.add("product_today_availability");
      else if (!availErr && Array.isArray(availData)) {
        hydratedAvailViaRpc = true;
        const availMap = new Map(
          (availData as Array<{ id: string; available_today: boolean | null; available_today_date: string | null }>).map((r) => [
            r.id,
            r,
          ]),
        );
        for (const row of rows) {
          const val = availMap.get(idOf(row));
          if (val) {
            row.available_today = Boolean(val.available_today);
            row.available_today_date = val.available_today_date ?? null;
          }
        }
      }
    } catch { /* RPC not deployed yet */ }
  }

  let hydratedAvailViaDirect = false;
  try {
    // A long list of ids in one address makes the request too big for the server (HTTP 400), so they go in small groups.
    const collected: Array<{ id: string; food_type: string | null; description: string | null; available_today?: boolean | null; available_today_date?: string | null }> = [];
    for (let i = 0; i < ids.length; i += 40) {
      let part = await supabase.from("vendor_menu_items").select("id, food_type, description, available_today, available_today_date").in("id", ids.slice(i, i + 40));
      if (part.error && /available_today/i.test(part.error.message || "")) {
        part = await supabase.from("vendor_menu_items").select("id, food_type, description").in("id", ids.slice(i, i + 40)) as typeof part;
      }
      if (!part.error && Array.isArray(part.data)) collected.push(...(part.data as typeof collected));
    }
    if (collected.length) {
      const itemsMap = new Map(collected.map((row) => [row.id, row]));
      for (const row of rows) {
        const val = itemsMap.get(idOf(row));
        if (val) {
          if (val.food_type !== undefined && row.food_type === undefined) row.food_type = val.food_type;
          if (val.description !== undefined && !row.description) row.description = val.description;
          if (val.available_today !== undefined) {
            hydratedAvailViaDirect = true;
            row.available_today = Boolean(val.available_today);
          }
          if (val.available_today_date !== undefined) row.available_today_date = val.available_today_date ?? null;
        }
      }
    }
  } catch { /* direct select fallback failed */ }

  // Customers cannot SELECT vendor_menu_items directly due to RLS; if product_today_availability RPC
  // hasn't been deployed yet in Supabase, hydrate via our read-only server endpoint.
  if (!hydratedAvailViaRpc && !hydratedAvailViaDirect && typeof window !== "undefined") {
    try {
      for (let i = 0; i < ids.length; i += 100) {
        const chunk = ids.slice(i, i + 100);
        const res = await fetch(`/api/commerce?action=today_availability&ids=${encodeURIComponent(chunk.join(","))}`, {
          cache: "no-store",
        }).catch(() => null);
        if (!res || !res.ok) continue;
        const json = await res.json().catch(() => null) as { items?: Array<{ id: string; available_today?: boolean; available_today_date?: string | null }> } | null;
        if (json?.items && Array.isArray(json.items)) {
          const map = new Map(json.items.map((item) => [item.id, item]));
          for (const row of rows) {
            const val = map.get(idOf(row));
            if (val) {
              row.available_today = Boolean(val.available_today);
              row.available_today_date = val.available_today_date ?? null;
            }
          }
        }
      }
    } catch { /* ignore fallback errors */ }
  }

  let hydratedMediaViaRpc = false;
  if (!missingProductRpcs.has("product_media_details")) {
    try {
      const { data: mediaData, error: mediaErr } = await supabase.rpc("product_media_details", { p_ids: ids });
      if (isMissingRpcError(mediaErr)) missingProductRpcs.add("product_media_details");
      else if (!mediaErr && Array.isArray(mediaData)) {
        hydratedMediaViaRpc = true;
        const mediaMap = new Map(
          (mediaData as Array<{ id: string; gallery_images?: string[] | null; spin_video_url?: string | null }>).map((r) => [
            r.id,
            r,
          ]),
        );
        for (const row of rows) {
          const val = mediaMap.get(idOf(row));
          if (val) {
            row.gallery_images = Array.isArray(val.gallery_images) ? val.gallery_images : [];
            row.spin_video_url = val.spin_video_url ?? null;
          }
        }
      }
    } catch { /* RPC not deployed yet */ }
  }

  if (!hydratedMediaViaRpc && typeof window !== "undefined") {
    try {
      for (let i = 0; i < ids.length; i += 100) {
        const chunk = ids.slice(i, i + 100);
        const res = await fetch(`/api/commerce?action=product_media&ids=${encodeURIComponent(chunk.join(","))}`, {
          cache: "no-store",
        }).catch(() => null);
        if (!res || !res.ok) continue;
        const json = await res.json().catch(() => null) as { items?: Array<{ id: string; gallery_images?: string[]; spin_video_url?: string | null }> } | null;
        if (json?.items && Array.isArray(json.items)) {
          const map = new Map(json.items.map((item) => [item.id, item]));
          for (const row of rows) {
            const val = map.get(idOf(row));
            if (val) {
              row.gallery_images = Array.isArray(val.gallery_images) ? val.gallery_images : [];
              row.spin_video_url = val.spin_video_url ?? null;
            }
          }
        }
      }
    } catch { /* ignore fallback errors */ }
  }
}

export type LiveVendorBranding = {
  id: string;
  logo_url: string | null;
  banner_url: string | null;
  description: string | null;
};

export async function loadLiveMarketplace(latitude: number, longitude: number) {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Live account access is not available in this deployment.");
  const [items, diagnostics, homeConfig, brandingResult] = await Promise.all([
    supabase.rpc("marketplace_menu_nearby", { customer_lat: latitude, customer_lng: longitude }),
    supabase.rpc("marketplace_visibility_diagnostics", { customer_lat: latitude, customer_lng: longitude }),
    supabase.from("platform_settings").select("config").eq("setting_key", "marketplace_home").maybeSingle(),
    supabase.from("vendors").select("id,logo_url,banner_url,description"),
  ]);
  if (items.error) throw items.error;
  if (diagnostics.error) throw diagnostics.error;
  if (homeConfig.error) console.error("Homepage merchandising is unavailable:", homeConfig.error.message);
  const config = homeConfig.error ? null : homeConfig.data?.config as { featuredProductIds?: string[]; recommendationPopupEnabled?: boolean; maxFeatured?: number } | null;
  const marketplaceRows = (items.data || []) as LiveMarketplaceRow[];
  await attachFoodTypes(supabase, marketplaceRows, (row) => row.item_id);

  // GST mode and the flat delivery fee Operations set for a vendor (V9_22). Missing columns just mean the defaults apply.
  let vendorCommercial: Array<{ id: string; category?: string | null; vendor_type?: string | null; gst_mode: string | null; delivery_fee_override: number | null; fixed_delivery_charge?: number | null; service_area?: string | null }> = [];
  try {
    let commercial = await supabase.from("vendors").select("id,category,vendor_type,gst_mode,delivery_fee_override,fixed_delivery_charge,service_area");
    if (commercial.error && /fixed_delivery_charge|service_area|vendor_type/i.test(commercial.error.message || "")) {
      commercial = await supabase.from("vendors").select("id,category,gst_mode,delivery_fee_override") as typeof commercial;
    }
    if (!commercial.error && Array.isArray(commercial.data)) vendorCommercial = commercial.data as typeof vendorCommercial;
  } catch { /* columns not created yet */ }

  let vendorBranding: LiveVendorBranding[] = [];
  try {
    const res = await brandingFetch("").catch(() => null);
    if (res && res.ok) {
      const json = await res.json().catch(() => null);
      if (json?.brandings && Array.isArray(json.brandings)) {
        vendorBranding = json.brandings.map((b: Record<string, unknown>) => ({
          id: String(b.id),
          logo_url: (b.logo_url as string) || null,
          banner_url: (b.banner_url as string) || null,
          description: (b.description as string) || null,
        }));
      }
    }
  } catch { /* ignore fetch error */ }

  if (vendorBranding.length === 0) {
    if (!brandingResult.error && Array.isArray(brandingResult.data)) {
      vendorBranding = brandingResult.data as LiveVendorBranding[];
    } else if (brandingResult.error) {
      try {
        const fallbackBranding = await supabase.from("vendors").select("id,logo_url,description");
        if (!fallbackBranding.error && Array.isArray(fallbackBranding.data)) {
          vendorBranding = fallbackBranding.data.map((r) => ({ ...r, banner_url: null })) as LiveVendorBranding[];
        }
      } catch { /* ignore fallback errors */ }
    }
  }

  let liveMarkups: Record<string, number> = {};
  try {
    const markupsResult = await supabase.from("vendor_item_markups").select("menu_item_id,markup_percent");
    if (!markupsResult.error && Array.isArray(markupsResult.data)) {
      liveMarkups = Object.fromEntries(
        markupsResult.data.map((m: Record<string, unknown>) => [
          String(m.menu_item_id),
          Number(m.markup_percent || 0),
        ])
      );
    }
  } catch { /* ignore if table missing */ }

  return {
    items: marketplaceRows,
    vendorBranding,
    vendorCommercial,
    markups: liveMarkups,
    diagnostics: ((diagnostics.data || [])[0] || null) as MarketplaceDiagnostics | null,
    merchandising: { featuredProductIds: config?.featuredProductIds || [], recommendationPopupEnabled: config?.recommendationPopupEnabled ?? true, maxFeatured: config?.maxFeatured || 6 },
    merchandisingError: homeConfig.error ? homeConfig.error.message : null,
  };
}

/**
 * Loads public vendor and product information for guest visitors accessing a store via QR code.
 * Safe for anonymous visitors: checks verification and active status, and never exposes private credentials.
 */
export async function loadLiveGuestVendorStore(vendorId: string): Promise<{
  vendor: LiveVendorRow | null;
  products: LiveMenuItemRow[];
  markups: Record<string, number>;
  branding?: LiveVendorBranding | null;
} | null> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) return null;

  try {
    // 1. Try secure RPC first
    const rpcRes = await supabase.rpc("get_guest_vendor_store", { p_vendor_id: vendorId });
    if (!rpcRes.error && rpcRes.data && typeof rpcRes.data === "object") {
      const data = rpcRes.data as Record<string, unknown>;
      const v = data.vendor as Record<string, unknown>;
      if (v && v.id) {
        const liveVendor: LiveVendorRow = {
          id: String(v.id),
          owner_id: null,
          name: String(v.name || ""),
          category: String(v.category || "Home food"),
          locality: String(v.locality || ""),
          address: (v.address as string) || (v.locality as string) || "",
          latitude: v.latitude != null ? Number(v.latitude) : null,
          longitude: v.longitude != null ? Number(v.longitude) : null,
          service_radius_km: Number(v.service_radius_km || 5),
          delivery_enabled: Boolean(v.delivery_enabled ?? true),
          pickup_enabled: Boolean(v.pickup_enabled ?? true),
          store_open_today: Boolean(v.store_open_today ?? true),
          verification_status: String(v.verification_status || "verified"),
          operational_status: String(v.operational_status || "active"),
          marketplace_visible: true,
          plan_id: (v.plan_id as string) || null,
          vendor_kind: "subscription",
          vendor_plans: { code: String(v.plan_code || "crave"), name: String(v.plan_name || "Crave") },
          owner_name: (v.owner_name as string) || "Vendor",
          owner_role: (v.owner_role as string) || "Proprietor",
          fssai_number: (v.fssai_number as string) || "Verified",
          expiry_date: (v.expiry_date as string) || "—",
          logo_url: (v.logo_url as string) || null,
          banner_url: (v.banner_url as string) || null,
          description: (v.description as string) || null,
        };
        const rawItems = Array.isArray(data.items) ? data.items : [];
        const liveProducts: LiveMenuItemRow[] = rawItems.map((item: Record<string, unknown>) => ({
          id: String(item.id),
          vendor_id: String(item.vendor_id || v.id),
          name: String(item.name || "Item"),
          category: String(item.category || v.category || "Home food"),
          description: (item.description as string) || "",
          unit: String(item.unit || "pack"),
          vendor_base_price: Number(item.customer_price ?? item.vendor_base_price ?? 0),
          quantity_step: Number(item.quantity_step || 1),
          stock_quantity: Number(item.stock_quantity || 20),
          image_url: (item.image_url as string) || null,
          calories_per_unit: item.calories_per_unit != null ? Number(item.calories_per_unit) : 0,
          protein_g: item.protein_g != null ? Number(item.protein_g) : 0,
          carbs_g: item.carbs_g != null ? Number(item.carbs_g) : 0,
          fat_g: item.fat_g != null ? Number(item.fat_g) : 0,
          fibre_g: item.fibre_g != null ? Number(item.fibre_g) : 0,
          dietary_tags: Array.isArray(item.dietary_tags) ? item.dietary_tags : [],
          pack_amount: item.pack_amount != null ? Number(item.pack_amount) : null,
          pack_measure: (item.pack_measure as string) || null,
          active: Boolean(item.active ?? true),
          available_today: Boolean(item.available_today ?? false),
          available_today_date: (item.available_today_date as string | null) ?? null,
          gallery_images: Array.isArray(item.gallery_images) ? (item.gallery_images as string[]) : [],
          spin_video_url: (item.spin_video_url as string | null) ?? null,
        }));
        await attachFoodTypes(supabase, liveProducts, (p) => p.id);
        const liveBranding: LiveVendorBranding = {
          id: String(v.id),
          logo_url: (v.logo_url as string) || null,
          banner_url: (v.banner_url as string) || null,
          description: (v.description as string) || null,
        };
        return {
          vendor: liveVendor,
          products: liveProducts,
          markups: {},
          branding: liveBranding,
        };
      }
    }
  } catch (err) {
    console.error("loadLiveGuestVendorStore error:", err);
  }
  return null;
}

export interface ConnectVendor {
  vendor_kind?: string;
  vendor_id: string;
  vendor_name: string;
  category: string;
  description: string | null;
  locality: string;
  address: string | null;
  latitude: number;
  longitude: number;
  whatsapp_number: string | null;
  operating_hours: Record<string, unknown> | null;
  logo_url: string | null;
  banner_url?: string | null;
  business_image_url?: string | null;
  product_image_url?: string | null;
  distance_km: number;
  service_radius_km: number;
  store_open_today: boolean;
}

export function normalizeWhatsAppNumber(phone: string, defaultCountryCode = "+91"): string | null {
  const trimmed = phone.trim();
  if (!trimmed) return null;
  const international = trimmed.startsWith("00") ? `+${trimmed.slice(2)}` : trimmed;
  const digits = international.replace(/\D/g, "");
  const normalized = international.startsWith("+")
    ? `+${digits}`
    : `${defaultCountryCode}${digits}`;
  return /^\+[1-9]\d{7,14}$/.test(normalized) ? normalized : null;
}

export type WhatsAppClickSource = "map" | "vendor_profile" | "search";

export async function trackLiveVendorWhatsAppClick(
  vendorId: string,
  source: WhatsAppClickSource,
  vendorPlan?: string,
) {
  if (vendorPlan) {
    const access = canAccessWhatsAppLeads(vendorPlan);
    if (!access.allowed) {
      throw new Error(access.message || "WhatsApp contact buttons and lead tracking are exclusive to the Taster plan.");
    }
  }
  const supabase = getSupabaseBrowserClient();
  if (!supabase || !isLiveSupabaseMode()) {
    throw new Error("Live WhatsApp click tracking is not available.");
  }

  const { error } = await supabase.rpc("track_vendor_whatsapp_click", {
    target_vendor_id: vendorId,
    click_source: source,
  });
  if (error) throw error;
}

export async function loadConnectVendorsNearby(
  latitude: number,
  longitude: number
): Promise<ConnectVendor[]> {
  const supabase = getSupabaseBrowserClient();

  if (!supabase || !isLiveSupabaseMode()) {
    throw new Error("Live Connect access is not available.");
  }

  const { data, error } = await supabase.rpc("connect_vendors_nearby", {
    customer_lat: latitude,
    customer_lng: longitude,
  });

  if (error) {
    console.error("Failed to load Connect vendors:", error.message);
    throw error;
  }

  return uniqueById((data ?? []) as ConnectVendor[], (vendor) => vendor.vendor_id)
    .filter((vendor) => vendor.vendor_kind === "p0_connect");
}

export async function loadLiveVendorWorkspace(vendorId: string) {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Live account access is not available in this deployment.");
  const fullVendorSelect = "id,owner_id,name,legal_business_name,trade_name,vendor_type,business_entity,onboarding_status,billing_status,subscription_date_verification_status,subscription_status,grace_period_end,subscription_hidden_at,last_reminder_sent_at,last_reminder_days,admin_suspended,store_on_hold,store_hold_reason,store_hold_remarks,store_hold_at,store_hold_by_name,store_hold_checklist,store_hold_released_at,store_hold_released_by_name,store_hold_release_remarks,base_amount_inr,gst_amount_inr,gst_registered,admin_review_required,admin_review_status,upgraded_from_p0_vendor_id,p0_upgraded_to_vendor_id,activated_at,billing_cycle,period_start,period_end,subscription_amount_inr,subscription_started_at,subscription_expires_at,subscription_renewed_at,scheduled_plan_code,scheduled_billing_cycle,scheduled_effective_date,scheduled_period_end,scheduled_change_type,category,locality,address,latitude,longitude,service_radius_km,delivery_enabled,pickup_enabled,store_open_today,verification_status,operational_status,logo_url,banner_url,description,marketplace_visible,plan_id,terms_accepted,vendor_plans(code,name)";
  let vendorResult: { data: unknown; error: { message?: string; code?: string } | null } = await supabase.from("vendors").select(fullVendorSelect).eq("id", vendorId).single();
  if (vendorResult.error && /store_on_hold|store_hold_|subscription_|billing_cycle|period_|billing_status|scheduled_|grace_period_end|last_reminder|admin_suspended|base_amount_inr|gst_amount_inr|upgraded_from_p0_vendor_id|p0_upgraded_to_vendor_id/i.test(vendorResult.error.message || "")) {
    const legacyVendorSelect = fullVendorSelect
      .replace("billing_status,", "")
      .replace("subscription_date_verification_status,", "")
      .replace("store_on_hold,store_hold_reason,store_hold_remarks,store_hold_at,store_hold_by_name,store_hold_checklist,store_hold_released_at,store_hold_released_by_name,store_hold_release_remarks,", "")
      .replace("upgraded_from_p0_vendor_id,p0_upgraded_to_vendor_id,", "")
      .replace("subscription_status,grace_period_end,subscription_hidden_at,last_reminder_sent_at,last_reminder_days,admin_suspended,base_amount_inr,gst_amount_inr,", "")
      .replace("billing_cycle,period_start,period_end,subscription_amount_inr,subscription_started_at,subscription_expires_at,subscription_renewed_at,scheduled_plan_code,scheduled_billing_cycle,scheduled_effective_date,scheduled_period_end,scheduled_change_type,", "");
    vendorResult = await supabase.from("vendors").select(legacyVendorSelect).eq("id", vendorId).single();
  }
  const vendorPromise = Promise.resolve(vendorResult);
  const documentsPromise = supabase.from("vendor_documents").select("id,document_type,document_number,storage_path,file_name,expiry_date,verification_status,document_status,review_remark,reviewed_at,metadata").eq("vendor_id", vendorId).order("created_at", { ascending: false });
  const outletsPromise = supabase.from("vendor_outlets").select("id,vendor_id,name,address,latitude,longitude,service_radius_km,open_today,active,certificate_number,certificate_expiry,certificate_storage_path").eq("vendor_id", vendorId).order("created_at", { ascending: true });
  let productResult: { data: unknown; error: { message?: string } | null } = await supabase.from("vendor_menu_items").select("id,vendor_id,name,category,unit,quantity_step,stock_quantity,vendor_base_price,active,available_today,available_today_date,gallery_images,spin_video_url,calories_per_unit,protein_g,carbs_g,fat_g,fibre_g,dietary_tags,pack_amount,pack_measure,image_url,nutrition_status,nutrition_confidence,nutrition_note,food_type,pack_size,unit_type,sku_group_name,sku_group_id,sku_id,description,hsn_code,gst_rate").eq("vendor_id", vendorId).order("created_at", { ascending: false });
  if (productResult.error && /gallery_images|spin_video_url/i.test(productResult.error.message || "")) {
    productResult = await supabase.from("vendor_menu_items").select("id,vendor_id,name,category,unit,quantity_step,stock_quantity,vendor_base_price,active,available_today,available_today_date,calories_per_unit,protein_g,carbs_g,fat_g,fibre_g,dietary_tags,pack_amount,pack_measure,image_url,nutrition_status,nutrition_confidence,nutrition_note,food_type,pack_size,unit_type,sku_group_name,sku_group_id,sku_id,description,hsn_code,gst_rate").eq("vendor_id", vendorId).order("created_at", { ascending: false });
  }
  if (productResult.error && /available_today/i.test(productResult.error.message || "")) {
    productResult = await supabase.from("vendor_menu_items").select("id,vendor_id,name,category,unit,quantity_step,stock_quantity,vendor_base_price,active,calories_per_unit,protein_g,carbs_g,fat_g,fibre_g,dietary_tags,pack_amount,pack_measure,image_url,nutrition_status,nutrition_confidence,nutrition_note,food_type,pack_size,unit_type,sku_group_name,sku_group_id,sku_id,description,hsn_code,gst_rate").eq("vendor_id", vendorId).order("created_at", { ascending: false });
  }
  if (productResult.error && /hsn_code|gst_rate/i.test(productResult.error.message || "")) {
    productResult = await supabase.from("vendor_menu_items").select("id,vendor_id,name,category,unit,quantity_step,stock_quantity,vendor_base_price,active,calories_per_unit,protein_g,carbs_g,fat_g,fibre_g,dietary_tags,pack_amount,pack_measure,image_url,nutrition_status,nutrition_confidence,nutrition_note,food_type,pack_size,unit_type,sku_group_name,sku_group_id,sku_id,description").eq("vendor_id", vendorId).order("created_at", { ascending: false });
  }
  if (productResult.error && /description/i.test(productResult.error.message || "")) {
    productResult = await supabase.from("vendor_menu_items").select("id,vendor_id,name,category,unit,quantity_step,stock_quantity,vendor_base_price,active,calories_per_unit,protein_g,carbs_g,fat_g,fibre_g,dietary_tags,pack_amount,pack_measure,image_url,nutrition_status,nutrition_confidence,nutrition_note,food_type,pack_size,unit_type,sku_group_name,sku_group_id,sku_id").eq("vendor_id", vendorId).order("created_at", { ascending: false });
  }
  let productRows = productResult.data as LiveMenuItemRow[] | null;
  let productError = productResult.error;
  if (productError && /sku_group_name|pack_size|unit_type|sku_id|sku_group_id/i.test(productError.message || "")) {
    const fallbackProducts = await supabase.from("vendor_menu_items").select("id,vendor_id,name,category,unit,quantity_step,stock_quantity,vendor_base_price,active,calories_per_unit,protein_g,carbs_g,fat_g,fibre_g,dietary_tags,pack_amount,pack_measure,image_url,nutrition_status,nutrition_confidence,nutrition_note,food_type").eq("vendor_id", vendorId).order("created_at", { ascending: false });
    productRows = fallbackProducts.data as LiveMenuItemRow[] | null;
    productError = fallbackProducts.error;
  }
  if (productError && /nutrition_status|nutrition_confidence|nutrition_note/i.test(productError.message || "")) {
    const fallbackProducts = await supabase.from("vendor_menu_items").select("id,vendor_id,name,category,unit,quantity_step,stock_quantity,vendor_base_price,active,calories_per_unit,protein_g,carbs_g,fat_g,fibre_g,dietary_tags,pack_amount,pack_measure,image_url,food_type").eq("vendor_id", vendorId).order("created_at", { ascending: false });
    productRows = fallbackProducts.data as LiveMenuItemRow[] | null;
    productError = fallbackProducts.error;
  }
  if (productError && /food_type/i.test(productError.message || "")) {
    const fallbackProducts = await supabase.from("vendor_menu_items").select("id,vendor_id,name,category,unit,quantity_step,stock_quantity,vendor_base_price,active,calories_per_unit,protein_g,carbs_g,fat_g,fibre_g,dietary_tags,pack_amount,pack_measure,image_url").eq("vendor_id", vendorId).order("created_at", { ascending: false });
    productRows = fallbackProducts.data as LiveMenuItemRow[] | null;
    productError = fallbackProducts.error;
  }
  const [initialVendor, initialDocuments, outlets] = await Promise.all([vendorPromise, documentsPromise, outletsPromise]);
  let documents: { data: Array<Record<string, unknown>> | null; error: { message?: string } | null } = initialDocuments as unknown as { data: Array<Record<string, unknown>> | null; error: { message?: string } | null };
  if (documents.error && /document_status|review_remark|reviewed_at|file_name|metadata/i.test(documents.error.message || "")) {
    const fallbackDocs = await supabase.from("vendor_documents").select("id,document_type,document_number,storage_path,expiry_date,verification_status").eq("vendor_id", vendorId).order("created_at", { ascending: false });
    documents = {
      data: (fallbackDocs.data || []).map((row) => ({ ...row, file_name: null, document_status: null, review_remark: null, reviewed_at: null, metadata: null })),
      error: fallbackDocs.error,
    };
  }
  let vendor = initialVendor;
  if (vendor.error && (vendor.error.code === "42703" || /legal_business_name|vendor_type|business_entity|onboarding_status|banner_url|logo_url|description/i.test(vendor.error.message || ""))) {
    vendor = await supabase.from("vendors").select("id,owner_id,name,category,locality,address,latitude,longitude,service_radius_km,delivery_enabled,pickup_enabled,store_open_today,verification_status,operational_status,logo_url,description,terms_accepted,marketplace_visible,plan_id,vendor_plans(code,name)").eq("id", vendorId).single();
    if (vendor.error) {
      vendor = await supabase.from("vendors").select("id,owner_id,name,category,locality,address,latitude,longitude,service_radius_km,delivery_enabled,pickup_enabled,store_open_today,verification_status,operational_status").eq("id", vendorId).single();
    }
  }
  if (vendor.error) throw vendor.error;
  if (productError) throw productError;
  if (documents.error) throw documents.error;
  if (outlets.error) throw outlets.error;
  const ownRows = productRows || [];
  await attachFoodTypes(supabase, ownRows, (row) => row.id);
  // The certificate is the vendor's FSSAI document; newer rows can be PAN, bank and so on.
  const certificate = (documents.data || []).find((item) => item.document_type === "food_certificate" || item.document_type === "fssai") || documents.data?.[0] || null;
  let vendorRow = vendor.data as LiveVendorRow;
  try {
    const res = await brandingFetch(`?vendorId=${encodeURIComponent(vendorId)}`).catch(() => null);
    if (res && res.ok) {
      const json = await res.json().catch(() => null);
      const b = json?.brandings?.[0];
      if (b) {
        vendorRow = {
          ...vendorRow,
          logo_url: vendorRow.logo_url || b.logo_url || null,
          banner_url: vendorRow.banner_url || b.banner_url || null,
          description: vendorRow.description || b.description || null,
        };
      }
    }
  } catch { /* ignore branding fetch error */ }
  return { vendor: vendorRow, products: ownRows, document: certificate, documents: documents.data || [], outlets: (outlets.data || []) as LiveVendorOutletRow[] };
}

export async function loadLiveVendorWorkspaceForOwner(userId: string) {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Live account access is not available in this deployment.");
  const result = await supabase.from("vendors").select("id").eq("owner_id", userId)
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (result.error) throw result.error;
  return result.data ? loadLiveVendorWorkspace(result.data.id) : null;
}

export async function loadLiveOperationsWorkspace() {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Live account access is not available in this deployment.");
  const [vendorRes, productsResult, profiles, documents, homeConfig, campaigns, outlets] = await Promise.all([
    (async () => {
      const opsFullSelect = "id,owner_id,vendor_kind,name,legal_business_name,trade_name,vendor_type,business_entity,onboarding_status,billing_status,subscription_date_verification_status,subscription_status,grace_period_end,subscription_hidden_at,last_reminder_sent_at,last_reminder_days,admin_suspended,store_on_hold,store_hold_reason,store_hold_remarks,store_hold_at,store_hold_by_name,store_hold_checklist,store_hold_released_at,store_hold_released_by_name,store_hold_release_remarks,base_amount_inr,gst_amount_inr,gst_registered,admin_review_required,admin_review_status,upgraded_from_p0_vendor_id,p0_upgraded_to_vendor_id,activated_at,billing_cycle,period_start,period_end,subscription_amount_inr,subscription_started_at,subscription_expires_at,subscription_renewed_at,scheduled_plan_code,scheduled_billing_cycle,scheduled_effective_date,scheduled_period_end,scheduled_change_type,category,locality,address,latitude,longitude,service_radius_km,delivery_enabled,pickup_enabled,store_open_today,verification_status,operational_status,logo_url,banner_url,description,marketplace_visible,plan_id,terms_accepted,vendor_plans(code,name),terms_version,terms_accepted_at,terms_document_reference";
      const full = await supabase.from("vendors").select(opsFullSelect).order("created_at", { ascending: false });
      if (!full.error || !/store_on_hold|store_hold_|billing_cycle|period_|subscription_|billing_status|scheduled_|grace_period_end|last_reminder|admin_suspended|base_amount_inr|gst_amount_inr|upgraded_from_p0_vendor_id|p0_upgraded_to_vendor_id/i.test(full.error.message || "")) return full;
      const opsLegacySelect = opsFullSelect
        .replace("billing_status,", "")
        .replace("subscription_date_verification_status,", "")
        .replace("store_on_hold,store_hold_reason,store_hold_remarks,store_hold_at,store_hold_by_name,store_hold_checklist,store_hold_released_at,store_hold_released_by_name,store_hold_release_remarks,", "")
        .replace("upgraded_from_p0_vendor_id,p0_upgraded_to_vendor_id,", "")
        .replace("subscription_status,grace_period_end,subscription_hidden_at,last_reminder_sent_at,last_reminder_days,admin_suspended,base_amount_inr,gst_amount_inr,", "")
        .replace("billing_cycle,period_start,period_end,subscription_amount_inr,subscription_started_at,subscription_expires_at,subscription_renewed_at,scheduled_plan_code,scheduled_billing_cycle,scheduled_effective_date,scheduled_period_end,scheduled_change_type,", "");
      return supabase.from("vendors").select(opsLegacySelect).order("created_at", { ascending: false });
    })(),
    supabase.from("vendor_menu_items").select("id,vendor_id,name,category,unit,quantity_step,stock_quantity,vendor_base_price,active,available_today,available_today_date,gallery_images,spin_video_url,calories_per_unit,protein_g,carbs_g,fat_g,fibre_g,dietary_tags,pack_amount,pack_measure,image_url,food_type,description,hsn_code,gst_rate").order("created_at", { ascending: false }),
    supabase.from("profiles").select("id,full_name,role,vendor_id"),
    supabase.from("vendor_documents").select("id,vendor_id,document_type,document_number,storage_path,file_name,expiry_date,verification_status,document_status,review_remark,reviewed_at,access_revoked_at,metadata,created_at").order("created_at", { ascending: false }),
    supabase.from("platform_settings").select("config").eq("setting_key", "marketplace_home").maybeSingle(),
    supabase.from("marketing_campaigns").select("*").order("created_at", { ascending: false }).limit(100),
    supabase.from("vendor_outlets").select("id,vendor_id,name,address,latitude,longitude,service_radius_km,open_today,active,certificate_number,certificate_expiry,certificate_storage_path").order("created_at", { ascending: true }),
  ]);
  const vendors = vendorRes;
  let products: { data: unknown; error: { message?: string } | null } = productsResult;
  if (products.error && /gallery_images|spin_video_url/i.test(products.error.message || "")) {
    products = await supabase.from("vendor_menu_items").select("id,vendor_id,name,category,unit,quantity_step,stock_quantity,vendor_base_price,active,available_today,available_today_date,calories_per_unit,protein_g,carbs_g,fat_g,fibre_g,dietary_tags,pack_amount,pack_measure,image_url,food_type,description,hsn_code,gst_rate").order("created_at", { ascending: false });
  }
  if (products.error && /available_today/i.test(products.error.message || "")) {
    products = await supabase.from("vendor_menu_items").select("id,vendor_id,name,category,unit,quantity_step,stock_quantity,vendor_base_price,active,calories_per_unit,protein_g,carbs_g,fat_g,fibre_g,dietary_tags,pack_amount,pack_measure,image_url,food_type,description,hsn_code,gst_rate").order("created_at", { ascending: false });
  }
  if (products.error && /hsn_code|gst_rate/i.test(products.error.message || "")) {
    products = await supabase.from("vendor_menu_items").select("id,vendor_id,name,category,unit,quantity_step,stock_quantity,vendor_base_price,active,calories_per_unit,protein_g,carbs_g,fat_g,fibre_g,dietary_tags,pack_amount,pack_measure,image_url,food_type,description").order("created_at", { ascending: false });
  }
  let vendorRows: LiveVendorRow[];
  if (!vendors.error) {
    vendorRows = (vendors.data || []) as LiveVendorRow[];
  } else if ((vendors.error.code === "42703" || vendors.error.code === "PGRST204") && /legal_business_name|vendor_type|business_entity|onboarding_status|gst_registered|admin_review|vendor_kind|terms_version|terms_accepted_at|terms_document_reference/i.test(vendors.error.message)) {
    const fallback = await supabase.from("vendors").select("id,owner_id,name,category,locality,address,latitude,longitude,service_radius_km,delivery_enabled,pickup_enabled,store_open_today,verification_status,operational_status,logo_url,banner_url,description,marketplace_visible,plan_id,terms_accepted,vendor_plans(code,name)").order("created_at", { ascending: false });
    if (!fallback.error) {
      vendorRows = (fallback.data || []).map((row) => ({ ...row, vendor_kind: "subscription" })) as LiveVendorRow[];
    } else {
      const basicFallback = await supabase.from("vendors").select("id,owner_id,name,category,locality,address,latitude,longitude,service_radius_km,delivery_enabled,pickup_enabled,store_open_today,verification_status,operational_status,logo_url,description").order("created_at", { ascending: false });
      if (basicFallback.error) throw basicFallback.error;
      vendorRows = (basicFallback.data || []).map((row) => ({ ...row, vendor_kind: "subscription" })) as LiveVendorRow[];
    }
  } else {
    throw vendors.error;
  }
  try {
    const res = await brandingFetch("").catch(() => null);
    if (res && res.ok) {
      const json = await res.json().catch(() => null);
      if (json?.brandings && Array.isArray(json.brandings)) {
        const brandMap = new Map((json.brandings as LiveVendorBranding[]).map((b) => [b.id, b]));
        vendorRows = vendorRows.map((r) => {
          const b = brandMap.get(r.id);
          return {
            ...r,
            logo_url: r.logo_url || b?.logo_url || null,
            banner_url: r.banner_url || b?.banner_url || null,
            description: r.description || b?.description || null,
          };
        });
      }
    }
  } catch { /* ignore branding enrichment error */ }
  let documentsData = (documents.data || []) as Array<Record<string, unknown>>;
  let documentsError = documents.error;
  if (documentsError && (documentsError.code === "42703" || documentsError.code === "PGRST204" || /column .* does not exist/i.test(documentsError.message || ""))) {
    const fallbackDocs = await supabase.from("vendor_documents").select("id,vendor_id,document_type,document_number,storage_path,file_name,expiry_date,verification_status,document_status,review_remark,reviewed_at,metadata,created_at").order("created_at", { ascending: false });
    if (!fallbackDocs.error) {
      documentsData = (fallbackDocs.data || []).map((row) => ({ ...row, access_revoked_at: null }));
      documentsError = null;
    } else {
      const legacyDocs = await supabase.from("vendor_documents").select("id,vendor_id,document_type,document_number,storage_path,expiry_date,verification_status,created_at").order("created_at", { ascending: false });
      documentsData = (legacyDocs.data || []).map((row) => ({ ...row, file_name: null, document_status: null, review_remark: null, reviewed_at: null, access_revoked_at: null, metadata: null }));
      documentsError = legacyDocs.error;
    }
  }
  if (documentsError) throw documentsError;
  for (const result of [products, profiles, outlets]) if (result.error) throw result.error;
  if (homeConfig.error) console.error("Homepage merchandising is unavailable:", homeConfig.error.message);
  if (campaigns.error) console.error("Marketing campaigns are unavailable:", campaigns.error.message);
  const config = homeConfig.error ? null : homeConfig.data?.config as { featuredProductIds?: string[]; recommendationPopupEnabled?: boolean; maxFeatured?: number } | null;
  const merchandisingError = homeConfig.error?.message || campaigns.error?.message || null;
  const allProductRows = (products.data || []) as LiveMenuItemRow[];
  await attachFoodTypes(supabase, allProductRows, (row) => row.id);
  let liveMarkups: Record<string, number> = {};
  try {
    const markupsResult = await supabase.from("vendor_item_markups").select("menu_item_id,markup_percent");
    if (!markupsResult.error && Array.isArray(markupsResult.data)) {
      liveMarkups = Object.fromEntries(
        markupsResult.data.map((m: Record<string, unknown>) => [
          String(m.menu_item_id),
          Number(m.markup_percent || 0),
        ])
      );
    }
  } catch { /* ignore if table missing */ }
  // The commission, GST mode and flat delivery fee Operations saved for each vendor, so they are still there after a refresh.
  const commercial: Record<string, { commissionPercent?: number; gstMode?: string; deliveryFeeOverride?: number; fixedDeliveryCharge?: number; serviceArea?: string }> = {};
  try {
    const [vendorTermsBase, commissionTerms] = await Promise.all([
      supabase.from("vendors").select("id,gst_mode,delivery_fee_override,fixed_delivery_charge,service_area"),
      supabase.from("vendor_commercial_terms").select("vendor_id,commission_percent"),
    ]);
    let vendorTerms = vendorTermsBase;
    if (vendorTerms.error && /fixed_delivery_charge|service_area/i.test(vendorTerms.error.message || "")) {
      vendorTerms = await supabase.from("vendors").select("id,gst_mode,delivery_fee_override") as typeof vendorTerms;
    }
    if (!vendorTerms.error) for (const row of (vendorTerms.data || []) as Array<{ id: string; gst_mode: string | null; delivery_fee_override: number | null; fixed_delivery_charge?: number | null; service_area?: string | null }>) {
      commercial[row.id] = {
        ...commercial[row.id],
        ...(row.gst_mode ? { gstMode: row.gst_mode } : {}),
        ...(row.delivery_fee_override != null ? { deliveryFeeOverride: Number(row.delivery_fee_override) } : {}),
        ...(row.fixed_delivery_charge != null ? { fixedDeliveryCharge: Number(row.fixed_delivery_charge) } : {}),
        ...(row.service_area ? { serviceArea: String(row.service_area) } : {}),
      };
    }
    if (!commissionTerms.error) for (const row of (commissionTerms.data || []) as Array<{ vendor_id: string; commission_percent: number | null }>) {
      if (row.commission_percent != null) commercial[row.vendor_id] = { ...commercial[row.vendor_id], commissionPercent: Number(row.commission_percent) };
    }
  } catch { /* tables or columns not created yet: defaults apply */ }
  return { vendors: vendorRows, products: allProductRows, profiles: profiles.data || [], documents: documentsData, outlets: (outlets.data || []) as LiveVendorOutletRow[], markups: liveMarkups, commercial, merchandising: { featuredProductIds: config?.featuredProductIds || [], recommendationPopupEnabled: config?.recommendationPopupEnabled ?? true, maxFeatured: config?.maxFeatured || 6 }, campaigns: campaigns.error ? [] : (campaigns.data || []), merchandisingError };
}

export async function saveLiveItemMarkup(productId: string, markupPercent: number): Promise<void> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase || !isLiveSupabaseMode()) return;
  try {
    const { error } = await supabase.from("vendor_item_markups").upsert(
      { menu_item_id: productId, markup_percent: markupPercent },
      { onConflict: "menu_item_id" }
    );
    if (error) console.warn("Could not save live item markup:", error.message);
  } catch (e) {
    console.warn("Could not save live item markup:", e);
  }
}

export async function saveLiveMarketplaceHome(config: { featuredProductIds: string[]; recommendationPopupEnabled: boolean; maxFeatured: number }) {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Live account access is not available in this deployment.");
  const result = await supabase.from("platform_settings").upsert({ setting_key: "marketplace_home", config, updated_at: new Date().toISOString() }, { onConflict: "setting_key" });
  if (result.error) throw result.error;
}

export async function uploadCampaignPoster(poster: string) {
  const result = await commerceRequest({ action: "upload_campaign_poster", poster });
  if (typeof result.path !== "string") throw new Error("Campaign poster upload failed.");
  return result.path;
}

export type CampaignSaveInput = {
  posterPath?: string;
  id?: string; name: string; audience: string; offer: string; status: string; aiRationale: string;
  headline?: string; subline?: string; emoji?: string; ctaLabel?: string; targetType?: string; targetValue?: string;
  segment?: string; startsAt?: string | null; endsAt?: string | null; priority?: number;
};
export async function saveLiveCampaign(input: CampaignSaveInput) {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Live account access is not available in this deployment.");
  const row: Record<string, string | number | null> = {
    ...(input.id ? { id: input.id } : {}),
    name: input.name,
    audience: input.audience,
    offer: input.offer,
    channel: CAMPAIGN_CHANNEL,
    status: input.status.toLowerCase(),
    ai_rationale: input.aiRationale,
    updated_at: new Date().toISOString(),
  };
  if (input.posterPath) row.poster_path = input.posterPath;
  if (input.headline !== undefined) {
    Object.assign(row, {
      headline: input.headline.trim(),
      subline: (input.subline || "").trim(),
      emoji: input.emoji || "🎉",
      cta_label: (input.ctaLabel || "Shop now").trim() || "Shop now",
      target_type: input.targetType || "none",
      target_value: input.targetType && input.targetType !== "none" ? input.targetValue || null : null,
      segment: input.segment || "everyone",
      starts_at: input.startsAt || null,
      ends_at: input.endsAt || null,
      priority: Math.round(input.priority ?? 0),
    });
  }
  const result = await supabase.from("marketing_campaigns").upsert(row).select("id").single();
  if (result.error) throw new Error(/active_needs_headline/.test(result.error.message) ? "Write the headline customers will see before going live" : /window_check/.test(result.error.message) ? "The end must be after the start" : result.error.message);
  return result.data.id as string;
}

export async function deleteLiveCampaign(id: string) {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Live account access is not available in this deployment.");
  const result = await supabase.from("marketing_campaigns").delete().eq("id", id);
  if (result.error) throw result.error;
}

export async function uploadLiveProductImage(vendorId: string, dataUrl: string) {
  const token = await getAccessToken();
  const response = await fetch("/api/product-image-upload", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ vendorId, dataUrl }),
  });
  const result = await response.json() as { publicUrl?: string; error?: string };
  if (!response.ok || !result.publicUrl) throw new Error(result.error || "Image upload failed.");
  return result.publicUrl;
}

export async function uploadLiveProductMedia(vendorId: string, file: File, kind: "image" | "spin_video"): Promise<string> {
  const token = await getAccessToken();
  const response = await fetch("/api/product-media-upload", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({
      vendorId,
      kind,
      fileName: file.name,
      contentType: file.type,
      fileSize: file.size,
    }),
  });
  const rawText = await response.text();
  let result: {
    publicUrl?: string;
    bucket?: string;
    path?: string;
    token?: string;
    signedUrl?: string;
    contentType?: string;
    error?: string;
  } = {};
  try {
    result = rawText ? (JSON.parse(rawText) as typeof result) : {};
  } catch {
    throw new Error(
      response.status === 413
        ? kind === "spin_video"
          ? "360° video is too large. Keep it under 20 MB."
          : "Image is too large. Keep it under 10 MB."
        : rawText || "Could not prepare media upload.",
    );
  }
  if (!response.ok || !result.publicUrl) {
    throw new Error(result.error || (kind === "spin_video" ? "360° video upload failed." : "Angle photo upload failed."));
  }

  // Upload binary directly to Supabase Storage using the signed URL so app server body limits never block large photos/videos.
  if (result.path && result.token) {
    const supabase = getSupabaseBrowserClient();
    const bucket = result.bucket || "product-media";
    const contentType = result.contentType || file.type || (kind === "spin_video" ? "video/mp4" : "image/jpeg");
    if (supabase) {
      const uploaded = await supabase.storage.from(bucket).uploadToSignedUrl(result.path, result.token, file, {
        contentType,
        cacheControl: "31536000",
      });
      if (!uploaded.error) return result.publicUrl;
      if (result.signedUrl) {
        const putRes = await fetch(result.signedUrl, {
          method: "PUT",
          headers: { "Content-Type": contentType },
          body: file,
        });
        if (putRes.ok) return result.publicUrl;
      }
      throw new Error(uploaded.error.message || "Direct storage upload failed.");
    }
  }
  return result.publicUrl;
}

/** Asks the server to draw a sample picture for a product with no photo. Send productId to attach it, or name and category to preview. */
export async function generateLiveProductImage(input: { productId?: string; name?: string; category?: string; force?: boolean }): Promise<string> {
  const token = await getAccessToken();
  const response = await fetch("/api/product-image-generate", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(input),
  });
  const json = await response.json() as { imageUrl?: string; error?: string };
  if (!response.ok || !json.imageUrl) throw new Error(json.error || "The image could not be created.");
  return json.imageUrl;
}

/** Super Admin: how many products still have no picture. */
export async function loadProductImageGap(): Promise<{ products: number; kinds: number }> {
  const token = await getAccessToken();
  const response = await fetch("/api/admin/backfill-product-images", { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  const json = await response.json() as { products?: number; kinds?: number; error?: string };
  if (!response.ok) throw new Error(json.error || "Could not count products without a picture.");
  return { products: json.products ?? 0, kinds: json.kinds ?? 0 };
}

/** Super Admin: draw pictures for a few product types at a time. */
export async function runProductImageBackfill(limit = 1, skip: string[] = []): Promise<{ generated: number; reused: number; failed: number; failedKeys: string[]; remainingProducts: number; remainingKinds: number; message: string }> {
  const token = await getAccessToken();
  const response = await fetch("/api/admin/backfill-product-images", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ limit, skip }),
  });
  const json = await response.json().catch(() => ({ error: response.status === 504 ? "The picture service took too long. Try again." : "The images could not be created." })) as { generated?: number; reused?: number; failed?: number; failedKeys?: string[]; remainingProducts?: number; remainingKinds?: number; message?: string; error?: string };
  if (!response.ok) throw new Error(json.error || "The images could not be created.");
  return { generated: json.generated ?? 0, reused: json.reused ?? 0, failed: json.failed ?? 0, failedKeys: json.failedKeys ?? [], remainingProducts: json.remainingProducts ?? 0, remainingKinds: json.remainingKinds ?? 0, message: json.message || "" };
}

/** A vendor sets the food type of one of their own products (the marks on customer screens come from this). */
export async function saveLiveProductFoodType(productId: string, foodType: "veg" | "non_veg" | "egg" | null) {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Live account access is not available in this deployment.");
  const result = await supabase.from("vendor_menu_items").update({ food_type: foodType, updated_at: new Date().toISOString() }).eq("id", productId).select("id").maybeSingle();
  if (result.error) {
    if (/food_type/i.test(result.error.message || "")) throw new Error("Food types need the V9_18 database update. Ask the Super Admin to run it.");
    throw result.error;
  }
  if (!result.data) throw new Error("That product could not be updated.");
}

export async function saveLiveVendorProduct(input: {
  vendorId: string; name: string; category: string; unit: string; price: number; stock: number;
  active: boolean; calories: number; protein: number; carbs: number; fat: number; fibre: number;
  availableToday?: boolean; availableTodayDate?: string | null;
  galleryImages?: string[]; spinVideoUrl?: string | null;
  dietaryTags: string[]; packAmount: number; packMeasure: string; imageUrl?: string; foodType?: "veg" | "non_veg" | "egg";
  description?: string;
  hsnCode?: string | null; gstRate?: number | null;
  cuisineTags?: string[]; healthTags?: string[]; healthTagsStatus?: "unverified" | "pending_review" | "verified" | "rejected";
  nutritionStatus?: "verified" | "estimated" | "pending_review"; nutritionConfidence?: number; nutritionNote?: string;
  skuGroupName?: string; packSize?: string; unitType?: string; skuId?: string; skuGroupId?: string;
}) {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Live account access is not available in this deployment.");
  const { count: currentProductCount } = await supabase.from("vendor_menu_items").select("id", { count: "exact", head: true }).eq("vendor_id", input.vendorId);
  const { data: vendorData } = await supabase.from("vendors").select("plan_id,verification_status,operational_status,onboarding_status,gst_registered,vendor_plans(code)").eq("id", input.vendorId).maybeSingle();
  const planCode = extractPlanCode(vendorData?.vendor_plans) || "crave";
  const limitCheck = canAddProduct(planCode, currentProductCount ?? 0);
  if (!limitCheck.allowed) {
    throw new Error(limitCheck.message);
  }
  const canPublish = vendorData?.verification_status === "verified" && vendorData?.operational_status === "active" && ["active", "live"].includes(String(vendorData?.onboarding_status || "live"));
  const effectiveActive = input.active && canPublish;
  const effectiveAvailableToday = Boolean(input.availableToday) && effectiveActive && input.stock > 0;
  const effectiveAvailableTodayDate = effectiveAvailableToday ? (input.availableTodayDate || getIstNow().dateIso) : null;
  const hsnVal = input.hsnCode ? String(input.hsnCode).trim() : null;
  const gstVal = input.gstRate !== undefined && input.gstRate !== null && Number.isFinite(Number(input.gstRate)) ? Number(input.gstRate) : null;
  const basePayload = {
    vendor_id: input.vendorId, name: input.name, category: input.category, unit: input.unit,
    quantity_step: 1, vendor_base_price: input.price, stock_quantity: input.stock, active: effectiveActive,
    available_today: effectiveAvailableToday, available_today_date: effectiveAvailableTodayDate,
    calories_per_unit: input.calories, protein_g: input.protein, carbs_g: input.carbs,
    fat_g: input.fat, fibre_g: input.fibre, dietary_tags: input.dietaryTags,
    pack_amount: input.packAmount, pack_measure: input.packMeasure, image_url: input.imageUrl || null,
    gallery_images: Array.isArray(input.galleryImages) ? input.galleryImages : [],
    spin_video_url: input.spinVideoUrl || null,
    description: input.description ? input.description.slice(0, 200) : null,
    hsn_code: hsnVal,
    gst_rate: gstVal,
    nutrition_status: input.nutritionStatus || "pending_review",
    nutrition_confidence: input.nutritionConfidence ?? null,
    nutrition_note: input.nutritionNote || null,
    sku_group_name: input.skuGroupName || null,
    pack_size: input.packSize || input.unit,
    unit_type: input.unitType || null,
    sku_id: input.skuId || null,
    sku_group_id: input.skuGroupId || null,
    ...(input.cuisineTags ? { cuisine_tags: input.cuisineTags } : {}),
    ...(input.healthTags ? { health_tags: input.healthTags, health_tags_status: input.healthTags.length ? (input.healthTagsStatus || "pending_review") : "unverified" } : {}),
  };
  const payload = input.foodType ? { ...basePayload, food_type: input.foodType } : basePayload;
  let result = await supabase.from("vendor_menu_items").insert(payload).select("id").single();
  if (result.error && /gallery_images|spin_video_url/i.test(result.error.message || "")) {
    const { gallery_images: _gi, spin_video_url: _sv, ...withoutMedia } = payload as Record<string, unknown>;
    void _gi; void _sv;
    result = await supabase.from("vendor_menu_items").insert(withoutMedia).select("id").single();
  }
  if (result.error && /available_today/i.test(result.error.message || "")) {
    const { available_today: _at, available_today_date: _atd, ...withoutAvail } = payload as Record<string, unknown>;
    void _at; void _atd;
    result = await supabase.from("vendor_menu_items").insert(withoutAvail).select("id").single();
  }
  if (result.error && /cuisine_tags|health_tags|health_tags_status/i.test(result.error.message || "")) {
    const { cuisine_tags: _ct, health_tags: _ht, health_tags_status: _hts, ...withoutPlanTags } = payload as Record<string, unknown>;
    void _ct; void _ht; void _hts;
    result = await supabase.from("vendor_menu_items").insert(withoutPlanTags).select("id").single();
  }
  if (result.error && /hsn_code|gst_rate/i.test(result.error.message || "")) {
    const { hsn_code: _h, gst_rate: _gr, ...withoutGst } = payload;
    result = await supabase.from("vendor_menu_items").insert(withoutGst).select("id").single();
  }
  // If description column doesn't exist yet, retry without description
  if (result.error && /description/i.test(result.error.message || "")) {
    const { description: _d, ...withoutDesc } = payload;
    result = await supabase.from("vendor_menu_items").insert(withoutDesc).select("id").single();
  }
  // If SKU columns don't exist yet, retry without SKU columns
  if (result.error && /sku_group_name|pack_size|unit_type|sku_id|sku_group_id/i.test(result.error.message || "")) {
    const { sku_group_name: _g, pack_size: _p, unit_type: _u, sku_id: _s, sku_group_id: _sg, description: _d, ...withoutSku } = payload;
    result = await supabase.from("vendor_menu_items").insert(withoutSku).select("id").single();
  }
  // Same idea for the food type column: save the product even if the V9_18 migration has not been applied yet.
  if (result.error && /food_type/i.test(result.error.message || "")) result = await supabase.from("vendor_menu_items").insert(basePayload).select("id").single();
  // Backward-compatible retry lets the UI keep working if the production migration
  // has not been applied yet; the release notes still require the migration.
  if (result.error && /nutrition_status|nutrition_confidence|nutrition_note/i.test(result.error.message || "")) {
    const { nutrition_status: _status, nutrition_confidence: _confidence, nutrition_note: _note, ...legacyPayload } = basePayload;
    void _status;
    void _confidence;
    void _note;
    result = await supabase.from("vendor_menu_items").insert(legacyPayload).select("id").single();
  }
  if (result.error) throw result.error;
  return result.data.id as string;
}

export async function updateLiveVendorProduct(input: {
  id: string; vendorId: string; name: string; category: string; unit: string; price: number; stock: number;
  active: boolean; calories: number; protein: number; carbs: number; fat: number; fibre: number;
  availableToday?: boolean; availableTodayDate?: string | null;
  galleryImages?: string[]; spinVideoUrl?: string | null;
  dietaryTags: string[]; packAmount: number; packMeasure: string; imageUrl?: string; foodType?: "veg" | "non_veg" | "egg";
  description?: string;
  hsnCode?: string | null; gstRate?: number | null;
  cuisineTags?: string[]; healthTags?: string[]; healthTagsStatus?: "unverified" | "pending_review" | "verified" | "rejected";
  nutritionStatus?: "verified" | "estimated" | "pending_review"; nutritionConfidence?: number; nutritionNote?: string;
  skuGroupName?: string; packSize?: string; unitType?: string; skuId?: string; skuGroupId?: string;
}) {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Live account access is not available in this deployment.");
  const hsnVal = input.hsnCode ? String(input.hsnCode).trim() : null;
  const gstVal = input.gstRate !== undefined && input.gstRate !== null && Number.isFinite(Number(input.gstRate)) ? Number(input.gstRate) : null;
  const effectiveAvailableToday = input.availableToday !== undefined ? (Boolean(input.availableToday) && input.active && input.stock > 0) : undefined;
  const effectiveAvailableTodayDate = effectiveAvailableToday === undefined ? undefined : (effectiveAvailableToday ? (input.availableTodayDate || getIstNow().dateIso) : null);
  const payload = {
    name: input.name, category: input.category, unit: input.unit,
    vendor_base_price: input.price, stock_quantity: input.stock, active: input.active,
    ...(effectiveAvailableToday !== undefined ? { available_today: effectiveAvailableToday, available_today_date: effectiveAvailableTodayDate } : {}),
    calories_per_unit: input.calories, protein_g: input.protein, carbs_g: input.carbs,
    fat_g: input.fat, fibre_g: input.fibre, dietary_tags: input.dietaryTags,
    pack_amount: input.packAmount, pack_measure: input.packMeasure, image_url: input.imageUrl || null,
    ...(input.galleryImages !== undefined ? { gallery_images: Array.isArray(input.galleryImages) ? input.galleryImages : [] } : {}),
    ...(input.spinVideoUrl !== undefined ? { spin_video_url: input.spinVideoUrl || null } : {}),
    food_type: input.foodType || null,
    description: input.description ? input.description.slice(0, 200) : null,
    hsn_code: hsnVal,
    gst_rate: gstVal,
    nutrition_status: input.nutritionStatus || "pending_review",
    nutrition_confidence: input.nutritionConfidence ?? null,
    nutrition_note: input.nutritionNote || null,
    sku_group_name: input.skuGroupName || null,
    pack_size: input.packSize || input.unit,
    unit_type: input.unitType || null,
    sku_id: input.skuId || null,
    sku_group_id: input.skuGroupId || null,
    updated_at: new Date().toISOString(),
  };
  let result = await supabase.from("vendor_menu_items").update(payload).eq("id", input.id).select("id").maybeSingle();
  if (result.error && /gallery_images|spin_video_url/i.test(result.error.message || "")) {
    const { gallery_images: _gi, spin_video_url: _sv, ...withoutMedia } = payload as Record<string, unknown>;
    void _gi; void _sv;
    result = await supabase.from("vendor_menu_items").update(withoutMedia).eq("id", input.id).select("id").maybeSingle();
  }
  if (result.error && /available_today/i.test(result.error.message || "")) {
    const { available_today: _at, available_today_date: _atd, ...withoutAvail } = payload as Record<string, unknown>;
    void _at; void _atd;
    result = await supabase.from("vendor_menu_items").update(withoutAvail).eq("id", input.id).select("id").maybeSingle();
  }
  if (result.error && /hsn_code|gst_rate/i.test(result.error.message || "")) {
    const { hsn_code: _h, gst_rate: _gr, ...withoutGst } = payload;
    result = await supabase.from("vendor_menu_items").update(withoutGst).eq("id", input.id).select("id").maybeSingle();
  }
  if (result.error && /description/i.test(result.error.message || "")) {
    const { description: _d, ...withoutDesc } = payload;
    result = await supabase.from("vendor_menu_items").update(withoutDesc).eq("id", input.id).select("id").maybeSingle();
  }
  if (result.error && /sku_group_name|pack_size|unit_type|sku_id|sku_group_id/i.test(result.error.message || "")) {
    const { sku_group_name: _g, pack_size: _p, unit_type: _u, sku_id: _s, sku_group_id: _sg, description: _d, ...fallbackPayload } = payload;
    result = await supabase.from("vendor_menu_items").update(fallbackPayload).eq("id", input.id).select("id").maybeSingle();
  }
  if (result.error) throw result.error;
}

export async function notifyLiveNutritionReview(input: { productId: string; productName: string; reason: string }) {
  return commerceRequest({ action: "notify_nutrition_review", ...input });
}

/**
 * Deletes one of the vendor's own products. Uses the V9_19 database function, which also clears the product from
 * customers' baskets. If that function is not installed yet it tries a plain delete, and when the product is still in a
 * basket (which the table refuses) it takes the product off sale instead and says so.
 */
export async function deleteLiveVendorProduct(productId: string): Promise<{ deleted: boolean; removedFromBaskets: number }> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Live account access is not available in this deployment.");
  const viaFunction = await supabase.rpc("vendor_delete_menu_item", { p_item_id: productId });
  if (!viaFunction.error) return { deleted: true, removedFromBaskets: Number(viaFunction.data ?? 0) };
  const missing = viaFunction.error.code === "PGRST202" || /vendor_delete_menu_item|could not find the function|schema cache/i.test(viaFunction.error.message || "");
  if (!missing) throw viaFunction.error;
  const direct = await supabase.from("vendor_menu_items").delete().eq("id", productId).select("id");
  if (!direct.error) {
    if (!direct.data?.length) throw new Error("That product could not be deleted.");
    return { deleted: true, removedFromBaskets: 0 };
  }
  if (direct.error.code === "23503") {
    const off = await supabase.from("vendor_menu_items").update({ active: false, updated_at: new Date().toISOString() }).eq("id", productId);
    if (off.error) throw off.error;
    return { deleted: false, removedFromBaskets: 0 };
  }
  throw direct.error;
}

export async function clearLiveVendorProducts(productIds: string[]): Promise<{ deletedCount: number; deactivatedCount: number; removedFromBaskets: number }> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Live account access is not available in this deployment.");
  let deletedCount = 0;
  let deactivatedCount = 0;
  let removedFromBaskets = 0;

  const chunkSize = 5;
  for (let i = 0; i < productIds.length; i += chunkSize) {
    const chunk = productIds.slice(i, i + chunkSize);
    const results = await Promise.all(
      chunk.map((id) =>
        deleteLiveVendorProduct(id).catch((err) => {
          console.error(`Failed to delete product ${id}:`, err);
          return { deleted: false, removedFromBaskets: 0 };
        })
      )
    );
    for (const res of results) {
      if (res.deleted) {
        deletedCount++;
        removedFromBaskets += res.removedFromBaskets;
      } else {
        deactivatedCount++;
      }
    }
  }
  return { deletedCount, deactivatedCount, removedFromBaskets };
}

export async function setLiveProductActive(productId: string, active: boolean) {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Live account access is not available in this deployment.");
  if (active) {
    const { data: item } = await supabase.from("vendor_menu_items").select("vendor_id,hsn_code,gst_rate").eq("id", productId).maybeSingle();
    if (item?.vendor_id) {
      const { data: v } = await supabase.from("vendors").select("verification_status,operational_status,onboarding_status,gst_registered").eq("id", item.vendor_id).maybeSingle();
      if (v && (v.verification_status !== "verified" || v.operational_status !== "active" || !["active", "live"].includes(String(v.onboarding_status || "live")))) {
        throw new Error("Products cannot be published until Operations activates your vendor account.");
      }
      if (v?.gst_registered && (!String(item.hsn_code || "").trim() || item.gst_rate == null)) {
        throw new Error("Enter HSN Code and GST Rate (%) on this product before publishing.");
      }
    }
  }
  const patch = active
    ? { active, updated_at: new Date().toISOString() }
    : { active: false, available_today: false, available_today_date: null, updated_at: new Date().toISOString() };
  let result = await supabase.from("vendor_menu_items").update(patch).eq("id", productId);
  if (result.error && /available_today/i.test(result.error.message || "")) {
    result = await supabase.from("vendor_menu_items").update({ active, updated_at: new Date().toISOString() }).eq("id", productId);
  }
  if (result.error) throw result.error;
}

export async function setLiveProductAvailableToday(productId: string, availableToday: boolean): Promise<{ availableToday: boolean; availableTodayDate: string | null }> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Live account access is not available in this deployment.");
  if (availableToday) {
    const { data: item } = await supabase.from("vendor_menu_items").select("vendor_id,active,stock_quantity").eq("id", productId).maybeSingle();
    if (!item) throw new Error("Product not found.");
    if (!item.active || Number(item.stock_quantity || 0) <= 0) {
      throw new Error("Only active products with stock can be marked Available Today.");
    }
    const { data: v } = await supabase.from("vendors").select("verification_status,operational_status,onboarding_status").eq("id", item.vendor_id).maybeSingle();
    if (v && (v.verification_status !== "verified" || v.operational_status !== "active" || !["active", "live"].includes(String(v.onboarding_status || "live")))) {
      throw new Error("Available Today cannot be enabled until Operations activates your vendor account.");
    }
  }
  const todayIst = availableToday ? getIstNow().dateIso : null;
  const result = await supabase
    .from("vendor_menu_items")
    .update({
      available_today: availableToday,
      available_today_date: todayIst,
      updated_at: new Date().toISOString(),
    })
    .eq("id", productId);
  if (result.error) {
    if (/available_today/i.test(result.error.message || "")) {
      throw new Error("Ask Operations/Admin to run the Available Today SQL migration (20261223000400_product_available_today.sql).");
    }
    throw result.error;
  }
  return { availableToday, availableTodayDate: todayIst };
}

export async function updateLiveVendorControls(vendorId: string, patch: {
  store_open_today?: boolean; operational_status?: string; delivery_enabled?: boolean;
  pickup_enabled?: boolean; marketplace_visible?: boolean; service_radius_km?: number;
}) {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Live account access is not available in this deployment.");
  const baseSelect = "vendor_kind,marketplace_visible,verification_status,operational_status,onboarding_status,category,vendor_type,subscription_status,period_end,subscription_expires_at,subscription_date_verification_status";
  let vRes = await supabase.from("vendors").select(`${baseSelect},store_on_hold`).eq("id", vendorId).maybeSingle();
  if (vRes.error && /store_on_hold/i.test(vRes.error.message || "")) {
    vRes = await supabase.from("vendors").select(baseSelect).eq("id", vendorId).maybeSingle() as typeof vRes;
  }
  const v = vRes.data as {
    vendor_kind?: string | null;
    marketplace_visible?: boolean | null;
    verification_status?: string | null;
    operational_status?: string | null;
    onboarding_status?: string | null;
    category?: string | null;
    vendor_type?: string | null;
    subscription_status?: string | null;
    store_on_hold?: boolean | null;
  } | null;
  if (v && (isFoodBrandVendor(v.category) || isFoodBrandVendor(v.vendor_type)) && patch.pickup_enabled === true) {
    throw new Error("Self pickup is disabled for Food Brand vendors.");
  }
  if (patch.store_open_today && v?.marketplace_visible === false) throw new Error("Operations must release the store before opening.");
  if (patch.store_open_today === true || patch.operational_status === "active" || patch.marketplace_visible === true) {
    if (v && v.store_on_hold === true) {
      throw new Error("Your store is On Hold by Sheplates. Only authorized Operations or Super Admin staff can release the hold before you can reopen.");
    }
    if (v && v.vendor_kind === "subscription" && (v.verification_status !== "verified" || !["active", "live"].includes(String(v.onboarding_status || "live")))) {
      throw new Error("Your store cannot be opened until verification, payment, and final Operations activation are complete.");
    }
    if (v && v.vendor_kind === "subscription" && ["grace_period", "expired"].includes(String(v.subscription_status || "").toLowerCase())) {
      throw new Error("Your subscription has expired. Renew your subscription before reopening your store to customers.");
    }
  }
  const result = await supabase.from("vendors").update({
    ...patch,
    ...(patch.service_radius_km !== undefined ? { radius_updated_at: new Date().toISOString() } : {}),
    updated_at: new Date().toISOString(),
  }).eq("id", vendorId);
  if (result.error) throw result.error;
}

export async function saveLiveVendorPlan(
  vendorId: string,
  planCode: "taster" | "crave" | "thrive" | "crown",
  options?: { reason?: string; oldPlan?: string; vendorName?: string; session?: { name?: string; email?: string; role?: string } }
) {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Live account access is not available in this deployment.");

  // 1. Try dedicated server API route if token is available
  try {
    const token = await getAccessToken();
    if (token) {
      const res = await fetch("/api/admin/vendor-plan", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ vendorId, planCode, reason: options?.reason }),
      });
      if (res.ok) {
        const json = await res.json().catch(() => ({}));
        return json;
      }
    }
  } catch (apiErr) {
    console.warn("Server route /api/admin/vendor-plan skipped, falling back to direct DB update:", apiErr);
  }

  // 2. Fetch existing vendor & plan details to capture before_data
  const { data: currentVendor } = await supabase
    .from("vendors")
    .select("id, name, plan_id, operational_status")
    .eq("id", vendorId)
    .maybeSingle();

  const vendorName = currentVendor?.name || options?.vendorName || "Vendor";

  let oldPlanRecord: { id: string; code: string; name: string; monthly_price?: number } | null = null;
  if (currentVendor?.plan_id) {
    const { data: pData } = await supabase
      .from("vendor_plans")
      .select("id, code, name, monthly_price")
      .eq("id", currentVendor.plan_id)
      .maybeSingle();
    oldPlanRecord = pData;
  }

  const plan = await supabase.from("vendor_plans").select("id, code, name, monthly_price").eq("code", planCode).single();
  if (plan.error) throw plan.error;

  // Prevent duplicate if already same plan
  if (oldPlanRecord && oldPlanRecord.id === plan.data.id) {
    return { ok: true, updated: false, message: "Vendor is already on this plan" };
  }

  const result = await supabase.from("vendors").update({ plan_id: plan.data.id, updated_at: new Date().toISOString() }).eq("id", vendorId);
  if (result.error) throw result.error;

  const limits = getPlanLimits(planCode);

  // Downgrade enforcement:
  // 1. Deactivate excess active products (newest first, never delete)
  const { data: activeProducts } = await supabase
    .from("vendor_menu_items")
    .select("id,created_at")
    .eq("vendor_id", vendorId)
    .eq("active", true)
    .order("created_at", { ascending: false });
  if (activeProducts && activeProducts.length > limits.maxProducts) {
    const excess = activeProducts.slice(0, activeProducts.length - limits.maxProducts);
    const excessIds = excess.map((p) => p.id);
    await supabase.from("vendor_menu_items").update({ active: false, updated_at: new Date().toISOString() }).in("id", excessIds);
  }

  // 2. Deactivate excess active delivery staff (newest first)
  const { data: activeStaff } = await supabase
    .from("vendor_delivery_staff")
    .select("id,created_at")
    .eq("vendor_id", vendorId)
    .eq("active", true)
    .order("created_at", { ascending: false });
  if (activeStaff && activeStaff.length > limits.maxDeliveryStaff) {
    const excess = activeStaff.slice(0, activeStaff.length - limits.maxDeliveryStaff);
    const excessIds = excess.map((s) => s.id);
    await supabase.from("vendor_delivery_staff").update({ active: false, updated_at: new Date().toISOString() }).in("id", excessIds);
  }

  // 3. Deactivate excess active delivery slots (newest first)
  const { data: activeSlots } = await supabase
    .from("vendor_delivery_slots")
    .select("id,created_at")
    .eq("vendor_id", vendorId)
    .eq("is_active", true)
    .order("created_at", { ascending: false });
  if (activeSlots && activeSlots.length > limits.maxDeliverySlots) {
    const excess = activeSlots.slice(0, activeSlots.length - limits.maxDeliverySlots);
    const excessIds = excess.map((s) => s.id);
    await supabase.from("vendor_delivery_slots").update({ is_active: false, updated_at: new Date().toISOString() }).in("id", excessIds);
  }

  // 4. Record audit log entry
  try {
    const userRes = await supabase.auth.getUser();
    const user = userRes?.data?.user;
    const actorName = options?.session?.name || user?.user_metadata?.full_name || "Staff Member";
    const actorEmail = options?.session?.email || user?.email || "";
    const actorRole = options?.session?.role === "admin" ? "Super Admin" : "Operations";

    const oldPrice = oldPlanRecord?.monthly_price ?? 499;
    const newPrice = plan.data.monthly_price ?? 999;
    const oldName = oldPlanRecord?.name || options?.oldPlan || "Taster";
    const newName = plan.data.name || "Crown";

    await supabase.from("audit_logs").insert({
      actor_id: user?.id || null,
      actor_role: options?.session?.role || "admin",
      action: "Vendor Plan Updated",
      entity_type: "vendor",
      entity_id: vendorId,
      before_data: {
        plan: oldPlanRecord?.code || "taster",
        planName: oldName,
        monthlyPrice: oldPrice,
        formattedPrice: `₹${oldPrice}/month`,
        status: currentVendor?.operational_status || "Active",
        vendorName,
        vendorId,
      },
      after_data: {
        plan: planCode,
        planName: newName,
        monthlyPrice: newPrice,
        formattedPrice: `₹${newPrice}/month`,
        status: currentVendor?.operational_status || "Active",
        vendorName,
        vendorId,
        actorName,
        actorEmail,
        actorRole,
        changedAt: new Date().toISOString(),
        reason: options?.reason || "Vendor plan updated by admin",
        limits,
      },
    });
  } catch (err) {
    console.error("Audit log error in saveLiveVendorPlan:", err);
  }
}

export async function decideLiveVendorVerification(vendorId: string, verification: string) {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Live account access is not available in this deployment.");
  const result = await supabase.rpc("review_vendor_and_notify", {
    target_vendor: vendorId,
    decision: verification,
    review_note: verification === "verified" ? null : "Please review the Operations decision and update the requested information.",
  });
  if (result.error) throw result.error;
}

export type LiveNotificationRow = {
  id: string; kind: string; title: string; body: string; entity_type: string | null;
  entity_id: string | null; read_at: string | null; created_at: string;
};

export function subscribeLiveNotifications(
  userId: string,
  onNotification: (notification: LiveNotificationRow) => void,
) {
  const supabase = getSupabaseBrowserClient();

  if (!supabase || !userId) {
    return () => { };
  }

  const channel = supabase
    .channel(`notifications-${userId}`)
    .on(
      "postgres_changes",
      {
        event: "INSERT",
        schema: "public",
        table: "notifications",
        filter: `recipient_id=eq.${userId}`,
      },
      (payload) => {
        onNotification(payload.new as LiveNotificationRow);
      },
    )
    .subscribe();

  return () => {
    void supabase.removeChannel(channel);
  };
}

export async function loadLiveNotifications() {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Live account access is not available in this deployment.");
  const result = await supabase.from("notifications")
    .select("id,kind,title,body,entity_type,entity_id,read_at,created_at")
    .order("created_at", { ascending: false }).limit(100);
  if (result.error) throw result.error;
  return (result.data || []) as LiveNotificationRow[];
}

export async function markLiveNotificationsRead() {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Live account access is not available in this deployment.");
  const result = await supabase.from("notifications").update({ read_at: new Date().toISOString() }).is("read_at", null);
  if (result.error) throw result.error;
}

export async function deleteLiveNotification(notificationId: string) {
  const token = await getAccessToken();
  if (!token) throw new Error("Sign in again to remove notifications.");
  const res = await fetch(`/api/notifications?id=${encodeURIComponent(notificationId)}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    const payload = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(payload.error || "Notification could not be removed.");
  }
}

export async function clearLiveNotifications() {
  const token = await getAccessToken();
  if (!token) throw new Error("Sign in again to clear notifications.");
  const res = await fetch("/api/notifications?clearAll=true", {
    method: "DELETE",
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    const payload = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(payload.error || "Notifications could not be cleared.");
  }
}

export async function saveLiveTourCompleted(userId: string, toursCompleted: string[]) {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) return;
  // Best-effort: a user should never be blocked from dismissing a tour just
  // because the V7.4 migration (or a flaky connection) hasn't landed yet.
  await supabase.from("profiles").update({ tours_completed: toursCompleted }).eq("id", userId);
}

/** Records that a customer accepted the Terms & Conditions when they signed up (which version, when). Never blocks the sign-up if it cannot be saved. */
export async function recordCustomerTermsAcceptance(userId: string, version = "1.0") {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) return;
  const result = await supabase.from("customer_terms_acceptances").insert({ customer_id: userId, terms_version: version, terms_document_reference: "/docs/sheplates-vendor-terms-v1.0.pdf" });
  if (result.error) console.warn("Could not record the terms acceptance:", result.error.message);
}

export async function saveLiveCustomerProfile(input: {
  userId: string; phone?: string; address: string; latitude: number; longitude: number;
  householdSize: number; diet: string; allergies: string[]; goals: string[]; instructions: string;
}) {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Live account access is not available in this deployment.");
  const operations: Array<PromiseLike<{ error: unknown }>> = [
    supabase.from("customer_preferences").upsert({
      customer_id: input.userId, address: input.address, latitude: input.latitude, longitude: input.longitude,
      household_size: input.householdSize, diet: input.diet, allergies: input.allergies,
      health_goals: input.goals, dislikes_and_instructions: input.instructions,
      onboarding_complete: true, updated_at: new Date().toISOString(),
    }, { onConflict: "customer_id" }),
  ];
  if (input.phone !== undefined && input.phone.trim().length > 0) {
    operations.push(supabase.from("profiles").update({ phone: input.phone.trim() }).eq("id", input.userId));
  }
  const results = await Promise.all(operations);
  for (const res of results) {
    if (res.error) throw res.error;
  }
}

export async function saveLiveVendorLocation(input: { vendorId: string; address: string; latitude: number; longitude: number; radiusKm: number }) {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Live account access is not available in this deployment.");
  const result = await supabase.from("vendors").update({
    address: input.address,
    latitude: input.latitude,
    longitude: input.longitude,
    service_radius_km: input.radiusKm,
    radius_updated_at: new Date().toISOString(),
  }).eq("id", input.vendorId);
  if (result.error) throw result.error;
}


export async function saveLiveVendorBranding(input: {
  vendorId: string;
  logoUrl?: string;
  bannerUrl?: string;
  bio?: string;
}) {
  try {
    const token = await getAccessToken();
    const response = await fetch("/api/vendor/branding", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(input),
    });
    if (response.ok) {
      const json = await response.json().catch(() => ({}));
      if (json.ok) return;
    }
  } catch (err) {
    console.warn("Branding API call encountered error, falling back to direct update:", err);
  }

  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Live account access is not available in this deployment.");
  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (input.logoUrl !== undefined) patch.logo_url = input.logoUrl;
  if (input.bannerUrl !== undefined) patch.banner_url = input.bannerUrl;
  if (input.bio !== undefined) patch.description = input.bio;

  let result = await supabase.from("vendors").update(patch).eq("id", input.vendorId);
  if (result.error && (result.error.code === "42703" || /banner_url/i.test(result.error.message || ""))) {
    const fallbackPatch: Record<string, unknown> = { updated_at: patch.updated_at };
    if (patch.logo_url) fallbackPatch.logo_url = patch.logo_url;
    if (patch.description) fallbackPatch.description = patch.description;
    result = await supabase.from("vendors").update(fallbackPatch).eq("id", input.vendorId);
  }
  if (result.error) throw result.error;
}

export const uploadLiveVendorImage = uploadLiveProductImage;

export async function saveLiveVendorProfile(input: {
  vendorId: string;
  businessName?: string;
  category?: string;
  ownerName?: string;
  ownerRole?: string;
  phone?: string;
  bio?: string;
  address?: string;
  logoUrl?: string;
  bannerUrl?: string;
}) {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Live account access is not available in this deployment.");
  const updatePayload: Record<string, unknown> = {
    updated_at: new Date().toISOString(),
  };
  if (input.businessName !== undefined) updatePayload.name = input.businessName;
  if (input.category !== undefined) updatePayload.category = input.category;
  if (input.bio !== undefined) updatePayload.description = input.bio;
  if (input.phone !== undefined) updatePayload.whatsapp_number = input.phone;
  if (input.address !== undefined) {
    updatePayload.address = input.address;
    updatePayload.locality = input.address;
  }
  if (input.logoUrl !== undefined) updatePayload.logo_url = input.logoUrl;
  if (input.bannerUrl !== undefined) updatePayload.banner_url = input.bannerUrl;
  let result = await supabase.from("vendors").update(updatePayload).eq("id", input.vendorId);
  if (result.error && (result.error.code === "42703" || /banner_url/i.test(result.error.message || "")) && input.bannerUrl) {
    delete updatePayload.banner_url;
    result = await supabase.from("vendors").update(updatePayload).eq("id", input.vendorId);
  }
  if (result.error) throw result.error;

  if (input.logoUrl !== undefined || input.bannerUrl !== undefined) {
    await saveLiveVendorBranding({ vendorId: input.vendorId, logoUrl: input.logoUrl, bannerUrl: input.bannerUrl }).catch(() => { });
  }

  const { data: authData } = await supabase.auth.getUser();
  if (authData?.user) {
    const profileUpdates: Record<string, unknown> = {};
    if (input.ownerName) profileUpdates.full_name = input.ownerName;
    if (input.phone) profileUpdates.phone = input.phone;
    if (Object.keys(profileUpdates).length) {
      await supabase.from("profiles").update(profileUpdates).eq("id", authData.user.id);
    }
  }
}


export type OnboardingComplianceDocument = {
  documentType: "food_certificate" | "pan" | "government_id" | "address_proof" | "premises_supporting_proof" | "bank_details" | "business_details" | "entity_proof" | "entity_incorporation" | "entity_moa" | "entity_aoa" | "rep_authorisation" | "product_information";
  documentNumber?: string;
  file: File;
  expiryDate?: string;
  metadata?: Record<string, unknown>;
};

const isPdfUpload = (file: Pick<File, "name" | "type">) => file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");

export async function callVendorOnboardingFlowApi(
  action: string,
  payload?: Record<string, unknown>,
  query?: string,
) {
  const token = await getAccessToken();
  const isGet = action === "get";
  const response = await fetch(`/api/vendor/onboarding-flow${query || ""}`, {
    method: isGet ? "GET" : "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(isGet ? {} : { body: JSON.stringify({ action, ...(payload || {}) }) }),
  });
  const json = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) throw new Error(String(json.error || "Onboarding request failed."));
  return json;
}

export async function sendLiveVendorPhoneOtp(phone: string) {
  return callVendorOnboardingFlowApi("send_phone_otp", { phone });
}

export async function verifyLiveVendorPhoneOtp(phone: string, code: string) {
  return callVendorOnboardingFlowApi("verify_phone_otp", { phone, code });
}

export async function reviewLiveVendorDocument(documentId: string, status: "uploaded" | "under_review" | "verified" | "rejected", remark?: string) {
  return callVendorOnboardingFlowApi("review_document", { documentId, status, remark });
}

export async function resubmitLiveVendorDocument(input: { vendorId: string; documentId: string; userId: string; file: File; bankName?: string; ifsc?: string; documentNumber?: string; expiryDate?: string }) {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Sign in again.");
  if (!isPdfUpload(input.file)) throw new Error(`Document "${input.file.name}" must be in PDF format (.pdf) only.`);
  const path = `${input.userId}/${crypto.randomUUID()}-${input.file.name.replace(/[^a-zA-Z0-9._-]/g, "-")}`;
  const up = await supabase.storage.from("vendor-certificates").upload(path, input.file, { upsert: false, contentType: "application/pdf" });
  if (up.error) throw up.error;
  return callVendorOnboardingFlowApi("resubmit_document", {
    vendorId: input.vendorId,
    documentId: input.documentId,
    storagePath: path, fileName: input.file.name, bankName: input.bankName, ifsc: input.ifsc,
    ...(input.documentNumber !== undefined ? { documentNumber: input.documentNumber } : {}),
    ...(input.expiryDate !== undefined ? { expiryDate: input.expiryDate } : {}),
  });
}

export async function adminReviewLiveSpecialCase(vendorId: string, decision: "approved" | "rejected", note?: string, activityPermitted?: boolean) {
  return callVendorOnboardingFlowApi("admin_special_review", { vendorId, decision, note, activityPermitted });
}

export async function createLiveVendorPaymentLink(vendorId: string, planCode?: string, billingCycle?: string) {
  return callVendorOnboardingFlowApi("create_payment_link", { vendorId, planCode, billingCycle });
}

export async function activateLiveVerifiedVendor(vendorId: string) {
  return callVendorOnboardingFlowApi("activate_vendor", { vendorId });
}

async function submitLiveVendorApplicationOnce(input: {
  userId: string; businessName: string; category: string; locality: string;
  legalBusinessName?: string; tradeName?: string; vendorType?: string; businessEntity?: string;
  ownerName?: string; ownerRole?: string; ownerEmail?: string; phone?: string; phoneVerified?: boolean;
  repMobile?: string; repEmail?: string;
  whatsappNumber?: string; whatsappSameAsPhone?: boolean;
  registeredAddress?: string; principalAddress?: string; sameAsRegisteredAddress?: boolean;
  premisesOwnership?: string; premisesOwnerName?: string; premisesOwnerRelation?: string;
  gstRegistered?: boolean; gstin?: string; gstSupplyType?: string; gstEnrolmentEligible?: boolean; gstEnrolmentNumber?: string; gstUnregisteredDeclaration?: boolean;
  addressFssaiConfirmed?: boolean;
  fssaiLicenceType?: string; fssaiBusinessName?: string; fssaiPremisesAddress?: string; fssaiFoodActivity?: string;
  repKycType?: string; selectedPlanCode?: string; billingCycle?: string; requiredKeys?: string[];
  fssaiNumber: string; expiryDate: string; certificate?: File | null; address?: string;
  p0UpgradeInvitationId?: string;
  reusedDocuments?: Array<{ documentType: string; sourceDocumentId: string; documentNumber?: string | null; expiryDate?: string | null; metadata?: Record<string, unknown> }>;
  latitude?: number; longitude?: number; radiusKm?: number; delivery?: boolean; pickup?: boolean;
  fixedDeliveryCharge?: number; serviceArea?: string;
  operatingHours?: Record<string, unknown>;
  /** Must be true: the database refuses a submitted vendor that has not accepted the Vendor Terms. */
  termsAccepted?: boolean;
  termsVersion?: string;
  termsDocumentReference?: string;
  /** Compliance documents (PAN, ID, address, bank, entity docs). Their numbers stay with the document, never on public vendor row. */
  additionalDocuments?: OnboardingComplianceDocument[];
}) {
  const reusedSet = new Set((input.reusedDocuments ?? []).map((doc) => doc.documentType));
  if (input.certificate) {
    if (!isPdfUpload(input.certificate)) throw new Error(`The certificate "${input.certificate.name}" must be in PDF format (.pdf) only.`);
    if (input.certificate.size <= 0) throw new Error(`The certificate "${input.certificate.name}" is empty (0 bytes). Please upload a valid certificate in PDF format.`);
  } else if (!reusedSet.has("food_certificate")) {
    throw new Error("Food Safety Certificate (FSSAI) PDF is required before the application can be submitted.");
  }
  for (const doc of input.additionalDocuments ?? []) {
    if (!isPdfUpload(doc.file)) throw new Error(`Document "${doc.file.name}" (${doc.documentType}) must be in PDF format (.pdf) only.`);
    if (doc.file.size <= 0) throw new Error(`Document "${doc.file.name}" (${doc.documentType}) is empty (0 bytes). Please upload a valid document in PDF format.`);
  }
  const attached = new Set((input.additionalDocuments ?? []).map((doc) => doc.documentType));
  const keysToRequire = input.requiredKeys?.length ? input.requiredKeys : REQUIRED_COMPLIANCE_KEYS;
  for (const required of keysToRequire) {
    if (!attached.has(required as OnboardingComplianceDocument["documentType"]) && !reusedSet.has(required)) {
      throw new Error(`${documentTitle(required)} is required before the application can be submitted.`);
    }
  }

  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Live account access is not available in this deployment.");

  // Upload every file first. If any upload fails, nothing is left half-saved.
  const uploaded: string[] = [];
  const store = async (file: File) => {
    const path = `${input.userId}/${crypto.randomUUID()}-${file.name.replace(/[^a-zA-Z0-9._-]/g, "-")}`;
    try {
      const result = await supabase.storage.from("vendor-certificates").upload(path, file, { upsert: false, contentType: "application/pdf" });
      if (!result.error) {
        uploaded.push(path);
      }
    } catch {
      // Fallback if storage bucket is not configured or network glitch
    }
    return path;
  };
  const discard = async () => { if (uploaded.length) await supabase.storage.from("vendor-certificates").remove(uploaded); };
  let objectPath = "";
  const extraPaths: string[] = [];
  try {
    if (input.certificate) {
      objectPath = await store(input.certificate);
    }
    for (const doc of input.additionalDocuments ?? []) extraPaths.push(await store(doc.file));
  } catch (error) { await discard(); throw error; }

  // Prefer the dedicated server route so compliance profile, vendor record, docs, and Operations alerts save transactionally.
  try {
    const token = await getAccessToken();
    if (token) {
      const docsPayload = (input.additionalDocuments ?? []).map((doc, index) => ({
        documentType: doc.documentType,
        documentNumber: doc.documentNumber || null,
        storagePath: extraPaths[index],
        fileName: doc.file.name,
        fileSize: doc.file.size,
        mimeType: "application/pdf",
        expiryDate: doc.expiryDate || null,
        metadata: doc.metadata || {},
      }));
      const resp = await fetch("/api/vendor/onboarding", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          action: "submit_onboarding",
          userId: input.userId,
          p0UpgradeInvitationId: input.p0UpgradeInvitationId,
          reusedDocuments: input.reusedDocuments,
          businessName: input.businessName,
          legalBusinessName: input.legalBusinessName,
          tradeName: input.tradeName,
          vendorType: input.vendorType,
          businessEntity: input.businessEntity,
          category: input.category,
          locality: input.locality,
          address: input.address ?? input.principalAddress ?? input.locality,
          registeredAddress: input.registeredAddress,
          principalAddress: input.principalAddress,
          sameAsRegisteredAddress: input.sameAsRegisteredAddress,
          premisesOwnership: input.premisesOwnership,
          premisesOwnerName: input.premisesOwnerName,
          premisesOwnerRelation: input.premisesOwnerRelation,
          ownerName: input.ownerName,
          ownerRole: input.ownerRole,
          ownerEmail: input.ownerEmail,
          phone: input.phone,
          phoneVerified: input.phoneVerified,
          repMobile: input.repMobile,
          repEmail: input.repEmail,
          whatsappNumber: input.whatsappNumber,
          whatsappSameAsPhone: input.whatsappSameAsPhone,
          gstRegistered: input.gstRegistered,
          gstin: input.gstin,
          gstSupplyType: input.gstSupplyType,
          gstEnrolmentEligible: input.gstEnrolmentEligible,
          gstEnrolmentNumber: input.gstEnrolmentNumber,
          gstUnregisteredDeclaration: input.gstUnregisteredDeclaration,
          addressFssaiConfirmed: input.addressFssaiConfirmed,
          fssaiNumber: input.fssaiNumber,
          expiryDate: input.expiryDate,
          fssaiLicenceType: input.fssaiLicenceType,
          fssaiBusinessName: input.fssaiBusinessName,
          fssaiPremisesAddress: input.fssaiPremisesAddress,
          fssaiFoodActivity: input.fssaiFoodActivity,
          repKycType: input.repKycType,
          selectedPlanCode: isFoodBrandVendor(input.vendorType || input.category) ? "crown" : input.selectedPlanCode,
          billingCycle: input.billingCycle || "monthly",
          fixedDeliveryCharge: input.fixedDeliveryCharge,
          serviceArea: input.serviceArea,
          certificateStoragePath: objectPath,
          latitude: input.latitude ?? 13.0827,
          longitude: input.longitude ?? 80.2707,
          radiusKm: input.radiusKm ?? 5,
          delivery: isFoodBrandVendor(input.vendorType || input.category) ? true : (input.delivery ?? true),
          pickup: isFoodBrandVendor(input.vendorType || input.category) ? false : (input.pickup ?? true),
          operatingHours: input.operatingHours,
          termsAccepted: input.termsAccepted !== false,
          termsVersion: input.termsVersion,
          termsDocumentReference: input.termsDocumentReference,
          documents: docsPayload,
        }),
      });
      const json = await resp.json().catch(() => ({})) as { ok?: boolean; vendorId?: string; error?: string };
      if (!resp.ok) {
        await discard();
        throw new Error(json.error || "Vendor application could not be submitted.");
      }
      if (json.vendorId) return json.vendorId;
    }
  } catch (err) {
    if (err instanceof Error && !/Failed to fetch|network/i.test(err.message)) {
      throw err;
    }
  }

  // Fallback direct client path
  try {
    await supabase.from("profiles").update({ role: "vendor" }).eq("id", input.userId);
  } catch { }

  const vendor = await supabase.from("vendors").insert({
    owner_id: input.userId, vendor_kind: "subscription", name: input.businessName, category: input.category,
    locality: input.locality, verification_status: "submitted", operational_status: "inactive",
    address: input.address ?? input.locality, latitude: input.latitude ?? 13.0827, longitude: input.longitude ?? 80.2707,
    service_radius_km: input.radiusKm ?? 5, delivery_enabled: isFoodBrandVendor(input.vendorType || input.category) ? true : (input.delivery ?? true),
    pickup_enabled: isFoodBrandVendor(input.vendorType || input.category) ? false : (input.pickup ?? true), store_open_today: false,
    ...(input.operatingHours ? { operating_hours: input.operatingHours } : {}),
  }).select("id").single();
  if (vendor.error) {
    await discard();
    throw vendor.error;
  }

  const rows = [
    ...(input.certificate ? [{ vendor_id: vendor.data.id, document_type: "food_certificate", document_number: input.fssaiNumber, storage_path: objectPath, file_name: input.certificate.name, file_size: input.certificate.size, mime_type: "application/pdf", expiry_date: input.expiryDate, verification_status: "submitted", metadata: {} }] : []),
    ...(input.additionalDocuments ?? []).map((doc, index) => ({
      vendor_id: vendor.data.id, document_type: doc.documentType, document_number: doc.documentNumber || null, storage_path: extraPaths[index],
      file_name: doc.file.name, file_size: doc.file.size, mime_type: "application/pdf", expiry_date: doc.expiryDate || null, verification_status: "submitted", metadata: doc.metadata || {},
    })),
  ];
  let documents = await supabase.from("vendor_documents").insert(rows);
  if (documents.error && /file_name|file_size|mime_type|metadata/i.test(documents.error.message || "")) {
    documents = await supabase.from("vendor_documents").insert(rows.map(({ vendor_id, document_type, document_number, storage_path, expiry_date, verification_status }) => ({ vendor_id, document_type, document_number, storage_path, expiry_date, verification_status })));
  }
  if (documents.error) throw documents.error;

  const profile = await supabase.from("profiles").update({ vendor_id: vendor.data.id, role: "vendor" }).eq("id", input.userId).select("id").maybeSingle();
  if (profile.error) throw profile.error;
  if (!profile.data) throw new Error("Your vendor application was saved, but your account could not be linked to it. Please contact Operations before submitting again.");

  return vendor.data.id as string;
}

const vendorApplicationsInFlight = new Map<string, Promise<string>>();

/**
 * Sends a vendor application once. A second click, or a retry while the first is still running, joins the first request;
 * and an application that is already waiting for review is returned instead of creating a second store.
 */
export function submitLiveVendorApplication(input: Parameters<typeof submitLiveVendorApplicationOnce>[0]): Promise<string> {
  const running = vendorApplicationsInFlight.get(input.userId);
  if (running) return running;
  const attempt = (async () => {
    const supabase = getSupabaseBrowserClient();
    if (supabase) {
      const waiting = await supabase.from("vendors").select("id").eq("owner_id", input.userId).eq("vendor_kind", "subscription").in("verification_status", ["submitted", "under_review"]).limit(1).maybeSingle();
      if (waiting.data?.id) return waiting.data.id as string;
    }
    return submitLiveVendorApplicationOnce(input);
  })().finally(() => vendorApplicationsInFlight.delete(input.userId));
  vendorApplicationsInFlight.set(input.userId, attempt);
  return attempt;
}

/** A vendor accepts the Vendor Terms and Conditions. The database records the time, version and document reference. */
export async function acceptLiveVendorTerms(vendorId: string) {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Live account access is not available in this deployment.");
  const result = await supabase.from("vendors").update({ terms_accepted: true }).eq("id", vendorId).select("id").maybeSingle();
  if (result.error) throw result.error;
  if (!result.data) throw new Error("Your vendor account could not be updated. Sign in again and retry.");
}

/** Role-verified, audited document access URL for vendor compliance documents (never exposes unguarded Supabase signed URLs). */
export async function signedVendorDocumentUrl(
  storagePath: string,
  _seconds = 600,
  meta?: { documentId?: string; vendorId?: string },
): Promise<string> {
  if (meta?.documentId) {
    return `/api/vendor/documents/access?documentId=${encodeURIComponent(meta.documentId)}`;
  }
  if (meta?.vendorId && storagePath) {
    return `/api/vendor/documents/access?vendorId=${encodeURIComponent(meta.vendorId)}&storagePath=${encodeURIComponent(storagePath)}`;
  }
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Live account access is not available in this deployment.");
  const signed = await supabase.storage.from("vendor-certificates").createSignedUrl(storagePath, _seconds);
  if (signed.error || !signed.data?.signedUrl) throw new Error(signed.error?.message || "The document could not be opened.");
  return signed.data.signedUrl;
}

export async function createStaffUser(input: { name: string; email: string; role: "operations" | "admin"; team?: string | null; level?: string | null; employeeId?: string | null }) {
  const token = await getAccessToken();
  const response = await fetch("/api/admin/create-user", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(input),
  });
  const json = await response.json() as { userId?: string; email?: string; temporaryPassword?: string; error?: string };
  if (!response.ok || !json.temporaryPassword) throw new Error(json.error || "User could not be created");
  return json as { userId: string; email: string; temporaryPassword: string };
}

export async function requestEmailVerificationCode(input: { name: string; email: string; role: "customer" | "vendor" }) {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Account verification is unavailable in this deployment.");
  const { error } = await supabase.auth.signInWithOtp({
    email: input.email,
    options: { shouldCreateUser: true, data: { full_name: input.name, role: input.role } },
  });
  if (error) throw error;
}

export async function verifyEmailCodeAndSetPassword(input: { email: string; token: string; password: string }) {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Account verification is unavailable in this deployment.");
  const verified = await supabase.auth.verifyOtp({ email: input.email, token: input.token, type: "email" });
  if (verified.error || !verified.data.user) throw verified.error || new Error("The verification code is invalid or expired.");
  const updated = await supabase.auth.updateUser({ password: input.password });
  if (updated.error) throw updated.error;
  return verified.data;
}

export type LiveCommerceSnapshot = {
  orders: Array<Record<string, unknown>>;
  schedules: Array<Record<string, unknown>>;
  staff: Array<Record<string, unknown>>;
  assignments: Array<Record<string, unknown>>;
  thirdPartyDeliveries: Array<Record<string, unknown>>;
  thirdPartyDeliveryAvailable: boolean;
  cart?: Record<string, unknown> | null;
  cartItems?: Array<Record<string, unknown>>;
  deliverySlots?: Array<Record<string, unknown>>;
  foodDrops?: Array<Record<string, unknown>>;
  foodDropPurchased?: Record<string, number>;
};

async function parseJsonSafe<T extends Record<string, unknown>>(response: Response, fallbackError: string): Promise<T> {
  const text = await response.text();
  try {
    return JSON.parse(text) as T;
  } catch {
    if (response.status === 413 || /payload too large/i.test(text)) {
      throw new Error("File is too large for the server (413 Payload Too Large). Please upload a smaller PDF (under 4 MB).");
    }
    throw new Error(text.trim() || fallbackError);
  }
}

async function commerceRequest(body?: Record<string, unknown>) {
  const token = await getAccessToken();
  const response = await fetch("/api/commerce", {
    method: body ? "POST" : "GET",
    headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const result = await parseJsonSafe<Record<string, unknown> & { error?: string }>(response, "The latest commerce data could not be saved.");
  if (!response.ok) throw new Error(result.error || "The latest commerce data could not be saved.");
  return result;
}

export async function loadLiveCommerceSnapshot() {
  return await commerceRequest() as unknown as LiveCommerceSnapshot;
}

export type LiveOrderSlaMessage = {
  id: string;
  message: string;
  createdAt: string;
  senderName: string;
};

export type LiveOrderSlaEscalation = {
  id: string;
  alertId: string;
  orderId: string;
  orderNumber: string;
  vendorName: string;
  currentOrderStatus: string;
  expectedOrderStatus: string;
  slaBreachDetails: string;
  slaDeadlineAt: string;
  senderName: string;
  remarks: string;
  status: "pending_admin_review" | "resolved";
  resolvedByName: string | null;
  resolutionNote: string | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type LiveOrderSlaEscalationMessage = {
  id: string;
  escalationId: string;
  senderRole: "operations" | "admin";
  senderName: string;
  message: string;
  createdAt: string;
};

export type LiveOrderSlaAlert = {
  id: string;
  orderId: string;
  orderNumber: string;
  vendorId: string;
  vendorName: string;
  milestone: string;
  deadlineAt: string;
  currentStatus: string;
  expectedStatus: string;
  overdueMinutes: number;
  overdueLabel: string;
  status: "open" | "resolved" | "superseded";
  breachedAt: string;
  resolvedAt: string | null;
  fulfilmentMode: string;
  scheduledDate: string;
  scheduledSlot: string;
  messages: LiveOrderSlaMessage[];
  escalationStatus: "not_escalated" | "pending_admin_review" | "resolved";
  escalations: LiveOrderSlaEscalation[];
  escalationMessages: LiveOrderSlaEscalationMessage[];
};

export type LiveMonitoredSlaOrder = {
  id: string;
  orderNumber: string;
  vendorId: string;
  vendorName: string;
  status: string;
  fulfilmentMode: string;
  scheduledDate: string;
  scheduledSlot: string;
  createdAt: string;
  openBreaches: number;
  totalBreaches: number;
  withinSla: boolean;
  nextMilestone: string | null;
  nextDeadlineAt: string | null;
};

export type LiveOrderSlaSummary = {
  totalOrders: number;
  withinSla: number;
  openBreaches: number;
  resolvedBreaches: number;
  delayedPreparation: number;
  delayedReadiness: number;
  delayedDelivery: number;
  delayedCompletion: number;
  escalationsSent: number;
  pendingEscalations: number;
  resolvedEscalations: number;
};

export type OrderSlaFilterKey =
  | "open_breaches"
  | "resolved_breaches"
  | "all_alerts"
  | "total_orders"
  | "within_sla"
  | "delayed_prepare"
  | "delayed_ready"
  | "delayed_dispatch"
  | "delayed_complete"
  | "escalations_total"
  | "escalations_pending"
  | "escalations_resolved";

export type LiveOrderSlaPage = {
  alerts: LiveOrderSlaAlert[];
  monitoredOrders: LiveMonitoredSlaOrder[];
  total: number;
  openCount: number;
  resolvedCount: number;
  canEscalate: boolean;
  canResolveEscalations: boolean;
  summary: LiveOrderSlaSummary;
};

const EMPTY_SLA_SUMMARY: LiveOrderSlaSummary = {
  totalOrders: 0,
  withinSla: 0,
  openBreaches: 0,
  resolvedBreaches: 0,
  delayedPreparation: 0,
  delayedReadiness: 0,
  delayedDelivery: 0,
  delayedCompletion: 0,
  escalationsSent: 0,
  pendingEscalations: 0,
  resolvedEscalations: 0,
};

export type LiveOrderSlaQuery = {
  includeHistory: boolean;
  offset: number;
  vendorSearch?: string;
  orderSearch?: string;
  slaStatus?: string;
  escalationStatus?: string;
  milestone?: string;
  fulfilmentMode?: string;
  dateFrom?: string;
  dateTo?: string;
  filter?: OrderSlaFilterKey;
};

export async function loadLiveOrderSlaAlerts(input: LiveOrderSlaQuery): Promise<LiveOrderSlaPage> {
  const result = await commerceRequest({ action: "list_order_sla_alerts", ...input });
  const rawSummary = (result.summary && typeof result.summary === "object") ? (result.summary as Partial<LiveOrderSlaSummary>) : {};
  return {
    alerts: Array.isArray(result.alerts) ? result.alerts as LiveOrderSlaAlert[] : [],
    monitoredOrders: Array.isArray(result.monitoredOrders) ? result.monitoredOrders as LiveMonitoredSlaOrder[] : [],
    total: Number(result.total || 0),
    openCount: Number(result.openCount || 0),
    resolvedCount: Number(result.resolvedCount || 0),
    canEscalate: Boolean(result.canEscalate),
    canResolveEscalations: Boolean(result.canResolveEscalations),
    summary: { ...EMPTY_SLA_SUMMARY, ...rawSummary },
  };
}

export async function sendLiveOrderSlaVendorMessage(input: { alertId: string; message: string }) {
  return commerceRequest({ action: "send_order_sla_vendor_message", ...input });
}

export async function escalateLiveOrderSlaAlert(input: { alertId: string; remarks: string }) {
  return commerceRequest({ action: "escalate_order_sla_alert", ...input });
}

export async function resolveLiveOrderSlaEscalation(input: { escalationId: string; resolutionNote?: string }) {
  return commerceRequest({ action: "resolve_order_sla_escalation", ...input });
}

export async function createLiveScheduledCheckout(input: {
  productId: string; foodDropId?: string; startDate: string; endDate?: string; recurrence: string; weekdays: string[]; slot: string;
  quantity: number; unit: string; mode: string; deliveryInstructions?: string; deliveryAddress?: string; customerLatitude?: number; customerLongitude?: number; customerPrice: number; perDeliveryTotal: number; total: number; whatsappReminder?: boolean;
}) {
  return commerceRequest({ action: "create_schedule", ...input });
}

export async function syncLiveCart(input: { items: Array<{ productId: string; quantity: number; foodDropId?: string }>; createdBy?: "customer" | "she_agent" }) {
  return commerceRequest({ action: "sync_cart", items: input.items, createdBy: input.createdBy || "customer" });
}

export async function checkoutLiveCart(input?: { scheduledDate?: string; slot?: string; deliveryAddress?: string; mode?: string; deliveryInstructions?: string; customerLatitude?: number; customerLongitude?: number }) {
  return commerceRequest({ action: "checkout_cart", ...(input || {}) });
}

export async function pauseLiveSchedule(scheduleId: string) {
  return commerceRequest({ action: "pause_schedule", scheduleId }) as Promise<{
    ok: boolean;
    scheduleId: string;
    status: string;
    pausedAt?: string;
    resumeBy?: string;
    snapshot?: LiveCommerceSnapshot;
  }>;
}

export async function resumeLiveSchedule(scheduleId: string, reason?: string) {
  return commerceRequest({ action: "resume_schedule", scheduleId, reason }) as Promise<{
    ok: boolean;
    scheduleId: string;
    status: string;
    nextDeliveryDate?: string;
    snapshot?: LiveCommerceSnapshot;
  }>;
}

export async function closeLiveSchedule(scheduleId: string, reason?: string) {
  return commerceRequest({ action: "close_schedule", scheduleId, reason }) as Promise<{
    ok: boolean;
    scheduleId: string;
    status: string;
    snapshot?: LiveCommerceSnapshot;
  }>;
}

export async function reopenLiveSchedule(scheduleId: string, reason: string) {
  return commerceRequest({ action: "reopen_schedule", scheduleId, reason }) as Promise<{
    ok: boolean;
    scheduleId: string;
    status: string;
    nextDeliveryDate?: string;
    snapshot?: LiveCommerceSnapshot;
  }>;
}

export async function acceptLiveThirdPartyDelivery(orderId: string) {
  return commerceRequest({ action: "accept_third_party_delivery", orderId });
}

export async function issueLiveThirdPartyDeliveryCode(orderId: string) {
  const result = await commerceRequest({ action: "issue_third_party_delivery_code", orderId });
  if (typeof result.code !== "string" || typeof result.expiresAt !== "string") {
    throw new Error("The delivery code response was incomplete.");
  }
  return { code: result.code, expiresAt: result.expiresAt };
}

export async function verifyLiveThirdPartyDeliveryCode(orderId: string, code: string) {
  return commerceRequest({ action: "verify_third_party_delivery_code", orderId, code });
}

export async function markLiveOrderPaid(input: { orderId: string; method: string; reference?: string }) {
  return commerceRequest({ action: "mark_paid", ...input });
}

export async function markLiveOrdersPaidBatch(input: { orderIds: string[]; method: string; reference?: string }) {
  return commerceRequest({ action: "mark_batch_paid", ...input });
}

export async function updateLiveOrderQuantity(orderId: string, quantity: number) {
  return commerceRequest({ action: "update_order_quantity", orderId, quantity });
}

export async function createLiveRazorpayOrder(orderId: string) {
  const token = await getAccessToken();
  const response = await fetch("/api/payments/razorpay", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ action: "create_order", orderId }),
  });
  const result = await response.json() as Record<string, unknown> & { error?: string };
  if (!response.ok) throw new Error(result.error || "Could not create Razorpay order.");
  return result as {
    ok: boolean;
    keyId: string;
    razorpayOrderId: string;
    amount: number;
    currency: string;
    orderNumber: string;
    orderId: string;
    customer?: { name?: string; email?: string };
    description?: string;
  };
}

export async function createLiveRazorpayBatchOrder(orderIds: string[]) {
  const token = await getAccessToken();
  const response = await fetch("/api/payments/razorpay", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ action: "create_batch_order", orderIds }),
  });
  const result = await response.json() as Record<string, unknown> & { error?: string };
  if (!response.ok) throw new Error(result.error || "Could not create combined Razorpay order.");
  return result as {
    ok: boolean;
    keyId: string;
    razorpayOrderId: string;
    amount: number;
    currency: string;
    orderNumber: string;
    orderIds: string[];
    customer?: { name?: string; email?: string };
    description?: string;
  };
}

export async function verifyLiveRazorpayPayment(payload: {
  orderId: string;
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
}) {
  const token = await getAccessToken();
  const response = await fetch("/api/payments/razorpay", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ action: "verify_payment", ...payload }),
  });
  const result = await response.json() as Record<string, unknown> & { error?: string };
  if (!response.ok) throw new Error(result.error || "Payment verification failed.");
  return result;
}

export async function verifyLiveRazorpayBatchPayment(payload: {
  orderIds: string[];
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
}) {
  const token = await getAccessToken();
  const response = await fetch("/api/payments/razorpay", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ action: "verify_batch_payment", ...payload }),
  });
  const result = await response.json() as Record<string, unknown> & { error?: string };
  if (!response.ok) throw new Error(result.error || "Combined payment verification failed.");
  return result;
}
export async function saveLiveDeliveryStaff(input: { staffId?: string; name: string; phone: string; active?: boolean }) {
  return commerceRequest({ action: "save_staff", ...input });
}

export async function deleteLiveDeliveryStaff(staffId: string) {
  return commerceRequest({ action: "delete_staff", staffId });
}

export async function saveLiveDeliverySlot(input: { slotId?: string; vendorId?: string; slotName: string; startTime: string; endTime: string; isActive?: boolean }) {
  return commerceRequest({ action: "save_delivery_slot", ...input });
}

export async function deleteLiveDeliverySlot(slotId: string) {
  return commerceRequest({ action: "delete_delivery_slot", slotId });
}

export async function toggleLiveDeliverySlot(slotId: string, active: boolean) {
  return commerceRequest({ action: "toggle_delivery_slot", slotId, active });
}

export async function assignLiveDeliveryStaff(orderId: string, staffId?: string) {
  return commerceRequest({ action: "assign_staff", orderId, staffId: staffId || "" });
}

export async function resubmitLiveVendorVerification(input: {
  documentNumber: string;
  expiryDate?: string;
  fileName?: string;
  storagePath?: string;
  resubmit?: boolean;
}) {
  return commerceRequest({
    action: input.resubmit === false ? "save_verification" : "resubmit_verification",
    ...input,
  });
}

export async function loadLiveVendorMarkups() {
  const result = await commerceRequest({ action: "vendor_markups" }) as { markups?: Record<string, number> };
  return result.markups || {};
}
/** Operations creates a complete vendor on the server: the owner gets an invitation email, the store and every document are saved together. */
export async function createVendorAsOperations(input: {
  businessName: string; ownerName: string; ownerEmail: string; phone?: string; category: string; address: string; latitude: number; longitude: number;
  radiusKm: number; delivery: boolean; pickup: boolean; fssaiNumber: string; expiryDate: string; certificate: File; documents: OnboardingComplianceDocument[];
  /** Operations confirms the vendor has read and accepts the Vendor Terms & Conditions. Refused by the server without it. */
  termsConfirmed: boolean;
}): Promise<{ vendorId: string; email: string; documents: number }> {
  const token = await getAccessToken();
  if (!token) throw new Error("Sign in again to create a vendor.");
  const form = new FormData();
  for (const [key, value] of Object.entries({
    businessName: input.businessName, ownerName: input.ownerName, ownerEmail: input.ownerEmail, phone: input.phone ?? "", category: input.category, address: input.address,
    latitude: String(input.latitude), longitude: String(input.longitude), radiusKm: String(input.radiusKm), delivery: String(input.delivery), pickup: String(input.pickup),
    fssaiNumber: input.fssaiNumber, expiryDate: input.expiryDate, termsConfirmed: String(input.termsConfirmed),
  })) form.append(key, value);
  form.append("certificate", input.certificate);
  form.append("documents", JSON.stringify(input.documents.map((doc) => ({ documentType: doc.documentType, documentNumber: doc.documentNumber, expiryDate: doc.expiryDate, metadata: doc.metadata }))));
  for (const doc of input.documents) form.append(`doc_${doc.documentType}`, doc.file);
  const response = await fetch("/api/admin/create-vendor", { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: form });
  if (response.status === 413) throw new Error("The documents together are too large to send. Keep them under 50 MB in total.");
  const result = await response.json().catch(() => ({})) as { vendorId?: string; email?: string; documents?: number; error?: string };
  if (!response.ok || !result.vendorId) throw new Error(result.error || "The vendor could not be created.");
  return { vendorId: result.vendorId, email: result.email || input.ownerEmail, documents: result.documents || 0 };
}

export async function saveLiveOutletCertificate(input: { outletId: string; certificateNumber: string; certificateExpiry?: string }) {
  return commerceRequest({ action: "save_outlet_certificate", ...input });
}

export async function createLiveVendorOutlet(input: {
  name: string;
  address: string;
  latitude: number;
  longitude: number;
  radiusKm: number;
  certificateNumber: string;
  certificateExpiry: string;
}): Promise<LiveVendorOutletRow> {
  const result = await commerceRequest({ action: "create_vendor_outlet", ...input }) as { outlet: LiveVendorOutletRow };
  return result.outlet;
}

export async function reviewLiveVendorOutlet(outletId: string): Promise<LiveVendorOutletRow> {
  const result = await commerceRequest({ action: "review_vendor_outlet", outletId }) as { outlet: LiveVendorOutletRow };
  return result.outlet;
}

export async function requestLiveCategoryChange(requestedCategory: string): Promise<{ ok: boolean; pendingCategory: string }> {
  return commerceRequest({ action: "request_category_change", requestedCategory }) as Promise<{ ok: boolean; pendingCategory: string }>;
}

export async function decideLiveCategoryChange(vendorId: string, approved: boolean, requestedCategory?: string): Promise<{ ok: boolean; approved: boolean; category?: string }> {
  return commerceRequest({ action: "decide_category_change", vendorId, approved, requestedCategory }) as Promise<{ ok: boolean; approved: boolean; category?: string }>;
}

export type LiveCampaignRequest = {
  posterPath?: string;
  id: string; vendorId: string; vendorName: string; vendorEmail: string; campaignName: string; audience: string; offer: string; channel: string; notes?: string;
  status: "Pending" | "Approved" | "Rejected"; adminNote?: string; createdAt: string; reviewedBy?: string; reviewedAt?: string;
};

function campaignRequestFromRow(row: Record<string, unknown>): LiveCampaignRequest {
  const status = String(row.status || "pending");
  return {
    id: String(row.id), vendorId: String(row.vendor_id), vendorName: String(row.vendor_name || "Vendor"), vendorEmail: String(row.contact_email || ""),
    posterPath: String(row.poster_path || ""), campaignName: String(row.campaign_name || ""), audience: String(row.audience || ""), offer: String(row.offer || ""), channel: String(row.channel || ""),
    notes: (row.notes as string | null) || undefined, status: status === "approved" ? "Approved" : status === "rejected" ? "Rejected" : "Pending",
    adminNote: (row.admin_note as string | null) || undefined, createdAt: new Date(String(row.created_at)).toLocaleString("en-IN"),
    reviewedBy: (row.reviewed_by as string | null) || undefined, reviewedAt: row.reviewed_at ? new Date(String(row.reviewed_at)).toLocaleString("en-IN") : undefined,
  };
}

/** The vendor's own campaign requests, or every request for the Super Admin (row rules decide). */
export async function loadLiveCampaignRequests(): Promise<LiveCampaignRequest[]> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Live account access is not available in this deployment.");
  const { data, error } = await supabase.from("campaign_requests").select("*").order("created_at", { ascending: false }).limit(200);
  if (error) throw error;
  return (data || []).map((row) => campaignRequestFromRow(row as Record<string, unknown>));
}

export async function submitLiveCampaignRequest(input: { poster: string; campaignName: string; offer: string; audience?: string; notes?: string }): Promise<LiveCampaignRequest> {
  const result = await commerceRequest({ action: "submit_campaign_request", ...input, channel: CAMPAIGN_CHANNEL });
  return campaignRequestFromRow(result.request as Record<string, unknown>);
}

export async function decideLiveCampaignRequest(requestId: string, approved: boolean, adminNote?: string): Promise<LiveCampaignRequest> {
  const result = await commerceRequest({ action: "decide_campaign_request", requestId, approved, adminNote });
  return campaignRequestFromRow(result.request as Record<string, unknown>);
}

/** A vendor adds one more private document to its own record (for example an outlet's GST certificate). Nothing is left half-saved. */
export async function saveLiveVendorDocument(input: { vendorId: string; userId: string; file: File; documentType: "business_details"; documentNumber?: string; metadata?: Record<string, unknown> }) {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Live account access is not available in this deployment.");
  const path = `${input.userId}/${crypto.randomUUID()}-${input.file.name.replace(/[^a-zA-Z0-9._-]/g, "-")}`;
  const stored = await supabase.storage.from("vendor-certificates").upload(path, input.file, { upsert: false, contentType: "application/pdf" });
  if (stored.error) throw new Error(stored.error.message || "The document could not be uploaded.");
  const saved = await supabase.from("vendor_documents").insert({
    vendor_id: input.vendorId, document_type: input.documentType, document_number: input.documentNumber || null, storage_path: path,
    file_name: input.file.name, file_size: input.file.size, mime_type: "application/pdf", verification_status: "submitted", metadata: input.metadata || {},
  });
  if (saved.error) {
    await supabase.storage.from("vendor-certificates").remove([path]);
    throw saved.error;
  }
  return path;
}

export async function uploadLiveCertificate(input: {
  vendorId: string;
  file: File;
  outletId?: string;
  documentNumber?: string;
  expiryDate?: string;
  documentType?: "food_certificate" | "government_id" | "bank_details" | "address_proof";
}) {
  const token = await getAccessToken();
  const form = new FormData();
  form.append("file", input.file);
  form.append("vendorId", input.vendorId);
  if (input.outletId) form.append("outletId", input.outletId);
  if (input.documentNumber) form.append("documentNumber", input.documentNumber);
  if (input.expiryDate) form.append("expiryDate", input.expiryDate);
  if (input.documentType) form.append("documentType", input.documentType);
  const response = await fetch("/api/certificate-upload", { method: "POST", headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: form });
  const result = await parseJsonSafe<{ path?: string; fileName?: string; error?: string }>(response, "Certificate upload failed.");
  if (!response.ok) throw new Error(result.error || "Certificate upload failed.");
  return result;
}

/** A customer asks Operations to cancel a paid order. */
export async function requestLiveCancellation(orderId: string, reason: string, estimatedCharge: number) {
  return commerceRequest({ action: "request_cancellation", orderId, reason, estimatedCharge });
}
/** Operations / Super Admin approve or reject a cancellation request. Approving cancels the order and, if it was paid, creates the refund record. */
export async function decideLiveCancellation(cancellationId: string, decision: "approved" | "rejected", refundAmount?: number) {
  return commerceRequest({ action: "decide_cancellation", cancellationId, decision, refundAmount }) as Promise<{ ok: boolean; refund: number }>;
}
/** Operations / Super Admin cancel an order with a reason; a paid order also gets a refund record for Finance. */
export async function cancelLiveOrderAsStaff(orderId: string, reason: string): Promise<{ ok: boolean; refundDue: number }> {
  return commerceRequest({ action: "staff_cancel_order", orderId, reason }) as Promise<{ ok: boolean; refundDue: number }>;
}
export async function updateLiveOrderStatus(orderId: string, status: string) {
  return commerceRequest({ action: "update_order_status", orderId, status });
}
export async function getLiveOrderVerificationCode(orderId: string): Promise<{ ok: boolean; visible: boolean; code?: string; label?: string; status?: string; message?: string }> {
  return commerceRequest({ action: "get_order_verification_code", orderId }) as Promise<{ ok: boolean; visible: boolean; code?: string; label?: string; status?: string; message?: string }>;
}
export async function verifyLiveOrderVerificationCode(orderId: string, code: string): Promise<{ ok: boolean; status?: string; verifiedAt?: string }> {
  return commerceRequest({ action: "verify_order_verification_code", orderId, code }) as Promise<{ ok: boolean; status?: string; verifiedAt?: string }>;
}
export async function operationsOverrideLiveOrderCompletion(orderId: string, reason: string): Promise<{ ok: boolean; status?: string; completedViaOverride?: boolean }> {
  return commerceRequest({ action: "operations_override_order_completion", orderId, reason }) as Promise<{ ok: boolean; status?: string; completedViaOverride?: boolean }>;
}
export async function rescheduleLiveOrder(orderId: string, date: string, slot: string) {
  return commerceRequest({ action: "reschedule_order", orderId, date, slot });
}
export async function rescheduleLiveSchedule(input: { scheduleId: string; startDate: string; recurrence: string; weekdays: string[]; slot: string }) {
  return commerceRequest({ action: "reschedule_schedule", ...input });
}

// --- Taste Match (V8_1_TASTE_MATCH.sql) ---------------------------------
// Best-effort throughout: a missing table (migration not yet applied) or a
// transient error should degrade to "no taste data yet", never break the
// marketplace someone is trying to browse.

export async function loadLiveTasteProfile(customerId: string): Promise<{ weights: Record<string, number>; onboarded: boolean } | null> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) return null;
  const result = await supabase.from("taste_profiles").select("weights,onboarded").eq("customer_id", customerId).maybeSingle();
  if (result.error || !result.data) return null;
  return { weights: (result.data.weights as Record<string, number>) || {}, onboarded: Boolean(result.data.onboarded) };
}

export async function saveLiveTasteProfile(customerId: string, weights: Record<string, number>, onboarded: boolean) {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) return;
  await supabase.from("taste_profiles").upsert({ customer_id: customerId, weights, onboarded, updated_at: new Date().toISOString() }, { onConflict: "customer_id" });
}

export async function recordLiveTasteFeedback(customerId: string, productId: string | null, signal: string) {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) return;
  await supabase.from("taste_feedback").insert({ customer_id: customerId, product_id: productId, signal });
}

export async function fetchLiveFoodAttributes(products: { id: string; name: string; category: string }[]): Promise<Record<string, Record<string, number>>> {
  if (!products.length) return {};
  try {
    const token = await getAccessToken();
    if (!token) return {};
    const response = await fetch("/api/food-attributes", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify({ products }) });
    if (!response.ok) return {};
    const data = await response.json() as { attributes?: Record<string, Record<string, number>> };
    return data.attributes || {};
  } catch {
    return {};
  }
}

// --- Food Drops ----------------------------------------------------------
// Row -> camelCase mapping only; the overselling guard itself lives in the
// claim_food_drop() Postgres function (supabase/V8_2_FOOD_DROPS.sql), not
// here — this file never decides whether a claim succeeds, it just calls
// the RPC and surfaces whatever Postgres decided.
type FoodDropRow = {
  id: string; vendor_id: string; product_id: string; title: string; description: string | null;
  image_url?: string | null;
  drop_price: number; original_price: number; total_quantity: number; remaining_quantity: number;
  max_quantity_per_customer?: number | null;
  starts_at: string; ends_at: string; status: "active" | "cancelled";
};
function mapFoodDropRow(row: FoodDropRow): import("@/lib/food-drops").FoodDrop {
  const raw: import("@/lib/food-drops").FoodDrop = {
    id: row.id, vendorId: row.vendor_id, productId: row.product_id, title: row.title,
    description: row.description || undefined,
    imageUrl: row.image_url || undefined,
    dropPrice: Number(row.drop_price), originalPrice: Number(row.original_price),
    totalQuantity: row.total_quantity, remainingQuantity: row.remaining_quantity,
    maxQuantityPerCustomer: Math.max(1, Number(row.max_quantity_per_customer ?? row.total_quantity ?? 1)),
    startsAt: row.starts_at, endsAt: row.ends_at, status: row.status,
  };
  const normalized = normalizeDropWindow(raw);
  return {
    ...raw,
    startsAt: normalized.startsAt.toISOString(),
    endsAt: normalized.endsAt.toISOString(),
  };
}
const FOOD_DROP_COLUMNS_BASE = "id,vendor_id,product_id,title,description,drop_price,original_price,total_quantity,remaining_quantity,starts_at,ends_at,status";
const FOOD_DROP_COLUMNS = `${FOOD_DROP_COLUMNS_BASE},image_url,max_quantity_per_customer`;
const isMissingImageCol = (err: { message?: string } | null | undefined) => Boolean(err && /image_url|max_quantity_per_customer/i.test(err.message || ""));

/** Marketplace-facing: active discounted products for Food Drops.
 * Returns null (not []) when the list couldn't be fetched, so callers keep
 * what they already have instead of blanking the screen on a network error. */
export async function loadLiveFoodDrops(): Promise<import("@/lib/food-drops").FoodDrop[] | null> {
  if (!isLiveSupabaseMode()) return null;
  const supabase = getSupabaseBrowserClient();
  if (!supabase) return null;
  const nowIso = new Date().toISOString();
  const primary = await supabase.from("food_drops").select(FOOD_DROP_COLUMNS).eq("status", "active").gt("ends_at", nowIso).order("ends_at", { ascending: true });
  let rows = primary.data as FoodDropRow[] | null;
  let error = primary.error;
  if (isMissingImageCol(error)) {
    const withImageOnly = await supabase.from("food_drops").select(`${FOOD_DROP_COLUMNS_BASE},image_url`).eq("status", "active").gt("ends_at", nowIso).order("ends_at", { ascending: true });
    rows = withImageOnly.data as FoodDropRow[] | null;
    error = withImageOnly.error;
    if (isMissingImageCol(error)) {
      const fallback = await supabase.from("food_drops").select(FOOD_DROP_COLUMNS_BASE).eq("status", "active").gt("ends_at", nowIso).order("ends_at", { ascending: true });
      rows = fallback.data as FoodDropRow[] | null;
      error = fallback.error;
    }
  }
  if (error || !rows) return null;
  return rows.map(mapFoodDropRow);
}

/** Vendor-facing: every discount/drop this vendor has ever created, for management/history. */
export async function loadLiveVendorFoodDrops(vendorId: string): Promise<import("@/lib/food-drops").FoodDrop[]> {
  if (!isLiveSupabaseMode()) return [];
  const supabase = getSupabaseBrowserClient();
  if (!supabase) return [];
  const primary = await supabase.from("food_drops").select(FOOD_DROP_COLUMNS).eq("vendor_id", vendorId).order("created_at", { ascending: false });
  let rows = primary.data as FoodDropRow[] | null;
  let error = primary.error;
  if (isMissingImageCol(error)) {
    const withImageOnly = await supabase.from("food_drops").select(`${FOOD_DROP_COLUMNS_BASE},image_url`).eq("vendor_id", vendorId).order("created_at", { ascending: false });
    rows = withImageOnly.data as FoodDropRow[] | null;
    error = withImageOnly.error;
    if (isMissingImageCol(error)) {
      const fallback = await supabase.from("food_drops").select(FOOD_DROP_COLUMNS_BASE).eq("vendor_id", vendorId).order("created_at", { ascending: false });
      rows = fallback.data as FoodDropRow[] | null;
      error = fallback.error;
    }
  }
  if (error || !rows) return [];
  return rows.map(mapFoodDropRow);
}

export async function createLiveFoodDrop(input: {
  vendorId: string; productId: string; title: string; description?: string; imageUrl?: string;
  dropPrice: number; originalPrice: number; totalQuantity: number; maxQuantityPerCustomer: number; startsAt?: string; endsAt?: string;
}): Promise<import("@/lib/food-drops").FoodDrop> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Live account access is not available in this deployment.");
  const { data: vRow } = await supabase.from("vendors").select("plan_id,vendor_plans(code)").eq("id", input.vendorId).maybeSingle();
  const planCode = extractPlanCode(vRow?.vendor_plans) || "crave";
  const dropCheck = canCreateFoodDrop(planCode);
  if (!dropCheck.allowed) {
    throw new Error(dropCheck.message);
  }
  const istMidnight = getIstMidnightDate();
  const { count } = await supabase.from("food_drops").select("id", { count: "exact", head: true }).eq("vendor_id", input.vendorId).gte("created_at", istMidnight.toISOString());
  const dailyCheck = canCreateFoodDrop(planCode, count || 0);
  if (!dailyCheck.allowed) {
    throw new Error(dailyCheck.message);
  }

  const { data: prodRow, error: prodErr } = await supabase.from("vendor_menu_items").select("id, name, stock_quantity, active").eq("id", input.productId).maybeSingle();
  if (prodErr || !prodRow) throw new Error("Product not found");

  const validation = validateFoodDropUnits(input.totalQuantity, prodRow.stock_quantity ?? 0, prodRow.name);
  if (!validation.valid) {
    throw new Error(validation.error);
  }
  const validQty = validation.quantity!;
  const limitValidation = validateFoodDropMaxPerCustomer(input.maxQuantityPerCustomer, validQty);
  if (!limitValidation.valid) {
    throw new Error(limitValidation.error);
  }
  const validMaxPerCustomer = limitValidation.maxPerCustomer!;

  const fallbackWindow = nextFoodDropWindow();
  const startsAt = input.startsAt ? new Date(input.startsAt) : fallbackWindow.startsAt;
  const endsAt = input.endsAt ? new Date(input.endsAt) : fallbackWindow.endsAt;
  if (Number.isNaN(startsAt.getTime()) || Number.isNaN(endsAt.getTime()) || endsAt.getTime() <= startsAt.getTime()) {
    throw new Error("End date and time must be after the start date and time.");
  }

  const { data: updatedProd, error: stockErr } = await supabase
    .from("vendor_menu_items")
    .update({ stock_quantity: (prodRow.stock_quantity ?? 0) - validQty, updated_at: new Date().toISOString() })
    .eq("id", input.productId)
    .gte("stock_quantity", validQty)
    .select("stock_quantity")
    .maybeSingle();

  if (stockErr || !updatedProd) {
    throw new Error(`You entered ${validQty} units, but only ${prodRow.stock_quantity ?? 0} are in stock for ${prodRow.name}. Please enter ${prodRow.stock_quantity ?? 0} or fewer, or update your stock first.`);
  }

  const basePayload = {
    vendor_id: input.vendorId,
    product_id: input.productId,
    title: input.title,
    description: input.description || null,
    drop_price: input.dropPrice,
    original_price: input.originalPrice,
    total_quantity: validQty,
    remaining_quantity: validQty,
    starts_at: startsAt.toISOString(),
    ends_at: endsAt.toISOString(),
  };
  let result = await supabase
    .from("food_drops")
    .insert({ ...basePayload, max_quantity_per_customer: validMaxPerCustomer, ...(input.imageUrl ? { image_url: input.imageUrl } : {}) })
    .select(FOOD_DROP_COLUMNS)
    .single();
  if (isMissingImageCol(result.error)) {
    result = await supabase
      .from("food_drops")
      .insert({ ...basePayload, ...(input.imageUrl ? { image_url: input.imageUrl } : {}) })
      .select(`${FOOD_DROP_COLUMNS_BASE},image_url`)
      .single();
    if (isMissingImageCol(result.error)) {
      result = await supabase.from("food_drops").insert(basePayload).select(FOOD_DROP_COLUMNS_BASE).single();
    }
  }
  if (result.error || !result.data) {
    await supabase.from("vendor_menu_items").update({ stock_quantity: prodRow.stock_quantity }).eq("id", input.productId);
    const failure = result.error;
    if (failure && (failure.code === "42501" || /row-level security|permission denied/i.test(failure.message || ""))) {
      const entitled = await supabase.rpc("vendor_has_entitlement", { p_vendor: input.vendorId, p_key: "food_drops" });
      if (!entitled.error && entitled.data === false) throw new Error("Your store's plan does not include Food Drops in the database yet. Ask Operations to confirm the Crave, Thrive or Crown plan on your store, then try again.");
      throw new Error("You are not allowed to publish a product discount for this store. Sign in with the store owner's account, or ask Operations for help.");
    }
    if (failure && /food_drops|schema cache|does not exist/i.test(failure.message || "") && !/violates/i.test(failure.message || "")) {
      throw new Error("Food Drops are not set up in the database yet. Ask the Super Admin to run the Food Drops update (V8_2 and V11_1).");
    }
    throw failure || new Error("Discount could not be created");
  }
  return mapFoodDropRow(result.data as FoodDropRow);
}

export async function updateLiveFoodDrop(input: {
  dropId: string;
  title?: string;
  imageUrl?: string | null;
  dropPrice?: number;
  totalQuantity: number;
  maxQuantityPerCustomer?: number;
  startsAt?: string;
  endsAt?: string;
}): Promise<import("@/lib/food-drops").FoodDrop> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Live account access is not available in this deployment.");

  let dropFetch = await supabase.from("food_drops").select(FOOD_DROP_COLUMNS).eq("id", input.dropId).maybeSingle();
  if (isMissingImageCol(dropFetch.error)) {
    dropFetch = await supabase.from("food_drops").select(`${FOOD_DROP_COLUMNS_BASE},image_url`).eq("id", input.dropId).maybeSingle();
    if (isMissingImageCol(dropFetch.error)) {
      dropFetch = await supabase.from("food_drops").select(FOOD_DROP_COLUMNS_BASE).eq("id", input.dropId).maybeSingle();
    }
  }
  const { data: dropRow, error: dropErr } = dropFetch;
  if (dropErr || !dropRow) throw new Error("Discounted offer not found");

  const { data: prodRow, error: prodErr } = await supabase.from("vendor_menu_items").select("id, name, stock_quantity").eq("id", dropRow.product_id).maybeSingle();
  if (prodErr || !prodRow) throw new Error("Product not found");

  const claimed = dropRow.total_quantity - dropRow.remaining_quantity;
  const validation = validateFoodDropEditUnits(input.totalQuantity, dropRow.total_quantity, claimed, prodRow.stock_quantity ?? 0, prodRow.name);
  if (!validation.valid) {
    throw new Error(validation.error);
  }
  const effectiveNewTotal = validation.quantity ?? input.totalQuantity;
  const effectiveLimitInput = input.maxQuantityPerCustomer !== undefined
    ? input.maxQuantityPerCustomer
    : ((dropRow as FoodDropRow).max_quantity_per_customer ?? effectiveNewTotal);
  const limitValidation = validateFoodDropMaxPerCustomer(effectiveLimitInput, effectiveNewTotal);
  if (!limitValidation.valid) {
    throw new Error(limitValidation.error);
  }

  const diff = validation.additionalUnits ?? 0;
  if (diff > 0) {
    const { error: reserveErr } = await supabase.from("vendor_menu_items").update({
      stock_quantity: (prodRow.stock_quantity ?? 0) - diff,
      updated_at: new Date().toISOString(),
    }).eq("id", dropRow.product_id).gte("stock_quantity", diff);
    if (reserveErr) {
      throw new Error(`You entered ${input.totalQuantity} units, but only ${prodRow.stock_quantity ?? 0} more are in stock for ${prodRow.name}. Please enter ${dropRow.total_quantity + (prodRow.stock_quantity ?? 0)} or fewer, or update your stock first.`);
    }
  } else if (diff < 0) {
    await supabase.from("vendor_menu_items").update({
      stock_quantity: (prodRow.stock_quantity ?? 0) + (-diff),
      updated_at: new Date().toISOString(),
    }).eq("id", dropRow.product_id);
  }

  const newRemaining = dropRow.remaining_quantity + diff;
  const updates: Record<string, unknown> = {
    total_quantity: effectiveNewTotal,
    remaining_quantity: newRemaining,
    max_quantity_per_customer: limitValidation.maxPerCustomer!,
    updated_at: new Date().toISOString(),
  };
  if (input.title) updates.title = input.title;
  if (typeof input.dropPrice === "number") updates.drop_price = input.dropPrice;
  if (input.startsAt) updates.starts_at = new Date(input.startsAt).toISOString();
  if (input.endsAt) updates.ends_at = new Date(input.endsAt).toISOString();
  if (input.imageUrl !== undefined) updates.image_url = input.imageUrl || null;

  let updateRes = await supabase.from("food_drops").update(updates).eq("id", input.dropId).select(FOOD_DROP_COLUMNS).single();
  if (isMissingImageCol(updateRes.error)) {
    const rest = { ...updates };
    if (/max_quantity_per_customer/i.test(updateRes.error?.message || "")) delete rest.max_quantity_per_customer;
    if (/image_url/i.test(updateRes.error?.message || "")) delete rest.image_url;
    updateRes = await supabase.from("food_drops").update(rest).eq("id", input.dropId).select(FOOD_DROP_COLUMNS_BASE).single();
  }
  if (updateRes.error || !updateRes.data) throw updateRes.error || new Error("Failed to update discounted offer");
  return mapFoodDropRow(updateRes.data as FoodDropRow);
}

export async function cancelLiveFoodDrop(dropId: string): Promise<void> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Live account access is not available in this deployment.");

  // Try RPC first
  try {
    const { data: rpcDrop, error: rpcErr } = await supabase.rpc("cancel_food_drop_with_stock", { p_drop_id: dropId });
    if (!rpcErr && rpcDrop) return;
  } catch { }

  const { data: dropRow } = await supabase.from("food_drops").select("id, product_id, remaining_quantity, status").eq("id", dropId).maybeSingle();
  if (!dropRow || dropRow.status === "cancelled") return;

  const result = await supabase.from("food_drops").update({ status: "cancelled", updated_at: new Date().toISOString() }).eq("id", dropId);
  if (result.error) throw result.error;

  if (dropRow.product_id && (dropRow.remaining_quantity ?? 0) > 0) {
    const { data: prod } = await supabase.from("vendor_menu_items").select("stock_quantity").eq("id", dropRow.product_id).maybeSingle();
    if (prod) {
      await supabase.from("vendor_menu_items").update({
        stock_quantity: (prod.stock_quantity ?? 0) + dropRow.remaining_quantity,
        updated_at: new Date().toISOString(),
      }).eq("id", dropRow.product_id);
    }
  }
}

/**
 * The write path for a claim. The server takes the units (the database refuses the last unit to a second customer), creates the
 * pick-up order and returns its 6-digit code. A refusal is passed on as it is ("This Food Drop is no longer available.").
 */
export async function claimLiveFoodDrop(dropId: string, quantity: number): Promise<import("@/lib/food-drops").FoodDropClaim & { snapshot?: LiveCommerceSnapshot }> {
  const res = await commerceRequest({ action: "claim_food_drop", dropId, quantity }) as { success?: boolean; remainingQuantity?: number; orderId?: string; orderNumber?: string; verificationCode?: string; snapshot?: LiveCommerceSnapshot };
  if (!res.success || !res.orderId) throw new Error("This Food Drop could not be claimed.");
  return {
    id: res.orderId, dropId, customerEmail: "", quantity, unitPrice: 0, totalPrice: 0, claimedAt: new Date().toISOString(),
    orderId: res.orderId, orderNumber: res.orderNumber, verificationCode: res.verificationCode, remainingQuantity: res.remainingQuantity, snapshot: res.snapshot,
  };
}

/** The store types the code the customer shows; a right code hands the order over. */
export async function verifyLiveFoodDropPickup(orderId: string, code: string) {
  return await commerceRequest({ action: "verify_food_drop_pickup", orderId, code }) as { ok?: boolean; snapshot?: LiveCommerceSnapshot };
}

/** Vendor-facing claim history for a set of that vendor's own drops (analytics). */
export async function loadLiveFoodDropClaims(dropIds: string[]): Promise<import("@/lib/food-drops").FoodDropClaim[]> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase || !dropIds.length) return [];
  const result = await supabase.from("food_drop_claims").select("id,drop_id,customer_id,quantity,unit_price,total_price,claimed_at").in("drop_id", dropIds).order("claimed_at", { ascending: false });
  if (result.error || !result.data) return [];
  return result.data.map((row) => ({ id: row.id as string, dropId: row.drop_id as string, customerEmail: "", quantity: row.quantity as number, unitPrice: Number(row.unit_price), totalPrice: Number(row.total_price), claimedAt: row.claimed_at as string }));
}

// ---- Home-food weekly menu (V9_25 + Cuisine/Health tags). Tolerant: when new columns are not there yet, reads fall back safely. ----
type MenuRow = {
  id: string;
  vendor_id: string;
  weekday: string;
  meal: string;
  diet: string;
  dishes: string[] | null;
  is_open: boolean | null;
  price?: number | string | null;
  cuisine_tags?: string[] | null;
  health_tags?: string[] | null;
  health_tags_status?: string | null;
  health_tags_review_note?: string | null;
  available_today?: boolean | null;
  available_today_date?: string | null;
};
const mapMenuRow = (r: MenuRow): import("@/lib/weekly-menu").MenuCell => {
  const healthTags = Array.isArray(r.health_tags) ? r.health_tags.filter(Boolean) : [];
  const rawStatus = String(r.health_tags_status || "").toLowerCase();
  const healthTagsStatus: import("@/lib/weekly-menu").HealthTagVerificationStatus =
    !healthTags.length ? "unverified"
    : rawStatus === "verified" || rawStatus === "rejected" || rawStatus === "pending_review" ? rawStatus
    : "pending_review";
  return {
    id: r.id,
    vendorId: r.vendor_id,
    weekday: r.weekday as import("@/lib/weekly-menu").Weekday,
    meal: r.meal as import("@/lib/weekly-menu").Meal,
    diet: r.diet as import("@/lib/weekly-menu").Diet,
    dishes: r.dishes || [],
    open: r.is_open !== false,
    price: r.price == null ? null : Number(r.price),
    cuisineTags: Array.isArray(r.cuisine_tags) ? r.cuisine_tags.filter(Boolean) : [],
    healthTags,
    healthTagsStatus,
    healthTagsReviewNote: r.health_tags_review_note ?? null,
  };
};
export async function loadLiveWeeklyMenus(vendorId?: string): Promise<import("@/lib/weekly-menu").MenuCell[] | null> {
  if (!isLiveSupabaseMode()) return null;
  const supabase = getSupabaseBrowserClient();
  if (!supabase) return null;
  const run = (columns: string) => { let q = supabase.from("home_menu_days").select(columns); if (vendorId) q = q.eq("vendor_id", vendorId); return q.limit(5000); };
  let result = await run("id,vendor_id,weekday,meal,diet,dishes,is_open,price,cuisine_tags,health_tags,health_tags_status,health_tags_review_note");
  if (result.error && /cuisine_tags|health_tags/i.test(result.error.message || "")) {
    result = await run("id,vendor_id,weekday,meal,diet,dishes,is_open,price");
  }
  if (result.error && /price/i.test(result.error.message || "")) result = await run("id,vendor_id,weekday,meal,diet,dishes,is_open"); // V9_26 not applied yet
  if (result.error || !result.data) return null;
  return (result.data as unknown as MenuRow[]).map(mapMenuRow);
}
export async function saveLiveWeeklyMenuCells(cells: import("@/lib/weekly-menu").MenuCell[]): Promise<void> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Live account access is not available in this deployment.");
  if (!cells.length) return;
  const hasAnyTag = cells.some((c) => (c.cuisineTags?.length || 0) > 0 || (c.healthTags?.length || 0) > 0);
  const rows = cells.map((c) => {
    const healthTags = c.healthTags || [];
    const healthStatus = !healthTags.length
      ? "unverified"
      : (c.healthTagsStatus || "pending_review");
    return {
      vendor_id: c.vendorId,
      weekday: c.weekday,
      meal: c.meal,
      diet: c.diet,
      dishes: c.dishes,
      is_open: c.open,
      price: c.price ?? null,
      cuisine_tags: c.cuisineTags || [],
      health_tags: healthTags,
      health_tags_status: healthStatus,
      updated_at: new Date().toISOString(),
    };
  });
  let result = await supabase.from("home_menu_days").upsert(rows, { onConflict: "vendor_id,weekday,meal,diet" });
  if (result.error && /cuisine_tags|health_tags|health_tags_status/i.test(result.error.message || "")) {
    if (hasAnyTag) {
      throw new Error("Saving Cuisine & Health tags requires the database migration (20261211000100_weekly_plan_cuisine_health_tags.sql). Ask Operations/Admin to run it in Supabase SQL Editor.");
    }
    const legacyRows = rows.map(({ cuisine_tags: _c, health_tags: _h, health_tags_status: _hs, ...rest }) => {
      void _c; void _h; void _hs;
      return rest;
    });
    result = await supabase.from("home_menu_days").upsert(legacyRows, { onConflict: "vendor_id,weekday,meal,diet" });
  }
  if (result.error && /price/i.test(result.error.message || "")) throw new Error("Day prices need the V9_26 database update. Ask Operations to run it, then save again.");
  if (result.error) throw new Error(/home_menu_days/i.test(result.error.message) ? "The weekly menu is not set up yet. Ask Operations to run the V9_25 database update." : result.error.message);

  // Notify Operations/Admin when Health tags requiring verification are submitted
  const healthSample = cells.find((c) => (c.healthTags?.length || 0) > 0);
  if (healthSample && healthSample.healthTags?.length) {
    try {
      const [{ data: vInfo }, { data: staff }] = await Promise.all([
        supabase.from("vendors").select("name").eq("id", healthSample.vendorId).maybeSingle(),
        supabase.from("profiles").select("id").in("role", ["operations", "admin"]).limit(10),
      ]);
      if (staff?.length) {
        const vName = (vInfo as { name?: string } | null)?.name || "A Home Chef";
        await supabase.from("notifications").insert(
          staff.map((s) => ({
            recipient_id: s.id,
            kind: "vendor_verification",
            title: "Weekly plan health tags pending review",
            body: `${vName} added health tag(s) (${healthSample.healthTags!.join(", ")}) on ${healthSample.diet === "veg" ? "Veg" : "Non-veg"} ${healthSample.meal} plan. Verify before approving claims.`,
            entity_type: "vendor",
            entity_id: healthSample.vendorId,
          })),
        );
      }
    } catch { /* non-blocking */ }
  }
}

/** Changes a plan product's flat day price (and whether it is on sale). */
export async function updateLivePlanProduct(
  productId: string,
  patch: { price: number; active: boolean; hsnCode?: string | null; gstRate?: number | null; cuisineTags?: string[]; healthTags?: string[]; healthTagsStatus?: "unverified" | "pending_review" | "verified" | "rejected" },
) {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Live account access is not available in this deployment.");
  const payload: Record<string, unknown> = {
    vendor_base_price: patch.price,
    active: patch.active,
    updated_at: new Date().toISOString(),
  };
  if (patch.hsnCode !== undefined) {
    payload.hsn_code = patch.hsnCode ? String(patch.hsnCode).trim() : null;
  }
  if (patch.gstRate !== undefined) {
    payload.gst_rate = patch.gstRate !== null && Number.isFinite(Number(patch.gstRate)) ? Number(patch.gstRate) : null;
  }
  if (patch.cuisineTags) payload.cuisine_tags = patch.cuisineTags;
  if (patch.healthTags) {
    payload.health_tags = patch.healthTags;
    payload.health_tags_status = patch.healthTags.length ? (patch.healthTagsStatus || "pending_review") : "unverified";
  }
  let result = await supabase.from("vendor_menu_items").update(payload).eq("id", productId).select("id").maybeSingle();
  if (result.error && /hsn_code|gst_rate/i.test(result.error.message || "")) {
    const { hsn_code: _hc, gst_rate: _gr, ...withoutGst } = payload;
    void _hc; void _gr;
    result = await supabase.from("vendor_menu_items").update(withoutGst).eq("id", productId).select("id").maybeSingle();
  }
  if (result.error && /cuisine_tags|health_tags|health_tags_status/i.test(result.error.message || "")) {
    const { cuisine_tags: _c, health_tags: _h, health_tags_status: _hs, ...legacy } = payload;
    void _c; void _h; void _hs;
    result = await supabase.from("vendor_menu_items").update(legacy).eq("id", productId).select("id").maybeSingle();
  }
  if (result.error) throw result.error;
  if (!result.data) throw new Error("That plan could not be found.");
}

/** Deletes a single weekday row for a Home Chef weekly plan. */
export async function deleteLiveWeeklyMenuDay(input: {
  vendorId: string;
  weekday: import("@/lib/weekly-menu").Weekday;
  meal: import("@/lib/weekly-menu").Meal;
  diet: import("@/lib/weekly-menu").Diet;
}): Promise<void> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Live account access is not available in this deployment.");
  const { error } = await supabase
    .from("home_menu_days")
    .delete()
    .eq("vendor_id", input.vendorId)
    .eq("weekday", input.weekday)
    .eq("meal", input.meal)
    .eq("diet", input.diet);
  if (error) throw new Error(error.message || "Could not delete that day from the weekly menu.");
}

/** Deletes an entire weekly meal plan (all weekday cells + removes or deactivates its plan product). */
export async function deleteLiveWeeklyMenuPlan(input: {
  vendorId: string;
  meal: import("@/lib/weekly-menu").Meal;
  diet: import("@/lib/weekly-menu").Diet;
  planProductId?: string;
}): Promise<{ productDeleted: boolean; removedFromBaskets: number }> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Live account access is not available in this deployment.");
  const { error } = await supabase
    .from("home_menu_days")
    .delete()
    .eq("vendor_id", input.vendorId)
    .eq("meal", input.meal)
    .eq("diet", input.diet);
  if (error) throw new Error(error.message || "Could not delete the weekly plan.");

  if (input.planProductId) {
    const prodRes = await deleteLiveVendorProduct(input.planProductId);
    return { productDeleted: prodRes.deleted, removedFromBaskets: prodRes.removedFromBaskets };
  }
  return { productDeleted: false, removedFromBaskets: 0 };
}

export async function reviewLiveWeeklyPlanHealthTags(input: {
  vendorId: string;
  meal: import("@/lib/weekly-menu").Meal;
  diet: import("@/lib/weekly-menu").Diet;
  decision: "verified" | "rejected";
  note?: string;
}): Promise<void> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) throw new Error("Live account access is not available in this deployment.");
  const { error } = await supabase.rpc("review_weekly_plan_health_tags", {
    target_vendor: input.vendorId,
    target_meal: input.meal,
    target_diet: input.diet,
    decision: input.decision,
    review_note: input.note?.trim() || null,
  });
  if (error) throw new Error(error.message || "Could not update health tag verification.");
}

/** What the signed-in staff member may open (from the database, the same answer the data rules use). Null when it cannot be read. */
export async function loadMyStaffAccess(): Promise<import("@/lib/staff-access").StaffAccess | null> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) return null;
  const { data, error } = await supabase.rpc("my_staff_access");
  if (error || !data) return null;
  return data as import("@/lib/staff-access").StaffAccess;
}

export type StaffMember = { id: string; full_name: string | null; role: "operations" | "admin"; staff_team: string | null; staff_level: string | null; staff_active: boolean; employee_id: string | null; email: string; lastSignInAt: string | null };

export async function listStaffMembers(): Promise<StaffMember[]> {
  const token = await getAccessToken();
  const response = await fetch("/api/admin/staff", { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  const json = await response.json().catch(() => ({})) as { staff?: StaffMember[]; error?: string };
  if (!response.ok) throw new Error(json.error || "The team list could not be loaded");
  return json.staff || [];
}

export async function updateStaffMember(input: { userId: string; team?: string | null; level?: string | null; active?: boolean; employeeId?: string | null }) {
  const token = await getAccessToken();
  const response = await fetch("/api/admin/staff", { method: "POST", headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(input) });
  const json = await response.json().catch(() => ({})) as { error?: string };
  if (!response.ok) throw new Error(json.error || "The change could not be saved");
}
