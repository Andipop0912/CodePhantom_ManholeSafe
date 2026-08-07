-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Manhole" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "qr_code_id" TEXT NOT NULL,
    "qr_token" TEXT NOT NULL,
    "ward" TEXT NOT NULL,
    "city_id" INTEGER NOT NULL DEFAULT 1,
    "lat" REAL NOT NULL,
    "lng" REAL NOT NULL,
    CONSTRAINT "Manhole_city_id_fkey" FOREIGN KEY ("city_id") REFERENCES "City" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_Manhole" ("city_id", "id", "lat", "lng", "qr_code_id", "qr_token", "ward") SELECT "city_id", "id", "lat", "lng", "qr_code_id", "qr_token", "ward" FROM "Manhole";
DROP TABLE "Manhole";
ALTER TABLE "new_Manhole" RENAME TO "Manhole";
CREATE UNIQUE INDEX "Manhole_qr_code_id_key" ON "Manhole"("qr_code_id");
CREATE UNIQUE INDEX "Manhole_qr_token_key" ON "Manhole"("qr_token");
CREATE INDEX "Manhole_city_id_idx" ON "Manhole"("city_id");
CREATE TABLE "new_PermitEntry" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "work_order_id" INTEGER NOT NULL,
    "worker_phone" TEXT NOT NULL,
    "emergency_contact_phone" TEXT,
    "entry_photo_path" TEXT,
    "entry_time" DATETIME DEFAULT CURRENT_TIMESTAMP,
    "entry_lat" REAL,
    "entry_lng" REAL,
    "exit_photo_path" TEXT,
    "exit_time" DATETIME,
    "exit_lat" REAL,
    "exit_lng" REAL,
    "worker_confirmed_time" DATETIME,
    "worker_confirm_expires_at" DATETIME,
    "worker_confirm_lat" REAL,
    "worker_confirm_lng" REAL,
    "worker_confirm_location_missing" BOOLEAN NOT NULL DEFAULT false,
    "location_missing" BOOLEAN NOT NULL DEFAULT false,
    "entry_location_mismatch" BOOLEAN NOT NULL DEFAULT false,
    "exit_location_mismatch" BOOLEAN NOT NULL DEFAULT false,
    "entry_location_missing" BOOLEAN NOT NULL DEFAULT false,
    "exit_location_missing" BOOLEAN NOT NULL DEFAULT false,
    "worker_confirm_token" TEXT,
    "worker_confirm_token_used" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'in_progress',
    "admin_resolution_note" TEXT,
    "resolved_by_admin_id" INTEGER,
    "resolved_at" DATETIME,
    "ppe_verified" BOOLEAN NOT NULL DEFAULT false,
    "ppe_detection_result" TEXT,
    "ppe_max_confidence" REAL,
    "exit_ppe_verified" BOOLEAN,
    "exit_ppe_detection_result" TEXT,
    "exit_ppe_max_confidence" REAL,
    "l1_ack_token" TEXT,
    "l1_ack_used" BOOLEAN NOT NULL DEFAULT false,
    "l1_acked_by" TEXT,
    "l1_acked_at" DATETIME,
    "l2_ack_token" TEXT,
    "l2_ack_used" BOOLEAN NOT NULL DEFAULT false,
    "l2_acked_by" TEXT,
    "l2_acked_at" DATETIME,
    "evidence_token" TEXT,
    "evidence_generated_at" DATETIME,
    CONSTRAINT "PermitEntry_work_order_id_fkey" FOREIGN KEY ("work_order_id") REFERENCES "WorkOrder" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "PermitEntry_resolved_by_admin_id_fkey" FOREIGN KEY ("resolved_by_admin_id") REFERENCES "Admin" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_PermitEntry" ("admin_resolution_note", "emergency_contact_phone", "entry_lat", "entry_lng", "entry_location_mismatch", "entry_location_missing", "entry_photo_path", "entry_time", "exit_lat", "exit_lng", "exit_location_mismatch", "exit_location_missing", "exit_photo_path", "exit_ppe_detection_result", "exit_ppe_max_confidence", "exit_ppe_verified", "exit_time", "id", "l1_ack_token", "l1_ack_used", "l1_acked_at", "l1_acked_by", "l2_ack_token", "l2_ack_used", "l2_acked_at", "l2_acked_by", "location_missing", "ppe_detection_result", "ppe_max_confidence", "ppe_verified", "resolved_at", "resolved_by_admin_id", "status", "work_order_id", "worker_confirm_expires_at", "worker_confirm_lat", "worker_confirm_lng", "worker_confirm_location_missing", "worker_confirm_token", "worker_confirm_token_used", "worker_confirmed_time", "worker_phone") SELECT "admin_resolution_note", "emergency_contact_phone", "entry_lat", "entry_lng", "entry_location_mismatch", "entry_location_missing", "entry_photo_path", "entry_time", "exit_lat", "exit_lng", "exit_location_mismatch", "exit_location_missing", "exit_photo_path", "exit_ppe_detection_result", "exit_ppe_max_confidence", "exit_ppe_verified", "exit_time", "id", "l1_ack_token", "l1_ack_used", "l1_acked_at", "l1_acked_by", "l2_ack_token", "l2_ack_used", "l2_acked_at", "l2_acked_by", "location_missing", "ppe_detection_result", "ppe_max_confidence", "ppe_verified", "resolved_at", "resolved_by_admin_id", "status", "work_order_id", "worker_confirm_expires_at", "worker_confirm_lat", "worker_confirm_lng", "worker_confirm_location_missing", "worker_confirm_token", "worker_confirm_token_used", "worker_confirmed_time", "worker_phone" FROM "PermitEntry";
