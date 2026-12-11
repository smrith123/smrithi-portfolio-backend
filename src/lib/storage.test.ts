import assert from "node:assert/strict";
import { test } from "node:test";

/* Set before importing storage: config/env.ts validates process.env on import. The secret
   is the one in Cloudinary's own signature example, so the first test checks against them. */
Object.assign(process.env, {
  NODE_ENV: "test",
  MONGODB_URL: "mongodb://127.0.0.1:27017/unused",
  CLOUDINARY_CLOUD_NAME: "demo",
  CLOUDINARY_API_KEY: "key",
  CLOUDINARY_API_SECRET: "abcd",
  JWT_SECRET: "test-secret-that-is-long-enough-to-pass",
});

const { saveFile, sign, videoUploadParams } = await import("./storage.js");
const { fileType } = await import("../middleware/upload.js");

test("signs requests the way Cloudinary documents", () => {
  const params = { eager: "w_400,h_300,c_pad|w_260,h_200,c_crop", public_id: "sample_image", timestamp: "1315060510" };
  assert.equal(sign(params), "bfd09f95f331f558cbd1320e67aa8d488770583e");
});

test("a direct video upload is signed exactly as the browser sends it", () => {
  const { uploadUrl, params } = videoUploadParams("My Reel (final).MOV", "media");
  assert.equal(uploadUrl, "https://api.cloudinary.com/v1_1/demo/video/upload");
  const { api_key, signature, ...signed } = params;
  assert.equal(api_key, "key");
  assert.equal(signature, sign(signed));
  // Cloudinary refuses other formats because the list is inside the signature.
  assert.equal(signed.allowed_formats, "mp4,webm,mov");
  // The website plays this H.264 copy (admin and frontend playableVideo() build the same URL).
  assert.equal(signed.eager, "vc_h264/mp4");
  assert.equal(signed.eager_async, "true");
  assert.equal(signed.folder, "media");
  assert.match(signed.public_id, /^my-reel-final-[0-9a-f]{8}$/);
});

test("a file sent without a type, or as octet-stream, is typed by its extension", () => {
  assert.equal(fileType("", "IMG_0042.HEIC"), "image/heic");
  assert.equal(fileType("application/octet-stream", "photo.jpeg"), "image/jpeg");
  assert.equal(fileType("application/octet-stream", "cv.pdf"), "application/pdf");
  assert.equal(fileType("image/png", "photo.jpg"), "image/png");
  assert.equal(fileType("application/octet-stream", "setup.exe"), "application/octet-stream");
});

test("a HEIC photo is stored with a .jpg URL, so Cloudinary serves every browser a JPEG", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ secure_url: "https://res.cloudinary.com/demo/image/upload/v1/media/img-1.heic", public_id: "media/img-1", width: 4032, height: 3024 }),
  );
  const stored = await saveFile(Buffer.from("x"), "IMG_0042.HEIC", "media", "image/heic");
  assert.equal(stored.url, "https://res.cloudinary.com/demo/image/upload/v1/media/img-1.jpg");
});
