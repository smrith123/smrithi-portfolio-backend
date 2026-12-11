# Smrithi Portfolio · Backend

REST API, database, authentication and media handling for the Smrithi portfolio.
It serves the public website (`smrithi-portfolio-frontend`, port 3000) and the
admin panel (`smrithi-portfolio-admin`, port 3001).

## Running it

```bash
cp .env.example .env     # then fill in MONGODB_URL, the CLOUDINARY_* keys and JWT_SECRET
npm install
npm run seed             # loads the current site content
npm run dev              # http://localhost:5000
```

`npm run seed` copies the client's images out of the frontend's `public/assets`
into the media library and fills every section with the content the site shipped
with, so the API returns exactly what the static frontend rendered. It is safe to
re-run: existing sections are left alone unless you pass `-- --force`.

| Script | What it does |
| --- | --- |
| `npm run dev` | Development server with reload |
| `npm run build` / `npm start` | Compile to `dist/` and run it |
| `npm run seed` | Load the initial content |
| `npm run migrate:media` | One-off: move any leftover `./uploads` files to Cloudinary and rewrite the stored URLs |
| `npm run migrate:platform-headings` | One-off: give each platform its own small label and heading, copied from the old shared pair. Add `-- --dry-run` to preview. Already applied to the Atlas database; run it once on any other database restored from before 2026-09-18 |
| `npm test` | Content schema and filename tests |
| `npm run typecheck` | Types only |

## Environment

| Variable | Notes |
| --- | --- |
| `PORT` | Defaults to 5000 |
| `NODE_ENV` | `development`, `test` or `production`. `production` on Render: internal error messages are hidden and `CORS_ORIGIN` becomes required |
| `MONGODB_URL` | MongoDB Atlas connection string, **including the database name** in the path — without it Mongoose connects to `test`. Required |
| `JWT_SECRET` | At least 32 characters; the `.env.example` placeholder is refused. Required. Changing it signs everyone out. Generate with `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"` |
| `JWT_EXPIRES_IN` | Session length, default `7d` |
| `FROM_NAME` | Service name in the startup log |
| `CORS_ORIGIN` | The public site's and the admin's origins, exact, comma-separated (a trailing slash is tolerated). Required in production. Other origins get no CORS headers, so browsers block them |
| `FRONTEND_URL`, `ADMIN_URL` | Informational only, not read by the API |
| `FRONTEND_REVALIDATE_URL`, `REVALIDATE_SECRET` | The public site's `/api/revalidate` endpoint and the secret shared with it. After every admin change (section saves, uploads, deletes, edits) the API calls it, so the next page view shows the change, and the response says whether that worked (`revalidated`). Unset, the site falls back to its 10-second timer (and a change can take two refreshes); in production the API warns about this at startup |
| `PUBLIC_API_URL` | Absolute URL the API is reachable at |
| `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | Media host. All three required — the server refuses to boot without them |
| `MAX_UPLOAD_MB` | Largest upload request through the API (images and PDFs, all files together), default 100. Larger requests are refused before they are read. Videos never pass through the API (see Media storage). Cloudinary's free plan also caps images and PDFs at 10MB and video at 100MB |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME` | The one admin account, overriding the development defaults in `src/config/admin.ts`. `ADMIN_PASSWORD` is **required in production**: the API refuses to start without it, so the live password is never in a committed file. Changing it signs out every session |

## Structure

```
src/
  config/      environment validation, the admin credentials, database connection
  content/     the section schemas and the site's initial content
  models/      Section, Media, ContactSubmission
  services/    content, media and auth logic
  controllers/ request handling
  routes/      public, auth and admin routers
  middleware/  auth, uploads, rate limiting, errors
  lib/         storage and error helpers
```

### Why one `Section` model

Every editable block of the site is one document in `sections`, keyed by name
(`home.hero`, `works.self-content`, ...). Its shape is guaranteed by that key's
zod schema in `src/content/schemas.ts`, which mirrors the frontend's
`src/types/content.ts` exactly. Adding an editable field means adding it to that
schema and to the admin form, and nothing else. `home.projects`, `home.brands`
and `home.media` also carry `visible` (default `true`, so content saved before
the flag existed stays shown); the frontend skips a section whose value is
`false`, and the admin sets it from each section's Visibility panel. Media and contact submissions have their own
collections because they have their own lifecycles; the admin account is not in
the database at all (see Authentication).

## API

Public, no authentication:

| Method | Path | Returns |
| --- | --- | --- |
| `GET` | `/api/health` | `200` with `db: "connected"`, or `503` while the database is unreachable. Render's health check |
| `GET` | `/api/public/home` | The whole home page, shaped like the frontend's `HomeContent` |
| `GET` | `/api/public/content-page` | The `/content` split page |
| `GET` | `/api/public/works/:slug` | `professional-work` or `self-content` |
| `POST` | `/api/public/contact` | Stores a contact form submission. Five per hour per IP |

