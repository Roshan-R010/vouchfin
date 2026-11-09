# Loan Document Management Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a per-loan Documents section (upload/list/preview/download/delete, PDF+image, all three loan types) to the existing loan detail page, with automatic server-side image/PDF compression before storing in a private Supabase Storage bucket.

**Architecture:** One new DB table (`loan_documents`, metadata only). A pure compression module (`src/domain/document-processing.ts`, sharp + pdf-lib) sits in front of a thin Supabase Storage REST wrapper (`src/document-storage.ts`, built-in `fetch`). `service.prisma.ts` gets CRUD functions scoped by `account_id` + `document_id` together (the authorization boundary, since this app has no multi-user role system — see spec §6). `server.prisma.ts` gets 4 routes, with multipart parsed by `busboy` and MIME sniffed by `file-type`. The frontend adds one collapsible section to the existing loan detail page, matching its established `toggle-*` section pattern — no new page, no framework.

**Tech Stack:** Node.js 24 ESM + TypeScript, Prisma ORM (raw SQL helpers via `src/prisma-db.ts`), PostgreSQL (Supabase), vanilla JS frontend with hash routing. New deps: `sharp`, `pdf-lib`, `busboy` (+ `@types/busboy`), `file-type`.

**Spec:** `docs/superpowers/specs/2026-11-10-loan-documents-design.md`

## Global Constraints

- All amounts/financial rows (loans, installments, cheques, receipts, cash movements, contributions) are never touched by this feature.
- Every mutating route requires `x-csrf-token` and a UUID `idempotency-key` header, wrapped in the existing `idempotent()` helper, exactly like every other write route.
- Every write calls `audit(actor, 'document', id, action)` and `invalidateCache()`, matching existing routes.
- Document access is always scoped by **both** `account_id` (URL) and `document_id` together — never look up a document by id alone.
- `storage_path` is always `{account_id}/{document_id}.{ext}` — both UUIDs are server-generated; `original_filename` is never used to build a path.
- Max upload size is `FINFAM_MAX_DOCUMENT_MB` env var, default 10MB, enforced by `busboy`'s streaming `fileSize` limit (rejected before fully buffered).
- Accepted MIME types (by magic-byte sniff via `file-type`, not the claimed `Content-Type`): `application/pdf`, `image/jpeg`, `image/png`, `image/webp`.
- `category` is one of `AGREEMENT`, `CHEQUE`, `BORROWER_DOCUMENT`, `OTHER` (default `OTHER`); anything else server-side is rejected on explicit values and defaulted on omission.
- Image compression: auto-orient + strip EXIF, resize to ≤2000px longest side (`fit:'inside'`, `withoutEnlargement:true`), WebP quality 85, single fixed pass (no iterative/target-size search). If the result isn't smaller, keep the original bytes/MIME.
- PDF compression: skip entirely (keep original) if a `/Type /Sig` + `/ByteRange` signature marker is found in the raw bytes. Otherwise `pdf-lib` re-save with `useObjectStreams:true`; if not smaller or it throws, keep the original bytes.
- No new frontend page/route; this is a section inside the existing loan detail page, styled with existing `.loan-detail-section` / `.table` / `.button` / `.pill` classes.

## Review Focus

