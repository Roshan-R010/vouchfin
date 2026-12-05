-- A bounced cheque can be followed by a new deposit of the same installment (any cheque, chosen date).
-- The bounced one stays as a locked reference; the new one is the installment's current cheque.
-- Additive only: no rows are changed or removed.

-- one installment can now have a chain of cheques
DROP INDEX IF EXISTS "cheques_installment_id_key";
CREATE INDEX IF NOT EXISTS "cheques_installment_id_idx" ON "cheques"("installment_id");

-- the bounced cheque this one follows (at most one follow-up per bounced cheque)
ALTER TABLE "cheques" ADD COLUMN "replaces_cheque_id" UUID;
CREATE UNIQUE INDEX "cheques_replaces_cheque_id_key" ON "cheques"("replaces_cheque_id");
ALTER TABLE "cheques" ADD CONSTRAINT "cheques_replaces_cheque_id_fkey" FOREIGN KEY ("replaces_cheque_id") REFERENCES "cheques"("id") ON DELETE NO ACTION ON UPDATE CASCADE;
