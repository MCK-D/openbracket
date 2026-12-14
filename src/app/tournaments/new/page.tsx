import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { auth } from "~/server/auth";
import { CreateTournamentForm } from "./create-tournament-form";

export default async function NewTournamentPage() {
  const session = await auth();
  if (!session) redirect("/api/auth/signin?callbackUrl=/tournaments/new");
  if (session.user.role !== "ADMIN") notFound();

  return (
    <main id="main" className="mx-auto min-h-[75vh] max-w-3xl px-6 py-12">
      <Link
        href="/tournaments/manage"
        className="text-sm underline underline-offset-4"
      >
        Manage tournaments
      </Link>
      <h1 className="mt-6 mb-8 text-4xl font-semibold tracking-tight">
        Create tournament
      </h1>
      <CreateTournamentForm />
    </main>
  );
}
