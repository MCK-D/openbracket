"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent } from "react";
import { Button } from "~/components/ui/button";
import { api } from "~/trpc/react";
import type { RouterInputs } from "~/trpc/react";
import type { BracketState } from "~/server/domain/engines/elimination";
import { TournamentBracket } from "./bracket";

type Action = RouterInputs["tournament"]["manage"]["action"];
type Entrant = { id: string; name: string; players: string[] };

export function TournamentCompetition({
  id,
  revision,
  draft,
  team,
  capacity,
  rosterMin,
  rosterMax,
  entrants,
  bracket,
  canManage,
}: {
  id: string;
  revision: number;
  draft: boolean;
  team: boolean;
  capacity: number;
  rosterMin: number;
  rosterMax: number;
  entrants: Entrant[];
  bracket: BracketState | null;
  canManage: boolean;
}) {
  const router = useRouter();
  const [refreshing, refresh] = useTransition();
  const [feedback, setFeedback] = useState<{ text: string; error: boolean }>();
  const mutation = api.tournament.manage.useMutation();
  const busy = mutation.isPending || refreshing;
  const editing = canManage && draft;
  const champion = entrants.find(({ id }) => id === bracket?.champion);

  async function manage(action: Action) {
    setFeedback(undefined);
    try {
      const result = await mutation.mutateAsync({
        tournamentId: id,
        revision,
        action,
      });
      const success =
        action.type === "start"
          ? "Tournament started."
          : action.type === "swap"
            ? "Seeds swapped."
            : action.type === "score"
              ? result.invalidated.length
                ? `Score saved. These matches need new scores: ${result.invalidated.join(", ")}.`
                : "Score saved."
              : "Roster saved.";
      setFeedback({ text: success, error: false });
      refresh(() => router.refresh());
      return true;
    } catch (error) {
      setFeedback({
        text:
          error instanceof Error
            ? error.message
            : "Could not save your changes.",
        error: true,
      });
      refresh(() => router.refresh());
      return false;
    }
  }

  return (
    <>
      {canManage && (
        <div className="mt-5">
          <div role="status" aria-live="polite">
            {feedback && !feedback.error && (
              <p className="text-primary text-sm">{feedback.text}</p>
            )}
          </div>
          {feedback?.error && (
            <p role="alert" className="text-sm text-red-800">
              {feedback.text}
            </p>
          )}
        </div>
      )}
      <section
        aria-labelledby="entrants-heading"
        className="border-border mt-8 rounded-xl border p-5 sm:p-7"
      >
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 id="entrants-heading" className="text-2xl font-semibold">
              {team ? "Teams" : "Players"}
            </h2>
            <p className="text-muted-foreground mt-1 text-sm">
              {entrants.length} / {capacity} spots filled
              {team && ` · ${rosterMin}–${rosterMax} players per team`}
            </p>
          </div>
          {editing && (
            <Button
              type="button"
              disabled={busy || entrants.length < 2}
              onClick={() => void manage({ type: "start" })}
            >
              Start tournament
            </Button>
          )}
        </div>
        {editing && (
          <div className="mt-5">
            <NameForm
              label={team ? "Team name" : "Player nickname"}
              button={team ? "Add team" : "Add player"}
              disabled={busy || entrants.length >= capacity}
              onSave={(name) => manage({ type: "addEntrant", name })}
            />
          </div>
        )}
        {entrants.length > 0 && (
          <ol className="divide-border border-border mt-5 divide-y border-t">
            {entrants.map((entrant, index) => (
              <li key={entrant.id} className="py-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0 break-words">
                    <span className="text-muted-foreground mr-3 text-xs">
                      Seed {index + 1}
                    </span>
                    <span className="font-semibold">{entrant.name}</span>
                  </div>
                  {editing && (
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11"
                      aria-label={`Remove ${entrant.name}`}
                      disabled={busy}
                      onClick={() =>
                        void manage({
                          type: "removeEntrant",
                          entrantId: entrant.id,
                        })
                      }
                    >
                      Remove
                    </Button>
                  )}
                </div>
                {team && (
                  <div className="mt-2">
                    {entrant.players.length > 0 ? (
                      <ul
                        aria-label={`Players on ${entrant.name}`}
                        className="flex flex-wrap gap-2"
                      >
                        {entrant.players.map((name) => (
                          <li
                            key={name}
                            className="bg-muted flex min-w-0 items-center gap-2 rounded-md px-2 py-1 text-sm"
                          >
                            <span className="min-w-0 break-words">{name}</span>
                            {editing && (
                              <Button
                                type="button"
                                variant="outline"
                                className="min-h-11 min-w-11"
                                disabled={busy}
                                aria-label={`Remove ${name} from ${entrant.name}`}
                                onClick={() =>
                                  void manage({
                                    type: "removePlayer",
                                    entrantId: entrant.id,
                                    name,
                                  })
                                }
                              >
                                ×
                              </Button>
                            )}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="text-muted-foreground text-sm">
                        No players yet.
                      </p>
                    )}
                    {editing && (
                      <div className="mt-3">
                        <NameForm
                          label={`Player nickname for ${entrant.name}`}
                          button={`Add player to ${entrant.name}`}
                          disabled={busy || entrant.players.length >= rosterMax}
                          onSave={(name) =>
                            manage({
                              type: "addPlayer",
                              entrantId: entrant.id,
                              name,
                            })
                          }
                        />
                      </div>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ol>
        )}
      </section>
      {champion && bracket?.complete && (
        <p className="bg-muted mt-5 rounded-lg px-5 py-4 font-semibold break-words">
          Champion · {champion.name}
        </p>
      )}
      <TournamentBracket
        matches={bracket?.matches ?? []}
        entrants={entrants}
        busy={busy}
        onSwap={
          editing
            ? (from, to) => void manage({ type: "swap", from, to })
            : undefined
        }
        onScore={
          canManage && !draft
            ? (matchId, score) => void manage({ type: "score", matchId, score })
            : undefined
        }
      />
    </>
  );
}

function NameForm({
  label,
  button,
  onSave,
  disabled,
}: {
  label: string;
  button: string;
  onSave: (name: string) => Promise<boolean>;
  disabled: boolean;
}) {
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const name = String(new FormData(form).get("name") ?? "").trim();
    if (await onSave(name)) form.reset();
  }

  return (
    <form onSubmit={submit} className="flex flex-wrap items-end gap-2">
      <label className="grid min-w-0 flex-1 basis-48 gap-1 text-sm">
        {label}
        <input
          name="name"
          disabled={disabled}
          required
          maxLength={60}
          className="border-border bg-background min-h-11 w-full rounded-md border px-3 text-base"
        />
      </label>
      <Button
        type="submit"
        variant="outline"
        className="min-h-11 max-w-full whitespace-normal"
        disabled={disabled}
      >
        {button}
      </Button>
    </form>
  );
}
