import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Button } from "~/components/ui/button";
import { auth } from "~/server/auth";
import { db } from "~/server/db";

export default async function ManageTournamentsPage() {
  const session = await auth();
  if (!session) redirect("/api/auth/signin?callbackUrl=/tournaments/manage");
  if (session.user.role !== "ADMIN") notFound();

  const tournaments = await db.tournament.findMany({
    where: { entryMode: { not: null } },
    orderBy: { createdAt: "desc" },
    select: { id: true, name: true, status: true, visibility: true },
  });
  return (
    <main id="main" className="mx-auto min-h-[75vh] max-w-4xl px-6 py-12">
      <div className="mb-8 flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-4xl font-semibold tracking-tight">
          Manage tournaments
        </h1>
        <Button asChild>
          <Link href="/tournaments/new">Create tournament</Link>
        </Button>
      </div>
      {tournaments.length ? (
        <ul className="divide-border border-border divide-y border-y">
          {tournaments.map((tournament) => (
            <li
              key={tournament.id}
              className="flex flex-wrap items-center justify-between gap-3 py-4"
            >
              <Link
                href={`/tournaments/${tournament.id}`}
                className="min-w-0 font-semibold break-words underline-offset-4 hover:underline"
              >
                {tournament.name}
              </Link>
              <span className="text-muted-foreground text-sm">
                {tournament.status.toLowerCase()} ·{" "}
                {tournament.visibility === "PUBLIC" ? "Public" : "Private"}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p>No tournaments to manage yet.</p>
      )}
    </main>
  );
}
