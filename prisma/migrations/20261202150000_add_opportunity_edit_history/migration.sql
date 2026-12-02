CREATE TABLE "OpportunityEdit" (
  "id" TEXT NOT NULL,
  "opportunityId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "OpportunityEdit_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "OpportunityEdit_opportunityId_fkey" FOREIGN KEY ("opportunityId")
    REFERENCES "Opportunity"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "OpportunityEdit_opportunityId_createdAt_idx" ON "OpportunityEdit"("opportunityId", "createdAt");
