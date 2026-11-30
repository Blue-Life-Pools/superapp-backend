CREATE TABLE "OpportunityContractor" (
    "nameKey" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    CONSTRAINT "OpportunityContractor_pkey" PRIMARY KEY ("nameKey")
);

INSERT INTO "OpportunityContractor" ("nameKey", "name")
VALUES ('humberto/ motors', 'Humberto/ Motors');

WITH names AS (
    SELECT btrim(regexp_replace(contractor, '[[:space:]]+', ' ', 'g')) AS name
    FROM "Opportunity"
    WHERE "deletedAt" IS NULL AND contractor IS NOT NULL
)
INSERT INTO "OpportunityContractor" ("nameKey", "name")
SELECT lower(name), min(name)
FROM names
WHERE name <> ''
GROUP BY lower(name)
ON CONFLICT ("nameKey") DO NOTHING;
