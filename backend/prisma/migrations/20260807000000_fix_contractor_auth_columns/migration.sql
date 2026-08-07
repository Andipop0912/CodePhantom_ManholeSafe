-- Fixes a broken migration history: 20260802090000_add_qr_token_split_location_confirm_token
-- assumed Contractor.username/password already existed (they were added
-- out-of-band with `prisma db push` on the original dev database before
-- that migration was generated, so its own migration.sql never creates
-- them). Any database built from scratch via `prisma migrate deploy` —
-- a fresh clone, CI, or a new contributor's machine — never gets these
-- columns, and every contractor/admin login then fails with a P2022
-- "column does not exist" error instead of a real auth failure.

-- AlterTable
ALTER TABLE "Contractor" ADD COLUMN "username" TEXT;
ALTER TABLE "Contractor" ADD COLUMN "password" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Contractor_username_key" ON "Contractor"("username");
