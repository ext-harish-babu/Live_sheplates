import { NextResponse } from "next/server";
import { staffGuard } from "@/lib/staff-guard";
import { mustChangePassword } from "@/lib/password-rules";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  buildP0PayLandingUrl,
  createP0RazorpayPaymentLink,
  reconcilePendingP0Links,
  sendP0PaymentLinkViaSupabaseAuth,
  sendP0UpgradeEmailViaSupabaseAuth,
} from "@/lib/p0-payment-server";
import { computePaymentLinkExpiry, formatPaymentLinkExpiryIst } from "@/lib/payment-link-expiry";
import { enqueueEmail } from "@/lib/email/outbox";
import { emailFieldProblem } from "@/lib/vendor-compliance";
import { normalizePlanCode } from "@/lib/plans";
import { canRoleInspectVendorDocument, sanitizeDocumentRowForRole } from "@/lib/document-privacy";

const ALLOWED_IMAGE_MIME = ["image/png", "image/jpeg", "image/webp"] as const;
const MAX_P0_IMAGE_BYTES = 10 * 1024 * 1024;
const P0_BUCKET_MARKER = "/storage/v1/object/public/p0-shop-images/";

function requestAppOrigin(request: Request): string {
  const forwardedHost = request.headers.get("x-forwarded-host");
  const base = process.env.NEXT_PUBLIC_APP_URL
    || (forwardedHost ? `${request.headers.get("x-forwarded-proto") || "https"}://${forwardedHost}` : request.headers.get("origin"))
    || new URL(request.url).origin;
  return base.replace(/\/$/, "");
}

function validateImageFile(file: File | null, label: string): { error: string; status: number } | null {
  if (!file) return null;
  if (!ALLOWED_IMAGE_MIME.includes(file.type as (typeof ALLOWED_IMAGE_MIME)[number])) {
    return { error: `Upload a PNG, JPG or WebP ${label.toLowerCase()}.`, status: 400 };
  }
  if (file.size > MAX_P0_IMAGE_BYTES) {
    return { error: `${label} must be under 10 MB.`, status: 413 };
  }
  return null;
}

async function uploadP0ImageObject(admin: SupabaseClient, file: File, path: string): Promise<string> {
  const uploaded = await admin.storage.from("p0-shop-images").upload(path, file, {
    contentType: file.type,
    upsert: false,
  });
  if (uploaded.error) throw uploaded.error;
  return admin.storage.from("p0-shop-images").getPublicUrl(path).data.publicUrl;
}

function extractBucketPath(url: string | null | undefined): string | null {
  if (typeof url !== "string") return null;
  const idx = url.indexOf(P0_BUCKET_MARKER);
  return idx >= 0 ? url.slice(idx + P0_BUCKET_MARKER.length) : null;
}

type AppRole = "customer" | "vendor" | "operations" | "admin";
type P0Action = "create" | "review" | "cancel" | "reactivate" | "upgrade" | "upload";
type P0Permissions = Record<`can_${P0Action}`, boolean>;

const EMPTY_PERMISSIONS: P0Permissions = {
  can_create: false,
  can_review: false,
  can_cancel: false,
  can_reactivate: false,
  can_upgrade: false,
  can_upload: false,
};

function clients(request: Request) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!url || !anonKey || !serviceRoleKey || !token) return null;

  return {
    token,
    caller: createClient(url, anonKey, {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { persistSession: false },
    }),
    admin: createClient(url, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    }),
  };
}

type Clients = NonNullable<ReturnType<typeof clients>>;
type P0Context = Clients & {
  userId: string;
  email: string;
  role: AppRole;
  permissions: P0Permissions;
};

async function context(request: Request): Promise<P0Context | null> {
  const c = clients(request);
  if (!c) return null;
  const { data: authData, error: authError } = await c.caller.auth.getUser(c.token);
  if (authError || !authData.user?.email || mustChangePassword(authData.user)) return null;

  const { data: profile, error: profileError } = await c.admin
    .from("profiles")
    .select("id,role")
    .eq("id", authData.user.id)
    .maybeSingle();
  if (profileError || !profile || !["operations", "admin"].includes(profile.role)) return null;

  let permissions = EMPTY_PERMISSIONS;
  if (profile.role === "operations") {
    const { data, error } = await c.admin
      .from("p0_vendor_permissions")
      .select("can_create,can_review,can_cancel,can_reactivate,can_upgrade,can_upload")
      .eq("profile_id", authData.user.id)
      .maybeSingle();
    if (error) throw error;
    permissions = { ...EMPTY_PERMISSIONS, ...(data || {}) };
  }

  return {
    ...c,
    userId: authData.user.id,
    email: authData.user.email,
    role: profile.role as AppRole,
    permissions,
  };
}

function can(contextValue: P0Context, action: P0Action) {
  return contextValue.role === "admin" || contextValue.permissions[`can_${action}`];
}

function errorResponse(error: unknown) {
    const message = error instanceof Error
    ? error.message
    : typeof error === "object" && error !== null && "message" in error && typeof error.message === "string"
      ? error.message
      : "Taster vendor request failed.";
  if (/p0_vendor_permissions|p0_upgrade_invitations|vendor_kind|p0_actor_can|p0_create_vendor|p0_update_vendor_images|p0_update_business_email|p0_activate_vendor|p0_review_vendor_document|p0_vendor_payments|p0_business_email|business_image_url|product_image_url|p0_payment_status|banner_url/i.test(message)) {
    return NextResponse.json(
      { error: "Taster Vendors is unavailable until the latest reviewed Taster Vendor migration is applied." },
      { status: 503 },
    );
  }
  return NextResponse.json({ error: message }, { status: 400 });
}

async function findAuthUserByEmail(admin: SupabaseClient, email: string) {
  const pageSize = 1000;
  for (let page = 1; page <= 100; page += 1) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: pageSize });
    if (error) throw error;
    const match = data.users.find((user) => user.email?.trim().toLowerCase() === email);
    if (match) return match;
    if (data.users.length < pageSize) return null;
  }
  throw new Error("Unable to safely check account ownership. Ask Super Admin to retry.");
}

function inviteUrl(request: Request, invitationId: string) {
  // Behind the reverse proxy request.url is the container's address, so the public site address is used for links that people open.
  const forwardedHost = request.headers.get("x-forwarded-host");
  const base = process.env.NEXT_PUBLIC_APP_URL
    || (forwardedHost ? `${request.headers.get("x-forwarded-proto") || "https"}://${forwardedHost}` : request.headers.get("origin"))
    || request.url;
  const url = new URL("/p0/upgrade", base);
  url.searchParams.set("invitation", invitationId);
  return url.toString();
}

