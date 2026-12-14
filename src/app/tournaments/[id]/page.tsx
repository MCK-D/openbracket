import Link from "next/link";
import { notFound } from "next/navigation";
import { auth } from "~/server/auth";
import { loadSourceFreshness } from "~/server/connectors/freshness";
import { db } from "~/server/db";
import { getTournamentBracket } from "~/server/domain/tournament-bracket";
import { SourceFreshness } from "./source-freshness";
import { TournamentCompetition } from "./tournament-competition";
export const dynamic = "force-dynamic";
export default async function TournamentPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const [{ id }, session] = await Promise.all([params, auth()]);
  const canManage = session?.user.role === "ADMIN";
  const tournament = await db.tournament.findFirst({
    where: { id, ...(canManage ? {} : { visibility: "PUBLIC" }) },
    include: {
      entrants: { orderBy: { seed: "asc" } },
      matches: { orderBy: { round: "asc" } },
    },
  });
  if (!tournament) notFound();
  const freshness = await loadSourceFreshness(db, tournament);
  const draft =
    tournament.status === "DRAFT" || tournament.status === "REGISTRATION";
  const dateFormat = new Intl.DateTimeFormat("en", {
    dateStyle: "long",
    timeStyle: "short",
    timeZone: tournament.timezone,
  });
  return (
    <main id="main" className="mx-auto min-h-[75vh] max-w-6xl px-6 py-14">
      <Link
        href={canManage ? "/tournaments/manage" : "/"}
        className="text-sm underline underline-offset-4"
      >
        {canManage ? "Manage tournaments" : "Back to tournaments"}
      </Link>
      <h1 className="mt-8 text-4xl font-semibold tracking-tight break-words">
        {tournament.name}
      </h1>
      <p className="text-muted-foreground mt-3">
        {tournament.game} ·{" "}
        {tournament.format.toLowerCase().replaceAll("_", " ")} ·{" "}
        {tournament.status.toLowerCase()}
        {tournament.visibility === "INVITE_ONLY" && " · Private"}
      </p>
      <p className="text-muted-foreground mt-2 text-sm break-words">
        <time dateTime={tournament.startsAt.toISOString()}>
          {dateFormat.format(tournament.startsAt)}
        </time>
        {tournament.endsAt && (
          <>
            {" "}
            to{" "}
            <time dateTime={tournament.endsAt.toISOString()}>
              {dateFormat.format(tournament.endsAt)}
            </time>
          </>
        )}{" "}
        ({tournament.timezone}){" · "}
        {tournament.location.toLowerCase().replaceAll("_", " ")}
        {tournament.venue && ` · ${tournament.venue}`}
      </p>
      {freshness && tournament.sourceUrl && (
        <SourceFreshness
          sourceUrl={tournament.sourceUrl}
          freshness={freshness}
          format={dateFormat}
        />
      )}
      {tournament.description && (
        <p className="mt-5 max-w-prose break-words whitespace-pre-wrap">
          {tournament.description}
        </p>
      )}
      {tournament.rules && (
        <details className="mt-4">
          <summary className="cursor-pointer font-semibold">
            Tournament rules
          </summary>
          <p className="mt-2 max-w-prose break-words whitespace-pre-wrap">
            {tournament.rules}
          </p>
        </details>
      )}
      {tournament.entryMode ? (
        <TournamentCompetition
          id={id}
          revision={tournament.revision}
          canManage={canManage}
          draft={draft}
          team={tournament.entryMode === "TEAM"}
          capacity={tournament.capacity}
          rosterMin={tournament.rosterMin}
          rosterMax={tournament.rosterMax}
          entrants={tournament.entrants.map(({ id, name, players }) => ({
            id,
            name,
            players,
          }))}
          bracket={getTournamentBracket(tournament)?.state ?? null}
        />
      ) : (
        <section aria-labelledby="matches-heading" className="mt-12">
          <h2 id="matches-heading" className="text-2xl font-semibold">
            Match schedule
          </h2>
          <p className="text-muted-foreground my-4 text-sm">
            Times are shown in UTC.
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <caption className="sr-only">
                Matches for {tournament.name}
              </caption>
              <thead>
                <tr className="border-border border-b">
                  {["Round", "Participants", "Result", "Starts at"].map((h) => (
                    <th scope="col" key={h} className="px-3 py-4">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {tournament.matches.map((match) => (
                  <tr key={match.id} className="border-border border-b">
                    <td className="px-3 py-5">{match.round}</td>
                    <td className="px-3 py-5">
                      {match.homeName} vs {match.awayName}
                    </td>
                    <td className="px-3 py-5">
                      {match.completedAt
                        ? `${match.homeScore} - ${match.awayScore}`
                        : "Scheduled"}
                    </td>
                    <td className="px-3 py-5">
                      <time dateTime={match.startsAt.toISOString()}>
                        {match.startsAt
                          .toISOString()
                          .replace("T", " ")
                          .slice(0, 16)}{" "}
                        UTC
                      </time>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </main>
  );
}
