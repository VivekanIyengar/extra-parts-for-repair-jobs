-- Reserve first: a part is reserved in Shopify before it is ordered. Both are saved
-- before the reservation is asked for, so that another program knows about it.
-- No row is changed or deleted.
ALTER TABLE "OrderRequest"
    ADD COLUMN "reservedUntil" TIMESTAMPTZ(3),
    ADD COLUMN "stockFree" JSONB;
