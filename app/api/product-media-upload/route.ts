import { NextResponse } from "next/server";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { staffGuard } from "@/lib/staff-guard";
import {
  ALLOWED_GALLERY_IMAGE_MIMES,
  ALLOWED_SPIN_VIDEO_MIMES,
  MAX_GALLERY_IMAGE_BYTES,
  MAX_SPIN_VIDEO_BYTES,
  validateGalleryImageFile,
  validateProductSpinVideoFile,
} from "@/lib/product-media";

export const dynamic = "force-dynamic";

const BUCKET_NAME = "product-media";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function resolveExtension(mime: string, name: string, kind: "image" | "spin_video"): string {
  const lower = `${mime} ${name}`.toLowerCase();
  if (kind === "spin_video") {
    if (lower.includes("webm")) return "webm";
    if (lower.includes("quicktime") || lower.endsWith(".mov")) return "mov";
    return "mp4";
  }
  if (lower.includes("webp")) return "webp";
  if (lower.includes("jpeg") || lower.includes("jpg")) return "jpg";
  return "png";
}

function resolveContentType(mime: string, ext: string, kind: "image" | "spin_video"): string {
  if (mime) return mime;
  if (kind === "spin_video") {
    if (ext === "webm") return "video/webm";
    if (ext === "mov") return "video/quicktime";
    return "video/mp4";
  }
  if (ext === "webp") return "image/webp";
  if (ext === "jpg") return "image/jpeg";
  return "image/png";
}

async function ensureProductMediaBucket(
  admin: SupabaseClient,
): Promise<string | null> {
  const buckets = await admin.storage.listBuckets();
  if (!buckets.data?.some((bucket) => bucket.name === BUCKET_NAME)) {
    const created = await admin.storage.createBucket(BUCKET_NAME, {
      public: true,
      fileSizeLimit: "20MB",
      allowedMimeTypes: [...ALLOWED_GALLERY_IMAGE_MIMES, ...ALLOWED_SPIN_VIDEO_MIMES],
    });
    if (created.error && !/already exists/i.test(created.error.message)) {
      return created.error.message;
    }
  }
  return null;
}

