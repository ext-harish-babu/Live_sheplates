import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { MAX_DOCUMENT_VALIDATION_BYTES, sanitizeExpectedDocumentDetails, type ExpectedVendorDocumentDetails } from "@/lib/document-validation";
import { validateVendorDocumentWithAi } from "@/lib/document-validation-server";

export const dynamic = "force-dynamic";

function parseDataUrl(dataUrl: string): { mimeType: string; bytes: Uint8Array } | null {
  const match = /^data:([^;]+);base64,(.+)$/i.exec(dataUrl.trim());
  if (!match) return null;
  const mimeType = match[1].toLowerCase();
  try {
    const buf = Buffer.from(match[2], "base64");
    return { mimeType, bytes: new Uint8Array(buf) };
  } catch {
    return null;
  }
}

export async function POST(request: Request) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!url || !anon || !token) {
    return NextResponse.json({ error: "Sign in again to validate documents." }, { status: 401 });
  }

  const caller = createClient(url, anon, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false },
  });
  const { data: auth } = await caller.auth.getUser(token);
  if (!auth.user) {
    return NextResponse.json({ error: "Sign in again to validate documents." }, { status: 401 });
  }

  const { data: profile } = await caller
    .from("profiles")
    .select("role")
    .eq("id", auth.user.id)
    .maybeSingle();

  if (!profile || !["vendor", "operations", "admin"].includes(profile.role)) {
    return NextResponse.json({ error: "Vendor or authorized staff access is required." }, { status: 403 });
  }

  let expectedType = "";
  let expectedSubType = "";
  let expectedDetails: ExpectedVendorDocumentDetails | null = null;
  let fileName = "document.pdf";
  let mimeType = "application/pdf";
  let bytes: Uint8Array;

  if (request.headers.get("content-type")?.includes("multipart/form-data")) {
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return NextResponse.json({ error: "Invalid multipart payload." }, { status: 400 });
    }
    const file = form.get("file");
    expectedType = String(form.get("expectedType") || "").trim();
    expectedSubType = String(form.get("expectedSubType") || "").trim();
    const rawDetails = form.get("expectedDetails");
    if (typeof rawDetails === "string" && rawDetails.trim()) {
      try {
        expectedDetails = sanitizeExpectedDocumentDetails(JSON.parse(rawDetails));
      } catch {
        expectedDetails = null;
      }
    }
    if (!(file instanceof File)) {
      return NextResponse.json({ error: "Choose a file to validate." }, { status: 400 });
    }
    if (file.size > MAX_DOCUMENT_VALIDATION_BYTES) {
      return NextResponse.json({ error: "Document must be under 15 MB." }, { status: 413 });
    }
    fileName = file.name || "document.pdf";
    mimeType = file.type || "application/pdf";
    bytes = new Uint8Array(await file.arrayBuffer());
  } else {
    const body = (await request.json().catch(() => ({}))) as {
      dataUrl?: string;
      fileName?: string;
      expectedType?: string;
      expectedSubType?: string;
      expectedDetails?: unknown;
    };
    expectedType = String(body.expectedType || "").trim();
    expectedSubType = String(body.expectedSubType || "").trim();
    expectedDetails = sanitizeExpectedDocumentDetails(body.expectedDetails);
    fileName = String(body.fileName || "document.pdf").trim();
    const parsed = typeof body.dataUrl === "string" ? parseDataUrl(body.dataUrl) : null;
    if (!parsed) {
      return NextResponse.json({ error: "Provide a file or valid base64 document payload." }, { status: 400 });
    }
    if (parsed.bytes.length > MAX_DOCUMENT_VALIDATION_BYTES) {
      return NextResponse.json({ error: "Document must be under 15 MB." }, { status: 413 });
    }
    mimeType = parsed.mimeType;
    bytes = parsed.bytes;
  }

  if (!expectedType) {
    return NextResponse.json({ error: "Expected document type is required." }, { status: 400 });
  }

  const validation = await validateVendorDocumentWithAi({
    bytes,
    mimeType,
    fileName,
    expectedType,
    expectedSubType: expectedSubType || null,
    expectedDetails,
  });

  return NextResponse.json({ ok: true, validation });
}
