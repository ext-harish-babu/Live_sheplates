import { test } from "node:test";
import assert from "node:assert/strict";
import { storeCampaignPoster } from "../lib/campaign-poster.ts";

const poster = { bytes: new Uint8Array([1]), contentType: "image/png" };

test("missing poster bucket is created privately and the upload retried once", async () => {
  let attempts = 0;
  const bucket = { upload: async () => ({ error: attempts++ ? null : new Error("Bucket not found") }) };
  const storage = {
    from: () => bucket,
    createBucket: async (name, config) => {
      assert.equal(name, "campaign-posters");
      assert.deepEqual(config, { public: false, fileSizeLimit: 2097152, allowedMimeTypes: ["image/jpeg", "image/png", "image/webp"] });
      return { error: null };
    },
  };
  assert.equal(await storeCampaignPoster(storage, "requests/test.png", poster), bucket);
  assert.equal(attempts, 2);
});

test("an unrelated upload error is propagated without creating storage", async () => {
  const storage = { from: () => ({ upload: async () => ({ error: new Error("Permission denied") }) }) };
  await assert.rejects(storeCampaignPoster(storage, "admin/test.png", poster), /Permission denied/);
});
