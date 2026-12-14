"use client";

import {
  DndContext,
  PointerSensor,
  pointerWithin,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { GripVertical } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";
import type {
  ResolvedMatch,
  SlotSource,
} from "~/server/domain/engines/elimination";

const sideNames = {
  winners: "Winners bracket",
  losers: "Lower bracket",
  thirdPlace: "Third place",
  grandFinal: "Grand final",
};

export type BracketEntrant = { id: string; name: string };
type Swap = (from: string, to: string) => void;

function SeedSlot({
  entrant,
  seed,
  selected,
  disabled,
  onSelect,
}: {
  entrant: BracketEntrant;
  seed: number;
  selected: boolean;
  disabled: boolean;
  onSelect: () => void;
}) {
  const {
    setNodeRef: dragRef,
    isDragging,
    transform,
    attributes,
    listeners,
  } = useDraggable({ id: entrant.id, disabled });
  const { setNodeRef: dropRef, isOver } = useDroppable({
    id: entrant.id,
    disabled,
  });
  return (
    <div
      ref={dropRef}
      className={cn(
        "min-w-0 rounded-md",
        isOver && !isDragging && "bg-muted ring-primary ring-2",
      )}
    >
      <button
        type="button"
        ref={dragRef}
        {...attributes}
        {...listeners}
        aria-describedby={undefined}
        aria-label={`Swap seed ${seed}, ${entrant.name}`}
        aria-pressed={selected}
        onClick={onSelect}
        disabled={disabled}
        style={
          transform
            ? {
                transform: `translate3d(${transform.x}px, ${transform.y}px, 0)`,
              }
            : undefined
        }
        className={cn(
          "focus-visible:outline-primary relative flex min-h-11 w-full cursor-grab touch-none items-center gap-2 rounded-md px-2 text-left select-none focus-visible:outline-2 active:cursor-grabbing disabled:cursor-default",
          selected && "bg-muted ring-primary ring-2",
          isDragging && "bg-background z-20 shadow-md",
        )}
      >
        <GripVertical size={18} aria-hidden="true" className="shrink-0" />
        <span className="text-muted-foreground text-xs tabular-nums">
          {seed}
        </span>
        <span className="min-w-0 break-words">{entrant.name}</span>
      </button>
    </div>
  );
}

function sourceName(source: SlotSource) {
  if (source.kind === "seed") return "Bye";
  return `${source.kind === "winner" ? "Winner" : "Loser"} of ${source.matchId}`;
}

export function TournamentBracket({
  matches,
  entrants,
  onSwap,
  onScore,
  busy,
}: {
  matches: readonly ResolvedMatch[];
  entrants: readonly BracketEntrant[];
  onSwap?: Swap;
  onScore?: (matchId: string, score: [number, number]) => void;
  busy: boolean;
}) {
  const dndId = useId();
  const [selected, setSelected] = useState<string>();
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
  );
  const byId = new Map(
    entrants.map((entrant, index) => [
      entrant.id,
      { ...entrant, seed: index + 1 },
    ]),
  );
  function swap(from: string, to: string) {
    setSelected(undefined);
    if (from !== to) onSwap?.(from, to);
  }

  return (
    <section aria-labelledby="bracket-heading" className="mt-10">
      <h2 id="bracket-heading" className="text-2xl font-semibold">
        Bracket
      </h2>
      {matches.length === 0 && (
        <p className="text-muted-foreground mt-3">
          The bracket appears once there are two entrants.
        </p>
      )}
      {onSwap && matches.length > 0 && (
        <p className="text-muted-foreground mt-2 text-sm">
          Drag a first-round seed onto another seed to swap them, or select two
          seeds in turn.
        </p>
      )}
      <DndContext
        id={dndId}
        sensors={sensors}
        collisionDetection={pointerWithin}
        onDragStart={() => setSelected(undefined)}
        onDragEnd={({ active, over }) => {
          if (over) swap(String(active.id), String(over.id));
        }}
      >
        {Object.entries(sideNames).map(([side, label]) => {
          const sideMatches = matches.filter((match) => match.side === side);
          const rounds = [...new Set(sideMatches.map((match) => match.round))];
          if (!rounds.length) return null;
          return (
            <section key={side} aria-label={label} className="mt-7">
              <h3 className="font-semibold">{label}</h3>
              <div
                role="region"
                aria-label={`${label} rounds`}
                tabIndex={0}
                className="focus-visible:outline-primary mt-3 overflow-x-auto rounded-lg focus-visible:outline-2"
              >
                <div className="flex w-max min-w-full gap-5 p-1 pb-4">
                  {rounds.map((round) => (
                    <div key={round} className="w-[min(16rem,72vw)] shrink-0">
                      <h4 className="text-muted-foreground mb-2 text-sm font-medium">
                        Round {round}
                      </h4>
                      <ul className="space-y-3">
                        {sideMatches
                          .filter((match) => match.round === round)
                          .map((match) => (
                            <li
                              key={match.id}
                              className="border-border bg-background rounded-lg border p-3"
                              aria-label={`Match ${match.id}`}
                            >
                              <div className="text-muted-foreground mb-2 flex justify-between gap-2 text-xs">
                                <span>
                                  {match.id} · BO{match.bestOf}
                                </span>
                                <span>
                                  {match.status === "bye"
                                    ? "Bye"
                                    : match.status === "skipped"
                                      ? "Reset not needed"
                                      : match.status === "completed"
                                        ? "Final score"
                                        : match.status === "ready" && onSwap
                                          ? "Seeded"
                                          : match.status === "ready"
                                            ? "Ready"
                                            : "Pending"}
                                </span>
                              </div>
                              <ul className="divide-border divide-y">
                                {match.entrants.map((entrantId, index) => {
                                  const entrant = entrantId
                                    ? byId.get(entrantId)
                                    : undefined;
                                  const source = match.slots[index]!;
                                  return (
                                    <li key={index} className="min-w-0 py-1">
                                      {onSwap &&
                                      source.kind === "seed" &&
                                      entrant ? (
                                        <SeedSlot
                                          entrant={entrant}
                                          seed={entrant.seed}
                                          selected={selected === entrant.id}
                                          disabled={busy}
                                          onSelect={() =>
                                            selected
                                              ? swap(selected, entrant.id)
                                              : setSelected(entrant.id)
                                          }
                                        />
                                      ) : (
                                        <div className="flex min-h-9 items-center justify-between gap-3 text-sm">
                                          <div className="min-w-0 break-words">
                                            {entrant ? (
                                              <span
                                                className={
                                                  match.winner === entrant.id
                                                    ? "font-semibold"
                                                    : undefined
                                                }
                                              >
                                                {entrant.name}
                                              </span>
                                            ) : match.status === "skipped" ? (
                                              "—"
                                            ) : (
                                              sourceName(source)
                                            )}
                                            {entrant &&
                                              source.kind !== "seed" && (
                                                <span className="text-muted-foreground block text-xs">
                                                  {sourceName(source)}
                                                </span>
                                              )}
                                          </div>
                                          {match.score && (
                                            <span className="shrink-0 font-semibold tabular-nums">
                                              {match.score[index]}
                                            </span>
                                          )}
                                        </div>
                                      )}
                                    </li>
                                  );
                                })}
                              </ul>
                              {onScore &&
                                (match.status === "ready" ||
                                  match.status === "completed") && (
                                  <ScoreForm
                                    key={`${match.entrants.join(":")}/${match.score?.join(":") ?? ""}`}
                                    match={match}
                                    names={match.entrants.map((id) =>
                                      id ? (byId.get(id)?.name ?? "") : "",
                                    )}
                                    busy={busy}
                                    onScore={onScore}
                                  />
                                )}
                            </li>
                          ))}
                      </ul>
                    </div>
                  ))}
                </div>
              </div>
            </section>
          );
        })}
      </DndContext>
    </section>
  );
}

function ScoreForm({
  match,
  names,
  onScore,
  busy,
}: {
  match: ResolvedMatch;
  names: string[];
  busy: boolean;
  onScore: (matchId: string, score: [number, number]) => void;
}) {
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    onScore(match.id, [Number(fields.get("home")), Number(fields.get("away"))]);
  }
  return (
    <form onSubmit={submit} className="border-border mt-2 border-t pt-3">
      <fieldset disabled={busy}>
        <legend className="sr-only">Score for {match.id}</legend>
        <div className="grid grid-cols-2 gap-2">
          {["home", "away"].map((slot, index) => (
            <label key={slot} className="min-w-0 text-xs break-words">
              {names[index]} score
              <input
                name={slot}
                type="number"
                inputMode="numeric"
                min={0}
                max={Math.ceil(match.bestOf / 2)}
                defaultValue={match.score?.[index]}
                required
                className="border-border mt-1 min-h-11 w-full rounded-md border px-2 text-base"
              />
            </label>
          ))}
        </div>
        <Button
          type="submit"
          className="mt-2 min-h-11 w-full"
          variant="outline"
        >
          {match.score ? "Update score" : "Save score"}
        </Button>
      </fieldset>
    </form>
  );
}
