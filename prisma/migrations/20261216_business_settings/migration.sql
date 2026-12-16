-- Business settings: one row (id = 1) per database. No row = the business is not set up yet.
-- Additive only: no existing rows are changed or removed.
CREATE TABLE IF NOT EXISTS "business_settings" (
  "id" INTEGER NOT NULL DEFAULT 1,
  "business_name" TEXT NOT NULL,
  "solo_enabled" BOOLEAN NOT NULL DEFAULT TRUE,
  "joint_enabled" BOOLEAN NOT NULL DEFAULT TRUE,
  "through_enabled" BOOLEAN NOT NULL DEFAULT TRUE,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  CONSTRAINT "business_settings_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "business_settings_single_row" CHECK ("id" = 1),
  CONSTRAINT "business_settings_one_type_on" CHECK ("solo_enabled" OR "joint_enabled" OR "through_enabled")
);
