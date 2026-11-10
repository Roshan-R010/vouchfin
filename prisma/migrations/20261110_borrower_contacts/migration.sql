CREATE TABLE "borrower_contacts" (
  "id" UUID PRIMARY KEY,
  "borrower_id" UUID NOT NULL REFERENCES "parties"("id"),
  "label" TEXT NOT NULL,
  "phone_number" TEXT NOT NULL,
  "is_primary" BOOLEAN NOT NULL DEFAULT false,
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL
);
CREATE INDEX "borrower_contacts_borrower_id_idx" ON "borrower_contacts"("borrower_id");

INSERT INTO "borrower_contacts" (id, borrower_id, label, phone_number, is_primary, sort_order, created_at, updated_at)
SELECT gen_random_uuid(), id, 'Phone Number', phone, true, 0, NOW()::text, NOW()::text
FROM "parties"
WHERE phone IS NOT NULL AND trim(phone) <> '';
