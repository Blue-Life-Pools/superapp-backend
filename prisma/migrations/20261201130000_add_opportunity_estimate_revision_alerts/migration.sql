BEGIN;

ALTER TABLE "OpportunityEmailReceipt" ADD COLUMN "revisedDescription" TEXT;

CREATE INDEX "OpportunityEmailReceipt_revision_received_idx"
    ON "OpportunityEmailReceipt" ("receivedAt" DESC)
    WHERE "revisedDescription" IS NOT NULL;

CREATE TABLE "OpportunityEstimateRevisionRead" (
    "receiptId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    CONSTRAINT "OpportunityEstimateRevisionRead_pkey" PRIMARY KEY ("receiptId", "userId"),
    CONSTRAINT "OpportunityEstimateRevisionRead_receiptId_fkey"
        FOREIGN KEY ("receiptId") REFERENCES "OpportunityEmailReceipt"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "OpportunityEstimateRevisionRead_userId_fkey"
        FOREIGN KEY ("userId") REFERENCES "AppUser"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "OpportunityEstimateRevisionRead_userId_idx" ON "OpportunityEstimateRevisionRead"("userId");

COMMIT;
