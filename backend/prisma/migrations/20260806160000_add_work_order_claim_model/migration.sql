-- Replaces admin-selected supervisor assignment at work-order creation with
-- a claim model: WorkOrder.supervisor_id becomes optional/legacy (an admin
-- no longer names a supervisor at creation), and any supervisor employed by
-- the work order's contractor becomes eligible to claim it by being first to
-- scan its QR to open a permit (claimed_by_supervisor_id / claimed_at).
--
-- SQLite has no ALTER COLUMN, so relaxing supervisor_id's NOT NULL
-- constraint requires the standard "redefine table" pattern: build the new
-- shape, copy data across, swap it in.
--
-- Also drops PermitEntry.actual_supervisor_id (the prior pass's per-permit
-- reassignment-fallback field) — superseded by the claim living once on
-- WorkOrder for the job's whole duration, not per-permit.

PRAGMA foreign_keys=OFF;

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
    "payment_status" TEXT NOT NULL DEFAULT 'pending',
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "WorkOrder_manhole_id_fkey" FOREIGN KEY ("manhole_id") REFERENCES "Manhole" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "WorkOrder_contractor_id_fkey" FOREIGN KEY ("contractor_id") REFERENCES "Contractor" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "WorkOrder_supervisor_id_fkey" FOREIGN KEY ("supervisor_id") REFERENCES "Supervisor" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "WorkOrder_claimed_by_supervisor_id_fkey" FOREIGN KEY ("claimed_by_supervisor_id") REFERENCES "Supervisor" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- Backfill: rows created under the old model already had a named supervisor
-- at creation time — treat that as "claimed at creation" so existing
-- seeded/demo work orders don't regress to an unclaimed state on upgrade.
INSERT INTO "new_WorkOrder" ("id","manhole_id","contractor_id","supervisor_id","claimed_by_supervisor_id","claimed_at","scheduled_time","estimated_end_time","status","payment_status","created_at")
SELECT "id","manhole_id","contractor_id","supervisor_id","supervisor_id","created_at","scheduled_time","estimated_end_time","status","payment_status","created_at" FROM "WorkOrder";

DROP TABLE "WorkOrder";
ALTER TABLE "new_WorkOrder" RENAME TO "WorkOrder";

CREATE INDEX "WorkOrder_manhole_id_status_idx" ON "WorkOrder"("manhole_id", "status");
CREATE INDEX "WorkOrder_claimed_by_supervisor_id_idx" ON "WorkOrder"("claimed_by_supervisor_id");
CREATE INDEX "WorkOrder_contractor_id_status_idx" ON "WorkOrder"("contractor_id", "status");

PRAGMA foreign_keys=ON;

DROP INDEX IF EXISTS "PermitEntry_actual_supervisor_id_idx";
ALTER TABLE "PermitEntry" DROP COLUMN "actual_supervisor_id";
