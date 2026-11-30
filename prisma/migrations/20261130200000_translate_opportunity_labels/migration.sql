BEGIN;

UPDATE "Opportunity"
SET "requestedBy" = CASE "requestedBy"
    WHEN 'Operaciones' THEN 'Operations'
    WHEN 'Comercial' THEN 'Commercial'
END
WHERE "requestedBy" IN ('Operaciones', 'Comercial');

UPDATE "Opportunity" AS opportunity
SET categories = ARRAY(
    SELECT normalized.name
    FROM (
        SELECT CASE WHEN lower(trim(label)) = 'flotador' THEN 'Float' ELSE label END AS name, position
        FROM unnest(opportunity.categories) WITH ORDINALITY AS labels(label, position)
    ) AS normalized
    GROUP BY normalized.name
    ORDER BY min(normalized.position)
)
WHERE EXISTS (
    SELECT 1 FROM unnest(opportunity.categories) AS labels(label)
    WHERE lower(trim(label)) = 'flotador'
);

COMMIT;