async function registerExistingAccountClaim(
  ctx: P0Context,
  vendorId: string,
  planCode: string,
  email: string,
  existingUser: Awaited<ReturnType<typeof findAuthUserByEmail>>,
  request: Request,
) {
  if (!existingUser) throw new Error("The existing account could not be verified.");
  const { data: profile, error: profileError } = await ctx.admin
    .from("profiles")
    .select("role,vendor_id")
    .eq("id", existingUser.id)
    .maybeSingle();
  if (profileError) throw profileError;
  if (profile?.role !== "vendor" || profile.vendor_id) {
    throw new Error("This existing account cannot be linked automatically. Use the separately authorized ownership-claim process.");
  }

  const { data: vendorMeta } = await ctx.admin
    .from("vendors")
    .select("name")
    .eq("id", vendorId)
    .maybeSingle();

  const { data: invitationId, error: startError } = await ctx.admin.rpc("p0_start_upgrade_invitation", {
    p_actor: ctx.userId,
    p_vendor: vendorId,
    p_plan_code: planCode,
    p_email: email,
  });
  if (startError) throw startError;

  const { error: markError } = await ctx.admin.rpc("p0_mark_upgrade_invitation", {
    p_actor: ctx.userId,
    p_invitation: invitationId,
    p_delivery_status: "claim_pending",
    p_provider_user_id: existingUser.id,
  });
  if (markError) throw markError;

  // Keep user_metadata linked so signing in directly on `/` also routes into upgrade onboarding.
  await ctx.admin.auth.admin.updateUserById(existingUser.id, {
    user_metadata: {
      ...(existingUser.user_metadata || {}),
      p0_upgrade_invitation_id: invitationId,
    },
  }).catch(() => undefined);

  const claimUrl = inviteUrl(request, invitationId);
  const planName = planCode.charAt(0).toUpperCase() + planCode.slice(1);
  const emailDispatch = await sendP0UpgradeEmailViaSupabaseAuth({
    email,
    redirectUrl: claimUrl,
  });
  await enqueueEmail(ctx.admin, {
    to: email,
    template: "p0_upgrade_invite",
    dedupeKey: `p0_upgrade_invite:${invitationId}:${Date.now()}`,
    data: {
      vendorName: vendorMeta?.name || "Partner",
      planName,
      inviteUrl: claimUrl,
    },
  }).catch(() => null);

  return NextResponse.json({
    invitationId,
    claimUrl,
    status: "claim_pending",
    emailSent: emailDispatch.sent,
    emailMessage: emailDispatch.message,
    message: emailDispatch.sent
      ? `Upgrade onboarding email sent to ${email}. The vendor must sign in with that account (not Admin) and complete onboarding.`
      : `Could not send email automatically (${emailDispatch.message}). Share the upgrade link below with ${email}.`,
  });
}

