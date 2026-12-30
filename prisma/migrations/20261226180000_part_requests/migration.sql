-- M2 slice 2. One new table. Nothing that exists is changed or deleted.

-- CreateTable
CREATE TABLE "PartRequest" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'started',
    "variantId" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "pictureUrl" TEXT,
    "priceCents" INTEGER NOT NULL,
    "locationId" TEXT NOT NULL,
    "stockSeen" INTEGER,
    "readAt" TIMESTAMPTZ(3) NOT NULL,
    "requestedBy" TEXT NOT NULL,
    "requestedRole" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PartRequest_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PartRequest_status_check" CHECK ("status" IN ('started', 'stopped', 'withdrawn')),
    CONSTRAINT "PartRequest_priceCents_check" CHECK ("priceCents" > 0),
    -- Empty means unknown. Nobody can request a part that is sold out.
    CONSTRAINT "PartRequest_stockSeen_check" CHECK ("stockSeen" > 0),
    CONSTRAINT "PartRequest_requestedRole_check" CHECK ("requestedRole" IN ('mechanic', 'advisor'))
);

-- One open request per job and part. Not shown in schema.prisma. It names the
-- statuses that are OVER, so a status added later blocks until someone decides.
CREATE UNIQUE INDEX "PartRequest_one_open_per_part" ON "PartRequest"("jobId", "variantId") WHERE "status" NOT IN ('stopped', 'withdrawn');

-- AddForeignKey
ALTER TABLE "PartRequest" ADD CONSTRAINT "PartRequest_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
