import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { uruvApiKey, uruvChat, UruvAiError } from "@/lib/uruv-ai";

const ALLOWED_UNITS = new Set(["kg", "g", "litre", "ml", "piece", "pack", "dozen"]);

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

// Reading a photo costs money on each call, so only a signed-in person may ask, and only so many times an hour.
const SCANS_PER_HOUR = 20;
const recentScans = new Map<string, number[]>();

async function signedInUserId(request: Request): Promise<string | null> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!url || !anon || !token) return null;
  const supabase = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data } = await supabase.auth.getUser(token);
  return data.user?.id ?? null;
}

function scanAllowed(userId: string, now = Date.now()) {
  const recent = (recentScans.get(userId) || []).filter((at) => now - at < 3_600_000);
  if (recent.length >= SCANS_PER_HOUR) return false;
  recentScans.set(userId, [...recent, now]);
  return true;
}

export async function POST(request: Request) {
  const userId = await signedInUserId(request);
  if (!userId) return NextResponse.json({ error: "Sign in to scan a photo of your list." }, { status: 401 });

  let body: { imageBase64?: string; fileName?: string };
  try {
    body = (await request.json()) as { imageBase64?: string; fileName?: string };
  } catch {
    return NextResponse.json({ error: "Invalid request payload." }, { status: 400 });
  }

  const imageBase64 = typeof body.imageBase64 === "string" ? body.imageBase64.trim() : "";
  if (!imageBase64.startsWith("data:image/")) {
    return NextResponse.json({ error: "Please upload or capture a valid image file." }, { status: 400 });
  }
  if (imageBase64.length > 10 * 1024 * 1024) {
    return NextResponse.json({ error: "The image is too large. Please upload an image under 10 MB." }, { status: 413 });
  }

  if (!uruvApiKey()) {
    return NextResponse.json(
      { error: "Image scanning is temporarily unavailable because AI vision is not configured. Please enter items manually or upload a CSV/XLSX file." },
      { status: 503 },
    );
  }

  if (!scanAllowed(userId)) {
    return NextResponse.json({ error: "You have scanned many photos in the last hour. Try again later or add the items manually." }, { status: 429 });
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
            name: { type: "string" },
            quantity: { type: "number" },
            unit: { type: "string" },
            brand: { type: "string" },
          },
          required: ["name", "quantity", "unit", "brand"],
        },
      },
    },
    required: ["items"],
  };

  try {
    const json = await uruvChat({
      model: process.env.AI_MODEL || process.env.URUV_MODEL || "uruv-chat",
      messages: [
        {
          role: "system",
          content:
            "You read handwritten, printed, or photographed grocery and household monthly requirement lists. Extract every item faithfully. For each item return name, numeric quantity (default 1 if missing), unit (prefer one of: kg, g, litre, ml, piece, pack, dozen; default pack if unclear), and brand (return 'Any' if no brand is written). Ignore headers, totals, dates, or store names. Never invent items not visible in the image.",
        },
        {
          role: "user",
          content: [
            { type: "text", text: `Extract all monthly requirement items from this image (${body.fileName || "photo"}).` },
            { type: "image_url", image_url: { url: imageBase64 } },
          ],
        },
      ],
      response_format: {
        type: "json_schema",
        json_schema: { name: "requirement_scan", strict: true, schema },
      },
    });

    const parsed = JSON.parse(extractText(json)) as {
      items?: Array<{ name?: string; quantity?: number; unit?: string; brand?: string }>;
    };
    const items = (parsed.items || [])
      .map((item) => {
        const name = String(item.name || "").trim();
        const quantity = Number(item.quantity);
        const rawUnit = String(item.unit || "pack").trim().toLowerCase();
        const unit = ALLOWED_UNITS.has(rawUnit) ? rawUnit : "pack";
        const brand = String(item.brand || "").trim() || "Any";
        return {
          name,
          quantity: Number.isFinite(quantity) && quantity > 0 ? quantity : 1,
          unit,
          brand,
        };
      })
      .filter((item) => item.name.length > 0);

    return NextResponse.json({ items });
  } catch (err) {
    if (err instanceof UruvAiError && (err.status === 400 || err.status === 422)) {
      return NextResponse.json({ error: "Could not read items clearly from that photo. Try a clearer, well-lit photo or enter items manually." }, { status: 422 });
    }
    return NextResponse.json({ error: "Could not scan the image right now. Please try again or enter items manually." }, { status: 502 });
  }
}
