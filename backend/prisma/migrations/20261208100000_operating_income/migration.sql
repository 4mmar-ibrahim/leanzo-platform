ALTER TABLE "operating_expenses"
  ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'expense',
  ADD CONSTRAINT "operating_expenses_kind_check" CHECK ("kind" IN ('expense', 'income'));
