"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Button } from "~/components/ui/button";
import { api } from "~/trpc/react";

const control =
  "border-border bg-background min-h-11 w-full rounded-md border px-3 py-2 text-base";
const field = "grid min-w-0 gap-1.5 font-medium";

export function CreateTournamentForm() {
  const router = useRouter();
  const [entryMode, setEntryMode] = useState<"SOLO" | "TEAM">("SOLO");
  const [location, setLocation] = useState<"ONLINE" | "IN_PERSON" | "MIXED">(
    "ONLINE",
  );
  const [error, setError] = useState("");
  const create = api.tournament.create.useMutation();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const fields = new FormData(event.currentTarget);
    const text = (name: string) => String(fields.get(name) ?? "");
    const startsAt = new Date(text("startsAt"));
    const endsAt = text("endsAt") ? new Date(text("endsAt")) : undefined;
    if (!Number.isFinite(startsAt.getTime()) || startsAt <= new Date()) {
      setError("Enter a scheduled start in the future.");
      return;
    }
    if (endsAt && (!Number.isFinite(endsAt.getTime()) || endsAt <= startsAt)) {
      setError("Scheduled end must follow the start.");
      return;
    }
    const rosterMin = Number(text("rosterMin"));
    const rosterMax = Number(text("rosterMax"));
    if (entryMode === "TEAM" && rosterMax < rosterMin) {
      setError("Maximum roster size must be at least the minimum.");
      return;
    }
    try {
      const tournament = await create.mutateAsync({
        name: text("name"),
        game: text("game"),
        startsAt,
        endsAt,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        location,
        venue: text("venue"),
        description: text("description"),
        rules: text("rules"),
        format:
          text("format") === "DOUBLE_ELIMINATION"
            ? "DOUBLE_ELIMINATION"
            : "SINGLE_ELIMINATION",
        visibility: text("visibility") === "PUBLIC" ? "PUBLIC" : "INVITE_ONLY",
        entryMode,
        capacity: Number(text("capacity")),
        ...(entryMode === "TEAM" ? { rosterMin, rosterMax } : {}),
        bestOf: text("bestOf") === "5" ? 5 : text("bestOf") === "3" ? 3 : 1,
      });
      router.push(`/tournaments/${tournament.id}`);
    } catch (error) {
      setError(createErrorMessage(error));
    }
  }

  return (
    <form onSubmit={submit} className="grid gap-8">
      <fieldset
        disabled={create.isPending}
        className="border-border grid gap-5 rounded-xl border p-5 sm:grid-cols-2 sm:p-7"
      >
        <legend className="px-2 text-xl font-semibold">
          Tournament details
        </legend>
        <label className={field}>
          Tournament name
          <input
            name="name"
            className={control}
            required
            minLength={3}
            maxLength={100}
          />
        </label>
        <label className={field}>
          Game
          <input name="game" className={control} required maxLength={80} />
        </label>
        <label className={field}>
          Scheduled start{" "}
          <input
            type="datetime-local"
            name="startsAt"
            aria-describedby="start-timezone"
            className={control}
            required
          />
          <span
            id="start-timezone"
            className="text-muted-foreground text-sm font-normal"
          >
            Uses your device’s timezone.
          </span>
        </label>
        <label className={field}>
          Scheduled end (optional)
          <input
            type="datetime-local"
            name="endsAt"
            aria-describedby="start-timezone"
            className={control}
          />
        </label>
        <label className={field}>
          Visibility
          <select name="visibility" className={control}>
            <option value="PUBLIC">Public</option>
            <option value="INVITE_ONLY">Private · administrators only</option>
          </select>
        </label>
        <label className={field}>
          Location
          <select
            value={location}
            onChange={(event) => {
              const value = event.target.value;
              setLocation(
                value === "IN_PERSON" || value === "MIXED" ? value : "ONLINE",
              );
            }}
            className={control}
          >
            <option value="ONLINE">Online</option>
            <option value="IN_PERSON">In person</option>
            <option value="MIXED">Mixed</option>
          </select>
        </label>
        <label className={field}>
          {location === "ONLINE" ? "Online location (optional)" : "Venue"}
          <input
            name="venue"
            className={control}
            maxLength={200}
            required={location !== "ONLINE"}
          />
        </label>
        <label className={`${field} sm:col-span-2`}>
          Description (optional)
          <textarea
            name="description"
            rows={3}
            maxLength={2000}
            className={control}
          />
        </label>
        <label className={`${field} sm:col-span-2`}>
          Rules (optional)
          <textarea
            name="rules"
            rows={3}
            maxLength={4000}
            className={control}
          />
        </label>
      </fieldset>
      <fieldset
        disabled={create.isPending}
        className="border-border grid gap-5 rounded-xl border p-5 sm:grid-cols-2 sm:p-7"
      >
        <legend className="px-2 text-xl font-semibold">Bracket settings</legend>
        <label className={field}>
          Format
          <select name="format" className={control}>
            <option value="SINGLE_ELIMINATION">Single elimination</option>
            <option value="DOUBLE_ELIMINATION">Double elimination</option>
          </select>
        </label>
        <label className={field}>
          Match series
          <select name="bestOf" className={control}>
            <option value="1">Best of 1</option>
            <option value="3">Best of 3</option>
            <option value="5">Best of 5</option>
          </select>
        </label>
        <label className={field}>
          Entrant type
          <select
            value={entryMode}
            onChange={(event) =>
              setEntryMode(event.target.value === "TEAM" ? "TEAM" : "SOLO")
            }
            className={control}
          >
            <option value="SOLO">Solo players</option>
            <option value="TEAM">Teams</option>
          </select>
        </label>
        <label className={field}>
          Maximum entrants
          <input
            type="number"
            name="capacity"
            min={2}
            max={64}
            defaultValue={32}
            className={control}
            required
          />
        </label>
        {entryMode === "TEAM" && (
          <>
            <label className={field}>
              Minimum players per team
              <input
                type="number"
                name="rosterMin"
                min={1}
                max={16}
                defaultValue={1}
                className={control}
                required
              />
            </label>
            <label className={field}>
              Maximum players per team
              <input
                type="number"
                name="rosterMax"
                min={1}
                max={16}
                defaultValue={8}
                className={control}
                required
              />
            </label>
          </>
        )}
      </fieldset>
      <div>
        {error && (
          <p role="alert" className="mb-4 text-red-800">
            {error}
          </p>
        )}
        <Button type="submit" disabled={create.isPending}>
          {create.isPending ? "Creating…" : "Create tournament"}
        </Button>
      </div>
    </form>
  );
}

function createErrorMessage(error: unknown) {
  if (error && typeof error === "object" && "data" in error) {
    const data = error.data as
      { zodError?: { fieldErrors?: Record<string, string[]> } } | undefined;
    const fieldErrors = data?.zodError?.fieldErrors;
    if (fieldErrors) return Object.values(fieldErrors).flat().join(" ");
  }
  return error instanceof Error
    ? error.message
    : "Could not create the tournament.";
}
