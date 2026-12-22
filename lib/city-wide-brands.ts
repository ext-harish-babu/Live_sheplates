export const FOOD_BRAND_TYPE = "Food Brands";
export const FOOD_BRAND_CATEGORY = "Food Brands";
export const CITY_WIDE_BRANDS_TYPE = FOOD_BRAND_TYPE;
export const CITY_WIDE_BRANDS_CATEGORY = FOOD_BRAND_CATEGORY;

/** Supported Chennai metropolitan service-area bounds for City-wide Brands. */
export const CHENNAI_SERVICE_AREA_BOUNDS = {
  minLat: 12.75,
  maxLat: 13.35,
  minLng: 79.9,
  maxLng: 80.36,
} as const;

export const CHENNAI_OUTSIDE_AREA_ERROR =
  "This brand currently delivers only within Chennai. Please select an eligible delivery address to continue.";

export function isFoodBrandVendor(vendorTypeOrCategory?: string | null): boolean {
  const normalized = String(vendorTypeOrCategory || "").trim().toLowerCase();
  return (
    normalized === "food brand" ||
    normalized === "food brands" ||
    normalized === "city-wide brands" ||
    normalized === "city-wide brand"
  );
}

export const isCityWideBrandsVendor = isFoodBrandVendor;

export function isWithinChennaiServiceArea(lat?: number | null, lng?: number | null): boolean {
  if (lat === null || lat === undefined || lng === null || lng === undefined) return false;
  const nLat = Number(lat);
  const nLng = Number(lng);
  if (!Number.isFinite(nLat) || !Number.isFinite(nLng)) return false;
  return (
    nLat >= CHENNAI_SERVICE_AREA_BOUNDS.minLat &&
    nLat <= CHENNAI_SERVICE_AREA_BOUNDS.maxLat &&
    nLng >= CHENNAI_SERVICE_AREA_BOUNDS.minLng &&
    nLng <= CHENNAI_SERVICE_AREA_BOUNDS.maxLng
  );
}

export function isChennaiAddressText(address?: string | null): boolean {
  const text = String(address || "").trim().toLowerCase();
  if (!text) return false;
  const pinMatches = text.match(/\b(\d{6})\b/g) || [];
  if (pinMatches.length > 0) {
    if (pinMatches.some((pin) => /^600\d{3}$/.test(pin))) return true;
    const hasOuterMetroPin = pinMatches.some((pin) => /^(601|602|603)\d{3}$/.test(pin));
    if (
      hasOuterMetroPin &&
      /\b(chennai|madras|tambaram|avadi|poonamallee|ambattur|sholinganallur|kelambakkam|siruseri|padur|sriperumbudur|thiruvallur|chengalpattu)\b/i.test(text)
    ) {
      return true;
    }
    return false;
  }
  return /\b(chennai|madras)\b/i.test(text);
}

export function validateChennaiDeliveryAddress(input: {
  latitude?: number | null;
  longitude?: number | null;
  deliveryAddress?: string | null;
}): { ok: true } | { ok: false; error: string } {
  const hasCoords =
    input.latitude !== null &&
    input.latitude !== undefined &&
    input.longitude !== null &&
    input.longitude !== undefined &&
    Number.isFinite(Number(input.latitude)) &&
    Number.isFinite(Number(input.longitude));

  if (hasCoords) {
    if (!isWithinChennaiServiceArea(input.latitude, input.longitude)) {
      return { ok: false, error: CHENNAI_OUTSIDE_AREA_ERROR };
    }
    const text = String(input.deliveryAddress || "").trim();
    const pinMatches = text.match(/\b(\d{6})\b/g) || [];
    if (pinMatches.length > 0 && !isChennaiAddressText(text)) {
      return { ok: false, error: CHENNAI_OUTSIDE_AREA_ERROR };
    }
    return { ok: true };
  }

  if (isChennaiAddressText(input.deliveryAddress)) {
    return { ok: true };
  }
  return { ok: false, error: CHENNAI_OUTSIDE_AREA_ERROR };
}

export function validateFixedDeliveryCharge(
  raw: unknown,
): { ok: true; value: number } | { ok: false; error: string } {
  if (raw === null || raw === undefined || String(raw).trim() === "") {
    return { ok: false, error: "Enter a mandatory Fixed Delivery Charge (₹) for Food Brand vendors." };
  }
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0 || num > 5000) {
    return { ok: false, error: "Fixed Delivery Charge must be between ₹1 and ₹5,000." };
  }
  return { ok: true, value: Math.round(num * 100) / 100 };
}
