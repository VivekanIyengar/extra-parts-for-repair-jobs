-- M3 slice 3: the shop decides. No row is changed or deleted. Every shop starts
-- with "order at once", as before.

-- AlterTable. True: a yes by link waits until an advisor has decided.
ALTER TABLE "Shop" ADD COLUMN "checksFirst" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable. The shop owner is a third role.
ALTER TABLE "ShopPerson"
    DROP CONSTRAINT "ShopPerson_role_check",
    ADD CONSTRAINT "ShopPerson_role_check" CHECK ("role" IN ('mechanic', 'advisor', 'shop-owner'));

-- AlterTable. "waiting": the car owner said yes, and nothing is ordered before an
-- advisor decides. A waiting one still blocks another request for the same part,
-- because the rule "PartRequest_one_open_per_part" names the statuses that are over.
ALTER TABLE "PartRequest"
    ADD COLUMN "decidedBy" TEXT,
    ADD COLUMN "decidedAt" TIMESTAMPTZ(3),
    ADD COLUMN "stopReason" TEXT,
    DROP CONSTRAINT "PartRequest_requestedRole_check",
    ADD CONSTRAINT "PartRequest_requestedRole_check" CHECK ("requestedRole" IN ('mechanic', 'advisor', 'shop-owner')),
    DROP CONSTRAINT "PartRequest_status_check",
    ADD CONSTRAINT "PartRequest_status_check" CHECK ("status" IN ('started', 'sent', 'declined', 'expired', 'waiting', 'ordering', 'ordered', 'needs_person', 'stopped', 'withdrawn', 'removed')),
    ADD CONSTRAINT "PartRequest_waiting_check" CHECK ("status" <> 'waiting' OR ("offerId" IS NOT NULL AND "decidedAt" IS NULL)),
    ADD CONSTRAINT "PartRequest_decided_check" CHECK (("decidedBy" IS NULL) = ("decidedAt" IS NULL)),
    ADD CONSTRAINT "PartRequest_stopReason_check" CHECK ("stopReason" IS NULL OR ("decidedAt" IS NOT NULL AND char_length("stopReason") BETWEEN 1 AND 200));

-- AlterTable. A link that an advisor ended before there was an answer.
ALTER TABLE "Offer"
    ADD COLUMN "withdrawnBy" TEXT,
    ADD COLUMN "withdrawnAt" TIMESTAMPTZ(3),
    ADD CONSTRAINT "Offer_withdrawn_check" CHECK (("withdrawnBy" IS NULL) = ("withdrawnAt" IS NULL)),
    ADD CONSTRAINT "Offer_withdrawn_or_answered_check" CHECK ("withdrawnAt" IS NULL OR "answer" IS NULL);
