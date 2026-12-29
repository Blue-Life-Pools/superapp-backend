CREATE TABLE "PropertyChange" (
    "id" TEXT NOT NULL,
    "propertyId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "userName" TEXT NOT NULL,
    "userEmail" TEXT NOT NULL,
    "fields" TEXT[] NOT NULL,
    "changedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PropertyChange_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PropertyChange_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "PropertyChange_propertyId_changedAt_id_idx" ON "PropertyChange"("propertyId", "changedAt", "id");
