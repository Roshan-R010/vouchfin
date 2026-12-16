-- Late replaces Bounced. A late cheque is a locked reference; its new date is the follow-up cheque
-- (replaces_cheque_id), exactly as a bounced cheque's new date was.
-- bounce_reminders and notifications are left untouched (data kept, no longer used by the app).

ALTER TABLE "cheques" DROP CONSTRAINT "cheques_status_check";

-- the day Late was pressed; kept on a cheque later passed (older data), so Undo Passed returns it to Late
ALTER TABLE "cheques" ADD COLUMN "late_marked_on" TEXT;

-- older data: a bounced cheque that was later passed or part-paid keeps its bounce date as the Late mark
UPDATE "cheques" c SET "late_marked_on" = br."bounce_date"
  FROM "bounce_reminders" br
  WHERE br."cheque_id" = c."id" AND br."status" <> 'CANCELLED';

UPDATE "cheques"
  SET "status" = 'LATE', "late_marked_on" = COALESCE("late_marked_on", "result_confirmed_on", "scheduled_date")
  WHERE "status" = 'BOUNCED';

ALTER TABLE "cheques" ADD CONSTRAINT "cheques_status_check" CHECK (status IN ('PENDING','PASSED','LATE','SET_ASIDE'));
