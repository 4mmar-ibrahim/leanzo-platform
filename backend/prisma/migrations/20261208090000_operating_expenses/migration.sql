CREATE TABLE "operating_expenses" (
    "id" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL CHECK ("amountCents" > 0),
    "category" TEXT NOT NULL,
    "note" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "operating_expenses_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "operating_expenses_date_idx" ON "operating_expenses"("date");
