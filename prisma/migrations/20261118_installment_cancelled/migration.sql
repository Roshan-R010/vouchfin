-- External-loan installments can be marked Cancelled (no money expected).
ALTER TABLE "installment_decisions" DROP CONSTRAINT "installment_decisions_decision_check";
ALTER TABLE "installment_decisions" ADD CONSTRAINT "installment_decisions_decision_check" CHECK (decision IN ('PAID','UNPAID','CANCELLED'));
