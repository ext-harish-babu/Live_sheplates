import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { uruvChat, uruvApiKey, UruvAiError } from "@/lib/uruv-ai";
import { adminClient } from "@/lib/product-image-server";
import { checkVendorAiUse, recordVendorAiUse } from "@/lib/ai-fair-use";
import { enrichCatalogueItemsWithHsn, normalizeHsnCodePreserveZeros } from "@/lib/hsn-directory";

function extractText(payload: Record<string, unknown>) {
  const choices = Array.isArray(payload.choices) ? (payload.choices as Array<Record<string, unknown>>) : [];
  const message = choices[0] ? (choices[0].message as Record<string, unknown> | undefined) : undefined;
  const content = message?.content;
  if (typeof content === "string" && content.trim()) return content.trim();
  if (Array.isArray(content)) {
    const parts = content
      .map((part) => (typeof part === "object" && part && typeof (part as Record<string, unknown>).text === "string" ? (part as Record<string, unknown>).text as string : ""))
      .filter(Boolean);
    if (parts.length) return parts.join("\n");
  }
  return "";
}

function parseStructuredItems(rawText: string): { items?: unknown[] } {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const parsed = JSON.parse(cleaned) as { items?: unknown[] } | unknown[];
  if (Array.isArray(parsed)) return { items: parsed };
  return parsed || {};
}

