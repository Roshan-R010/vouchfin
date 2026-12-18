-- Cancel is gone. A Through installment could be marked CANCELLED, meaning no money was
-- ever expected for it; the whole feature is removed — button, route, and the maths that
-- subtracted cancelled installments from what a loan still owed.
--
-- The table was empty on the live database when this was written, so nothing is lost.
-- If a future tree does hold rows, stop and decide what they mean before applying this:
--   SELECT count(*) FROM vouch.installment_decisions;
--
-- What may replace it one day is a loan-level "abandoned" state (the borrower stopped
-- paying, so the loan's installments drop off the Pending page) — a different shape, and
-- not a reason to keep this table waiting.

DROP TABLE IF EXISTS "installment_decisions";
