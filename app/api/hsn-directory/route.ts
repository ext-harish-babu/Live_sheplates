import { NextResponse } from "next/server";
import {
  lookupHsnDirectory,
  normalizeHsnCodePreserveZeros,
  searchHsnDirectory,
  type HsnLookupInput,
} from "@/lib/hsn-directory";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const query = searchParams.get("q");

  if (query !== null) {
    const limitParam = Number(searchParams.get("limit") || "15");
    const limit = Number.isFinite(limitParam) ? limitParam : 15;
    const entries = searchHsnDirectory(query, { limit });
    return NextResponse.json({ query, entries });
  }

  const productName = searchParams.get("productName") || "";
  const category = searchParams.get("category") || "";
  const vendorType = searchParams.get("vendorType") || "";
  const skuGroup = searchParams.get("skuGroup") || "";
  const description = searchParams.get("description") || "";
  const isWeeklyPlan = searchParams.get("isWeeklyPlan") === "true";

  const result = lookupHsnDirectory({
    vendorType,
    category,
    skuGroup,
    productName,
    description,
    isWeeklyPlan,
  });

  return NextResponse.json(result);
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as
      | (HsnLookupInput & { existingHsnCode?: string | null; items?: never })
      | {
          vendorType?: string | null;
          items: Array<HsnLookupInput & { existingHsnCode?: string | null; manualOverride?: boolean }>;
        };

    if ("items" in body && Array.isArray(body.items)) {
      const results = body.items.slice(0, 300).map((item) => {
        const preservedManual = normalizeHsnCodePreserveZeros(item.existingHsnCode);
        if (item.manualOverride || preservedManual) {
          return {
            status: "preserved_manual" as const,
            hsnCode: preservedManual,
            lookup: lookupHsnDirectory({
              ...item,
              vendorType: item.vendorType ?? body.vendorType,
            }),
          };
        }
        return lookupHsnDirectory({
          ...item,
          vendorType: item.vendorType ?? body.vendorType,
        });
      });
      return NextResponse.json({ results });
    }

    const single = body as HsnLookupInput & { existingHsnCode?: string | null; manualOverride?: boolean };
    const preservedManual = normalizeHsnCodePreserveZeros(single.existingHsnCode);
    const lookup = lookupHsnDirectory(single);
    if (single.manualOverride || preservedManual) {
      return NextResponse.json({
        ...lookup,
        hsnCode: preservedManual ?? lookup.hsnCode,
        preservedManual: Boolean(preservedManual),
      });
    }

    return NextResponse.json(lookup);
  } catch {
    return NextResponse.json({ error: "Invalid HSN Directory lookup payload." }, { status: 400 });
  }
}
