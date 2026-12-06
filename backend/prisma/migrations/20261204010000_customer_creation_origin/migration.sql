ALTER TABLE "users" ADD COLUMN "createdVia" TEXT;

UPDATE "users" AS customer
SET "createdVia" = 'admin'
WHERE EXISTS (
  SELECT 1
  FROM "audit_logs" AS audit
  WHERE audit."action" = 'create_customer'
    AND audit."module" = 'customers'
    AND audit."status" = 'success'
    AND audit."entityType" = 'customer'
    AND audit."entityId" = customer."id"
    AND audit."adminId" IS NOT NULL
);
