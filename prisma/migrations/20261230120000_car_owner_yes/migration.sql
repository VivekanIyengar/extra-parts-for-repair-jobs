-- M3 slice 1: the link to the car owner, and the answer. No row is changed or
-- deleted. M0's table "Approval" stays as it is, and nothing uses it any more.
-- After this, the app must be started with the code of M3.

-- AlterTable. Whole basis points: 4000 is 40%. Empty: nothing can be sent yet.
ALTER TABLE "Shop"
    ADD COLUMN "markupBps" INTEGER,
    ADD CONSTRAINT "Shop_markupBps_check" CHECK ("markupBps" BETWEEN 0 AND 100000);

-- AlterTable. The yeses that the shop's own price already has in it.
ALTER TABLE "Job" ADD COLUMN "includedYeses" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateTable. What the car owner is asked, fixed when it is sent. Without a
-- "codeHash" and an "expiresAt" it was read aloud on the phone.
CREATE TABLE "Offer" (
    "id" TEXT NOT NULL,
    "partRequestId" TEXT NOT NULL,
    "shopPriceCents" INTEGER NOT NULL,
    "markupBps" INTEGER NOT NULL,
    "ownerPriceCents" INTEGER NOT NULL,
    "laborCents" INTEGER NOT NULL,
    "codeHash" TEXT,
    "sentBy" TEXT NOT NULL,
    "sentRole" TEXT NOT NULL,
    "sentAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMPTZ(3),
    "answer" TEXT,
    "answeredHow" TEXT,
    "answeredName" TEXT,
    "answeredAt" TIMESTAMPTZ(3),
    "answeredTotalCents" INTEGER,

    CONSTRAINT "Offer_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "Offer_prices_check" CHECK ("shopPriceCents" > 0 AND "markupBps" >= 0 AND "ownerPriceCents" > 0 AND "laborCents" >= 0),
    CONSTRAINT "Offer_link_check" CHECK (("codeHash" IS NULL) = ("expiresAt" IS NULL)),
    CONSTRAINT "Offer_answer_check" CHECK ("answer" IN ('yes', 'no')),
    CONSTRAINT "Offer_answeredHow_check" CHECK ("answeredHow" IN ('link', 'phone')),
    -- All of an answer, or nothing of it.
    CONSTRAINT "Offer_whole_answer_check" CHECK (num_nonnulls("answer", "answeredHow", "answeredName", "answeredAt", "answeredTotalCents") IN (0, 5))
);

-- CreateIndex
CREATE UNIQUE INDEX "Offer_codeHash_key" ON "Offer"("codeHash");

-- AlterTable. "offerId" is the only offer that can still be answered.
ALTER TABLE "PartRequest"
    ADD COLUMN "offerId" TEXT,
    DROP CONSTRAINT "PartRequest_status_check",
    ADD CONSTRAINT "PartRequest_status_check" CHECK ("status" IN ('started', 'sent', 'declined', 'expired', 'ordering', 'ordered', 'needs_person', 'stopped', 'withdrawn', 'removed')),
    ADD CONSTRAINT "PartRequest_sent_check" CHECK ("status" <> 'sent' OR "offerId" IS NOT NULL);

-- CreateIndex
CREATE UNIQUE INDEX "PartRequest_offerId_key" ON "PartRequest"("offerId");

-- One open request per job and part, now also after these: declined and expired.
-- Not shown in schema.prisma. It names the statuses that are OVER, so a status
-- added later blocks until someone decides.
DROP INDEX "PartRequest_one_open_per_part";
CREATE UNIQUE INDEX "PartRequest_one_open_per_part" ON "PartRequest"("jobId", "variantId") WHERE "status" NOT IN ('stopped', 'withdrawn', 'removed', 'ordered', 'declined', 'expired');

-- AddForeignKey
ALTER TABLE "Offer" ADD CONSTRAINT "Offer_partRequestId_fkey" FOREIGN KEY ("partRequestId") REFERENCES "PartRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartRequest" ADD CONSTRAINT "PartRequest_offerId_fkey" FOREIGN KEY ("offerId") REFERENCES "Offer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AlterTable. The car owner's answer goes to the shop's own software too.
ALTER TABLE "ShopResult"
    DROP CONSTRAINT "ShopResult_outcome_check",
    ADD CONSTRAINT "ShopResult_outcome_check" CHECK ("outcome" IN ('yes', 'no', 'ordered', 'stopped', 'needs_person'));
