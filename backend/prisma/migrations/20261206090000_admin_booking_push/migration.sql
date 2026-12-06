CREATE TABLE "admin_push_devices" (
    "endpoint" TEXT PRIMARY KEY,
    "adminId" TEXT NOT NULL REFERENCES "admin_users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "p256dh" TEXT NOT NULL,
    "auth" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "admin_push_devices_adminId_idx" ON "admin_push_devices"("adminId");

CREATE TABLE "admin_push_deliveries" (
    "endpoint" TEXT NOT NULL REFERENCES "admin_push_devices"("endpoint") ON DELETE CASCADE ON UPDATE CASCADE,
    "eventId" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "dueAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY ("endpoint", "eventId")
);
CREATE INDEX "admin_push_deliveries_dueAt_idx" ON "admin_push_deliveries"("dueAt");
