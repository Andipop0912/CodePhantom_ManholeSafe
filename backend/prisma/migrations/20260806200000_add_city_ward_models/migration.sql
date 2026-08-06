-- Add City and Ward reference models, scoped to Mumbai for now — Manhole
-- gets a direct city_id FK (independent of the existing free-text `ward`
-- column, which stays untouched so every existing ward-filter/group-by
-- consumer across the app keeps working unmodified).
--
-- Note: there was no pre-existing Ward table in this schema — `ward` on
-- Manhole has always been a plain string, not a normalized relation. This
-- migration creates Ward fresh, as its own lightweight reference table
-- (id, name, city_id), without migrating Manhole.ward off the string column
-- — that would be a much larger, separate change touching every place that
-- currently reads manhole.ward as a string (ward filters/grouping across
-- the admin UI, the reference API, etc.), out of scope here.

CREATE TABLE "City" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "name" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL
);
CREATE UNIQUE INDEX "City_code_key" ON "City"("code");

-- Seeded here (not left to seed.js alone) so Manhole.city_id's DEFAULT 1
-- below backfills against a row that actually exists at the moment this
-- migration runs, rather than a dangling id. seed.js upserts this same row
-- afterward (matched on the unique `code`) as the ongoing source of truth —
-- this insert only exists to make the ALTER TABLE below valid.
INSERT INTO "City" ("name", "code", "created_at", "updated_at") VALUES ('Mumbai', 'MMC', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);

CREATE TABLE "Ward" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "name" TEXT NOT NULL,
    "city_id" INTEGER NOT NULL,
    CONSTRAINT "Ward_city_id_fkey" FOREIGN KEY ("city_id") REFERENCES "City" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "Ward_city_id_name_key" ON "Ward"("city_id", "name");

ALTER TABLE "Manhole" ADD COLUMN "city_id" INTEGER NOT NULL DEFAULT 1 REFERENCES "City"("id");
CREATE INDEX "Manhole_city_id_idx" ON "Manhole"("city_id");
