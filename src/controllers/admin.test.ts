import assert from "node:assert/strict";
import { test } from "node:test";

/* Set before importing: config/env.ts validates process.env on import. */
Object.assign(process.env, {
  NODE_ENV: "test",
  MONGODB_URL: "mongodb://127.0.0.1:27017/unused",
  CLOUDINARY_CLOUD_NAME: "demo",
  CLOUDINARY_API_KEY: "key",
  CLOUDINARY_API_SECRET: "abcd",
  JWT_SECRET: "test-secret-that-is-long-enough-to-pass",
  FRONTEND_REVALIDATE_URL: "https://site.test/api/revalidate",
  REVALIDATE_SECRET: "a-revalidate-secret-for-tests-only-123",
});

const media = await import("./media.controller.js");
const submissions = await import("./submissions.controller.js");
const sections = await import("./sections.controller.js");
const { buildDefaults, seedAssets } = await import("../content/defaults.js");
const { Media } = await import("../models/Media.js");
const { Section } = await import("../models/Section.js");
const { ContactSubmission } = await import("../models/ContactSubmission.js");

const lean = (value: unknown) => ({ lean: async () => value, select: () => ({ lean: async () => value }) });
/** Runs a handler and returns what it sent. */
async function call(handler: (req: any, res: any) => unknown, req: Record<string, unknown>) {
  let sent: any;
  const res = { status: () => res, json: (body: unknown) => (sent = body) };
  await handler({ params: {}, body: {}, ...req }, res);
  return sent;
}

test("every admin change refreshes the site and reports whether it confirmed", async (t) => {
  let site = "ok";
  const refreshes: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url === process.env.FRONTEND_REVALIDATE_URL) {
      refreshes.push(url);
      return new Response(null, { status: site === "ok" ? 200 : 503 });
    }
    // Cloudinary: an upload, a video lookup or a delete
    return Response.json({ secure_url: "https://res.cloudinary.com/demo/x.mp4", public_id: "media/x", format: "mp4", bytes: 5, result: "ok" });
  });
  t.mock.method(Media, "create", async (doc: object) => doc);
  t.mock.method(Media, "findOne", () => lean(null));
  t.mock.method(Media, "findByIdAndUpdate", () => lean({ _id: "m1", alt: "new" }));
  t.mock.method(Media, "findById", async () => ({ url: "https://res.cloudinary.com/demo/old.png", key: "media/old", mimeType: "image/png", deleteOne: async () => {} }));
  t.mock.method(Section, "find", () => lean([]));
  t.mock.method(Section, "findOneAndUpdate", (_q: unknown, update: object) => lean({ key: "site.nav", ...update }));
  t.mock.method(ContactSubmission, "findByIdAndUpdate", () => lean({ _id: "s1", status: "read" }));
  t.mock.method(ContactSubmission, "findByIdAndDelete", () => lean({ _id: "s1" }));

  const file = { buffer: Buffer.from("x"), originalname: "a.png", mimetype: "image/png", size: 1 };
  const nav = buildDefaults(Object.fromEntries(Object.keys(seedAssets).map((n) => [n, `https://cdn.test/${n}.png`])) as never)["site.nav"];
  const changes = {
    "save a section": () => call(sections.update, { params: { key: "site.nav" }, body: { data: nav } }),
    "upload images": () => call(media.upload, { files: [file] }),
    "confirm a video": () => call(media.confirmVideo, { body: { publicId: "media/clip-1", originalName: "clip.mov" } }),
    "edit alt text": () => call(media.update, { params: { id: "m1" }, body: { alt: "new" } }),
    "delete a file": () => call(media.remove, { params: { id: "m1" } }),
    "mark a message read": () => call(submissions.update, { params: { id: "s1" }, body: { status: "read" } }),
    "delete a message": () => call(submissions.remove, { params: { id: "s1" } }),
  };
  for (const [name, change] of Object.entries(changes)) {
    site = "ok";
    assert.equal((await change()).revalidated, true, `${name}: site confirmed`);
    site = "down";
    assert.equal((await change()).revalidated, false, `${name}: site didn't confirm`);
  }
  assert.equal(refreshes.length, Object.keys(changes).length * 2);
  // Signing a video upload changes nothing, so it doesn't refresh the site.
  await call(media.signVideo, { body: { filename: "clip.mov" } });
  assert.equal(refreshes.length, Object.keys(changes).length * 2);
});
