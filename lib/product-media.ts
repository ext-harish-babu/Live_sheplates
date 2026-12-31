/**
 * Shared helpers & validation rules for optional multi-angle product photos
 * and Amazon-style drag-to-spin 360° short product videos.
 * Pure functions only — safe on client, server, and Node tests.
 */

export const MAX_GALLERY_IMAGES = 8;
export const MAX_GALLERY_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB
export const MAX_SPIN_VIDEO_BYTES = 20 * 1024 * 1024; // 20 MB
export const MAX_SPIN_VIDEO_DURATION_S = 15;
export const MIN_SPIN_VIDEO_DURATION_S = 1;

export const ALLOWED_GALLERY_IMAGE_MIMES = [
  "image/png",
  "image/jpeg",
  "image/webp",
] as const;

export const ALLOWED_SPIN_VIDEO_MIMES = [
  "video/mp4",
  "video/webm",
  "video/quicktime",
] as const;

export type ProductMediaSlide =
  | { kind: "image"; url: string; label: string }
  | { kind: "video"; url: string; label: string };

const SAFE_MEDIA_URL_RE = /^(https?:\/\/|\/|data:image\/|data:video\/|blob:)/i;

export function isSafeMediaUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  return trimmed.length > 0 && SAFE_MEDIA_URL_RE.test(trimmed);
}

/** Normalizes, deduplicates, and caps optional extra gallery image URLs. */
export function normalizeGalleryImages(raw: unknown): string[] {
  let list: unknown[] = [];
  if (Array.isArray(raw)) {
    list = raw;
  } else if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) list = parsed;
    } catch {
      list = raw.split(",").map((s) => s.trim());
    }
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    if (!isSafeMediaUrl(item)) continue;
    const url = item.trim();
    if (seen.has(url)) continue;
    seen.add(url);
    out.push(url);
    if (out.length >= MAX_GALLERY_IMAGES) break;
  }
  return out;
}

/** Validates and returns an optional 360° spin video URL. */
export function normalizeSpinVideoUrl(raw: unknown): string | undefined {
  return isSafeMediaUrl(raw) ? raw.trim() : undefined;
}

/** Builds the ordered viewer slides for a product (360° spin video + main photo + extra angles). */
export function buildProductMediaSlides(product: {
  imageUrl?: string | null;
  galleryImages?: string[] | null;
  spinVideoUrl?: string | null;
}): ProductMediaSlide[] {
  const slides: ProductMediaSlide[] = [];
  const spinUrl = normalizeSpinVideoUrl(product.spinVideoUrl);
  if (spinUrl) {
    slides.push({ kind: "video", url: spinUrl, label: "360° Spin" });
  }

  const seenImages = new Set<string>();
  const primary = isSafeMediaUrl(product.imageUrl) ? product.imageUrl.trim() : "";
  if (primary) {
    seenImages.add(primary);
    slides.push({ kind: "image", url: primary, label: "Main photo" });
  }

  const extras = normalizeGalleryImages(product.galleryImages);
  let angleIndex = 1;
  for (const url of extras) {
    if (seenImages.has(url)) continue;
    seenImages.add(url);
    slides.push({ kind: "image", url, label: `Angle ${angleIndex}` });
    angleIndex += 1;
  }
  return slides;
}

/** True when a product has extra angles or a 360° spin video beyond its primary image. */
export function hasExtendedProductMedia(product: {
  imageUrl?: string | null;
  galleryImages?: string[] | null;
  spinVideoUrl?: string | null;
}): boolean {
  if (normalizeSpinVideoUrl(product.spinVideoUrl)) return true;
  const primary = isSafeMediaUrl(product.imageUrl) ? product.imageUrl.trim() : "";
  const extras = normalizeGalleryImages(product.galleryImages).filter((u) => u !== primary);
  return extras.length > 0;
}

/** Validates an uploaded gallery image file before upload. */
export function validateGalleryImageFile(file: {
  name?: string;
  type?: string;
  size?: number;
}): { ok: true } | { ok: false; error: string } {
  const size = Number(file.size ?? 0);
  if (!Number.isFinite(size) || size <= 0) {
    return { ok: false, error: `"${file.name || "Image"}" is empty. Please choose a valid image.` };
  }
  if (size > MAX_GALLERY_IMAGE_BYTES) {
    return { ok: false, error: "Each angle photo must be 10 MB or smaller." };
  }
  const type = String(file.type || "").toLowerCase();
  const extOk = /\.(png|jpe?g|webp)$/i.test(String(file.name || ""));
  if (type && !(ALLOWED_GALLERY_IMAGE_MIMES as readonly string[]).includes(type) && !extOk) {
    return { ok: false, error: "Upload PNG, JPG, or WebP angle photos." };
  }
  return { ok: true };
}

/** Validates an uploaded 360° spin video file before upload. */
export function validateProductSpinVideoFile(file: {
  name?: string;
  type?: string;
  size?: number;
}): { ok: true } | { ok: false; error: string } {
  const size = Number(file.size ?? 0);
  if (!Number.isFinite(size) || size <= 0) {
    return { ok: false, error: `"${file.name || "Video"}" is empty. Please choose a valid video.` };
  }
  if (size > MAX_SPIN_VIDEO_BYTES) {
    return { ok: false, error: "The 360° spin video must be 20 MB or smaller (5–10 seconds recommended)." };
  }
  const type = String(file.type || "").toLowerCase();
  const extOk = /\.(mp4|webm|mov)$/i.test(String(file.name || ""));
  if (type && !(ALLOWED_SPIN_VIDEO_MIMES as readonly string[]).includes(type) && !extOk) {
    return { ok: false, error: "Upload an MP4, WebM, or MOV video for the 360° spin preview." };
  }
  return { ok: true };
}

/**
 * Computes the next video timestamp (in seconds) when a user drags left/right across the 360° viewer.
 * Wraps seamlessly around `0..duration` so full rotations feel continuous like Amazon's spin view.
 */
export function computeScrubTimeFromDrag(
  startTime: number,
  deltaX: number,
  containerWidth: number,
  duration: number,
): number {
  if (!Number.isFinite(duration) || duration <= 0) return 0;
  const width = Math.max(120, Number(containerWidth) || 320);
  // One full horizontal drag across the viewer completes one full rotation of the clip.
  const fraction = Number(deltaX || 0) / width;
  const raw = (Number(startTime) || 0) + fraction * duration;
  const wrapped = ((raw % duration) + duration) % duration;
  return Math.round(wrapped * 1000) / 1000;
}
