-- CreateTable
CREATE TABLE "Job" (
    "id" TEXT NOT NULL,
    "messageNumber" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "repairOrderNumber" TEXT NOT NULL,
    "vehicle" TEXT NOT NULL,
    "work" TEXT NOT NULL,
    "receivedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Job_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Job_messageNumber_key" ON "Job"("messageNumber");

-- CreateIndex
CREATE UNIQUE INDEX "Job_shopId_repairOrderNumber_key" ON "Job"("shopId", "repairOrderNumber");
