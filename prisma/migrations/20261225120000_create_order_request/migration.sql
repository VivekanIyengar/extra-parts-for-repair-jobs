-- CreateTable
CREATE TABLE "OrderRequest" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "variantId" TEXT NOT NULL,
    "locationId" TEXT NOT NULL,
    "locationName" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'waiting',
    "attempt" INTEGER NOT NULL DEFAULT 0,
    "holdsTurn" BOOLEAN NOT NULL DEFAULT false,
    "aliveAt" TIMESTAMPTZ(3),
    "claimedAt" TIMESTAMPTZ(6),
    "draftId" TEXT,
    "orderId" TEXT,
    "orderName" TEXT,
    "stockBefore" JSONB,
    "message" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderRequest_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "OrderRequest_status_check" CHECK ("status" IN ('waiting', 'claimed', 'drafted', 'completing', 'ordered', 'done', 'sold_out', 'failed', 'needs_person'))
);

-- CreateIndex
CREATE UNIQUE INDEX "OrderRequest_draftId_key" ON "OrderRequest"("draftId");

-- CreateIndex
CREATE UNIQUE INDEX "OrderRequest_orderId_key" ON "OrderRequest"("orderId");

-- One turn per part, across ALL locations. Not shown in schema.prisma.
CREATE UNIQUE INDEX "OrderRequest_one_turn_per_part" ON "OrderRequest"("shop", "variantId") WHERE "holdsTurn";
