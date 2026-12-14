import { notFound } from "next/navigation";
import { auth } from "~/server/auth";
import { db } from "~/server/db";
import { loadLiveDashboard } from "~/server/domain/live-dashboard";
import { LiveDashboard } from "./live-dashboard";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const tournament = await db.tournament.findFirst({
    where: { id, visibility: "PUBLIC" },
    select: { name: true },
  });
  return { title: tournament ? `${tournament.name} live` : "Live dashboard" };
}

/** The screen an organizer projects: readable from the back of a room, updated as results arrive. */
export default async function LivePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const [{ id }, session] = await Promise.all([params, auth()]);
  const view = await loadLiveDashboard(db, id, session?.user.role === "ADMIN");
  if (!view) notFound();
  return <LiveDashboard {...view} />;
}