1. **Spoofed file type** — a file renamed to `agreement.pdf` but actually an executable, or a `.png` extension on JPEG bytes, must be rejected based on sniffed magic bytes, regardless of the claimed `Content-Type` or filename extension. Task 6, Step 6.
2. **Cross-loan document access** — requesting `/api/accounts/{loanA}/documents/{docId-belonging-to-loanB}` (preview, download, or delete) must 404, never leak or delete another loan's file. Task 4, Step 3 and Task 7, Step 2.
3. **Oversized upload** — a file larger than `FINFAM_MAX_DOCUMENT_MB` must be rejected mid-stream with a clear 413/400, without buffering the whole file into memory first. Task 6, Step 4.
4. **Pixel-flood image bomb** — a tiny file with a crafted header claiming an enormous decoded pixel count must fail safely (sharp's built-in limit) rather than exhausting server memory. Task 2, Step 5.
5. **Delete when the storage object is already missing** — deleting a document whose Storage object was already removed (e.g. manually, or by a prior partial failure) must still remove the DB row and return success, not throw a 500 that leaves the user unable to clear a dead row. Task 7, Step 4.

---

## Task 1: Database Schema & Migration

**Files:**
- Modify: `prisma/schema.prisma`
- Create: `prisma/migrations/20261110_loan_documents/migration.sql`

**Interfaces:**
- Produces: `loan_documents` table in the DB; Prisma client regenerated with a `loan_documents` model, `accounts.documents`, `users.uploaded_documents` relations.

- [ ] **Step 1: Add `loan_documents` model to `prisma/schema.prisma`**, plus the two relation fields on `accounts` and `users`:

  ```prisma
  model loan_documents {
    id                  String   @id @db.Uuid
    account_id          String   @db.Uuid
    category            String   @default("OTHER")
    original_filename   String
    storage_path        String   @unique
    mime_type           String
    original_size_bytes Int
    stored_size_bytes   Int
    uploaded_by         String   @db.Uuid
    created_at          String
    account             accounts @relation(fields: [account_id], references: [id])
    uploader            users    @relation(fields: [uploaded_by], references: [id])
    @@index([account_id])
  }
  ```
  On `model accounts`: add `documents loan_documents[]`.
  On `model users`: add `uploaded_documents loan_documents[]`.

- [ ] **Step 2: Create `prisma/migrations/20261110_loan_documents/migration.sql`** (follow the exact style of `prisma/migrations/20261109_bounce_reminders/migration.sql`):

  ```sql
  CREATE TABLE "loan_documents" (
    "id" UUID PRIMARY KEY,
    "account_id" UUID NOT NULL REFERENCES "accounts"("id"),
    "category" TEXT NOT NULL DEFAULT 'OTHER',
    "original_filename" TEXT NOT NULL,
    "storage_path" TEXT NOT NULL UNIQUE,
    "mime_type" TEXT NOT NULL,
    "original_size_bytes" INTEGER NOT NULL,
    "stored_size_bytes" INTEGER NOT NULL,
    "uploaded_by" UUID NOT NULL REFERENCES "users"("id"),
    "created_at" TEXT NOT NULL
  );
  CREATE INDEX "loan_documents_account_id_idx" ON "loan_documents"("account_id");
  ```

- [ ] **Step 3: Apply and regenerate**

  Run: `npm run db:deploy && npm run db:generate` (from `finance/`)
  Expected: migration applies cleanly; `src/generated/prisma` now exposes `loan_documents`.

- [ ] **Step 4: Typecheck**

  Run: `npm run typecheck`
  Expected: no errors (no code references the new model yet, so this just confirms the generated client built).

- [ ] **Step 5: Commit**

  ```bash
  git add prisma/schema.prisma prisma/migrations/20261110_loan_documents
  git commit -m "feat: add loan_documents table"
  ```

---

## Task 2: Document Compression (pure, no I/O)

**Files:**
- Create: `src/domain/document-processing.ts`
- Test: `tests/document-processing.test.ts`
- Modify: `finance/package.json` (add `sharp`, `pdf-lib`), `finance/tests` script list in `package.json` to include the new test file

**Interfaces:**
- Produces:
  `type ProcessedFile = { buffer: Buffer; mimeType: string }`
  `compressImage(buffer: Buffer, mimeType: string): Promise<ProcessedFile>`
  `compressPdf(buffer: Buffer): Promise<ProcessedFile>`
  `processDocument(buffer: Buffer, mimeType: string): Promise<ProcessedFile>` — dispatches to the two above for `image/jpeg`, `image/png`, `image/webp`, `application/pdf`; throws for anything else.

- [ ] **Step 1: Install dependencies**

  Run (from `finance/`): `npm install sharp pdf-lib`
  Expected: installs cleanly on this machine (Windows, Node 24) — `sharp` ships prebuilt binaries; if install fails, stop and report rather than substituting a different library silently.

- [ ] **Step 2: Write failing tests for `compressImage`**

  ```ts
  test('compressImage shrinks an oversized image to <=2000px and WebP', async () => {
    const big = await sharp({ create: { width: 3000, height: 1500, channels: 3, background: '#fff' } }).png().toBuffer();
    const result = await compressImage(big, 'image/png');
    const meta = await sharp(result.buffer).metadata();
    assert.ok(meta.width <= 2000 && meta.height <= 2000);
    assert.equal(result.mimeType, 'image/webp');
    assert.ok(result.buffer.length < big.length);
  });

  test('compressImage keeps the original when WebP would be larger', async () => {
    const tiny = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#000' } }).png().toBuffer();
    const result = await compressImage(tiny, 'image/png');
    assert.equal(result.mimeType, 'image/png');
    assert.deepEqual(result.buffer, tiny);
  });
  ```

- [ ] **Step 3: Run tests to verify they fail**

  Run: `node --test tests/document-processing.test.ts`
  Expected: FAIL with "compressImage is not a function" / module not found.

- [ ] **Step 4: Implement `compressImage`**

  Use `sharp(buffer).rotate().resize({ width: 2000, height: 2000, fit: 'inside', withoutEnlargement: true }).webp({ quality: 85 }).toBuffer()`. Compare the resulting length to `buffer.length`; return `{ buffer, mimeType: 'image/webp' }` only if smaller, else return `{ buffer, mimeType }` (the original, untouched). Wrap the whole thing in try/catch; on any exception, return the original `{ buffer, mimeType }`.

- [ ] **Step 5: Add the pixel-flood guard test (Review Focus #4) and run all tests**

  ```ts
  test('compressImage fails safely on a pixel-flood bomb header', async () => {
    const bomb = Buffer.from('<craft or reuse a known oversized-IHDR PNG fixture>');
    const result = await compressImage(bomb, 'image/png');
    assert.deepEqual(result.buffer, bomb); // falls back to original rather than throwing/hanging
  });
  ```
  Rely on sharp's default `limitInputPixels` (do not raise it) — the try/catch in Step 4 already turns sharp's rejection into a safe fallback.

  Run: `node --test tests/document-processing.test.ts`
  Expected: PASS (all `compressImage` tests).

- [ ] **Step 6: Write failing tests for `compressPdf`**

  ```ts
  test('compressPdf returns a smaller-or-equal, still-valid PDF with the same page count', async () => {
    const original = await makeMultiPagePdfFixture(5); // helper using pdf-lib to build a 5-page test PDF
    const result = await compressPdf(original);
    const reloaded = await PDFDocument.load(result.buffer);
    assert.equal(reloaded.getPageCount(), 5);
    assert.ok(result.buffer.length <= original.length);
  });

  test('compressPdf leaves a digitally-signed PDF untouched', async () => {
    const signed = await makeSignedPdfFixture(); // embeds a /Type /Sig /ByteRange marker
    const result = await compressPdf(signed);
    assert.deepEqual(result.buffer, signed);
  });
  ```

- [ ] **Step 7: Run tests to verify they fail, then implement `compressPdf`**

  Scan `buffer` for the byte sequences `/Type/Sig` or `/Type /Sig` and `/ByteRange`; if both are present, return the original unchanged. Otherwise `const doc = await PDFDocument.load(buffer); const out = await doc.save({ useObjectStreams: true });` — return `{ buffer: out, mimeType: 'application/pdf' }` only if `out.length < buffer.length`, else the original. Wrap in try/catch returning the original on any failure (encrypted/malformed/corrupt).

  Run: `node --test tests/document-processing.test.ts`
  Expected: PASS.

- [ ] **Step 8: Implement `processDocument` and its dispatch test**

  ```ts
  test('processDocument dispatches by mime type and rejects unknown types', async () => {
    await assert.rejects(() => processDocument(Buffer.from('x'), 'application/zip'));
  });
  ```
  `processDocument` switches on `mimeType` to call `compressImage` (for the three image types) or `compressPdf`; throws `new Error('Unsupported document type.')` otherwise.

  Run: `node --test tests/document-processing.test.ts`
  Expected: PASS.

- [ ] **Step 9: Add the new test file to `finance/package.json`'s `test` script**, run the full no-DB suite, and typecheck

  Run: `npm test && npm run typecheck`
  Expected: all PASS, no errors.

- [ ] **Step 10: Commit**

  ```bash
  git add src/domain/document-processing.ts tests/document-processing.test.ts package.json package-lock.json
  git commit -m "feat: add image/PDF compression for loan documents"
  ```

---

## Task 3: Supabase Storage REST Wrapper

**Files:**
- Create: `src/document-storage.ts`
- Modify: `.env.example`

**Interfaces:**
- Consumes: env vars `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `FINFAM_DOCUMENTS_BUCKET` (default `'loan-documents'`)
- Produces:
  `uploadDocument(path: string, buffer: Buffer, mimeType: string): Promise<void>`
  `deleteDocument(path: string): Promise<void>` — **must not throw if the object is already gone** (treat Storage's 404 for this path as success; Review Focus #5)
  `signDocumentUrl(path: string, expiresInSeconds: number, downloadFilename?: string): Promise<string>` — when `downloadFilename` is given, append `&download={encoded filename}` to the returned URL

- [ ] **Step 1: Add env vars to `.env.example`**

  ```
  SUPABASE_URL=
  SUPABASE_SERVICE_ROLE_KEY=
  FINFAM_DOCUMENTS_BUCKET=loan-documents
  FINFAM_MAX_DOCUMENT_MB=10
  ```

- [ ] **Step 2: Implement `uploadDocument`**

  `PUT {SUPABASE_URL}/storage/v1/object/{bucket}/{path}` with headers `Authorization: Bearer {SUPABASE_SERVICE_ROLE_KEY}`, `content-type: {mimeType}`, `x-upsert: true`, body = `buffer`. Throw with the response body text if `!response.ok`.

- [ ] **Step 3: Implement `deleteDocument`**

  `DELETE {SUPABASE_URL}/storage/v1/object/{bucket}/{path}` with the same auth header. If `response.status === 404`, return normally (already gone). Throw with the response body text for any other non-2xx status.

- [ ] **Step 4: Implement `signDocumentUrl`**

  `POST {SUPABASE_URL}/storage/v1/object/sign/{bucket}/{path}` with the auth header, JSON body `{ expiresIn: expiresInSeconds }`. Response is `{ signedURL: string }` (a path, not absolute). Return `` `${SUPABASE_URL}/storage/v1${signedURL}${downloadFilename ? '&download=' + encodeURIComponent(downloadFilename) : ''}` ``. Throw with the response body text if `!response.ok`.

- [ ] **Step 5: Typecheck**

  Run: `npm run typecheck`
  Expected: PASS. (No automated test here per spec §8 — this needs live Supabase credentials; it's covered by the manual checklist in Task 8.)

- [ ] **Step 6: Commit**

  ```bash
  git add src/document-storage.ts .env.example
  git commit -m "feat: add Supabase Storage REST wrapper for loan documents"
  ```

---

## Task 4: Service Layer — Document Metadata CRUD

**Files:**
- Modify: `src/service.prisma.ts`
- Test: `tests/loan-documents.test.ts` (new; add to the `test:postgres:current` script in `package.json`)

**Interfaces:**
- Consumes: `db`, `all`/`one`/`run` from `./prisma-db.ts` (already imported in this file); `uuid`, `now`, `audit`, `fail`, `optional` (already defined in this file)
- Produces:
  `listDocuments(accountId: string): Promise<DocumentRow[]>`
  `createDocumentRecord(accountId: string, data: {category: string; originalFilename: string; storagePath: string; mimeType: string; originalSizeBytes: number; storedSizeBytes: number}, actor: string, id?: string): Promise<{id: string}>` — when `id` is omitted, generate a fresh `uuid()` internally; when given (Task 5 pre-generates it to build `storagePath` before the insert), use it as-is.
  `getDocumentOrFail(accountId: string, docId: string): Promise<DocumentRow>` — throws 404 via `fail()` if no row matches **both** ids
  `deleteDocumentRecord(accountId: string, docId: string, actor: string): Promise<void>`

  where `DocumentRow` includes at least `id, account_id, category, original_filename, storage_path, mime_type, original_size_bytes, stored_size_bytes, uploaded_by, created_at`.

- [ ] **Step 1: Write failing integration tests**

  ```ts
  test('createDocumentRecord + listDocuments scopes to the right loan', async () => {
    const { id: loanA } = await createAccount(/* ...minimal valid solo loan fixture... */);
    const { id: loanB } = await createAccount(/* ...another loan... */);
    const { id: docId } = await createDocumentRecord(loanA, { category: 'AGREEMENT', originalFilename: 'a.pdf', storagePath: `${loanA}/x.pdf`, mimeType: 'application/pdf', originalSizeBytes: 1000, storedSizeBytes: 900 }, actor);
    assert.equal((await listDocuments(loanA)).length, 1);
    assert.equal((await listDocuments(loanB)).length, 0);
  });

  test('getDocumentOrFail 404s when the document belongs to a different loan', async () => {
    // docId created under loanA above
    await assert.rejects(() => getDocumentOrFail(loanB, docId), /not found/i);
  });

  test('deleteDocumentRecord removes the row; a second getDocumentOrFail then fails', async () => {
    await deleteDocumentRecord(loanA, docId, actor);
    await assert.rejects(() => getDocumentOrFail(loanA, docId));
  });

  test('createDocumentRecord defaults an omitted category to OTHER and rejects an invalid one', async () => {
    const { id } = await createDocumentRecord(loanA, { category: '', originalFilename: 'b.png', storagePath: `${loanA}/y.webp`, mimeType: 'image/webp', originalSizeBytes: 500, storedSizeBytes: 300 }, actor);
    assert.equal((await listDocuments(loanA))[0].category, 'OTHER');
    await assert.rejects(() => createDocumentRecord(loanA, { category: 'NOT_REAL', originalFilename: 'c', storagePath: `${loanA}/z.pdf`, mimeType: 'application/pdf', originalSizeBytes: 1, storedSizeBytes: 1 }, actor));
  });
  ```

- [ ] **Step 2: Run tests to verify they fail**

  Run: `npm run test:postgres:current` (requires `DATABASE_URL`)
  Expected: FAIL — functions don't exist yet.

- [ ] **Step 3: Implement the four functions in `src/service.prisma.ts`**

  Validate `category` against `['AGREEMENT','CHEQUE','BORROWER_DOCUMENT','OTHER']`: default empty/missing to `'OTHER'`; `fail('Choose a valid category.')` for any other non-empty value. `getDocumentOrFail` is `SELECT * FROM loan_documents WHERE id=? AND account_id=?` — the two-column match is the cross-loan guard (Review Focus #2); `fail('Document not found.', 404)` if no row. `deleteDocumentRecord` calls `getDocumentOrFail` first (so it also 404s on a mismatched pair), then `DELETE FROM loan_documents WHERE id=?`, then `audit(actor, 'document', id, 'deleted')`. `createDocumentRecord` inserts with `id ?? uuid()` and `now()`, then `audit(actor, 'document', id, 'created', data.originalFilename)`, returning `{id}`.

- [ ] **Step 4: Run tests to verify they pass**

  Run: `npm run test:postgres:current`
  Expected: PASS.

- [ ] **Step 5: Typecheck**

  Run: `npm run typecheck`
  Expected: PASS.

- [ ] **Step 6: Commit**

  ```bash
  git add src/service.prisma.ts tests/loan-documents.test.ts package.json
  git commit -m "feat: add loan document metadata CRUD, scoped per loan"
  ```

---

## Task 5: Upload Route

**Files:**
- Modify: `server.prisma.ts`
- Modify: `finance/package.json` (add `busboy`, `@types/busboy`, `file-type`)

**Interfaces:**
- Consumes: `processDocument` (Task 2), `uploadDocument` (Task 3), `createDocumentRecord` + `getDocumentOrFail`'s account-existence check pattern (Task 4), existing `idempotent`, `audit`, `invalidateCache`, `fail`, `optional`
- Produces: `POST /api/accounts/:id/documents` — on success, `201 { id, originalFilename, category, mimeType, originalSizeBytes, storedSizeBytes, createdAt }`

- [ ] **Step 1: Install dependencies**

  Run: `npm install busboy file-type && npm install -D @types/busboy`

- [ ] **Step 2: Add the route match and confirm the target loan exists before accepting the upload**

  ```ts
  const upload = path.match(/^\/api\/accounts\/([a-f0-9-]+)\/documents$/);
  if (req.method === 'POST' && upload) {
    const accountId = upload[1];
    if (!await one(db, 'SELECT id FROM accounts WHERE id=?', accountId)) fail('Loan not found.', 404);
    // ... Steps 3-7 continue here
  }
  ```
  This applies to all three loan types per spec §2, no type restriction.

- [ ] **Step 3: Parse the multipart body with `busboy`**

  Construct `busboy({ headers: req.headers, limits: { fileSize: Number(process.env.FINFAM_MAX_DOCUMENT_MB || 10) * 1024 * 1024, files: 1 } })`. Collect the single file's chunks into one `Buffer` (via `Buffer.concat`) and the `category` field from the non-file field event. Pipe `req` into the busboy instance; `await` its `'close'` event before continuing.

- [ ] **Step 4: Enforce the size limit explicitly (Review Focus #3) and write the failing test for it**

  Listen for busboy's file-stream `'limit'` event; if it fires, abort processing and `fail('File exceeds the maximum upload size.', 413)` rather than silently truncating. (This is a manual-checklist item — see Task 8 — since it needs a real >10MB multipart request; no automated test here, note it as covered manually.)

- [ ] **Step 5: Validate category and buffer non-emptiness**

  `fail('Choose a file to upload.')` if the buffer is empty.

- [ ] **Step 6: Sniff the real MIME type and reject spoofed files (Review Focus #1)**

  `const detected = await fileTypeFromBuffer(fileBuffer);` — `fail('Unsupported file type. Upload a PDF, JPG, PNG, or WebP.', 400)` unless `detected?.mime` is one of the four allowed types. Use `detected.mime`, never the client-supplied `Content-Type`, from this point on.

- [ ] **Step 7: Orchestrate compress → store → record, wrapped in `idempotent()`**

  ```ts
  const data = await parseMultipart(req); // Steps 3-6 extracted into a small helper, inside the `upload` branch from Step 2
  return respond(res,201,await idempotent(req.headers['idempotency-key'] as string,actor,async()=>{
    const processed = await processDocument(data.buffer, data.mime);
    const ext = processed.mimeType==='application/pdf'?'pdf':processed.mimeType.split('/')[1];
    const id = uuid(), storagePath = `${accountId}/${id}.${ext}`;
    await uploadDocument(storagePath, processed.buffer, processed.mimeType);
    try {
      await createDocumentRecord(accountId, {category: data.category, originalFilename: data.filename, storagePath, mimeType: processed.mimeType, originalSizeBytes: data.buffer.length, storedSizeBytes: processed.buffer.length}, actor, id);
      invalidateCache();
      return {id, originalFilename: data.filename, category: data.category, mimeType: processed.mimeType, originalSizeBytes: data.buffer.length, storedSizeBytes: processed.buffer.length, createdAt: now()};
    } catch (e) {
      await deleteDocument(storagePath).catch(()=>{}); // compensate: don't leave an orphaned upload pointing nowhere in the DB
      throw e;
    }
  }));
  ```
  `id` is generated here (not inside `createDocumentRecord`) because `storagePath` needs it before the insert; it's then passed as `createDocumentRecord`'s optional `id` parameter (Task 4) so both agree on the same value.

- [ ] **Step 8: Typecheck**

  Run: `npm run typecheck`
  Expected: PASS.

- [ ] **Step 9: Commit**

  ```bash
  git add server.prisma.ts package.json package-lock.json
  git commit -m "feat: add loan document upload route"
  ```

---

## Task 6: List / Signed-URL / Delete Routes

**Files:**
- Modify: `server.prisma.ts`

**Interfaces:**
- Consumes: `listDocuments`, `getDocumentOrFail`, `deleteDocumentRecord` (Task 4), `signDocumentUrl`, `deleteDocument` (Task 3)
- Produces:
  `GET /api/accounts/:id/documents` → `200 DocumentRow[]`
  `GET /api/accounts/:id/documents/:docId/url?mode=preview|download` → `200 { url, mimeType, originalFilename }`
  `DELETE /api/accounts/:id/documents/:docId` → `200 { ok: true }`

- [ ] **Step 1: Implement the list route**

  ```ts
  const docList = path.match(/^\/api\/accounts\/([a-f0-9-]+)\/documents$/);
  if(req.method==='GET'&&docList)
    return respond(res,200,await cachedQuery(`documents:${docList[1]}`,()=>listDocuments(docList[1])));
  ```
  (This is the same path pattern the upload route in Task 5 matches on `POST`; the two coexist by differing on method, same as every other GET/POST pair in this file.)

- [ ] **Step 2: Implement the signed-URL route (Review Focus #2 covered by `getDocumentOrFail`'s two-id match)**

  ```ts
  const docUrl = path.match(/^\/api\/accounts\/([a-f0-9-]+)\/documents\/([a-f0-9-]+)\/url$/);
  if(req.method==='GET'&&docUrl){
    const doc = await getDocumentOrFail(docUrl[1], docUrl[2]);
    const mode = url.searchParams.get('mode')==='download'?'download':'preview';
    const signedUrl = await signDocumentUrl(doc.storage_path, 60, mode==='download'?doc.original_filename:undefined);
    return respond(res,200,{url:signedUrl, mimeType:doc.mime_type, originalFilename:doc.original_filename});
  }
  ```

- [ ] **Step 3: Implement the delete route**

  ```ts
  const docDelete = path.match(/^\/api\/accounts\/([a-f0-9-]+)\/documents\/([a-f0-9-]+)$/);
  if(req.method==='DELETE'&&docDelete){
    return respond(res,200,await idempotent(req.headers['idempotency-key'] as string,actor,async()=>{
      const doc = await getDocumentOrFail(docDelete[1], docDelete[2]);
      await deleteDocumentRecord(docDelete[1], docDelete[2], actor);
      await deleteDocument(doc.storage_path); // Task 3's deleteDocument already swallows a 404 (object already gone)
      invalidateCache();
      return {ok:true};
    }));
  }
  ```

- [ ] **Step 4: Manually verify Review Focus #5** (delete when the Storage object is already missing)

  No automated test (would need live Storage credentials) — covered in Task 8's manual checklist: delete a document normally, confirm it's gone from the list, and confirm `deleteDocument`'s 404-swallow (Task 3, Step 3) means a second delete attempt or a pre-removed object never 500s.

- [ ] **Step 5: Typecheck**

  Run: `npm run typecheck`
  Expected: PASS.

- [ ] **Step 6: Commit**

  ```bash
  git add server.prisma.ts
  git commit -m "feat: add loan document list, signed-url, and delete routes"
  ```

---

## Task 7: Frontend — Documents Section on Loan Detail Page

**Files:**
- Modify: `public/app.js`
- Modify: `public/design.css`

**Interfaces:**
- Consumes: existing `api()`, `esc()`, `pill()`, `fmt`-style size formatting (new small helper), the loan detail render function and its existing `toggle-*` pattern
- Produces: new `uploadFile(path: string, formData: FormData): Promise<any>` helper; a `documentsSection(accountId, docs)` render function

- [ ] **Step 1: Add the `uploadFile` helper near `api()`/`post()`**

  ```js
  async function uploadFile(path, formData) {
    const response = await fetch('/api'+path, {method:'POST', credentials:'same-origin', body: formData, headers: state.me?.csrf ? {'x-csrf-token': state.me.csrf, 'idempotency-key': crypto.randomUUID()} : {}});
    const data = await response.json();
    if (!response.ok) throw Error(data.error || 'Upload failed.');
    apiCache.clear();
    return data;
  }
  ```
  (No `content-type` header — the browser sets the multipart boundary for a `FormData` body; setting it manually, as `api()` does for JSON, would break the upload.)

- [ ] **Step 2: Fetch documents alongside the existing loan detail data and render the section**

  In the loan detail render function, add `api('/accounts/'+id+'/documents')` to the existing data fetch. Insert a new section after `loan-detail-information`, following the exact collapsible pattern of `toggle-account-info`:

  ```html
  <section class="loan-detail-section loan-detail-documents">
    <div class="loan-detail-section-head"><h2>Documents</h2><button type="button" id="toggle-documents" aria-expanded="true" aria-controls="documentsBody">Hide</button></div>
    <div id="documentsBody">
      <form id="documentUploadForm" class="form-grid">
        <div class="field"><label for="documentFile">File</label><input id="documentFile" name="file" type="file" accept=".pdf,.jpg,.jpeg,.png,.webp" required></div>
        <div class="field"><label for="documentCategory">Category</label><select id="documentCategory" name="category"><option value="AGREEMENT">Agreement</option><option value="CHEQUE">Cheque</option><option value="BORROWER_DOCUMENT">Borrower Document</option><option value="OTHER" selected>Other</option></select></div>
        <div class="form-actions"><button class="button" type="submit">Upload</button><span class="form-error" role="alert"></span></div>
      </form>
      <div class="table-wrap">${documentsTable(docs)}</div>
    </div>
  </section>
  ```
  `documentsTable(docs)` renders one row per document: filename (`esc`), category `pill`, `shortDate(d.created_at)`, a size caption (`Original: {humanSize(d.original_size_bytes)} → Stored: {humanSize(d.stored_size_bytes)}`), and Preview / Download / Delete buttons carrying `data-id="${d.id}"`. Add a small `humanSize(bytes)` helper (`bytes<1e6 ? Math.round(bytes/1024)+' KB' : (bytes/1e6).toFixed(1)+' MB'`) next to `fmtCompact`.

- [ ] **Step 3: Wire the upload form**

  ```js
  document.querySelector('#documentUploadForm').onsubmit = async ev => {
    ev.preventDefault();
    const form = ev.currentTarget, fd = new FormData(form), errorEl = form.querySelector('.form-error');
    errorEl.textContent='';
    try { await uploadFile('/accounts/'+id+'/documents', fd); await renderLoan(id); /* or the equivalent existing re-render call */ }
    catch (e) { errorEl.textContent = e.message; }
  };
  ```

- [ ] **Step 4: Wire Preview/Download/Delete buttons**

  ```js
  document.querySelectorAll('.doc-preview,.doc-download').forEach(btn => btn.onclick = async () => {
    const mode = btn.classList.contains('doc-download') ? 'download' : 'preview';
    const { url } = await api(`/accounts/${id}/documents/${btn.dataset.id}/url?mode=${mode}`);
    window.open(url, '_blank');
  });
  document.querySelectorAll('.doc-delete').forEach(btn => btn.onclick = async () => {
    if (!confirm('Delete this document? This cannot be undone.')) return;
    await api(`/accounts/${id}/documents/${btn.dataset.id}`, {method:'DELETE'});
    await renderLoan(id);
  });
  ```

- [ ] **Step 5: Wire the `toggle-documents` collapse button**, matching `toggle-account-info`'s existing pattern exactly (toggle `.hide` on `#documentsBody`, flip `aria-expanded`, swap button text).

- [ ] **Step 6: Add minimal CSS to `public/design.css`**

  A handful of small rules for the upload row, the per-document size caption (muted, small font, matching `.mini.muted` already used elsewhere), and the three action buttons — reuse `.button`, `.button.secondary`, `.button.danger` as-is; do not introduce a new button visual style.

- [ ] **Step 7: Manual smoke test** (no automated frontend test harness exists in this app — every existing dashboard/loan-detail feature is verified manually; follow the same convention)

  Start the dev server (`npm run dev`), open a loan of each type (Solo, Joint, External), upload one PDF and one image, confirm the row appears with a shrunk "Stored" size, preview both, download both, delete one, refresh and confirm it's gone and the other persists.

- [ ] **Step 8: Commit**

  ```bash
  git add public/app.js public/design.css
  git commit -m "feat: add Documents section to the loan detail page"
  ```

---

## Task 8: Manual End-to-End Verification Checklist

No new code — this task is the explicit testing checklist from the request, run against the real dev Supabase project (bucket created, `SUPABASE_URL`/`SUPABASE_SERVICE_ROLE_KEY` set in `.env`) before calling the feature done.

- [ ] Create the private bucket in the Supabase dashboard (name matches `FINFAM_DOCUMENTS_BUCKET`), confirm it is **not** public.
- [ ] Upload multiple documents (mixed PDF/JPG/PNG/WebP) to one loan; confirm all appear with correct categories.
- [ ] Refresh the page; confirm all uploaded documents persist (metadata survives reload, not just in-memory).
- [ ] Preview each file type; confirm images and PDFs render in a new tab via the signed URL.
- [ ] Download each file type; confirm the browser treats it as an attachment (not inline) with a sensible filename.
- [ ] Delete one attachment; confirm it disappears from the list and a direct re-request of its old signed URL (if copied beforehand) 404s once expired.
- [ ] Confirm documents stay associated with the correct loan when multiple loans each have documents (cross-check in the DB or by switching between loans in the UI).
- [ ] Attempt to fetch `/api/accounts/{loanA}/documents/{docId-from-loanB}/url` directly (e.g. via browser devtools) and confirm a 404, not a leaked URL.
- [ ] Upload a file >`FINFAM_MAX_DOCUMENT_MB`; confirm a clear error, no server crash.
- [ ] Upload a non-PDF/image file renamed with a `.pdf`/`.png` extension; confirm it's rejected.
- [ ] Confirm an existing loan created before this feature shipped still loads normally with an empty, working Documents section.
- [ ] Re-run the full existing suite (`npm test && npm run test:postgres:current`) and confirm no unrelated test regressed — loan amounts, installments, cheque statuses, and cash balances must be byte-for-byte unaffected by this feature.
- [ ] Mark this task done only once every item above is confirmed.
