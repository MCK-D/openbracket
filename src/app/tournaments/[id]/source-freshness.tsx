import type { Freshness } from "~/server/connectors/sync";

/** Where an imported tournament comes from and how old the copy on screen is. */
export function SourceFreshness({
  sourceUrl,
  freshness,
  format,
}: {
  sourceUrl: string;
  freshness: Freshness;
  format: Intl.DateTimeFormat;
}) {
  const host = new URL(sourceUrl).hostname.replace(/^www\./, "");
  const fetchedAt = freshness.fetchedAt ? new Date(freshness.fetchedAt) : null;
  const retryAt = freshness.retryAt ? new Date(freshness.retryAt) : null;
  return (
    <section
      aria-label="Source of this tournament"
      className="border-border mt-5 max-w-prose rounded-md border p-4 text-sm"
    >
      <p>
        Imported from{" "}
        <a
          href={sourceUrl}
          rel="noopener noreferrer"
          className="font-semibold underline underline-offset-4"
        >
          {host}
        </a>
        . This copy is read-only.
      </p>
      <p
        className="text-muted-foreground mt-2"
        role={freshness.state === "stale" ? "status" : undefined}
      >
        {fetchedAt ? (
          <>
            Last updated{" "}
            <time dateTime={fetchedAt.toISOString()}>
              {format.format(fetchedAt)}
            </time>
            .
          </>
        ) : (
          "The source has not answered yet."
        )}
        {freshness.state === "stale" &&
          " The source is not answering, so this may be out of date."}
        {retryAt && (
          <>
            {" "}
            Next attempt after{" "}
            <time dateTime={retryAt.toISOString()}>
              {format.format(retryAt)}
            </time>
            .
          </>
        )}
      </p>
    </section>
  );
}
