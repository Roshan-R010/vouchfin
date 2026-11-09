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
