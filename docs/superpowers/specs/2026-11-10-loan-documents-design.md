# Loan Document Management — Design Spec

**Date:** 2026-11-10
**Author:** Ayyappan Finance

---

## 1. Purpose

Each loan (Ayyappan Solo, Joint, External) gets a Documents section on its loan detail page where Ayyappan can upload, preview, download, and delete attachments — agreements, cheque scans, borrower ID, etc. Images and PDFs are automatically compressed server-side before storage to minimize Supabase Storage usage, without sacrificing readability of financial details (amounts, dates, cheque numbers, signatures).

This is a new feature — no prior document management code, schema, or Supabase Storage integration exists in this codebase.

## 2. Scope

**In scope:**
- One new DB table: `loan_documents` (metadata only; files live in Supabase Storage)
- Upload / list / preview / download / delete, scoped per loan, for all three loan types
- Automatic image compression (resize + WebP re-encode) and safe/lossless PDF optimization
- Private Supabase Storage bucket, accessed only via short-lived signed URLs
- Server-side MIME sniffing (magic bytes, not just claimed Content-Type), size limit, filename safety

**Out of scope (do not build):**
- A standalone document-management app/page — this lives inside the existing loan detail page
- Manual compression quality sliders or settings
- Multi-user / Employee / Admin permission matrix (does not exist in this codebase — see §6)
- Any change to loan amounts, installments, receipts, cheque statuses, or cash movements
- Deep PDF image re-compression (e.g. Ghostscript/ImageMagick shelling out) — too heavy/unreliable per the request; PDF optimization here is safe and lossless only (see §4.2)
- Orphan-file cleanup cron/sweep job for storage objects left behind by a failed delete (noted as a known, acceptable gap — see §5.4)

## 3. Data Model

### 3.1 `loan_documents` table

| Column | Type | Notes |
|---|---|---|
| `id` | UUID PK | Server-generated; also used as the storage object's filename stem (never derived from user input) |
| `account_id` | UUID FK → accounts | The loan this document belongs to |
| `category` | TEXT | `AGREEMENT`, `CHEQUE`, `BORROWER_DOCUMENT`, or `OTHER` (default) |
| `original_filename` | TEXT | User-supplied name, for display only — never used to build a storage path or written to disk |
| `storage_path` | TEXT UNIQUE | `{account_id}/{id}.{ext}` inside the bucket; `ext` derived from the **final stored** MIME type |
| `mime_type` | TEXT | Final stored MIME type (post-compression) |
| `original_size_bytes` | INT | Size as uploaded |
| `stored_size_bytes` | INT | Size actually written to storage |
| `uploaded_by` | UUID FK → users | |
| `created_at` | TEXT (ISO timestamp) | |

Indexed on `account_id`. Relations added: `accounts.documents`, `users.uploaded_documents`.

No columns on `accounts`, `installments`, `cheques`, `receipts`, or `cash_*` tables are touched.

## 4. Compression

### 4.1 Images (JPG/JPEG/PNG/WebP in)

