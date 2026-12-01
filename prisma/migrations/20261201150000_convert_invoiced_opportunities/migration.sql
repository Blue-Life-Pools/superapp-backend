BEGIN;

CREATE FUNCTION "setInvoicedOpportunityStatus"()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    NEW."invoiceNumber" := NULLIF(btrim(NEW."invoiceNumber"), '');
    IF NEW."invoiceNumber" IS NOT NULL OR NEW."invoiceAmount" IS NOT NULL OR NEW."invoiceDate" IS NOT NULL THEN
        NEW.status := 'Converted';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "Opportunity_convert_when_invoiced"
BEFORE INSERT OR UPDATE OF "invoiceNumber", "invoiceAmount", "invoiceDate", status ON "Opportunity"
FOR EACH ROW EXECUTE FUNCTION "setInvoicedOpportunityStatus"();

UPDATE "Opportunity"
SET "invoiceNumber" = NULLIF(btrim("invoiceNumber"), '')
WHERE "invoiceNumber" IS DISTINCT FROM NULLIF(btrim("invoiceNumber"), '')
   OR (
       status IS DISTINCT FROM 'Converted'
       AND ("invoiceNumber" IS NOT NULL OR "invoiceAmount" IS NOT NULL OR "invoiceDate" IS NOT NULL)
   );

COMMIT;
