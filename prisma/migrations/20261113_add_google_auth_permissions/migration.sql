-- AlterTable
ALTER TABLE "parties" ADD COLUMN     "is_owner" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "allowed_actions" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "allowed_pages" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "email" TEXT,
ADD COLUMN     "google_sub" TEXT,
ADD COLUMN     "revoked_at" TEXT,
ADD COLUMN     "role" TEXT NOT NULL DEFAULT 'EMPLOYEE';

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "users_google_sub_key" ON "users"("google_sub");

-- CreateIndex: partial unique index enforcing at most one owner party row
CREATE UNIQUE INDEX "parties_single_owner" ON "parties" ((true)) WHERE "is_owner" = true;
