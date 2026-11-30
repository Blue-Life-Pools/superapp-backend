BEGIN;

INSERT INTO "OpportunityContractor" ("nameKey", "name")
VALUES ('brian/ responsable pools', 'Brian/ Responsable Pools'), ('bluelife pools', 'BlueLife Pools')
ON CONFLICT ("nameKey") DO UPDATE SET name = EXCLUDED.name;

CREATE TEMPORARY TABLE "_ContractorAliases" (
    alias TEXT PRIMARY KEY,
    canonical TEXT NOT NULL
) ON COMMIT DROP;

INSERT INTO "_ContractorAliases" (alias, canonical) VALUES
    ('brian', 'Brian/ Responsable Pools'),
    ('brian/responsable pool', 'Brian/ Responsable Pools'),
    ('brian/responsable pools', 'Brian/ Responsable Pools'),
    ('brian responsable pool', 'Brian/ Responsable Pools'),
    ('brian responsable pools', 'Brian/ Responsable Pools'),
    ('blue life', 'BlueLife Pools'),
    ('blue life pool', 'BlueLife Pools'),
    ('blue life pools', 'BlueLife Pools'),
    ('bluelife', 'BlueLife Pools'),
    ('bluelife pool', 'BlueLife Pools'),
    ('bluelife pools', 'BlueLife Pools');

UPDATE "Opportunity" AS opportunity
SET contractor = aliases.canonical
FROM "_ContractorAliases" AS aliases
WHERE regexp_replace(lower(btrim(regexp_replace(opportunity.contractor, '[[:space:]]+', ' ', 'g'))), '[[:space:]]*/[[:space:]]*', '/', 'g') = aliases.alias
  AND opportunity.contractor IS DISTINCT FROM aliases.canonical;

DELETE FROM "OpportunityContractor" AS contractor
USING "_ContractorAliases" AS aliases
WHERE regexp_replace(lower(btrim(regexp_replace(contractor.name, '[[:space:]]+', ' ', 'g'))), '[[:space:]]*/[[:space:]]*', '/', 'g') = aliases.alias
  AND contractor."nameKey" <> lower(aliases.canonical);

COMMIT;