Authentication:

| Method | Path | |
| --- | --- | --- |
| `POST` | `/api/auth/login` | Returns a JWT |
| `GET` | `/api/auth/me` | The signed-in admin |

Admin, bearer token required on all of them:

| Method | Path | |
| --- | --- | --- |
| `GET` | `/api/admin/overview` | Dashboard counts and recent messages |
| `GET` | `/api/admin/sections` | Every section and when it was last edited |
| `GET` `PUT` | `/api/admin/sections/:key` | Read and replace one section |
| `GET` `POST` | `/api/admin/media` | List, and upload images and PDFs |
| `POST` | `/api/admin/media/sign` | A signed Cloudinary upload for one video (`filename`, `folder`) |
| `POST` | `/api/admin/media/confirm` | Adds a video uploaded with that signature to the library (`publicId`, `originalName`, `folder`), after checking it with Cloudinary |
| `PATCH` `DELETE` | `/api/admin/media/:id` | Alt text, delete |
| `GET` | `/api/admin/submissions` | Filter by `status`, search with `q` |
| `PATCH` `DELETE` | `/api/admin/submissions/:id` | Change status, delete |

Every request that changes something (all but `GET` and `media/sign`) also returns `revalidated`: whether the live site confirmed the refresh.

Uploaded files are served by Cloudinary, not by this API.

## Authentication

One admin account, defined in `src/config/admin.ts` and overridden by
`ADMIN_EMAIL` / `ADMIN_PASSWORD` / `ADMIN_NAME`. There is no sign-up, no second
account, no password reset and no account in the database — changing who can
sign in means changing those values and restarting the API.

`POST /api/auth/login` compares both fields against that configuration in
constant time and returns a JWT. Every token carries a fingerprint of the
password it was issued under, keyed with `JWT_SECRET`, and `requireAuth` checks
it on every request, so changing `ADMIN_PASSWORD` immediately invalidates every
token already issued. Sign-in attempts are not rate limited, at the client's
request; failed attempts are logged.

## Media storage

Uploads go straight to Cloudinary from memory and the absolute `secure_url` is
what gets stored on the media document and inside the section content. Everything
that talks to Cloudinary is in `src/lib/storage.ts` — two signed REST calls, no
SDK — so moving to S3 means reimplementing `saveFile` and `deleteFile` and
nothing else.

Uploads go to the upload endpoint for the file's type (`image`, `video` or `raw`), so a file whose content does not match its declared type is refused by Cloudinary.

Videos skip the API: a free Render instance has 512MB of memory, and a video buffered in it could exhaust that. The admin asks `POST /api/admin/media/sign` for a signature, uploads the video from the browser straight to Cloudinary in 20MB chunks, then calls `POST /api/admin/media/confirm`, which looks the video up with Cloudinary's Admin API and stores what Cloudinary reports (URL, size, dimensions), never what the browser claims. The allowed formats (mp4, webm, mov) are part of the signature, so Cloudinary enforces them, and the signature expires after an hour. The multipart endpoint refuses videos.

`deleteFile` needs the file's mime type as well as its key: Cloudinary keeps
PDFs under the `image` resource type and only video under `video`, and a destroy
with the wrong resource type silently does nothing.

Nothing is written to the API server's disk any more, so the API is free to run
on a host with an ephemeral filesystem.

## Deploying to Render

`render.yaml` is a Render Blueprint for this API (Dashboard → Blueprints → New
Blueprint Instance). To set the service up by hand instead, use the same values:

| Setting | Value |
| --- | --- |
| Runtime | Node, version from `engines` (24.x) |
| Build command | `npm ci --include=dev && npm run build`. TypeScript is a dev dependency and `NODE_ENV=production` would otherwise skip it |
| Start command | `npm start` |
| Health check path | `/api/health` |
| Instance | Free sleeps after 15 idle minutes and takes about a minute to wake. Starter stays awake |

Environment: `NODE_ENV=production`, `MONGODB_URL`, `JWT_SECRET`, `CORS_ORIGIN`,
`PUBLIC_API_URL`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `FRONTEND_REVALIDATE_URL`,
`REVALIDATE_SECRET` and the three `CLOUDINARY_*` keys. The Blueprint generates `JWT_SECRET` and asks for the rest.

Before the first deploy:

- MongoDB Atlas → Network Access must allow the service's outbound IP ranges
  (Render dashboard → the service → Connect → Outbound), or `0.0.0.0/0`, which
  leaves the database user's password as the only protection.
- Cloudinary → Settings → Security → "Allow delivery of PDF and ZIP files" must
  be on, or the CV link returns 401.
- The Atlas database is already seeded. Only run `npm run seed` against a new,
  empty database.

Changing the admin password means changing `ADMIN_PASSWORD` in the Render
dashboard and letting it redeploy; every existing session is signed out. Failed
sign-ins are logged as `[auth] failed sign-in for <email> from <ip>`.
