-- CreateTable
CREATE TABLE "Approval" (
    "codeHash" TEXT NOT NULL,
    "shopName" TEXT NOT NULL,
    "car" TEXT NOT NULL,
    "part" TEXT NOT NULL,
    "totalCents" INTEGER NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "answer" TEXT,
    "answeredAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Approval_pkey" PRIMARY KEY ("codeHash"),
    CONSTRAINT "Approval_answer_check" CHECK ("answer" IN ('yes', 'no'))
);
