-- M2 slice 1. The new Job columns have no default on purpose: a job without a
-- VIN or a price must not exist. scripts/setup-database.mjs stops before this
-- if old jobs are still there. This file never deletes anything.

-- CreateTable
CREATE TABLE "Shop" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "store" TEXT NOT NULL,
    "companyLocationId" TEXT NOT NULL,

    CONSTRAINT "Shop_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ShopPerson" (
    "customerId" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "role" TEXT NOT NULL,

    CONSTRAINT "ShopPerson_pkey" PRIMARY KEY ("customerId"),
    CONSTRAINT "ShopPerson_role_check" CHECK ("role" IN ('mechanic', 'advisor'))
);

-- AlterTable
ALTER TABLE "Job"
    ADD COLUMN "vin" TEXT NOT NULL,
    ADD COLUMN "approvedCents" INTEGER NOT NULL,
    ADD COLUMN "isOpen" BOOLEAN NOT NULL,
    ADD COLUMN "changeNumber" BIGINT NOT NULL,
    ADD CONSTRAINT "Job_approvedCents_check" CHECK ("approvedCents" >= 0);

-- A message number belongs to one shop, so two shops can use the same one.
-- DropIndex
DROP INDEX "Job_messageNumber_key";

-- CreateIndex
CREATE UNIQUE INDEX "Shop_companyLocationId_key" ON "Shop"("companyLocationId");

-- CreateIndex
CREATE UNIQUE INDEX "Job_shopId_messageNumber_key" ON "Job"("shopId", "messageNumber");

-- AddForeignKey
ALTER TABLE "ShopPerson" ADD CONSTRAINT "ShopPerson_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Job" ADD CONSTRAINT "Job_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
