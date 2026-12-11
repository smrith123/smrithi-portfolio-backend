import type { Request, Response } from "express";
import { z } from "zod";
import { ApiError } from "../lib/ApiError.js";
import { Media } from "../models/Media.js";
import { revalidateSite } from "../lib/revalidate.js";
import { videoUploadParams } from "../lib/storage.js";
import { createMedia, deleteMedia, listMedia, registerVideo } from "../services/media.service.js";

/* Every change here tells the public site to refresh, as a section save does, and the reply says
   whether the site confirmed it (`revalidated`). Signing a video upload changes nothing, so it doesn't. */

/** Folder names become Cloudinary paths: letters, digits and dashes only. */
const folderOf = (value: unknown) => (typeof value === "string" && /^[a-z0-9][a-z0-9-]{0,39}$/i.test(value) ? value : "media");

const query = z.object({
  kind: z.enum(["image", "video", "document"]).optional(),
  folder: z.string().trim().optional(),
  page: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().positive().optional(),
});

export async function list(req: Request, res: Response) {
  const parsed = query.safeParse(req.query);
  if (!parsed.success) throw ApiError.badRequest("Invalid query", parsed.error.issues);
  res.json(await listMedia(parsed.data));
}

export async function upload(req: Request, res: Response) {
  const files = (req.files as Express.Multer.File[] | undefined) ?? (req.file ? [req.file] : []);
  if (!files.length) throw ApiError.badRequest("No file was uploaded");

  const folder = folderOf(req.body?.folder);
  const alt = typeof req.body?.alt === "string" ? req.body.alt.slice(0, 300) : undefined;
  const items = [];
  for (const file of files) items.push(await createMedia(file, folder, alt));
  res.status(201).json({ items, revalidated: await revalidateSite() });
}

const signInput = z.object({ filename: z.string().trim().min(1).max(300), folder: z.unknown().optional() });

/** Step 1 of a video upload: a signature for the browser to upload straight to Cloudinary. */
export function signVideo(req: Request, res: Response) {
  const parsed = signInput.safeParse(req.body);
  if (!parsed.success) throw ApiError.badRequest("Invalid upload request", parsed.error.issues);
  res.json(videoUploadParams(parsed.data.filename, folderOf(parsed.data.folder)));
}

const confirmInput = z.object({
  // Path segments of letters, digits, _ and -: it goes into a Cloudinary Admin API URL.
  publicId: z.string().max(255).regex(/^[a-z0-9][\w-]*(\/[a-z0-9][\w-]*)*$/i),
  originalName: z.string().trim().min(1).max(300),
  folder: z.unknown().optional(),
  alt: z.string().max(300).optional(),
});

/** Step 2 of a video upload: checks the finished upload with Cloudinary and adds it to the library. */
export async function confirmVideo(req: Request, res: Response) {
  const parsed = confirmInput.safeParse(req.body);
  if (!parsed.success) throw ApiError.badRequest("Invalid upload confirmation", parsed.error.issues);
  const { publicId, originalName, folder, alt } = parsed.data;
  const item = await registerVideo(publicId, originalName, folderOf(folder), alt);
  res.status(201).json({ item, revalidated: await revalidateSite() });
}

export async function update(req: Request, res: Response) {
  const alt = z.object({ alt: z.string().max(300) }).safeParse(req.body);
  if (!alt.success) throw ApiError.badRequest("Invalid alt text", alt.error.issues);
  const doc = await Media.findByIdAndUpdate(req.params.id, { alt: alt.data.alt }, { returnDocument: "after" }).lean();
  if (!doc) throw ApiError.notFound("Media not found");
  res.json({ ...doc, revalidated: await revalidateSite() });
}

export async function remove(req: Request, res: Response) {
  await deleteMedia(String(req.params.id));
  res.json({ ok: true, revalidated: await revalidateSite() });
}
