CREATE TABLE "OpportunityApproverChange" (
    "id" TEXT NOT NULL,
    "opportunityId" TEXT NOT NULL,
    "propertyName" TEXT NOT NULL,
    "estimateNumber" TEXT,
    "previousEmails" TEXT NOT NULL,
    "newEmail" TEXT NOT NULL,
    "newName" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OpportunityApproverChange_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "OpportunityApproverChange_opportunityId_fkey" FOREIGN KEY ("opportunityId") REFERENCES "Opportunity"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "OpportunityApproverChange_reviewedAt_createdAt_idx" ON "OpportunityApproverChange"("reviewedAt", "createdAt");
CREATE INDEX "OpportunityApproverChange_opportunityId_idx" ON "OpportunityApproverChange"("opportunityId");
