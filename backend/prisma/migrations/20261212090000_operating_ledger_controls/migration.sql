ALTER TABLE "operating_expenses" ADD COLUMN "reversedAt" TIMESTAMP(3);

CREATE TABLE "operating_ledger_days" (
    "date" TEXT NOT NULL PRIMARY KEY,
    "closedAt" TIMESTAMP(3) NOT NULL,
    "closedById" TEXT NOT NULL
);
