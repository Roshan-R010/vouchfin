ALTER TABLE "accounts" ADD COLUMN "commission_percent" TEXT;
ALTER TABLE "accounts" ADD COLUMN "commission_paise" BIGINT NOT NULL DEFAULT 0;
