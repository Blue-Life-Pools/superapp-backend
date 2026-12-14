CREATE TABLE "OpportunityEstimateContact" (
    "propertyId" TEXT NOT NULL,
    "emails" TEXT,
    "comment" TEXT NOT NULL DEFAULT '',
    CONSTRAINT "OpportunityEstimateContact_pkey" PRIMARY KEY ("propertyId"),
    CONSTRAINT "OpportunityEstimateContact_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