export async function GET(request: Request) {
  try {
    const ctx = await context(request);
    if (!ctx) return NextResponse.json({ error: "Sign in with an authorized Operations or Super Admin account." }, { status: 401 });
    const denied = await staffGuard(ctx.caller, { module: "p0_connect", need: "read" });
    if (denied) return denied;
    if (ctx.role !== "admin" && !Object.values(ctx.permissions).some(Boolean)) {
      return NextResponse.json({ error: "Your Operations account has no assigned Taster Vendor permissions." }, { status: 403 });
    }

    const reqUrl = new URL(request.url);
    const inspectDocId = reqUrl.searchParams.get("inspectDocumentId")?.trim();
    if (inspectDocId) {
      const fetchDoc = async () => {
        const res = await ctx.admin
          .from("vendor_documents")
          .select("id,vendor_id,document_type,storage_path,file_name,document_status,verification_status,access_revoked_at,created_at")
          .eq("id", inspectDocId)
          .maybeSingle();
        if (!res.error || !/access_revoked_at|document_status|file_name/i.test(res.error.message || "")) return res;
        const fb = await ctx.admin
          .from("vendor_documents")
          .select("id,vendor_id,document_type,storage_path,verification_status,created_at")
          .eq("id", inspectDocId)
          .maybeSingle();
        return {
          data: fb.data ? { ...fb.data, file_name: null, document_status: null, access_revoked_at: null } : null,
          error: fb.error,
        };
      };
      const { data: docRow, error: docErr } = await fetchDoc();
      if (docErr) throw docErr;
      if (!docRow || !docRow.storage_path) {
        return NextResponse.json({ error: "Compliance document file not found." }, { status: 404 });
      }
      const { data: targetVendor, error: vErr } = await ctx.admin
        .from("vendors")
        .select("id,vendor_kind")
        .eq("id", docRow.vendor_id)
        .maybeSingle();
      if (vErr) throw vErr;
      if (!targetVendor || targetVendor.vendor_kind !== "p0_connect") {
        return NextResponse.json({ error: "Taster vendor document not found." }, { status: 404 });
      }
      const { data: newerRows } = await ctx.admin
        .from("vendor_documents")
        .select("id")
        .eq("vendor_id", docRow.vendor_id)
        .eq("document_type", String(docRow.document_type))
        .gt("created_at", String(docRow.created_at))
        .limit(1);
      const isHistory = Boolean(newerRows && newerRows.length > 0);
      const decision = canRoleInspectVendorDocument({
        role: ctx.role,
        documentStatus: docRow.document_status,
        verificationStatus: docRow.verification_status,
        isHistory,
        accessRevokedAt: docRow.access_revoked_at,
      });
      if (!decision.allowed) {
        return NextResponse.json({ error: decision.reason, code: decision.code }, { status: 403 });
      }
      return NextResponse.json({
        url: `/api/vendor/documents/access?documentId=${encodeURIComponent(String(docRow.id))}`,
        fileName: docRow.file_name || docRow.storage_path.split("/").pop() || "document.pdf",
        documentType: docRow.document_type,
      });
    }

    const baseSelectCols = "id,vendor_kind,p0_contact_name,p0_contact_phone,p0_business_email,p0_fssai_required,p0_cancelled_at,name,category,description,locality,address,latitude,longitude,service_radius_km,verification_status,operational_status,marketplace_visible,connect_enabled,p0_payment_status,p0_payment_plan_code,p0_payment_link_id,p0_payment_link_url,p0_payment_reference,p0_payment_id,p0_payment_amount_inr,p0_payment_sent_at,p0_paid_at,p0_payment_failure_reason,p0_activated_at,whatsapp_number,logo_url,banner_url,business_image_url,product_image_url,created_at";
    const selectCols = `${baseSelectCols},p0_upgraded_to_vendor_id`;
    let { data: initialVendors, error: vendorsError } = await ctx.admin
      .from("vendors")
      .select(selectCols)
      .eq("vendor_kind", "p0_connect")
      .order("created_at", { ascending: false });
    if (vendorsError && /p0_upgraded_to_vendor_id/i.test(vendorsError.message || "")) {
      const fb = await ctx.admin
        .from("vendors")
        .select(baseSelectCols)
        .eq("vendor_kind", "p0_connect")
        .order("created_at", { ascending: false });
      initialVendors = (fb.data || []).map((row) => ({ ...row, p0_upgraded_to_vendor_id: null }));
      vendorsError = fb.error;
    }
    if (vendorsError) throw vendorsError;
    let vendors = initialVendors;

    const awaitingSyncIds = (vendors || [])
      .filter((vendor) => vendor.p0_payment_status === "payment_link_sent" && vendor.p0_payment_link_id)
      .map((vendor) => vendor.id);
    if (awaitingSyncIds.length) {
      const synced = await reconcilePendingP0Links(ctx.admin, awaitingSyncIds);
      if (synced) {
        const refreshed = await ctx.admin
          .from("vendors")
          .select(selectCols)
          .eq("vendor_kind", "p0_connect")
          .order("created_at", { ascending: false });
        if (!refreshed.error && refreshed.data) vendors = refreshed.data;
      }
    }

    const ids = (vendors || []).map((vendor) => vendor.id);
    const loadAllVendorDocs = async () => {
      if (!ids.length) return { data: [] as Array<Record<string, unknown>>, error: null };
      const full = await ctx.admin
        .from("vendor_documents")
        .select("id,vendor_id,document_type,document_number,file_name,expiry_date,verification_status,document_status,review_remark,reviewed_at,access_revoked_at,metadata,storage_path,created_at")
        .in("vendor_id", ids)
        .order("created_at", { ascending: false });
      if (!full.error) return full as { data: Array<Record<string, unknown>> | null; error: null };
      if (/access_revoked_at|document_status|review_remark|reviewed_at|file_name|metadata/i.test(full.error.message || "")) {
        const fb = await ctx.admin
          .from("vendor_documents")
          .select("id,vendor_id,document_type,document_number,expiry_date,verification_status,storage_path,created_at")
          .in("vendor_id", ids)
          .order("created_at", { ascending: false });
        return {
          data: (fb.data || []).map((row) => ({ ...row, file_name: null, document_status: null, review_remark: null, reviewed_at: null, access_revoked_at: null, metadata: null })),
          error: fb.error,
        };
      }
      return full as { data: Array<Record<string, unknown>> | null; error: typeof full.error };
    };
    const [docsResult, { data: invitations, error: invitationsError }, { data: p0Payments }] = await Promise.all([
      loadAllVendorDocs(),
      ids.length
        ? ctx.admin
            .from("p0_upgrade_invitations")
            .select("id,vendor_id,invited_email,status,expires_at,created_at,plan_id,target_vendor_id")
            .in("vendor_id", ids)
            .order("created_at", { ascending: false })
            .then(async (res) => {
              if (!res.error || !/target_vendor_id/i.test(res.error.message || "")) return res;
              const fb = await ctx.admin
                .from("p0_upgrade_invitations")
                .select("id,vendor_id,invited_email,status,expires_at,created_at,plan_id")
                .in("vendor_id", ids)
                .order("created_at", { ascending: false });
              return {
                data: (fb.data || []).map((row) => ({ ...row, target_vendor_id: null })),
                error: fb.error,
              };
            })
        : Promise.resolve({ data: [], error: null }),
      ids.length
        ? ctx.admin.from("p0_vendor_payments").select("vendor_id,payment_reference,status,expires_at,created_at").in("vendor_id", ids).order("created_at", { ascending: false })
        : Promise.resolve({ data: [], error: null }),
    ]);
    if (docsResult.error) throw docsResult.error;
    const seenDocKeys = new Set<string>();
    const documents = (docsResult.data || []).map((doc) => {
      const k = `${String(doc.vendor_id || "")}::${String(doc.document_type || "")}`;
      const isHistory = seenDocKeys.has(k);
      seenDocKeys.add(k);
      return sanitizeDocumentRowForRole(doc, ctx.role, { isHistory });
    });
    if (invitationsError) throw invitationsError;
    const latestP0PaymentByVendor = new Map<string, { status?: string | null; expires_at?: string | null }>();
    for (const pmt of (p0Payments || []) as Array<{ vendor_id: string; status?: string | null; expires_at?: string | null }>) {
      if (!latestP0PaymentByVendor.has(pmt.vendor_id)) {
        latestP0PaymentByVendor.set(pmt.vendor_id, pmt);
      }
    }
    vendors = (vendors || []).map((vendor) => {
      const latestPmt = latestP0PaymentByVendor.get(vendor.id);
      return {
        ...vendor,
        p0_payment_expires_at: latestPmt?.expires_at || null,
        p0_payment_link_status: latestPmt?.status || null,
      };
    });

    let operationsUsers: Array<{ id: string; full_name: string; permissions: P0Permissions }> = [];
    if (ctx.role === "admin") {
      const { data: profiles, error: profileError } = await ctx.admin
        .from("profiles")
        .select("id,full_name")
        .eq("role", "operations")
        .order("full_name");
      if (profileError) throw profileError;
      const { data: grants, error: grantsError } = await ctx.admin
        .from("p0_vendor_permissions")
        .select("profile_id,can_create,can_review,can_cancel,can_reactivate,can_upgrade,can_upload");
      if (grantsError) throw grantsError;
      operationsUsers = (profiles || []).map((profile) => ({
        id: profile.id,
        full_name: profile.full_name,
        permissions: { ...EMPTY_PERMISSIONS, ...(grants || []).find((grant) => grant.profile_id === profile.id) },
      }));
    }

    const deniedWrite = await staffGuard(ctx.caller, { module: "p0_connect", need: "write" });
    let teamWriteMessage: string | null = null;
    if (deniedWrite) {
      const deniedBody = await deniedWrite.json().catch(() => null) as { error?: string } | null;
      teamWriteMessage = deniedBody?.error || "Your team can view Taster Vendors but cannot create or edit records.";
    }

    return NextResponse.json({
      vendors: vendors || [],
      documents: documents || [],
      invitations: invitations || [],
      permissions: ctx.permissions,
      teamCanWrite: !deniedWrite,
      teamWriteMessage,
      operationsUsers,
    });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await context(request);
    if (!ctx) return NextResponse.json({ error: "Sign in with an authorized Operations or Super Admin account." }, { status: 401 });
    const deniedWrite = await staffGuard(ctx.caller, { module: "p0_connect", need: "write" });
    if (deniedWrite) return deniedWrite;
    let body: Record<string, unknown>;
    let shopImage: File | null = null;
    let coverImage: File | null = null;
    let businessImage: File | null = null;
    let productImage: File | null = null;
    if (request.headers.get("content-type")?.includes("multipart/form-data")) {
      const form = await request.formData();
      const readFileField = (key: string, label: string): { file: File | null; error?: NextResponse } => {
        const value = form.get(key);
        if (value === null) return { file: null };
        if (!(value instanceof File)) {
          return { file: null, error: NextResponse.json({ error: `Choose a valid ${label} file.` }, { status: 400 }) };
        }
        return { file: value.size > 0 ? value : null };
      };
      const shopPicked = readFileField("shopImage", "shop image");
      if (shopPicked.error) return shopPicked.error;
      shopImage = shopPicked.file;
      const coverPicked = readFileField("coverImage", "cover image");
      if (coverPicked.error) return coverPicked.error;
      coverImage = coverPicked.file;
      const businessPicked = readFileField("businessImage", "business image");
      if (businessPicked.error) return businessPicked.error;
      businessImage = businessPicked.file;
      const productPicked = readFileField("productImage", "product image");
      if (productPicked.error) return productPicked.error;
      productImage = productPicked.file;
      body = Object.fromEntries(
        [...form.entries()].filter(([key]) => !["shopImage", "coverImage", "businessImage", "productImage"].includes(key)),
      );
    } else {
      body = await request.json() as Record<string, unknown>;
    }
    const action = String(body.action || "");

    if (action === "permissions") {
      if (ctx.role !== "admin") return NextResponse.json({ error: "Only Super Admin can assign Taster Operations permissions." }, { status: 403 });
      const { error } = await ctx.admin.rpc("p0_set_operations_permissions", {
        p_actor: ctx.userId,
        p_operations_profile: String(body.profileId || ""),
        p_permissions: body.permissions || {},
      });
      if (error) throw error;
      return NextResponse.json({ success: true });
    }

    const actionPermission: Partial<Record<string, P0Action>> = {
      create: "create",
      cancel: "cancel",
      reactivate: "reactivate",
      upgrade: "upgrade",
    };
    const permission = actionPermission[action];
    if (permission && !can(ctx, permission)) {
      return NextResponse.json({ error: `Your account is not authorized to ${action} Taster vendors.` }, { status: 403 });
    }

    if (action === "create") {
      const latitude = String(body.latitude ?? "").trim() === "" ? NaN : Number(body.latitude);
      const longitude = String(body.longitude ?? "").trim() === "" ? NaN : Number(body.longitude);
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || (latitude === 0 && longitude === 0)) {
        return NextResponse.json({ error: "Pin the shop on the map before saving: without a location no customer would see it." }, { status: 400 });
      }
    }

    if (action === "create") {
      const durationHours = Number(body.durationHours);
      if (!Number.isFinite(durationHours) || durationHours < 1 || durationHours > 24) {
        return NextResponse.json({ error: "Operating duration must be between 1 and 24 hours." }, { status: 400 });
      }
      // Server-side phone validation: exactly 10 digits, first digit 6–9
      const contactPhoneRaw = String(body.contactPhone || "").trim();
      if (!/^[6-9]\d{9}$/.test(contactPhoneRaw)) {
        return NextResponse.json({ error: "Contact phone must be exactly 10 digits starting with 6, 7, 8 or 9." }, { status: 400 });
      }
      // Server-side WhatsApp validation: must be +91 followed by 10 digits (6–9 start)
      const whatsappRaw = String(body.whatsappNumber || "").trim();
      if (!/^\+91[6-9]\d{9}$/.test(whatsappRaw)) {
        return NextResponse.json({ error: "WhatsApp number must be in format +91XXXXXXXXXX with a valid 10-digit Indian mobile number." }, { status: 400 });
      }
      // Server-side business email validation
      const businessEmailRaw = String(body.businessEmail || "").trim().toLowerCase();
      const businessEmailProblem = emailFieldProblem(businessEmailRaw, "business email address", true);
      if (businessEmailProblem) {
        return NextResponse.json({ error: businessEmailProblem }, { status: 400 });
      }
      // Server-side mandatory FSSAI validation for every newly created Taster vendor
      const fssaiRaw = String(body.fssaiNumber || "").trim();
      if (!/^\d{14}$/.test(fssaiRaw)) {
        return NextResponse.json({ error: "A valid 14-digit FSSAI number is required for Taster vendors." }, { status: 400 });
      }
      const fssaiExpiryRaw = String(body.expiryDate || "").trim();
      const todayIst = new Date().toISOString().slice(0, 10);
      if (fssaiExpiryRaw && fssaiExpiryRaw < todayIst) {
        return NextResponse.json({ error: "This FSSAI certificate has expired." }, { status: 400 });
      }
      for (const [imgFile, imgLabel] of [
        [shopImage, "Shop image"],
        [coverImage, "Cover image"],
        [businessImage, "Business image"],
        [productImage, "Product image"],
      ] as const) {
        const problem = validateImageFile(imgFile, imgLabel);
        if (problem) return NextResponse.json({ error: problem.error }, { status: problem.status });
      }
      let imagePath: string | null = null;
      let logoUrl = body.logoUrl || null;
      const uploadedPaths: string[] = [];
      if (shopImage) {
        if (shopImage.size > MAX_P0_IMAGE_BYTES) return NextResponse.json({ error: "Shop image must be under 10 MB." }, { status: 413 });
        const extension = shopImage.type === "image/jpeg" ? "jpg" : shopImage.type === "image/png" ? "png" : "webp";
        imagePath = `p0-connect/${crypto.randomUUID()}.${extension}`;
        const uploaded = await ctx.admin.storage.from("p0-shop-images").upload(imagePath, shopImage, {
          contentType: shopImage.type,
          upsert: false,
        });
        if (uploaded.error) throw uploaded.error;
        uploadedPaths.push(imagePath);
        logoUrl = ctx.admin.storage.from("p0-shop-images").getPublicUrl(imagePath).data.publicUrl;
      }
      let coverImagePath: string | null = null;
      let bannerUrl = body.bannerUrl || null;
      if (coverImage) {
        if (coverImage.size > MAX_P0_IMAGE_BYTES) {
          if (uploadedPaths.length) await ctx.admin.storage.from("p0-shop-images").remove(uploadedPaths).catch(() => undefined);
          return NextResponse.json({ error: "Cover image must be under 10 MB." }, { status: 413 });
        }
        const coverExtension = coverImage.type === "image/jpeg" ? "jpg" : coverImage.type === "image/png" ? "png" : "webp";
        coverImagePath = `p0-connect/covers/${crypto.randomUUID()}.${coverExtension}`;
        const uploadedCover = await ctx.admin.storage.from("p0-shop-images").upload(coverImagePath, coverImage, {
          contentType: coverImage.type,
          upsert: false,
        });
        if (uploadedCover.error) {
          if (uploadedPaths.length) await ctx.admin.storage.from("p0-shop-images").remove(uploadedPaths).catch(() => undefined);
          throw uploadedCover.error;
        }
        uploadedPaths.push(coverImagePath);
        bannerUrl = ctx.admin.storage.from("p0-shop-images").getPublicUrl(coverImagePath).data.publicUrl;
      }
      let businessImageUrl = body.businessImageUrl || null;
      if (businessImage) {
        const ext = businessImage.type === "image/jpeg" ? "jpg" : businessImage.type === "image/png" ? "png" : "webp";
        const path = `p0-connect/business/${crypto.randomUUID()}.${ext}`;
        try {
          businessImageUrl = await uploadP0ImageObject(ctx.admin, businessImage, path);
          uploadedPaths.push(path);
        } catch (err) {
          if (uploadedPaths.length) await ctx.admin.storage.from("p0-shop-images").remove(uploadedPaths).catch(() => undefined);
          throw err;
        }
      }
      let productImageUrl = body.productImageUrl || null;
      if (productImage) {
        const ext = productImage.type === "image/jpeg" ? "jpg" : productImage.type === "image/png" ? "png" : "webp";
        const path = `p0-connect/products/${crypto.randomUUID()}.${ext}`;
        try {
          productImageUrl = await uploadP0ImageObject(ctx.admin, productImage, path);
          uploadedPaths.push(path);
        } catch (err) {
          if (uploadedPaths.length) await ctx.admin.storage.from("p0-shop-images").remove(uploadedPaths).catch(() => undefined);
          throw err;
        }
      }
      try {
        const { data, error } = await ctx.admin.rpc("p0_create_vendor", {
          p_actor: ctx.userId,
          p_name: body.name,
          p_category: body.category,
          p_description: body.description || null,
          p_locality: body.locality,
          p_address: body.address || null,
          p_latitude: Number(body.latitude),
          p_longitude: Number(body.longitude),
          p_service_radius_km: Number(body.serviceRadiusKm),
          p_contact_name: body.contactName,
          p_contact_phone: body.contactPhone,
          p_whatsapp_number: body.whatsappNumber,
          p_fssai_required: true,
          p_logo_url: logoUrl,
          p_operating_hours: { duration_hours: durationHours },
          p_banner_url: bannerUrl,
          p_business_email: businessEmailRaw,
          p_business_image_url: businessImageUrl,
          p_product_image_url: productImageUrl,
        });
        if (error) throw error;
        return NextResponse.json({ vendorId: data }, { status: 201 });
      } catch (error) {
        if (uploadedPaths.length) {
          const removed = await ctx.admin.storage.from("p0-shop-images").remove(uploadedPaths);
          if (removed.error) console.error("P0 shop image cleanup failed:", removed.error.message);
        }
        throw error;
      }
    }

    if (action === "update_images") {
      if (!can(ctx, "create") && !can(ctx, "review")) {
        return NextResponse.json({ error: "Your account is not authorized to update Taster vendor images." }, { status: 403 });
      }
      const vendorId = String(body.vendorId || "").trim();
      if (!vendorId) return NextResponse.json({ error: "Vendor ID is required." }, { status: 400 });

      const clearShopImage = body.clearShopImage === true || body.clearShopImage === "true";
      const clearCoverImage = body.clearCoverImage === true || body.clearCoverImage === "true";
      const clearBusinessImage = body.clearBusinessImage === true || body.clearBusinessImage === "true";
      const clearProductImage = body.clearProductImage === true || body.clearProductImage === "true";
      if (
        !shopImage && !coverImage && !businessImage && !productImage &&
        !clearShopImage && !clearCoverImage && !clearBusinessImage && !clearProductImage
      ) {
        return NextResponse.json({ error: "Select an image to upload or clear." }, { status: 400 });
      }
      for (const [imgFile, imgLabel] of [
        [shopImage, "Shop image"],
        [coverImage, "Cover image"],
        [businessImage, "Business image"],
        [productImage, "Product image"],
      ] as const) {
        const problem = validateImageFile(imgFile, imgLabel);
        if (problem) return NextResponse.json({ error: problem.error }, { status: problem.status });
      }

      const existingVendor = await ctx.admin
        .from("vendors")
        .select("id,vendor_kind,logo_url,banner_url,business_image_url,product_image_url")
        .eq("id", vendorId)
        .maybeSingle();
      if (existingVendor.error) throw existingVendor.error;
      if (!existingVendor.data || existingVendor.data.vendor_kind !== "p0_connect") {
        return NextResponse.json({ error: "Taster vendor not found." }, { status: 404 });
      }

      const newlyUploadedPaths: string[] = [];
      try {
        const nextUrlFor = async (file: File | null, clearing: boolean, folder: string) => {
          if (!file || clearing) return null;
          const ext = file.type === "image/jpeg" ? "jpg" : file.type === "image/png" ? "png" : "webp";
          const path = `${folder}/${crypto.randomUUID()}.${ext}`;
          const url = await uploadP0ImageObject(ctx.admin, file, path);
          newlyUploadedPaths.push(path);
          return url;
        };

        const [newShopUrl, newCoverUrl, newBusinessUrl, newProductUrl] = await Promise.all([
          nextUrlFor(shopImage, clearShopImage, "p0-connect"),
          nextUrlFor(coverImage, clearCoverImage, "p0-connect/covers"),
          nextUrlFor(businessImage, clearBusinessImage, "p0-connect/business"),
          nextUrlFor(productImage, clearProductImage, "p0-connect/products"),
        ]);

        const { data: updatedImages, error: rpcError } = await ctx.admin.rpc("p0_update_vendor_images", {
          p_actor: ctx.userId,
          p_vendor: vendorId,
          p_logo_url: newShopUrl,
          p_banner_url: newCoverUrl,
          p_clear_logo: clearShopImage,
          p_clear_banner: clearCoverImage,
          p_business_image_url: newBusinessUrl,
          p_product_image_url: newProductUrl,
          p_clear_business_image: clearBusinessImage,
          p_clear_product_image: clearProductImage,
        });
        if (rpcError) throw rpcError;

        const oldPaths = [
          (clearShopImage || newShopUrl) ? extractBucketPath(existingVendor.data.logo_url) : null,
          (clearCoverImage || newCoverUrl) ? extractBucketPath(existingVendor.data.banner_url) : null,
          (clearBusinessImage || newBusinessUrl) ? extractBucketPath(existingVendor.data.business_image_url) : null,
          (clearProductImage || newProductUrl) ? extractBucketPath(existingVendor.data.product_image_url) : null,
        ].filter((path): path is string => Boolean(path));

        if (oldPaths.length) {
          await ctx.admin.storage.from("p0-shop-images").remove(oldPaths).catch(() => undefined);
        }

        return NextResponse.json({ success: true, images: updatedImages });
      } catch (error) {
        if (newlyUploadedPaths.length) {
          await ctx.admin.storage.from("p0-shop-images").remove(newlyUploadedPaths).catch(() => undefined);
        }
        throw error;
      }
    }

    if (action === "update_email") {
      if (!can(ctx, "create") && !can(ctx, "review")) {
        return NextResponse.json({ error: "Your account is not authorized to update Taster vendor email." }, { status: 403 });
      }
      const vendorId = String(body.vendorId || "").trim();
      const email = String(body.email || "").trim().toLowerCase();
      if (!vendorId) return NextResponse.json({ error: "Vendor ID is required." }, { status: 400 });
      const problem = emailFieldProblem(email, "business email address", true);
      if (problem) return NextResponse.json({ error: problem }, { status: 400 });

      const { data: updatedEmail, error: rpcError } = await ctx.admin.rpc("p0_update_business_email", {
        p_actor: ctx.userId,
        p_vendor: vendorId,
        p_email: email,
      });
      if (rpcError) throw rpcError;
      return NextResponse.json({ success: true, email: updatedEmail });
    }

    if (action === "send_payment_link") {
      if (!can(ctx, "review")) {
        return NextResponse.json({ error: "Your account is not authorized to send Taster payment links." }, { status: 403 });
      }
      const vendorId = String(body.vendorId || "").trim();
      if (!vendorId) return NextResponse.json({ error: "Vendor ID is required." }, { status: 400 });

      const { data: vendor, error: vErr } = await ctx.admin
        .from("vendors")
        .select("id,name,vendor_kind,verification_status,p0_cancelled_at,p0_contact_name,p0_contact_phone,p0_business_email,p0_payment_status,p0_payment_plan_code")
        .eq("id", vendorId)
        .maybeSingle();
      if (vErr) throw vErr;
      if (!vendor || vendor.vendor_kind !== "p0_connect") {
        return NextResponse.json({ error: "Taster vendor not found." }, { status: 404 });
      }
      if (vendor.p0_cancelled_at) {
        return NextResponse.json({ error: "Reactivate this Taster vendor before sending a payment link." }, { status: 400 });
      }
      if (vendor.verification_status !== "verified") {
        return NextResponse.json({ error: "Approve/verify the Taster vendor before sending the payment link." }, { status: 400 });
      }
      if (vendor.p0_payment_status === "paid") {
        return NextResponse.json({ error: "Payment has already been confirmed for this Taster vendor." }, { status: 409 });
      }

      const businessEmail = String(vendor.p0_business_email || "").trim().toLowerCase();
      const emailErr = emailFieldProblem(businessEmail, "business email address", true);
      if (emailErr) {
        return NextResponse.json({ error: "Save a valid business email address on this Taster vendor before sending a payment link." }, { status: 400 });
      }

      const nowIso = new Date().toISOString();
      await ctx.admin
        .from("p0_vendor_payments")
        .update({ status: "expired", updated_at: nowIso })
        .eq("vendor_id", vendorId)
        .in("status", ["created", "pending"]);

      const planCode = normalizePlanCode(String(body.planCode || vendor.p0_payment_plan_code || "taster"));
      const paymentReference = `SHP-P0-${vendorId.slice(0, 6).toUpperCase()}-${Date.now().toString(36).toUpperCase()}`;
      const expiresAt = computePaymentLinkExpiry(new Date(nowIso).getTime());
      const appOrigin = requestAppOrigin(request);

      const link = await createP0RazorpayPaymentLink({
        appOrigin,
        vendorId,
        planCode,
        paymentReference,
        vendorName: vendor.name,
        businessEmail,
        contactPhone: vendor.p0_contact_phone || "",
        expiresAtUnix: Math.floor(expiresAt.getTime() / 1000),
      });

      const { error: pmtErr } = await ctx.admin.from("p0_vendor_payments").insert({
        vendor_id: vendorId,
        plan_code: planCode,
        payment_reference: paymentReference,
        razorpay_order_id: link.id,
        payment_link_id: link.id,
        payment_link_url: link.shortUrl,
        sent_to_email: businessEmail,
        amount_paise: link.billing.totalPaise,
        base_amount_inr: link.billing.baseInr,
        gst_percent: link.billing.gstPercent,
        gst_amount_inr: link.billing.gstInr,
        total_amount_inr: link.billing.totalInr,
        status: "pending",
        sent_by: ctx.userId,
        sent_at: nowIso,
        expires_at: expiresAt.toISOString(),
      });
      if (pmtErr) throw pmtErr;

      const { error: vUpErr } = await ctx.admin
        .from("vendors")
        .update({
          p0_payment_status: "payment_link_sent",
          p0_payment_plan_code: planCode,
          p0_payment_link_id: link.id,
          p0_payment_link_url: link.shortUrl,
          p0_payment_reference: paymentReference,
          p0_payment_amount_inr: link.billing.totalInr,
          p0_payment_sent_at: nowIso,
          p0_payment_failure_reason: null,
          updated_at: nowIso,
        })
        .eq("id", vendorId);
      if (vUpErr) throw vUpErr;

      const landingUrl = buildP0PayLandingUrl(appOrigin, vendorId, paymentReference);
      const expiresAtFormatted = formatPaymentLinkExpiryIst(expiresAt.toISOString());
      const emailDispatch = await sendP0PaymentLinkViaSupabaseAuth(ctx.admin, {
        email: businessEmail,
        contactName: vendor.p0_contact_name || vendor.name,
        vendorId,
        redirectUrl: landingUrl,
      });
      await enqueueEmail(ctx.admin, {
        to: businessEmail,
        template: "vendor_payment_link",
        dedupeKey: `p0_payment_link:${paymentReference}`,
        data: {
          vendorName: vendor.p0_contact_name || vendor.name,
          planName: link.billing.planName,
          orderId: paymentReference,
          paymentId: link.id,
          baseAmount: `₹${link.billing.baseInr.toFixed(2)}`,
          gstAmount: `₹${link.billing.gstInr.toFixed(2)} (${link.billing.gstPercent}%)`,
          totalAmount: `₹${link.billing.totalInr.toFixed(2)}`,
          expiresAt: expiresAtFormatted,
          paymentLinkUrl: landingUrl,
        },
      }).catch(() => null);

      await ctx.admin
        .from("audit_logs")
        .insert({
          actor_id: ctx.userId,
          actor_role: ctx.role,
          action: "p0_payment_link_sent",
          entity_type: "vendor",
          entity_id: vendorId,
          after_data: {
            paymentReference,
            paymentLinkId: link.id,
            planCode,
            totalInr: link.billing.totalInr,
            businessEmail,
            emailSentViaSupabaseAuth: emailDispatch.sent,
            emailDispatchNote: emailDispatch.message,
          },
        })
        .then(() => null, () => null);

      return NextResponse.json({
        success: true,
        paymentReference,
        paymentLinkUrl: link.shortUrl,
        landingUrl,
        amountInr: link.billing.totalInr,
        testMode: link.testMode,
        emailSent: emailDispatch.sent,
        emailMessage: emailDispatch.message,
      });
    }

    if (action === "sync_payment_status") {
      if (!can(ctx, "review") && !can(ctx, "create")) {
        return NextResponse.json({ error: "Your account is not authorized to refresh Taster payment status." }, { status: 403 });
      }
      const vendorId = String(body.vendorId || "").trim();
      if (!vendorId) return NextResponse.json({ error: "Vendor ID is required." }, { status: 400 });
      const changed = await reconcilePendingP0Links(ctx.admin, [vendorId]);
      const { data: vRow } = await ctx.admin
        .from("vendors")
        .select("p0_payment_status,operational_status")
        .eq("id", vendorId)
        .maybeSingle();
      return NextResponse.json({
        success: true,
        changed,
        paymentStatus: vRow?.p0_payment_status || "awaiting_payment",
        operationalStatus: vRow?.operational_status || "inactive",
      });
    }

    if (action === "activate") {
      if (!can(ctx, "review")) {
        return NextResponse.json({ error: "Your account is not authorized to activate Taster vendors." }, { status: 403 });
      }
      const vendorId = String(body.vendorId || "").trim();
      if (!vendorId) return NextResponse.json({ error: "Vendor ID is required." }, { status: 400 });
      const { error: actErr } = await ctx.admin.rpc("p0_activate_vendor", {
        p_actor: ctx.userId,
        p_vendor: vendorId,
      });
      if (actErr) throw actErr;
      return NextResponse.json({ success: true });
    }

    if (action === "review_document") {
      if (!can(ctx, "review")) {
        return NextResponse.json({ error: "Your account is not authorized to review Taster vendor documents." }, { status: 403 });
      }
      const documentId = String(body.documentId || "").trim();
      const status = String(body.status || "").trim();
      const remark = body.remark ? String(body.remark).trim() : null;
      if (!documentId) return NextResponse.json({ error: "Document ID is required." }, { status: 400 });
      if (!["uploaded", "under_review", "verified", "rejected"].includes(status)) {
        return NextResponse.json({ error: "Invalid document review status." }, { status: 400 });
      }
      if (status === "rejected" && (!remark || remark.length < 3)) {
        return NextResponse.json({ error: "Enter rejection remarks (minimum 3 characters)." }, { status: 400 });
      }
      const { error: docRevErr } = await ctx.admin.rpc("p0_review_vendor_document", {
        p_actor: ctx.userId,
        p_document: documentId,
        p_status: status,
        p_remark: remark,
      });
      if (docRevErr) throw docRevErr;
      return NextResponse.json({ success: true });
    }

    if (action === "review") {
      if (!can(ctx, "review")) return NextResponse.json({ error: "Your account is not authorized to review Taster vendors." }, { status: 403 });
      const vendorId = String(body.vendorId || "").trim();
      const decision = String(body.decision || "").trim();
      if (decision === "verified") {
        const { data: vInfo, error: vInfoErr } = await ctx.admin
          .from("vendors")
          .select("id,vendor_kind,p0_fssai_required")
          .eq("id", vendorId)
          .maybeSingle();
        if (vInfoErr) throw vInfoErr;
        if (!vInfo || vInfo.vendor_kind !== "p0_connect") {
          return NextResponse.json({ error: "Taster vendor not found." }, { status: 404 });
        }
        const { data: vDocs, error: vDocsErr } = await ctx.admin
          .from("vendor_documents")
          .select("id,document_type,document_status,verification_status,storage_path,document_number,expiry_date,created_at")
          .eq("vendor_id", vendorId)
          .in("document_type", ["government_id", "address_proof", "food_certificate"])
          .order("created_at", { ascending: false });
        if (vDocsErr) throw vDocsErr;
        const latestByType = new Map<string, NonNullable<typeof vDocs>[number]>();
        for (const d of vDocs || []) {
          if (!latestByType.has(d.document_type)) latestByType.set(d.document_type, d);
        }
        const mandatoryTypes = [
          "government_id",
          "address_proof",
          ...(vInfo.p0_fssai_required ? ["food_certificate"] : []),
        ];
        const today = new Date().toISOString().slice(0, 10);
        const missingOrUnverified = mandatoryTypes.filter((t) => {
          const doc = latestByType.get(t);
          if (!doc || !doc.storage_path) return true;
          const st = doc.document_status || (doc.verification_status === "verified" ? "verified" : "uploaded");
          if (st !== "verified") return true;
          if (t === "food_certificate" && (!doc.document_number || !doc.expiry_date || doc.expiry_date < today)) return true;
          return false;
        });
        if (missingOrUnverified.length > 0) {
          return NextResponse.json(
            { error: "All mandatory compliance documents must be verified before approving this Taster vendor." },
            { status: 400 },
          );
        }
      }
      const { error } = await ctx.caller.rpc("review_vendor_and_notify", {
        target_vendor: vendorId,
        decision,
        review_note: body.note ? String(body.note) : null,
      });
      if (error) throw error;
      return NextResponse.json({ success: true });
    }

    if (action === "cancel" || action === "reactivate") {
      const functionName = action === "cancel" ? "p0_cancel_vendor" : "p0_reactivate_vendor";
      const { error } = await ctx.admin.rpc(functionName, {
        p_actor: ctx.userId,
        p_vendor: String(body.vendorId || ""),
      });
      if (error) throw error;
      return NextResponse.json({ success: true });
    }

    if (action === "upgrade") {
      const vendorId = String(body.vendorId || "");
      const planCode = String(body.planCode || "").toLowerCase();
      const email = String(body.email || "").trim().toLowerCase();
      const pending = await ctx.admin
        .from("p0_upgrade_invitations")
        .select("id,status,invited_email,provider_user_id,expires_at")
        .eq("vendor_id", vendorId)
        .in("status", ["pending", "sent", "claim_pending", "delivery_failed", "onboarding_in_progress", "onboarding_submitted"])
        .gt("expires_at", new Date().toISOString())
        .maybeSingle();
      if (pending.error) throw pending.error;
      if (pending.data?.status === "onboarding_submitted") {
        return NextResponse.json(
          { error: "Full upgrade onboarding has already been submitted and is awaiting Operations verification." },
          { status: 409 },
        );
      }
      if (pending.data && (pending.data.invited_email !== email || pending.data.status === "claim_pending" || pending.data.status === "onboarding_in_progress")) {
        if (pending.data.invited_email === email && (pending.data.status === "claim_pending" || pending.data.status === "onboarding_in_progress")) {
          const claimUrl = inviteUrl(request, pending.data.id);
          const { data: vendorMeta } = await ctx.admin.from("vendors").select("name").eq("id", vendorId).maybeSingle();
          const emailDispatch = await sendP0UpgradeEmailViaSupabaseAuth({ email, redirectUrl: claimUrl });
          await enqueueEmail(ctx.admin, {
            to: email,
            template: "p0_upgrade_invite",
            dedupeKey: `p0_upgrade_invite:${pending.data.id}:${Date.now()}`,
            data: {
              vendorName: vendorMeta?.name || "Partner",
              planName: planCode.charAt(0).toUpperCase() + planCode.slice(1),
              inviteUrl: claimUrl,
            },
          }).catch(() => null);
          return NextResponse.json({
            invitationId: pending.data.id,
            claimUrl,
            status: pending.data.status,
            emailSent: emailDispatch.sent,
            emailMessage: emailDispatch.message,
            message: emailDispatch.sent
              ? `Upgrade onboarding email re-sent to ${email}.`
              : `Could not resend email automatically (${emailDispatch.message}). Share the upgrade link below with ${email}.`,
          });
        }
        return NextResponse.json({ error: "A different upgrade invitation is already pending for this vendor." }, { status: 409 });
      }

      const existingUser = await findAuthUserByEmail(ctx.admin, email);
      if (existingUser) {
        if (pending.data && pending.data.invited_email === email &&
          (!pending.data.provider_user_id || existingUser.id === pending.data.provider_user_id)) {
          const metaInvitation = existingUser.user_metadata?.p0_upgrade_invitation_id;
          if (metaInvitation !== pending.data.id) {
            return NextResponse.json({ error: "Existing account identity could not be safely matched to this invitation." }, { status: 409 });
          }
          const { data: existingProfile, error: existingProfileError } = await ctx.admin
            .from("profiles")
            .select("role,vendor_id")
            .eq("id", existingUser.id)
            .maybeSingle();
          if (existingProfileError) throw existingProfileError;
          if (existingProfile?.role !== "vendor" || existingProfile.vendor_id) {
            return NextResponse.json({ error: "This account can no longer accept this invitation." }, { status: 409 });
          }
          const claimUrl = inviteUrl(request, pending.data.id);
          const { error: resendError } = await ctx.caller.auth.resend({
            type: "signup",
            email,
            options: { emailRedirectTo: claimUrl },
          });
          if (resendError) {
            const fallbackDispatch = await sendP0UpgradeEmailViaSupabaseAuth({ email, redirectUrl: claimUrl });
            if (!fallbackDispatch.sent) throw resendError;
          }
          const { error: markError } = await ctx.admin.rpc("p0_mark_upgrade_invitation", {
            p_actor: ctx.userId,
            p_invitation: pending.data.id,
            p_delivery_status: "sent",
            p_provider_user_id: existingUser.id,
          });
          if (markError) throw markError;
          return NextResponse.json({ invitationId: pending.data.id, claimUrl, status: "sent", emailSent: true, retried: true });
        }
        return registerExistingAccountClaim(ctx, vendorId, planCode, email, existingUser, request);
      }

      const { data: invitationId, error: startError } = await ctx.admin.rpc("p0_start_upgrade_invitation", {
        p_actor: ctx.userId,
        p_vendor: vendorId,
        p_plan_code: planCode,
        p_email: email,
      });
      if (startError) throw startError;

      const upgradeLink = inviteUrl(request, invitationId);
      const { data: inviteData, error: inviteError } = await ctx.admin.auth.admin.inviteUserByEmail(email, {
        redirectTo: upgradeLink,
        data: { full_name: "", role: "vendor", p0_upgrade_invitation_id: invitationId },
      });
      if (inviteError) {
        console.error("[P0 Upgrade] Supabase invitation failed:", {
          message: inviteError.message,
          status: inviteError.status,
          code: inviteError.code,
        });
      }
      if (inviteError || !inviteData.user) {
        const { error: markError } = await ctx.admin.rpc("p0_mark_upgrade_invitation", {
          p_actor: ctx.userId,
          p_invitation: invitationId,
          p_delivery_status: "delivery_failed",
        });
        if (markError) throw markError;
        throw inviteError || new Error("Supabase Auth did not return an invited account.");
      }

      const { error: markError } = await ctx.admin.rpc("p0_mark_upgrade_invitation", {
        p_actor: ctx.userId,
        p_invitation: invitationId,
        p_delivery_status: "sent",
        p_provider_user_id: inviteData.user.id,
      });
      if (markError) throw markError;
      const { data: vendorMeta } = await ctx.admin.from("vendors").select("name").eq("id", vendorId).maybeSingle();
      await enqueueEmail(ctx.admin, {
        to: email,
        template: "p0_upgrade_invite",
        dedupeKey: `p0_upgrade_invite:${invitationId}`,
        data: {
          vendorName: vendorMeta?.name || "Partner",
          planName: planCode.charAt(0).toUpperCase() + planCode.slice(1),
          inviteUrl: upgradeLink,
        },
      }).catch(() => null);
      return NextResponse.json({
        invitationId,
        claimUrl: upgradeLink,
        status: "sent",
        emailSent: true,
        expiresInDays: 7,
      });
      }

      return NextResponse.json({ error: "Unsupported P0 action." }, { status: 400 });
    } catch (error) {
      return errorResponse(error);
    }
  }
