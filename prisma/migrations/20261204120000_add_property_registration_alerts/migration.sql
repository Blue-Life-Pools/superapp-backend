CREATE TABLE "PropertyRegistrationAlert" (
    "propertyId" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    CONSTRAINT "PropertyRegistrationAlert_pkey" PRIMARY KEY ("propertyId"),
    CONSTRAINT "PropertyRegistrationAlert_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "PropertyRegistrationAlert_completedAt_createdAt_idx" ON "PropertyRegistrationAlert"("completedAt", "createdAt");
