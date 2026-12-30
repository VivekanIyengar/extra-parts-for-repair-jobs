-- M3 slice 2: the photo and the note for the car owner. No row is changed.

-- AlterTable. Empty: no note.
ALTER TABLE "Offer"
    ADD COLUMN "note" TEXT,
    ADD CONSTRAINT "Offer_note_check" CHECK (char_length("note") BETWEEN 1 AND 500);

-- CreateTable. At most one photo for each link, already made small and without
-- its place. A table of its own, so reading a link never reads the picture too.
CREATE TABLE "OfferPhoto" (
    "offerId" TEXT NOT NULL,
    "picture" BYTEA NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,

    CONSTRAINT "OfferPhoto_pkey" PRIMARY KEY ("offerId"),
    CONSTRAINT "OfferPhoto_picture_check" CHECK (octet_length("picture") BETWEEN 1 AND 409600)
);

-- AddForeignKey
ALTER TABLE "OfferPhoto" ADD CONSTRAINT "OfferPhoto_offerId_fkey" FOREIGN KEY ("offerId") REFERENCES "Offer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
