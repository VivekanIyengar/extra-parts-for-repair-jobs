-- M2 slice 4: the result of a request goes back to the shop's own software.
-- Requests that ended before this get no result, so nothing is sent for them.

-- CreateTable. One row per result, with the exact message. "place" is the order
-- in which they are sent. Empty "receivedAt" means: the shop system has not
-- confirmed it yet, so it is sent again.
CREATE TABLE "ShopResult" (
    "id" TEXT NOT NULL,
    "place" BIGSERIAL NOT NULL,
    "shopId" TEXT NOT NULL,
    "partRequestId" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "receivedAt" TIMESTAMPTZ(3),

    CONSTRAINT "ShopResult_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ShopResult_outcome_check" CHECK ("outcome" IN ('ordered', 'stopped', 'needs_person'))
);

-- CreateIndex. A request never gets the same result twice.
CREATE UNIQUE INDEX "ShopResult_partRequestId_outcome_key" ON "ShopResult"("partRequestId", "outcome");

-- CreateIndex
CREATE UNIQUE INDEX "ShopResult_place_key" ON "ShopResult"("place");

-- AddForeignKey
ALTER TABLE "ShopResult" ADD CONSTRAINT "ShopResult_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShopResult" ADD CONSTRAINT "ShopResult_partRequestId_fkey" FOREIGN KEY ("partRequestId") REFERENCES "PartRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AlterTable. Why an order was stopped, as a word from a fixed list.
ALTER TABLE "OrderRequest" ADD COLUMN "reasonCode" TEXT;

-- From now on, closing a job withdraws its requests without a yes. This does the
-- same for jobs that are closed already.
UPDATE "PartRequest" SET "status" = 'withdrawn'
WHERE "status" = 'started'
  AND "jobId" IN (SELECT "id" FROM "Job" WHERE NOT "isOpen");
