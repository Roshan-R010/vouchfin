CREATE TABLE "bounce_reminders" (
  "id" UUID NOT NULL,
  "cheque_id" UUID NOT NULL,
  "account_id" UUID NOT NULL,
  "borrower_id" UUID NOT NULL,
  "amount_paise" BIGINT NOT NULL,
  "bounce_date" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "resolved_at" TEXT,
  "resolved_by" UUID,
  "created_at" TEXT NOT NULL,
  CONSTRAINT "bounce_reminders_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "bounce_reminders_cheque_id_key" UNIQUE ("cheque_id")
);

CREATE TABLE "notifications" (
  "id" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  "bounce_reminder_id" UUID NOT NULL,
  "read_at" TEXT,
  "created_at" TEXT NOT NULL,
  CONSTRAINT "notifications_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "notifications_bounce_reminder_id_key" UNIQUE ("bounce_reminder_id")
);

ALTER TABLE "bounce_reminders"
  ADD CONSTRAINT "bounce_reminders_cheque_id_fkey"
  FOREIGN KEY ("cheque_id") REFERENCES "cheques"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "bounce_reminders"
  ADD CONSTRAINT "bounce_reminders_account_id_fkey"
  FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "bounce_reminders"
  ADD CONSTRAINT "bounce_reminders_borrower_id_fkey"
  FOREIGN KEY ("borrower_id") REFERENCES "parties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "notifications"
  ADD CONSTRAINT "notifications_bounce_reminder_id_fkey"
  FOREIGN KEY ("bounce_reminder_id") REFERENCES "bounce_reminders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "bounce_reminders_status_idx" ON "bounce_reminders"("status");
CREATE INDEX "bounce_reminders_borrower_id_idx" ON "bounce_reminders"("borrower_id");
