import { createHash, randomUUID } from "node:crypto";
import { env } from "../config/env.js";
import { ApiError } from "./ApiError.js";
import { slugifyFilename } from "./filename.js";

export interface StoredFile {
  /** Absolute URL the frontend renders. */
  url: string;
  /** Cloudinary public_id — the only thing delete needs. */
  key: string;
  width?: number;
  height?: number;
}

export { slugifyFilename } from "./filename.js";

/** Cloudinary stores PDFs under the `image` resource type; only video differs. */
function resourceType(mimeType: string): "image" | "video" {
  return mimeType.startsWith("video/") ? "video" : "image";
}

/** Cloudinary request signature: sha1 of the sorted params plus the secret. */
export function sign(params: Record<string, string>): string {
  return createHash("sha1")
    .update(
      Object.keys(params)
        .sort()
        .map((k) => `${k}=${params[k]}`)
        .join("&") + env.CLOUDINARY_API_SECRET,
    )
    .digest("hex");
}

const timestamp = () => String(Math.floor(Date.now() / 1000));

/** Signed Cloudinary call. */
async function call(
  endpoint: string,
  params: Record<string, string>,
  file?: { buffer: Buffer; name: string },
): Promise<Record<string, any>> {
  const signed: Record<string, string> = { ...params, timestamp: timestamp() };

  const form = new FormData();
  for (const [k, v] of Object.entries(signed)) form.append(k, v);
  form.append("api_key", env.CLOUDINARY_API_KEY);
  form.append("signature", sign(signed));
  // Blob copies the bytes once; wrapping the buffer in a Uint8Array first would copy them twice.
  if (file) form.append("file", new Blob([file.buffer as Uint8Array<ArrayBuffer>]), file.name);

  const res = await fetch(`https://api.cloudinary.com/v1_1/${env.CLOUDINARY_CLOUD_NAME}/${endpoint}`, {
    method: "POST",
    body: form,
    // A stalled upload would otherwise hold its buffer in memory indefinitely.
    signal: AbortSignal.timeout(5 * 60_000),
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, any>;
  if (!res.ok) {
    const reason = body?.error?.message ?? `HTTP ${res.status}`;
    // 4xx is the uploader's fault — too large, wrong format — so say so plainly.
    if (res.status < 500) throw ApiError.badRequest(`Cloudinary rejected the file: ${reason}`);
    throw new Error(`Cloudinary ${endpoint} failed: ${reason}`);
  }
  return body;
}

/**
 * Cloudinary storage. Everything that touches the media host lives here, so
 * moving to S3 later means reimplementing these two functions.
 */
export async function saveFile(buffer: Buffer, originalName: string, folder = "media", mimeType = "image/*"): Promise<StoredFile> {
  // The resource type follows the declared MIME type (not "auto"), so Cloudinary itself rejects a
  // file that is not the image or video it claims to be, and deleteFile() later finds it again.
  const body = await call(
    `${resourceType(mimeType)}/upload`,
    { folder, public_id: `${slugifyFilename(originalName)}-${randomUUID().slice(0, 8)}` },
    { buffer, name: originalName },
  );
  // Only Safari shows HEIC: the .jpg extension has Cloudinary deliver the same photo as a JPEG.
  const url = String(body.secure_url).replace(/\.hei[cf]$/i, ".jpg");
  return { url, key: body.public_id, width: body.width, height: body.height };
}

/** The H.264 MP4 copy of each video, the one the website plays: Chrome and Firefox can't play an iPhone's HEVC. */
export const PLAYABLE_VIDEO = "vc_h264/mp4";

/**
 * What the admin needs to upload a video straight from the browser to Cloudinary, so the
 * file never passes through this API (or its memory). The formats are part of the signature,
 * so Cloudinary itself refuses anything else; it also refuses the signature after an hour.
 */
export function videoUploadParams(originalName: string, folder: string) {
  const params = {
    allowed_formats: "mp4,webm,mov",
    // Made in the background straight after the upload: a large video can't be converted on first view.
    eager: PLAYABLE_VIDEO,
    eager_async: "true",
    folder,
    public_id: `${slugifyFilename(originalName)}-${randomUUID().slice(0, 8)}`,
    timestamp: timestamp(),
  };
  return {
    uploadUrl: `https://api.cloudinary.com/v1_1/${env.CLOUDINARY_CLOUD_NAME}/video/upload`,
    params: { ...params, api_key: env.CLOUDINARY_API_KEY, signature: sign(params) },
  };
}

/** A stored video as Cloudinary itself reports it (Admin API), or null when it has none by that id. */
export async function findVideo(publicId: string): Promise<(StoredFile & { bytes: number; format: string }) | null> {
  const path = publicId.split("/").map(encodeURIComponent).join("/");
  const res = await fetch(`https://api.cloudinary.com/v1_1/${env.CLOUDINARY_CLOUD_NAME}/resources/video/upload/${path}`, {
    headers: { Authorization: `Basic ${Buffer.from(`${env.CLOUDINARY_API_KEY}:${env.CLOUDINARY_API_SECRET}`).toString("base64")}` },
    signal: AbortSignal.timeout(30_000),
  });
  if (res.status === 404) return null;
  const body = (await res.json().catch(() => ({}))) as Record<string, any>;
  if (!res.ok) throw new Error(`Cloudinary lookup failed: ${body?.error?.message ?? `HTTP ${res.status}`}`);
  return { url: body.secure_url, key: body.public_id, width: body.width, height: body.height, bytes: body.bytes, format: body.format };
}

/** `mimeType` picks the resource type; deleting with the wrong one silently no-ops. */
export async function deleteFile(key: string, mimeType = "image/*"): Promise<void> {
  const body = await call(`${resourceType(mimeType)}/destroy`, { public_id: key, invalidate: "true" });
  if (body.result !== "ok") console.warn(`[storage] Cloudinary had nothing to delete for ${key} (${body.result})`);
}
