import type { NextFunction, Request, Response } from "express";
import multer from "multer";
import { env } from "../config/env.js";
import { ApiError } from "../lib/ApiError.js";

/* No video here: videos go from the browser straight to Cloudinary (POST /media/sign, then
   /media/confirm), because buffering one in this server's memory could exhaust a 512MB instance. */
const ALLOWED = [/^image\/(jpeg|png|webp|avif|gif|svg\+xml|heic|heif)$/, /^application\/pdf$/];

const BY_EXTENSION: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  avif: "image/avif",
  gif: "image/gif",
  svg: "image/svg+xml",
  heic: "image/heic",
  heif: "image/heif",
  pdf: "application/pdf",
};

/** Some phones and in-app browsers send no type, or the generic octet-stream: go by the extension then. */
export const fileType = (mimetype: string, name: string) =>
  mimetype && mimetype !== "application/octet-stream" ? mimetype : (BY_EXTENSION[name.split(".").pop()!.toLowerCase()] ?? mimetype);

/**
 * Files are buffered in memory and handed to the storage layer, so swapping
 * local disk for S3/Cloudinary never touches this file.
 */
export const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: env.MAX_UPLOAD_MB * 1024 * 1024, files: 10 },
  fileFilter(_req, file, cb) {
    // Multer hands this same object on, so the corrected type is what gets stored.
    file.mimetype = fileType(file.mimetype, file.originalname);
    if (ALLOWED.some((re) => re.test(file.mimetype))) return cb(null, true);
    if (file.mimetype.startsWith("video/")) {
      return cb(ApiError.badRequest("Videos now upload straight to Cloudinary. Reload the admin and try again."));
    }
    cb(ApiError.badRequest(`Unsupported file type: ${file.mimetype}`));
  },
});

/**
 * Multer holds every file of a request in memory before the handler runs, and
 * the upload to Cloudinary needs one more copy, so the whole request is capped,
 * not just each file: anything over MAX_UPLOAD_MB (+1MB of form overhead) is
 * refused before a byte is read. Worst case ~2x MAX_UPLOAD_MB of memory, which
 * fits a 512MB Render instance at the 100MB default.
 */
export function limitUploadRequest(req: Request, _res: Response, next: NextFunction) {
  const length = Number(req.headers["content-length"]);
  if (!Number.isFinite(length)) return next(new ApiError(411, "Upload size unknown (missing Content-Length)"));
  if (length > (env.MAX_UPLOAD_MB + 1) * 1024 * 1024) {
    return next(new ApiError(413, `Uploads are limited to ${env.MAX_UPLOAD_MB}MB per request`));
  }
  next();
}
