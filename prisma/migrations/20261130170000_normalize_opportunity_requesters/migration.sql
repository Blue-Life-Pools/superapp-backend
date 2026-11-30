UPDATE "Opportunity" AS opportunity
SET "requestedBy" = requester.department
FROM (VALUES
    ('operaciones', 'Operaciones'),
    ('operations', 'Operaciones'),
    ('técnico', 'Operaciones'),
    ('tecnico', 'Operaciones'),
    ('technician', 'Operaciones'),
    ('manager', 'Operaciones'),
    ('comercial', 'Comercial'),
    ('commercial', 'Comercial'),
    ('health department', 'Health Department'),
    ('health deparment', 'Health Department'),
    ('healt department', 'Health Department'),
    ('health dept', 'Health Department')
) AS requester(original, department)
WHERE lower(btrim(regexp_replace(opportunity."requestedBy", '[[:space:]]+', ' ', 'g'))) = requester.original
  AND opportunity."requestedBy" IS DISTINCT FROM requester.department;