DROP TABLE "PermitEntry";
ALTER TABLE "new_PermitEntry" RENAME TO "PermitEntry";
CREATE UNIQUE INDEX "PermitEntry_work_order_id_key" ON "PermitEntry"("work_order_id");
CREATE UNIQUE INDEX "PermitEntry_worker_confirm_token_key" ON "PermitEntry"("worker_confirm_token");
CREATE UNIQUE INDEX "PermitEntry_l1_ack_token_key" ON "PermitEntry"("l1_ack_token");
CREATE UNIQUE INDEX "PermitEntry_l2_ack_token_key" ON "PermitEntry"("l2_ack_token");
CREATE UNIQUE INDEX "PermitEntry_evidence_token_key" ON "PermitEntry"("evidence_token");
CREATE INDEX "PermitEntry_status_idx" ON "PermitEntry"("status");
CREATE INDEX "PermitEntry_entry_time_idx" ON "PermitEntry"("entry_time");
CREATE INDEX "PermitEntry_worker_confirm_expires_at_idx" ON "PermitEntry"("worker_confirm_expires_at");
CREATE INDEX "PermitEntry_resolved_by_admin_id_idx" ON "PermitEntry"("resolved_by_admin_id");
CREATE TABLE "new_WorkOrder" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "manhole_id" INTEGER NOT NULL,
    "contractor_id" INTEGER NOT NULL,
    "supervisor_id" INTEGER,
    "claimed_by_supervisor_id" INTEGER,
    "claimed_at" DATETIME,
    "scheduled_time" DATETIME NOT NULL,
    "estimated_end_time" DATETIME,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "never_entered" BOOLEAN NOT NULL DEFAULT false,
    "payment_status" TEXT NOT NULL DEFAULT 'pending',
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "WorkOrder_manhole_id_fkey" FOREIGN KEY ("manhole_id") REFERENCES "Manhole" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "WorkOrder_contractor_id_fkey" FOREIGN KEY ("contractor_id") REFERENCES "Contractor" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "WorkOrder_supervisor_id_fkey" FOREIGN KEY ("supervisor_id") REFERENCES "Supervisor" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "WorkOrder_claimed_by_supervisor_id_fkey" FOREIGN KEY ("claimed_by_supervisor_id") REFERENCES "Supervisor" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_WorkOrder" ("claimed_at", "claimed_by_supervisor_id", "contractor_id", "created_at", "estimated_end_time", "id", "manhole_id", "never_entered", "payment_status", "scheduled_time", "status", "supervisor_id") SELECT "claimed_at", "claimed_by_supervisor_id", "contractor_id", "created_at", "estimated_end_time", "id", "manhole_id", "never_entered", "payment_status", "scheduled_time", "status", "supervisor_id" FROM "WorkOrder";
DROP TABLE "WorkOrder";
ALTER TABLE "new_WorkOrder" RENAME TO "WorkOrder";
CREATE INDEX "WorkOrder_manhole_id_status_idx" ON "WorkOrder"("manhole_id", "status");
CREATE INDEX "WorkOrder_claimed_by_supervisor_id_idx" ON "WorkOrder"("claimed_by_supervisor_id");
CREATE INDEX "WorkOrder_contractor_id_status_idx" ON "WorkOrder"("contractor_id", "status");
CREATE INDEX "WorkOrder_status_never_entered_idx" ON "WorkOrder"("status", "never_entered");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
