-- AlterTable
-- PPE check against the exit photo, mirroring the entry-side columns. Kept
-- separate from the entry results so both remain independently readable:
-- "wore PPE going in" and "still wore it coming out" are distinct facts.
-- All nullable — a permit that has not been exited yet has no exit check.
ALTER TABLE "PermitEntry" ADD COLUMN "exit_ppe_verified" BOOLEAN;
ALTER TABLE "PermitEntry" ADD COLUMN "exit_ppe_detection_result" TEXT;
ALTER TABLE "PermitEntry" ADD COLUMN "exit_ppe_max_confidence" REAL;
