ALTER TABLE "OpportunityEstimateContact"
ADD COLUMN IF NOT EXISTS "recipientNames" JSONB NOT NULL DEFAULT '{}';