export async function POST(request: Request) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!url || !anon || !token) return NextResponse.json({ error: "Sign in again." }, { status: 401 });
  const caller = createClient(url, anon, { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false } });
  const { data: auth } = await caller.auth.getUser(token);
  if (!auth.user) return NextResponse.json({ error: "Sign in again." }, { status: 401 });
  const { data: profile } = await caller.from("profiles").select("role,vendor_id").eq("id", auth.user.id).maybeSingle();
  if (!profile || !["vendor", "admin", "operations"].includes(profile.role)) return NextResponse.json({ error: "Vendor access is required." }, { status: 403 });
  const body = await request.json() as { text?: string; imageDataUrl?: string; fileName?: string; defaultCategory?: string; vendorType?: string };
  const raw = String(body.text || "").trim().slice(0, 30000);
  const imageDataUrl = typeof body.imageDataUrl === "string" ? body.imageDataUrl.trim() : "";
  const isPdf = /^data:application\/pdf;base64,/i.test(imageDataUrl);
  const isRasterImage = /^data:image\/(jpeg|jpg|png|webp);base64,/i.test(imageDataUrl);
  const hasImage = isRasterImage || isPdf;
  if (!raw && !hasImage) return NextResponse.json({ error: "The uploaded list is empty." }, { status: 400 });
  if (imageDataUrl && !hasImage) return NextResponse.json({ error: "Upload a valid JPG, PNG, WebP, or PDF file." }, { status: 400 });
  if (!uruvApiKey()) return NextResponse.json({ error: "Smart list reading is temporarily unavailable." }, { status: 503 });

  const admin = adminClient();
  if (profile.role === "vendor" && profile.vendor_id && admin) {
    const useCheck = await checkVendorAiUse(admin, profile.vendor_id, "catalogue_import");
    if (!useCheck.allowed) return NextResponse.json({ error: useCheck.message, code: "fair_use_limit" }, { status: 429 });
  }

  const schema = {
    type: "object",
    additionalProperties: false,
    properties: {
      items: {
        type: "array",
        maxItems: 150,
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            name: { type: "string" }, category: { type: "string" }, pack: { type: "string" }, price: { type: "number" }, stock: { type: "number" },
            hsnCode: { type: ["string", "null"] }, gstRate: { type: ["number", "null"] },
          },
          required: ["name", "category", "pack", "price", "stock", "hsnCode", "gstRate"],
        },
      },
    },
    required: ["items"],
  };
  try {
    const attachmentPart = isPdf
      ? { type: "file", file: { filename: String(body.fileName || "product-list.pdf").slice(0, 120), file_data: imageDataUrl } }
      : { type: "image_url", image_url: { url: imageDataUrl } };
    const userMessage = hasImage
      ? {
        role: "user",
        content: [
          { type: "text", text: `Read this handwritten or printed product list document and extract every product item into clean catalogue draft rows. Default category: ${body.defaultCategory || "Groceries"}. Respond with JSON matching {"items":[{"name":"string","category":"string","pack":"string","price":0,"stock":1,"hsnCode":null,"gstRate":null}]}.${raw ? `\n\nExtra text:\n${raw}` : ""}` },
          attachmentPart,
        ],
      }
      : { role: "user", content: `Default category: ${body.defaultCategory || "Groceries"}\n\nList:\n${raw}` };

    const baseMessages = [
      { role: "system", content: "Convert a vendor product/grocery list (including handwritten notes, photos, or scanned documents) into clean catalogue draft rows. Preserve product names faithfully. Infer only obvious categories and pack descriptions. If price or stock are absent, return 0 for price and 1 for stock. Extract HSN Code (as string) and GST Rate (%) (numeric, 0 allowed) ONLY if written on the list, otherwise null. Never invent brands, claims or nutrition. The vendor will review every row before publication." },
      userMessage,
    ];
    const model = process.env.AI_MODEL || process.env.URUV_MODEL || "uruv-light";

    let json: Record<string, unknown>;
    try {
      json = await uruvChat({
        model,
        messages: baseMessages,
        response_format: { type: "json_schema", json_schema: { name: "catalogue_import", strict: true, schema } },
      }, { timeoutMs: hasImage ? 60000 : undefined });
    } catch (firstErr) {
      // Some multimodal / file providers reject strict json_schema; retry with json_object before failing
      if (hasImage && firstErr instanceof UruvAiError && (firstErr.status === 400 || firstErr.status === 422 || firstErr.status >= 500)) {
        json = await uruvChat({
          model,
          messages: baseMessages,
          response_format: { type: "json_object" },
        }, { timeoutMs: 60000 });
      } else {
        throw firstErr;
      }
    }

    const parsed = parseStructuredItems(extractText(json));
    const rawItems = Array.isArray(parsed.items) ? (parsed.items as Array<Record<string, unknown>>) : [];
    const normalizedItems = enrichCatalogueItemsWithHsn(
      rawItems.map((row) => ({
        name: String(row?.name || "").trim(),
        category: String(row?.category || body.defaultCategory || "Groceries"),
        pack: String(row?.pack || "1 pack"),
        price: Number(row?.price || 0),
        stock: Math.max(1, Number(row?.stock || 1)),
        hsnCode: normalizeHsnCodePreserveZeros(row?.hsnCode),
        gstRate: row?.gstRate !== undefined && row?.gstRate !== null && Number.isFinite(Number(row.gstRate)) ? Number(row.gstRate) : null,
      })).filter((r) => r.name),
      { vendorType: body.vendorType, defaultCategory: body.defaultCategory }
    );

    if (profile.role === "vendor" && profile.vendor_id && admin) {
      await recordVendorAiUse(admin, profile.vendor_id, "catalogue_import");
    }

    return NextResponse.json({ items: normalizedItems });
  } catch (err) {
    console.error("[catalogue-import] failed:", {
      name: err instanceof Error ? err.name : typeof err,
      status: err instanceof UruvAiError ? err.status : undefined,
      code: err instanceof UruvAiError ? err.code : undefined,
      message: err instanceof Error ? err.message : String(err),
      isPdf,
    });
    if (err instanceof UruvAiError) {
      if (err.status === 413) return NextResponse.json({ error: err.message }, { status: 413 });
      if (err.status === 429) return NextResponse.json({ error: "Too many AI list imports right now. Wait a moment and retry." }, { status: 429 });
      if (err.status === 402 || err.status === 503) return NextResponse.json({ error: "Smart list reading is temporarily unavailable." }, { status: 503 });
      if (err.status === 400 || err.status === 422) {
        return NextResponse.json({
          error: isPdf
            ? "Could not read that PDF document directly. Please upload a JPG, PNG, or WebP photo of the page, or a CSV/Excel file."
            : err.message || "The list needs manual review.",
        }, { status: 422 });
      }
    }
    return NextResponse.json({ error: "The list could not be read right now." }, { status: 502 });
  }
}
