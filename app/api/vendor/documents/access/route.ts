import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { staffGuard } from "@/lib/staff-guard";
import { canRoleInspectAgreement, canRoleInspectVendorDocument } from "@/lib/document-privacy";

export const dynamic = "force-dynamic";

function detectInlineContentType(fileName: string, fallback = "application/pdf"): string {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".txt")) return "text/plain; charset=utf-8";
  return fallback;
}

/**
 * Single authoritative endpoint for previewing/fetching confidential Vendor documents & signed agreements.
 * Never returns external signed storage URLs to Operations; instead checks live DB state on every call,
 * enforces verification-only inspection for Operations, allows Super Admin full lifecycle access,
 * and records every access event in audit_logs (user name, role, document type, date & time).
 */
export async function GET(request: Request) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");

  if (!url || !anon || !service || !token) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  const caller = createClient(url, anon, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false },
  });
  const admin = createClient(url, service, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: authData, error: authErr } = await caller.auth.getUser(token);
  if (authErr || !authData.user) {
    return NextResponse.json({ error: "Session expired. Sign in again." }, { status: 401 });
  }

  const { data: profile, error: profErr } = await admin
    .from("profiles")
    .select("id,full_name,role,vendor_id")
    .eq("id", authData.user.id)
    .maybeSingle();

  if (profErr || !profile || !["vendor", "operations", "admin"].includes(profile.role)) {
    return NextResponse.json({ error: "Not authorized to inspect compliance documents." }, { status: 403 });
  }

  const { searchParams } = new URL(request.url);
  const documentId = searchParams.get("documentId")?.trim() || "";
  const agreementVendorId = searchParams.get("agreementVendorId")?.trim() || "";
  const agreementKind = searchParams.get("agreementKind")?.trim() || "";
  const uploadId = searchParams.get("uploadId")?.trim() || "";
  const legacyVendorId = searchParams.get("vendorId")?.trim() || "";
  const legacyStoragePath = searchParams.get("storagePath")?.trim() || "";

  let targetVendorId = "";
  let bucket = "vendor-certificates";
  let storagePath = "";
  let fileName = "document.pdf";
  let docType = "compliance_document";
  let loggedDocId: string | null = null;
  let effectiveStatus = "uploaded";

  if (agreementVendorId) {
    targetVendorId = agreementVendorId;
    bucket = "signed-agreements";

    if (profile.role === "vendor" && profile.vendor_id !== targetVendorId) {
      return NextResponse.json({ error: "This agreement belongs to another vendor." }, { status: 403 });
    }
    if (profile.role === "operations") {
      const denied = await staffGuard(caller, { module: "vendor_verification", need: "read" });
      if (denied) return denied;
    }

    if (agreementKind === "signed") {
      const { data: sigRow } = await admin
        .from("vendor_signatures")
        .select("id,vendor_id,document_id,signed_pdf_path,signed_at,access_revoked_at")
        .eq("vendor_id", targetVendorId)
        .order("signed_at", { ascending: false })
        .limit(1)
        .maybeSingle()
        .then(async (res) => {
          if (!res.error || !/access_revoked_at/i.test(res.error.message || "")) return res;
          const fb = await admin
            .from("vendor_signatures")
            .select("id,vendor_id,document_id,signed_pdf_path,signed_at")
            .eq("vendor_id", targetVendorId)
            .order("signed_at", { ascending: false })
            .limit(1)
            .maybeSingle();
          return { data: fb.data ? { ...fb.data, access_revoked_at: null } : null, error: fb.error };
        });

      if (!sigRow || !sigRow.signed_pdf_path) {
        return NextResponse.json({ error: "Signed agreement file not found." }, { status: 404 });
      }
      const decision = canRoleInspectAgreement({
        role: profile.role,
        kind: "signed",
        agreementSignedOrAccepted: true,
        accessRevokedAt: sigRow.access_revoked_at,
      });
      if (!decision.allowed) {
        return NextResponse.json({ error: decision.reason, code: decision.code }, { status: 403 });
      }
      storagePath = String(sigRow.signed_pdf_path);
      fileName = `${sigRow.document_id || "partnership-agreement"}-signed.pdf`;
      docType = "signed_agreement_online";
      loggedDocId = sigRow.id ? String(sigRow.id) : null;
      effectiveStatus = "verified";
    } else if (agreementKind === "upload" && uploadId) {
      const [{ data: uploadRow }, { data: sigExists }] = await Promise.all([
        admin
          .from("vendor_signature_uploads")
          .select("id,vendor_id,document_id,file_name,file_path,status,access_revoked_at")
          .eq("id", uploadId)
          .eq("vendor_id", targetVendorId)
          .maybeSingle()
          .then(async (res) => {
            if (!res.error || !/access_revoked_at/i.test(res.error.message || "")) return res;
            const fb = await admin
              .from("vendor_signature_uploads")
              .select("id,vendor_id,document_id,file_name,file_path,status")
              .eq("id", uploadId)
              .eq("vendor_id", targetVendorId)
              .maybeSingle();
            return { data: fb.data ? { ...fb.data, access_revoked_at: null } : null, error: fb.error };
          }),
        admin
          .from("vendor_signatures")
          .select("id")
          .eq("vendor_id", targetVendorId)
          .limit(1)
          .maybeSingle(),
      ]);

      if (!uploadRow || !uploadRow.file_path) {
        return NextResponse.json({ error: "Uploaded agreement file not found." }, { status: 404 });
      }
      const decision = canRoleInspectAgreement({
        role: profile.role,
        kind: "upload",
        uploadStatus: uploadRow.status,
        agreementSignedOrAccepted: Boolean(sigExists) || uploadRow.status === "accepted",
        accessRevokedAt: uploadRow.access_revoked_at,
      });
      if (!decision.allowed) {
        return NextResponse.json({ error: decision.reason, code: decision.code }, { status: 403 });
      }
      storagePath = String(uploadRow.file_path);
      fileName = String(uploadRow.file_name || "signed-agreement.pdf");
      docType = "signed_agreement_upload";
      loggedDocId = String(uploadRow.id);
      effectiveStatus = String(uploadRow.status || "pending");
    } else {
      return NextResponse.json({ error: "Invalid agreement access request." }, { status: 400 });
    }
  } else if (documentId || (legacyVendorId && legacyStoragePath)) {
    const queryDoc = async () => {
      const base = admin
        .from("vendor_documents")
        .select("id,vendor_id,document_type,storage_path,file_name,document_status,verification_status,access_revoked_at,created_at");
      const res = documentId
        ? await base.eq("id", documentId).maybeSingle()
        : await base.eq("vendor_id", legacyVendorId).eq("storage_path", legacyStoragePath).order("created_at", { ascending: false }).limit(1).maybeSingle();
      if (!res.error || !/access_revoked_at|document_status|file_name/i.test(res.error.message || "")) return res;
      const fbBase = admin
        .from("vendor_documents")
        .select("id,vendor_id,document_type,storage_path,verification_status,created_at");
      const fb = documentId
        ? await fbBase.eq("id", documentId).maybeSingle()
        : await fbBase.eq("vendor_id", legacyVendorId).eq("storage_path", legacyStoragePath).order("created_at", { ascending: false }).limit(1).maybeSingle();
      return {
        data: fb.data ? { ...fb.data, file_name: null, document_status: null, access_revoked_at: null } : null,
        error: fb.error,
      };
    };

    const { data: docRow, error: docErr } = await queryDoc();
    if (docErr) {
      return NextResponse.json({ error: docErr.message || "Could not look up document." }, { status: 500 });
    }
    if (!docRow || !docRow.storage_path) {
      return NextResponse.json({ error: "Compliance document not found." }, { status: 404 });
    }

    targetVendorId = String(docRow.vendor_id);
    if (profile.role === "vendor" && profile.vendor_id !== targetVendorId) {
      return NextResponse.json({ error: "This document belongs to another store." }, { status: 403 });
    }

    const { data: targetVendor } = await admin
      .from("vendors")
      .select("id,vendor_kind")
      .eq("id", targetVendorId)
      .maybeSingle();

    const isP0 = targetVendor?.vendor_kind === "p0_connect";
    if (profile.role === "operations") {
      const denied = await staffGuard(caller, { module: isP0 ? "p0_connect" : "vendor_verification", need: "read" });
      if (denied) return denied;
      if (isP0) {
        const { data: p0Perm } = await admin
          .from("p0_vendor_permissions")
          .select("can_create,can_review,can_upload")
          .eq("profile_id", profile.id)
          .maybeSingle();
        if (!p0Perm?.can_review && !p0Perm?.can_upload && !p0Perm?.can_create) {
          return NextResponse.json({ error: "Your Operations account is not authorized to inspect Taster vendor documents." }, { status: 403 });
        }
      }
    }

    // Check whether a newer replacement submission exists for the same vendor & document_type
    const { data: newerRows } = await admin
      .from("vendor_documents")
      .select("id")
      .eq("vendor_id", targetVendorId)
      .eq("document_type", String(docRow.document_type))
      .gt("created_at", String(docRow.created_at))
      .limit(1);
    const isHistory = Boolean(newerRows && newerRows.length > 0);

    const decision = canRoleInspectVendorDocument({
      role: profile.role,
      documentStatus: docRow.document_status,
      verificationStatus: docRow.verification_status,
      isHistory,
      accessRevokedAt: docRow.access_revoked_at,
    });
    if (!decision.allowed) {
      return NextResponse.json({ error: decision.reason, code: decision.code }, { status: 403 });
    }

    storagePath = String(docRow.storage_path);
    fileName = String(docRow.file_name || storagePath.split("/").pop() || "document.pdf");
    docType = String(docRow.document_type || "compliance_document");
    loggedDocId = String(docRow.id);
    effectiveStatus = String(docRow.document_status || docRow.verification_status || "uploaded");
  } else {
    return NextResponse.json({ error: "Specify a document ID or agreement reference." }, { status: 400 });
  }

  const downloaded = await admin.storage.from(bucket).download(storagePath);
  if (downloaded.error || !downloaded.data) {
    return NextResponse.json(
      { error: downloaded.error?.message || "Document file could not be retrieved from storage." },
      { status: 404 },
    );
  }

  const bytes = await downloaded.data.arrayBuffer();
  const accessedAtIso = new Date().toISOString();
  const actorName = profile.full_name || authData.user.email || "Staff User";

  // Mandatory audit log entry for every confidential document inspection (especially Super Admin before & after verification)
  await admin
    .from("audit_logs")
    .insert({
      actor_id: profile.id,
      actor_role: profile.role,
      action: "vendor_document_accessed",
      entity_type: "vendor",
      entity_id: targetVendorId,
      after_data: {
        user_id: profile.id,
        user_name: actorName,
        role: profile.role,
        document_id: loggedDocId,
        document_type: docType,
        file_name: fileName,
        verification_status: effectiveStatus,
        accessed_at: accessedAtIso,
      },
    })
    .then(() => null, () => null);

  return new NextResponse(Buffer.from(bytes), {
    status: 200,
    headers: {
      "Content-Type": detectInlineContentType(fileName, downloaded.data.type || "application/pdf"),
      "Content-Disposition": `inline; filename="${fileName.replace(/["\r\n]/g, "_")}"`,
      "Cache-Control": "no-store, no-cache, must-revalidate, private",
      Pragma: "no-cache",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
