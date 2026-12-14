"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "~/components/ui/button";
import type { DashboardData, DashboardMatch } from "~/lib/dashboard";
import { summarizeForAnnouncement } from "~/lib/live-announcer";

/** The page is also refreshed on this timer, for tournaments that publish no events (imported ones) and for blocked event streams. */
const SAFETY_REFRESH_MS = 60_000;
/** Results that arrive together are read out and applied together. */
const BATCH_MS = 400;
/** A dropped stream reconnects by itself every 25 s; only a longer silence is worth saying. */
const TROUBLE_AFTER_MS = 8_000;

const REFRESH_EVENTS = [
  "match.scored",
  "tournament.started",
  "roster.changed",
  "reset",
] as const;

type Props = {
  id: string;
  name: string;
  game: string;
  status: string;
  revision: number;
  data: DashboardData;
};

export function LiveDashboard({
  id,
  name,
  game,
  status,
  revision,
  data,
}: Props) {
  const router = useRouter();
  const root = useRef<HTMLDivElement>(null);
  const [announcement, setAnnouncement] = useState("");
  const [trouble, setTrouble] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  // The first connection asks for what happened after the page was rendered.
  const firstRevision = useRef(revision);

  useEffect(() => {
    const url = `/api/v1/tournaments/${encodeURIComponent(id)}/events?after=${firstRevision.current}`;
    const source = new EventSource(url);
    let batch: { type: string; complete?: unknown }[] = [];
    let flush: ReturnType<typeof setTimeout> | undefined;
    let silence: ReturnType<typeof setTimeout> | undefined;

    const onEvent = (event: Event) => {
      let complete: unknown;
      try {
        complete = (
          JSON.parse((event as MessageEvent<string>).data) as {
            complete?: unknown;
          }
        ).complete;
      } catch {
        // An unreadable event still means "something changed": refresh below.
      }
      batch.push({ type: event.type, complete });
      clearTimeout(flush);
      flush = setTimeout(() => {
        const message = summarizeForAnnouncement(batch);
        batch = [];
        if (message) setAnnouncement(message);
        router.refresh();
      }, BATCH_MS);
    };
    for (const type of REFRESH_EVENTS) source.addEventListener(type, onEvent);
    source.addEventListener("closed", () => source.close());
    source.onopen = () => {
      clearTimeout(silence);
      setTrouble(false);
    };
    source.onerror = () => {
      silence ??= setTimeout(() => setTrouble(true), TROUBLE_AFTER_MS);
    };
    const safety = setInterval(() => router.refresh(), SAFETY_REFRESH_MS);
    return () => {
      source.close();
      clearTimeout(flush);
      clearTimeout(silence);
      clearInterval(safety);
    };
  }, [id, router]);

  useEffect(() => {
    const onChange = () => setFullscreen(document.fullscreenElement !== null);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  const toggleFullscreen = useCallback(async () => {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await root.current?.requestFullscreen();
  }, []);

  useEffect(() => {
    // Alt+Shift+F: a modified shortcut, so it never fires while someone types or dictates.
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey && event.shiftKey && event.code === "KeyF") {
        event.preventDefault();
        void toggleFullscreen();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleFullscreen]);

  return (
    <div ref={root} className="bg-background min-h-screen">
      <main
        id="main"
        className="mx-auto max-w-[110rem] px-[clamp(1rem,3vw,4rem)] py-[clamp(1.5rem,3vw,3rem)]"
      >
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-[clamp(2rem,4.5vw,4.5rem)] leading-tight font-bold tracking-tight break-words">
              {name}
            </h1>
            <p className="text-muted-foreground text-[clamp(1.125rem,2vw,2rem)]">
              {game} · {status.toLowerCase()}
            </p>
          </div>
          <div className="flex flex-wrap gap-3">
            <Button asChild variant="outline">
              <Link href={`/tournaments/${id}`}>Tournament page</Link>
            </Button>
            <Button
              type="button"
              aria-pressed={fullscreen}
              aria-keyshortcuts="Alt+Shift+F"
              onClick={() => void toggleFullscreen()}
            >
              {fullscreen ? "Exit full screen" : "Full screen"}
            </Button>
          </div>
        </header>

        {trouble && (
          <p
            role="status"
            className="border-border mt-4 rounded-md border-2 p-3 text-[clamp(1rem,1.6vw,1.5rem)]"
          >
            Live updates are interrupted. This screen keeps trying and also
            reloads every minute.
          </p>
        )}
        <p className="sr-only" role="status" aria-live="polite">
          {announcement}
        </p>

        {data.champion && data.complete && (
          <p className="bg-primary text-primary-foreground mt-8 rounded-lg p-[clamp(1rem,2vw,2rem)] text-[clamp(1.75rem,3.5vw,3.5rem)] font-bold break-words">
            Champion: {data.champion}
          </p>
        )}

        <div className="mt-10 grid gap-x-10 gap-y-12 lg:grid-cols-2">
          <MatchSection
            title="Playing now"
            empty="No match is ready to play."
            matches={data.now}
            emphasis
          />
          <MatchSection
            title="Up next"
            empty="Nothing is waiting on a result."
            matches={data.next}
          />
          <MatchSection
            title="Latest results"
            empty="No results yet."
            matches={data.results}
          />
        </div>

        <section aria-labelledby="bracket-heading" className="mt-14">
          <h2
            id="bracket-heading"
            className="text-[clamp(1.5rem,2.8vw,2.75rem)] font-semibold"
          >
            Bracket
          </h2>
          {data.rounds.length === 0 ? (
            <p className="text-muted-foreground mt-4 text-[clamp(1.125rem,1.8vw,1.75rem)]">
              The bracket appears once the tournament has at least two entrants.
            </p>
          ) : (
            <div className="mt-6 grid grid-cols-[repeat(auto-fit,minmax(min(100%,22rem),1fr))] gap-8">
              {data.rounds.map((round) => (
                <section key={round.title} aria-label={round.title}>
                  <h3 className="text-muted-foreground mb-3 text-[clamp(1.125rem,1.8vw,1.75rem)] font-semibold">
                    {round.title}
                  </h3>
                  <ul className="grid gap-3">
                    {round.matches.map((match) => (
                      <MatchCard key={match.id} match={match} />
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}

function MatchSection({
  title,
  empty,
  matches,
  emphasis = false,
}: {
  title: string;
  empty: string;
  matches: DashboardMatch[];
  emphasis?: boolean;
}) {
  const heading = `${title.toLowerCase().replaceAll(" ", "-")}-heading`;
  return (
    <section
      aria-labelledby={heading}
      className={emphasis ? "lg:col-span-2" : undefined}
    >
      <h2
        id={heading}
        className="text-[clamp(1.5rem,2.8vw,2.75rem)] font-semibold"
      >
        {title}
      </h2>
      {matches.length === 0 ? (
        <p className="text-muted-foreground mt-3 text-[clamp(1.125rem,1.8vw,1.75rem)]">
          {empty}
        </p>
      ) : (
        <ul
          className={
            emphasis
              ? "mt-4 grid grid-cols-[repeat(auto-fit,minmax(min(100%,28rem),1fr))] gap-4"
              : "mt-4 grid gap-3"
          }
        >
          {matches.map((match) => (
            <MatchCard key={match.id} match={match} large={emphasis} />
          ))}
        </ul>
      )}
    </section>
  );
}

function MatchCard({
  match,
  large = false,
}: {
  match: DashboardMatch;
  large?: boolean;
}) {
  const side = (label: string, index: 0 | 1) => (
    <span className="flex items-baseline justify-between gap-4">
      <span
        className={match.winner === label ? "font-bold" : "text-foreground/90"}
      >
        {label}
        {match.winner === label && <span className="sr-only"> (winner)</span>}
      </span>
      {match.score && (
        <span className="font-bold tabular-nums">{match.score[index]}</span>
      )}
    </span>
  );
  return (
    <li
      className={
        "border-border rounded-lg border-2 p-[clamp(0.75rem,1.4vw,1.5rem)] " +
        (large ? "bg-muted" : "bg-background")
      }
    >
      <p className="text-muted-foreground text-[clamp(1rem,1.5vw,1.375rem)]">
        {match.label}
      </p>
      <p className="mt-1 grid gap-1 text-[clamp(1.5rem,2.6vw,3rem)] leading-snug break-words">
        {side(match.home, 0)}
        {side(match.away, 1)}
      </p>
    </li>
  );
}
