-- M2 slice 3: the phone yes, and its order. No row is changed or deleted.
-- After this, slice 2's code can no longer save a request, so the app must be
-- started with the code of slice 3.

-- AlterTable
ALTER TABLE "Shop" ADD COLUMN "companyContactId" TEXT;

-- CreateTable
CREATE TABLE "ShopName" (
    "shopId" TEXT NOT NULL,
    "name" TEXT NOT NULL,

    CONSTRAINT "ShopName_pkey" PRIMARY KEY ("shopId", "name")
);

-- CreateTable. The key is the request, so there is never a second yes.
CREATE TABLE "PhoneYes" (
    "partRequestId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "priceCents" INTEGER NOT NULL,
    "saidAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PhoneYes_pkey" PRIMARY KEY ("partRequestId"),
    CONSTRAINT "PhoneYes_priceCents_check" CHECK ("priceCents" > 0)
);

-- AlterTable. A removed row stays, with who and when.
ALTER TABLE "PartRequest"
    ADD COLUMN "removedBy" TEXT,
    ADD COLUMN "removedAt" TIMESTAMPTZ(3),
    DROP CONSTRAINT "PartRequest_status_check",
    ADD CONSTRAINT "PartRequest_status_check" CHECK ("status" IN ('started', 'ordering', 'ordered', 'needs_person', 'stopped', 'withdrawn', 'removed')),
    ADD CONSTRAINT "PartRequest_removed_check" CHECK (("status" = 'removed') = ("removedBy" IS NOT NULL AND "removedAt" IS NOT NULL));

-- One open request per job and part, now also after these: removed and ordered.
-- Not shown in schema.prisma. It names the statuses that are OVER, so a status
-- added later blocks until someone decides.
DROP INDEX "PartRequest_one_open_per_part";
CREATE UNIQUE INDEX "PartRequest_one_open_per_part" ON "PartRequest"("jobId", "variantId") WHERE "status" NOT IN ('stopped', 'withdrawn', 'removed', 'ordered');

-- AlterTable. M0's rows keep these empty, and the app never works on those.
ALTER TABLE "OrderRequest"
    ADD COLUMN "partRequestId" TEXT,
    ADD COLUMN "companyLocationId" TEXT,
    ADD COLUMN "companyContactId" TEXT,
    ADD COLUMN "priceCents" INTEGER,
    ADD COLUMN "poNumber" TEXT,
    ADD COLUMN "vehicle" TEXT,
    ADD CONSTRAINT "OrderRequest_details_check" CHECK ("partRequestId" IS NULL OR ("companyLocationId" IS NOT NULL AND "companyContactId" IS NOT NULL AND "priceCents" IS NOT NULL AND "poNumber" IS NOT NULL AND "vehicle" IS NOT NULL));

-- CreateIndex. One request never gets a second order row.
CREATE UNIQUE INDEX "OrderRequest_partRequestId_key" ON "OrderRequest"("partRequestId");

-- AddForeignKey
ALTER TABLE "ShopName" ADD CONSTRAINT "ShopName_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PhoneYes" ADD CONSTRAINT "PhoneYes_partRequestId_fkey" FOREIGN KEY ("partRequestId") REFERENCES "PartRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderRequest" ADD CONSTRAINT "OrderRequest_partRequestId_fkey" FOREIGN KEY ("partRequestId") REFERENCES "PartRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
