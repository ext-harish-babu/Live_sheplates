import type { SupabaseClient } from "@supabase/supabase-js";

export const POSTER_LIMIT = 2 * 1024 * 1024;
export const POSTER_BUCKET = "campaign-posters";
export const POSTER_TYPES = ["image/jpeg", "image/png", "image/webp"];

export function posterMime(bytes: Uint8Array) {
  const matches = (...signature: number[]) => signature.every((byte, i) => bytes[i] === byte);
  if (matches(255, 216, 255)) return "image/jpeg";
  if (matches(137, 80, 78, 71, 13, 10, 26, 10)) return "image/png";
  if (matches(82, 73, 70, 70) && String.fromCharCode(...bytes.slice(8, 12)) === "WEBP") return "image/webp";
  return null;
}

/** Called only by the commerce route with its server-side storage client. */
export async function storeCampaignPoster(storage: SupabaseClient["storage"], path: string, poster: { bytes: Uint8Array; contentType: string }) {
  const bucket = storage.from(POSTER_BUCKET);
  const upload = () => bucket.upload(path, poster.bytes, { contentType: poster.contentType });
  let result = await upload();
  if (result.error && /bucket not found/i.test(result.error.message)) {
    const created = await storage.createBucket(POSTER_BUCKET, {
      public: false,
      fileSizeLimit: POSTER_LIMIT,
      allowedMimeTypes: POSTER_TYPES,
    });
    // Another request may have created it between the failed upload and this one.
    if (created.error) {
      const existing = await storage.getBucket(POSTER_BUCKET);
      if (!existing.data || existing.data.public) throw created.error;
    }
    result = await upload();
  }
  if (result.error) throw result.error;
  return bucket;
}
