-- CreateTable
CREATE TABLE "SourceSync" (
    "connectorId" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "snapshot" JSONB,
    "contentHash" TEXT,
    "fetchedAt" TIMESTAMP(3),
    "nextAttemptAt" TIMESTAMP(3),
    "consecutiveFailures" INTEGER NOT NULL DEFAULT 0,
    "lastErrorKind" TEXT,
    "leaseUntil" TIMESTAMP(3),

    CONSTRAINT "SourceSync_pkey" PRIMARY KEY ("connectorId","externalId")
);

-- CreateIndex
CREATE INDEX "SourceSync_fetchedAt_idx" ON "SourceSync"("fetchedAt");
