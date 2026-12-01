-- A cheque whose installment is being paid in parts is set aside (off every cheque worklist).
ALTER TABLE "cheques" DROP CONSTRAINT "cheques_status_check";
ALTER TABLE "cheques" ADD CONSTRAINT "cheques_status_check" CHECK (status IN ('PENDING','PASSED','BOUNCED','SET_ASIDE'));