Pipeline (`src/domain/document-processing.ts`, pure function, no I/O):
1. Auto-orient from EXIF (`sharp().rotate()` with no args), then strip EXIF.
2. Resize so the longest side is ≤ 2000px, `fit: 'inside'`, `withoutEnlargement: true` (never upscale).
3. Encode to WebP at quality 85 (single fixed pass — no iterative "search for target size" logic, which is what the spec's "never save heavily blurred" and "no quality sliders" requirements rule out).
4. If the WebP result is **not smaller** than the original bytes, keep the original buffer and MIME type unchanged.
5. Any processing exception → fall back to the original buffer/MIME type; the upload still succeeds.

### 4.2 PDFs

Pipeline:
1. Scan the raw bytes for a digital-signature marker (`/Type /Sig` / `/ByteRange` in a `/AcroForm`). If found, skip optimization entirely — store the original. Re-saving could invalidate the signature.
2. Otherwise, load with `pdf-lib` and re-save with `useObjectStreams: true`. This is a lossless, structural optimization (object/xref stream compression and de-duplication) — it does not touch page content streams, so text stays selectable, layout is untouched, and pages are never rasterized. It does **not** recompress images embedded inside the PDF; a heavier tool (e.g. Ghostscript) could, but the spec explicitly asks to avoid unreliable/heavy PDF tooling, so this is the deliberate ceiling.
3. If the result is not smaller, or `pdf-lib` throws (encrypted, malformed, page count absurdly high as a cheap corruption/bomb guard), keep the original bytes.

### 4.3 Library choices

Inspected existing dependencies first (`finance/package.json`): only `@prisma/*`, `pg`, `dotenv` — nothing for images, PDFs, or multipart parsing. New dependencies, chosen for being the lightest reliable option for each job:
- `sharp` — image resize/encode (native prebuilt binaries, de facto standard, built-in pixel-count guard against decompression bombs)
- `pdf-lib` — pure JS, no native/shelled-out binary, safe for the lossless-only operation above
- `busboy` — streaming multipart/form-data parser with a hard `fileSize` limit (hand-rolling multipart parsing is a security footgun; this is a small, dependency-free, widely used package)
- `file-type` — magic-byte MIME sniffing, so a renamed `.exe` claiming `image/png` is rejected regardless of its `Content-Type` header or extension

No Supabase SDK is added. The server already only needs three Storage REST calls (upload, sign, delete); these are made with the built-in `fetch` using the service-role key, in a new `src/document-storage.ts`, avoiding a whole SDK dependency for three HTTP calls.

## 5. Storage & API

### 5.1 Bucket & path

One private bucket (name from `FINFAM_DOCUMENTS_BUCKET` env var, default `loan-documents`). Object path: `{account_id}/{document_id}.{ext}` — both path segments are server-generated UUIDs, so path traversal and filename-injection are structurally impossible; `original_filename` never touches the path.

### 5.2 New env vars (`.env.example`)

```
SUPABASE_URL=
SUPABASE_SERVICE_ROLE_KEY=
FINFAM_DOCUMENTS_BUCKET=loan-documents
FINFAM_MAX_DOCUMENT_MB=10
```

### 5.3 Routes

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/accounts/:id/documents` | Upload (multipart), compress, store, record metadata |
| GET | `/api/accounts/:id/documents` | List metadata for a loan |
| GET | `/api/accounts/:id/documents/:docId/url?mode=preview\|download` | Short-lived (60s) signed URL + metadata |
| DELETE | `/api/accounts/:id/documents/:docId` | Delete metadata + storage object |

All require the existing session auth; all mutating routes require `x-csrf-token` and `idempotency-key` like every other write route in this app.

### 5.4 Ordering & failure handling

- **Upload:** compress → upload bytes to Storage → insert DB row. If the DB insert fails after a successful Storage upload, best-effort delete the just-uploaded object (log if that also fails) so nothing orphaned points to it. If Storage upload fails, nothing is written to the DB.
- **Delete:** delete the DB row first (inside the normal audit/invalidateCache flow), then best-effort delete the Storage object. If the Storage delete fails, the row is still gone from the user's perspective (matches "delete after confirmation"); the Storage object becomes an orphan with no DB reference. This is the one acceptable, documented gap (§2) — a future cleanup sweep is out of scope now.
- Every multi-step write stays a single logical unit from the API caller's perspective: either the document appears fully (storage + metadata) or the call fails and nothing user-visible changed.

### 5.5 Validation

- `busboy` enforces `fileSize` ≤ `FINFAM_MAX_DOCUMENT_MB` (default 10MB) while streaming — rejected before fully buffering.
- After buffering, `file-type` sniffs the real MIME from magic bytes. The sniffed type is the sole source of truth — a claimed `Content-Type` header or filename extension that disagrees with it is ignored, never trusted and never a rejection reason on its own. Only files whose **sniffed** type is `application/pdf`, `image/jpeg`, `image/png`, or `image/webp` are accepted; anything else sniffs to an unsupported or undetectable type and is rejected with a clear 400.
- `category` is validated against the four allowed values server-side; invalid/missing defaults to `OTHER`.
- sharp's built-in pixel-count ceiling rejects pixel-flood decompression bombs before decoding.

## 6. Authorization

**This codebase has no multi-user or Employee/Admin/Owner permission system today.** Confirmed by inspecting `prisma/schema.prisma` (`users` has no role column; there is exactly one account, created once at `/api/setup`), `server.prisma.ts` (`auth()` only resolves a session to a single `user_id`), and `CLAUDE.md`. The spec's phrase "respect existing Admin, Owner, and individually configurable Employee permissions" describes a system that is not present.

Given that, authorization for this feature is: (a) every route requires a valid authenticated session, same as every existing route, and (b) every document lookup is scoped by requiring **both** `account_id` (from the URL) **and** `document_id` to match the same row — so guessing or tampering with a `document_id` across loans returns 404, not another loan's file. If a multi-user permission system is added later, these routes are the ones to revisit.

## 7. Frontend

Added to the existing loan detail page (`public/app.js`, `renderLoan`-equivalent section), as a new collapsible section following the exact pattern already used for Installment Details / Investor Analytics / Account Information (`toggle-*` id + `aria-expanded` + hidden body div). No new page, no new route, no framework.

- Upload: `<input type="file">` restricted via `accept` to the four types, plus a category `<select>`, plus an Upload button. Uses a new `uploadFile(path, formData)` frontend helper (sibling to the existing `api()`/`post()`), which reuses the same CSRF/idempotency-key headers but does **not** set `content-type` (the browser sets the multipart boundary).
- List: filename, category pill, date, uploader, size line (`Original: 5.2 MB → Stored: 680 KB`), Preview/Download/Delete actions.
- Preview/Download: fetch the signed-URL route, then `window.open` it (PDFs/images render natively in a new tab); Download requests `mode=download` so the backend appends Supabase's `download=` query param for a forced `Content-Disposition: attachment`.
- Delete: `confirm()` then `DELETE`, then re-render the list.
- Styling reuses existing `.loan-detail-section`, `.table`, `.button`, `.pill` classes from `public/design.css`; a handful of new small classes are added for the upload row and size caption, matching the existing visual language.

## 8. Testing Strategy

- `src/domain/document-processing.ts` is pure (no DB, no network) and gets direct unit tests in the existing no-DB `npm test` suite: oversized image → resized + smaller; already-tiny image → unchanged; signed-PDF marker → unchanged; normal PDF → smaller-or-equal and still valid.
- New `service.prisma.ts` metadata functions (list/create/get-scoped/delete) get integration tests in the existing Postgres suite (`npm run test:postgres:current`), proving per-loan scoping (cross-account `document_id` lookups fail) without needing real Supabase Storage credentials, since these functions only read/write the metadata row.
- `src/document-storage.ts` (the three Supabase Storage REST calls) is not covered by automated tests — it needs live bucket credentials. It's exercised manually against the real dev Supabase project per the manual checklist in the implementation plan.
