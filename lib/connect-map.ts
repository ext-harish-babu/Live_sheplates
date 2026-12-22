export type MapCoordinate = { id: string; lat: number; lng: number };

export function hasValidMapCoordinates(point: MapCoordinate): boolean {
  return Boolean(point.id.trim()) &&
    Number.isFinite(point.lat) &&
    Number.isFinite(point.lng) &&
    point.lat >= -90 &&
    point.lat <= 90 &&
    point.lng >= -180 &&
    point.lng <= 180;
}

export function uniqueById<T>(items: readonly T[], getId: (item: T) => string): T[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const id = getId(item);
    if (!id.trim() || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

export function onlyConnectEnabled<T extends { vendor_id: string }>(
  vendors: readonly T[],
  enabledVendorIds: ReadonlySet<string>,
): T[] {
  return vendors.filter((vendor) => enabledVendorIds.has(vendor.vendor_id));
}

export function uniqueValidMapPins<T extends MapCoordinate>(pins: readonly T[]): T[] {
  return uniqueById(pins.filter(hasValidMapCoordinates), (pin) => pin.id);
}

export function mergeMarketplaceAndConnectPins<T extends MapCoordinate>(
  marketplacePins: readonly T[],
  connectOnlyPins: readonly T[],
): T[] {
  // Marketplace pins take precedence for shared IDs; Connect supplies pins only
  // for vendors not already represented by the product marketplace.
  return uniqueValidMapPins([...marketplacePins, ...connectOnlyPins]);
}

export type TasterPublicUpload = {
  key: "shop" | "cover" | "business" | "product";
  heading: "Shop Image" | "Cover Image" | "Business Image" | "Product Image";
  url: string;
};

/**
 * Extracts only the public storefront/product images for Customer discovery.
 * Never reads or returns confidential compliance documents (PAN, Govt ID, bank, address proofs, or agreements).
 */
export function tasterVendorPublicUploads(vendor: {
  logo_url?: string | null;
  banner_url?: string | null;
  business_image_url?: string | null;
  product_image_url?: string | null;
}): TasterPublicUpload[] {
  const candidates: Array<{ key: TasterPublicUpload["key"]; heading: TasterPublicUpload["heading"]; url?: string | null }> = [
    { key: "shop", heading: "Shop Image", url: vendor.logo_url },
    { key: "cover", heading: "Cover Image", url: vendor.banner_url },
    { key: "business", heading: "Business Image", url: vendor.business_image_url },
    { key: "product", heading: "Product Image", url: vendor.product_image_url },
  ];
  return candidates
    .map((entry) => ({ ...entry, url: typeof entry.url === "string" ? entry.url.trim() : "" }))
    .filter((entry): entry is TasterPublicUpload => Boolean(entry.url));
}
