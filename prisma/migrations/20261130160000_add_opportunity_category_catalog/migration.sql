CREATE TABLE "OpportunityCategory" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameKey" TEXT NOT NULL,
    CONSTRAINT "OpportunityCategory_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "OpportunitySubcategory" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameKey" TEXT NOT NULL,
    "categoryId" TEXT NOT NULL,
    CONSTRAINT "OpportunitySubcategory_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "_OpportunityToOpportunitySubcategory" (
    "A" TEXT NOT NULL,
    "B" TEXT NOT NULL,
    CONSTRAINT "_OpportunityToOpportunitySubcategory_AB_pkey" PRIMARY KEY ("A", "B")
);

CREATE UNIQUE INDEX "OpportunityCategory_nameKey_key" ON "OpportunityCategory"("nameKey");
CREATE UNIQUE INDEX "OpportunitySubcategory_categoryId_nameKey_key" ON "OpportunitySubcategory"("categoryId", "nameKey");
CREATE INDEX "_OpportunityToOpportunitySubcategory_B_index" ON "_OpportunityToOpportunitySubcategory"("B");

ALTER TABLE "OpportunitySubcategory" ADD CONSTRAINT "OpportunitySubcategory_categoryId_fkey"
    FOREIGN KEY ("categoryId") REFERENCES "OpportunityCategory"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "_OpportunityToOpportunitySubcategory" ADD CONSTRAINT "_OpportunityToOpportunitySubcategory_A_fkey"
    FOREIGN KEY ("A") REFERENCES "Opportunity"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "_OpportunityToOpportunitySubcategory" ADD CONSTRAINT "_OpportunityToOpportunitySubcategory_B_fkey"
    FOREIGN KEY ("B") REFERENCES "OpportunitySubcategory"("id") ON DELETE CASCADE ON UPDATE CASCADE;