export async function POST(request: Request) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !anon || !service) {
    return NextResponse.json({ error: "Media storage is unavailable." }, { status: 503 });
  }

  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) {
    return NextResponse.json({ error: "Sign in to upload product media." }, { status: 401 });
  }

  const caller = createClient(url, anon, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false },
  });
  const { data: authData } = await caller.auth.getUser(token);
  if (!authData.user) {
    return NextResponse.json({ error: "Unauthorised." }, { status: 401 });
  }

  const { data: profile } = await caller
    .from("profiles")
    .select("role,vendor_id")
    .eq("id", authData.user.id)
    .maybeSingle();

  if (!profile || !["vendor", "operations", "admin"].includes(profile.role)) {
    return NextResponse.json({ error: "Vendor, Operations, or Super Admin access is required." }, { status: 403 });
  }

  if (profile.role !== "vendor") {
    const denied = await staffGuard(caller, { module: "item_pricing", need: "write" });
    if (denied) return denied;
  }

  const reqType = request.headers.get("content-type") || "";
  const admin = createClient(url, service, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  async function verifyVendorOwnership(vendorId: string): Promise<boolean> {
    if (profile!.role !== "vendor") return true;
    if (profile!.vendor_id && profile!.vendor_id === vendorId) return true;
    const { data: ownVendor } = await caller
      .from("vendors")
      .select("id")
      .eq("id", vendorId)
      .eq("owner_id", authData.user!.id)
      .maybeSingle();
    return Boolean(ownVendor);
  }

  // Preferred path: tiny JSON request to mint a direct Supabase signed upload URL.
  // This bypasses Vite/Vinext/Cloudflare/Nginx request body size limits for large photos & videos.
  if (reqType.includes("application/json")) {
    let body: {
      vendorId?: string;
      kind?: string;
      fileName?: string;
      contentType?: string;
      fileSize?: number;
    };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return NextResponse.json({ error: "Invalid upload request payload." }, { status: 400 });
    }

    const vendorId = String(body.vendorId || "").trim();
    const kind: "image" | "spin_video" = body.kind === "spin_video" ? "spin_video" : "image";
    const fileName = String(body.fileName || (kind === "spin_video" ? "spin.mp4" : "angle.jpg"));
    const mime = String(body.contentType || "");
    const fileSize = Number(body.fileSize ?? 0);

    if (!vendorId || !UUID_RE.test(vendorId)) {
      return NextResponse.json({ error: "Valid vendorId is required." }, { status: 400 });
    }
    if (!(await verifyVendorOwnership(vendorId))) {
      return NextResponse.json({ error: "This media belongs to another store." }, { status: 403 });
    }

    const check =
      kind === "spin_video"
        ? validateProductSpinVideoFile({ name: fileName, type: mime, size: fileSize })
        : validateGalleryImageFile({ name: fileName, type: mime, size: fileSize });
    if (!check.ok) {
      const status =
        fileSize > (kind === "spin_video" ? MAX_SPIN_VIDEO_BYTES : MAX_GALLERY_IMAGE_BYTES)
          ? 413
          : 400;
      return NextResponse.json({ error: check.error }, { status });
    }

    const bucketErr = await ensureProductMediaBucket(admin);
    if (bucketErr) return NextResponse.json({ error: bucketErr }, { status: 500 });

    const ext = resolveExtension(mime, fileName, kind);
    const contentType = resolveContentType(mime, ext, kind);
    const folder = kind === "spin_video" ? "spin" : "angles";
    const path = `${vendorId}/${folder}/${crypto.randomUUID()}.${ext}`;

    const signed = await admin.storage.from(BUCKET_NAME).createSignedUploadUrl(path);
    if (signed.error || !signed.data) {
      return NextResponse.json(
        { error: signed.error?.message || "Could not prepare direct media upload." },
        { status: 500 },
      );
    }

    const publicUrl = admin.storage.from(BUCKET_NAME).getPublicUrl(path).data.publicUrl;
    return NextResponse.json({
      ok: true,
      kind,
      bucket: BUCKET_NAME,
      path,
      token: signed.data.token,
      signedUrl: signed.data.signedUrl,
      contentType,
      publicUrl,
    });
  }

  // Fallback path for small direct multipart uploads.
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ error: "Upload a valid file." }, { status: 400 });
  }

  const vendorId = String(form.get("vendorId") || "").trim();
  const kind: "image" | "spin_video" = String(form.get("kind") || "image").trim() === "spin_video" ? "spin_video" : "image";
  const file = form.get("file");

  if (!vendorId || !UUID_RE.test(vendorId) || !(file instanceof File)) {
    return NextResponse.json({ error: "Valid vendorId and file are required." }, { status: 400 });
  }
  if (!(await verifyVendorOwnership(vendorId))) {
    return NextResponse.json({ error: "This media belongs to another store." }, { status: 403 });
  }

  const check =
    kind === "spin_video"
      ? validateProductSpinVideoFile({ name: file.name, type: file.type, size: file.size })
      : validateGalleryImageFile({ name: file.name, type: file.type, size: file.size });
  if (!check.ok) {
    const status =
      file.size > (kind === "spin_video" ? MAX_SPIN_VIDEO_BYTES : MAX_GALLERY_IMAGE_BYTES)
        ? 413
        : 400;
    return NextResponse.json({ error: check.error }, { status });
  }

  const bucketErr = await ensureProductMediaBucket(admin);
  if (bucketErr) return NextResponse.json({ error: bucketErr }, { status: 500 });

  const ext = resolveExtension(file.type, file.name, kind);
  const contentType = resolveContentType(file.type, ext, kind);
  const bytes = Buffer.from(await file.arrayBuffer());
  const folder = kind === "spin_video" ? "spin" : "angles";
  const path = `${vendorId}/${folder}/${crypto.randomUUID()}.${ext}`;
  const uploaded = await admin.storage.from(BUCKET_NAME).upload(path, bytes, {
    contentType,
    upsert: false,
    cacheControl: "31536000",
  });
  if (uploaded.error) {
    return NextResponse.json({ error: uploaded.error.message }, { status: 500 });
  }

  const publicUrl = admin.storage.from(BUCKET_NAME).getPublicUrl(path).data.publicUrl;
  return NextResponse.json({ ok: true, kind, publicUrl });
}
