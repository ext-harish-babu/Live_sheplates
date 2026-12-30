import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  MAX_GALLERY_IMAGES,
  buildProductMediaSlides,
  computeScrubTimeFromDrag,
  hasExtendedProductMedia,
  normalizeGalleryImages,
  normalizeSpinVideoUrl,
  validateGalleryImageFile,
  validateProductSpinVideoFile,
} from "../lib/product-media.ts";

const migration = await readFile(
  new URL("../supabase/migrations/20261228000100_product_media_gallery_360.sql", import.meta.url),
  "utf8",
);
const uploadApi = await readFile(
  new URL("../app/api/product-media-upload/route.ts", import.meta.url),
  "utf8",
);
const supabaseLib = await readFile(new URL("../lib/supabase.ts", import.meta.url), "utf8");
const viewerUi = await readFile(new URL("../components/product-media-viewer.tsx", import.meta.url), "utf8");
const appUi = await readFile(new URL("../components/sheplates-v3.tsx", import.meta.url), "utf8");

test("normalizeGalleryImages deduplicates, drops unsafe URLs, parses JSON, and caps at 8", () => {
  const many = Array.from({ length: 12 }, (_, i) => `https://cdn.example.com/a${i}.webp`);
  assert.equal(normalizeGalleryImages(many).length, MAX_GALLERY_IMAGES);
  assert.deepEqual(
    normalizeGalleryImages([
      "https://cdn.example.com/1.jpg",
      "https://cdn.example.com/1.jpg",
      "javascript:alert(1)",
      "",
      "https://cdn.example.com/2.png",
    ]),
    ["https://cdn.example.com/1.jpg", "https://cdn.example.com/2.png"],
  );
  assert.deepEqual(
    normalizeGalleryImages(JSON.stringify(["https://cdn.example.com/x.webp"])),
    ["https://cdn.example.com/x.webp"],
  );
  assert.equal(normalizeSpinVideoUrl("javascript:bad"), undefined);
  assert.equal(
    normalizeSpinVideoUrl("https://cdn.example.com/spin.mp4"),
    "https://cdn.example.com/spin.mp4",
  );
});

test("buildProductMediaSlides orders 360° spin video first, deduplicates main photo, and handles legacy single-image products", () => {
  assert.equal(hasExtendedProductMedia({ imageUrl: "https://cdn.example.com/main.jpg" }), false);
  assert.equal(
    hasExtendedProductMedia({
      imageUrl: "https://cdn.example.com/main.jpg",
      galleryImages: ["https://cdn.example.com/main.jpg"],
    }),
    false,
  );
  assert.equal(
    hasExtendedProductMedia({
      imageUrl: "https://cdn.example.com/main.jpg",
      galleryImages: ["https://cdn.example.com/side.jpg"],
    }),
    true,
  );
  assert.equal(
    hasExtendedProductMedia({
      imageUrl: "https://cdn.example.com/main.jpg",
      spinVideoUrl: "https://cdn.example.com/spin.mp4",
    }),
    true,
  );

  const slides = buildProductMediaSlides({
    imageUrl: "https://cdn.example.com/main.jpg",
    galleryImages: ["https://cdn.example.com/main.jpg", "https://cdn.example.com/top.jpg", "https://cdn.example.com/back.jpg"],
    spinVideoUrl: "https://cdn.example.com/spin.mp4",
  });
  assert.deepEqual(slides, [
    { kind: "video", url: "https://cdn.example.com/spin.mp4", label: "360° Spin" },
    { kind: "image", url: "https://cdn.example.com/main.jpg", label: "Main photo" },
    { kind: "image", url: "https://cdn.example.com/top.jpg", label: "Angle 1" },
    { kind: "image", url: "https://cdn.example.com/back.jpg", label: "Angle 2" },
  ]);
});

test("file validators reject empty, oversized, and unsupported files", () => {
  assert.equal(validateGalleryImageFile({ name: "a.png", type: "image/png", size: 0 }).ok, false);
  assert.equal(validateGalleryImageFile({ name: "a.png", type: "image/png", size: 11 * 1024 * 1024 }).ok, false);
  assert.equal(validateGalleryImageFile({ name: "a.pdf", type: "application/pdf", size: 1024 }).ok, false);
  assert.equal(validateGalleryImageFile({ name: "a.webp", type: "image/webp", size: 1024 }).ok, true);

  assert.equal(validateProductSpinVideoFile({ name: "s.mp4", type: "video/mp4", size: 0 }).ok, false);
  assert.equal(validateProductSpinVideoFile({ name: "s.mp4", type: "video/mp4", size: 21 * 1024 * 1024 }).ok, false);
  assert.equal(validateProductSpinVideoFile({ name: "s.avi", type: "video/x-msvideo", size: 1024 }).ok, false);
  assert.equal(validateProductSpinVideoFile({ name: "s.mp4", type: "video/mp4", size: 5 * 1024 * 1024 }).ok, true);
  assert.equal(validateProductSpinVideoFile({ name: "s.mov", type: "video/quicktime", size: 2 * 1024 * 1024 }).ok, true);
});

test("computeScrubTimeFromDrag wraps continuously forward and backward around duration", () => {
  assert.equal(computeScrubTimeFromDrag(0, 100, 400, 8), 2);
  assert.equal(computeScrubTimeFromDrag(7, 100, 400, 8), 1);
  assert.equal(computeScrubTimeFromDrag(1, -100, 400, 8), 7);
  assert.equal(computeScrubTimeFromDrag(2, 50, 400, 0), 0);
});

test("Migration, upload API, backward-compatible Supabase fallbacks, and Vendor/Customer UI are wired", () => {
  assert.match(migration, /ADD COLUMN IF NOT EXISTS gallery_images jsonb NOT NULL DEFAULT '\[\]'::jsonb/i);
  assert.match(migration, /ADD COLUMN IF NOT EXISTS spin_video_url text/i);
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.product_media_details/i);
  assert.match(migration, /'gallery_images'/i);
  assert.match(migration, /'spin_video_url'/i);

  assert.match(uploadApi, /product-media/);
  assert.match(uploadApi, /createSignedUploadUrl/);
  assert.match(uploadApi, /staffGuard\(caller, \{ module: "item_pricing", need: "write" \}\)/);
  assert.match(uploadApi, /This media belongs to another store/);

  assert.match(supabaseLib, /product_media_details/);
  assert.match(supabaseLib, /action=product_media/);
  assert.match(supabaseLib, /export async function uploadLiveProductMedia/);
  assert.match(supabaseLib, /uploadToSignedUrl/);
  assert.match(supabaseLib, /gallery_images\|spin_video_url/);

  assert.match(viewerUi, /ProductMediaViewer/);
  assert.match(viewerUi, /product-spin-video-stage/);
  assert.match(viewerUi, /computeScrubTimeFromDrag/);

  assert.match(appUi, /Extra angles · optional/);
  assert.match(appUi, /360° spin video · optional/);
  assert.match(appUi, /<ProductMediaViewer/);
  assert.match(appUi, /<ProductSpinPreviewCard/);
});
