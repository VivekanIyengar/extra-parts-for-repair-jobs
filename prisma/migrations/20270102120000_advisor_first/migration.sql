-- A new shop starts with "an advisor checks first". Shops that are already saved
-- keep their choice. No row is changed.
ALTER TABLE "Shop" ALTER COLUMN "checksFirst" SET DEFAULT true;
