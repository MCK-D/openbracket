CREATE TYPE "EntryMode" AS ENUM ('SOLO', 'TEAM');
CREATE TYPE "TournamentLocation" AS ENUM ('ONLINE', 'IN_PERSON', 'MIXED');

ALTER TABLE "Tournament"
    ADD COLUMN "entryMode" "EntryMode",
    ADD COLUMN "endsAt" TIMESTAMP(3),
    ADD COLUMN "capacity" INTEGER NOT NULL DEFAULT 32,
    ADD COLUMN "rosterMin" INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN "rosterMax" INTEGER NOT NULL DEFAULT 8,
    ADD COLUMN "bestOf" INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN "timezone" TEXT NOT NULL DEFAULT 'UTC',
    ADD COLUMN "location" "TournamentLocation" NOT NULL DEFAULT 'ONLINE',
    ADD COLUMN "venue" TEXT NOT NULL DEFAULT '',
    ADD COLUMN "description" TEXT NOT NULL DEFAULT '',
    ADD COLUMN "rules" TEXT NOT NULL DEFAULT '',
    ADD COLUMN "revision" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "TournamentEntrant" (
    "id" TEXT NOT NULL,
    "tournamentId" TEXT NOT NULL,
    "seed" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "players" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    CONSTRAINT "TournamentEntrant_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "TournamentEntrant_tournamentId_fkey" FOREIGN KEY ("tournamentId")
        REFERENCES "Tournament"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "TournamentEntrant_tournamentId_seed_key"
    ON "TournamentEntrant"("tournamentId", "seed");

ALTER TABLE "Match"
    ADD COLUMN "bracketKey" TEXT,
    ADD COLUMN "homeEntrantId" TEXT,
    ADD COLUMN "awayEntrantId" TEXT;

CREATE UNIQUE INDEX "Match_tournamentId_bracketKey_key"
    ON "Match"("tournamentId", "bracketKey");
