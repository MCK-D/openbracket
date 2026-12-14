import { describe, expect, it } from "vitest";
import { ConnectorError } from "~/server/connectors/errors";
import { parseSourceTournament } from "~/server/connectors/schema";
import type { TournamentConnector } from "~/server/connectors/types";

export type ConnectorContractSetup = {
  connector: TournamentConnector;
  knownExternalId: string;
  unknownExternalId: string;
  /** Administrator input that `resolve` turns into `knownExternalId`. */
  resolvable: string;
  unresolvable: string;
};

async function failureOf(attempt: Promise<unknown>) {
  const error = await attempt.then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(ConnectorError);
  return error as ConnectorError;
}

/** Tests every adapter must pass; `setup` runs once per test, with mocked HTTP for a real source. */
export function describeConnectorContract(
  name: string,
  setup: () => ConnectorContractSetup,
) {
  describe(`${name} connector contract`, () => {
    it("returns a snapshot that passes validation unchanged", async () => {
      const { connector, knownExternalId } = setup();
      const snapshot = await connector.fetchTournament(knownExternalId);
      expect(parseSourceTournament(connector, snapshot)).toStrictEqual(
        snapshot,
      );
    });

    it("returns a snapshot that survives a JSON round trip", async () => {
      const { connector, knownExternalId } = setup();
      const snapshot = await connector.fetchTournament(knownExternalId);
      expect(JSON.parse(JSON.stringify(snapshot))).toStrictEqual(snapshot);
    });

    it("returns equal snapshots and match versions for unchanged data", async () => {
      const { connector, knownExternalId } = setup();
      const first = await connector.fetchTournament(knownExternalId);
      const second = await connector.fetchTournament(knownExternalId);
      expect(second).toStrictEqual(first);
    });

    it("declares only capabilities the connector supplies", async () => {
      const { connector, knownExternalId } = setup();
      const snapshot = await connector.fetchTournament(knownExternalId);
      for (const capability of snapshot.capabilities)
        expect(connector.capabilities).toContain(capability);
    });

    it("resolves its own input and ignores anything else", () => {
      const { connector, knownExternalId, resolvable, unresolvable } = setup();
      expect(connector.resolve(resolvable)).toBe(knownExternalId);
      expect(connector.resolve(unresolvable)).toBeNull();
    });

    it("rejects an unknown tournament as not_found", async () => {
      const { connector, unknownExternalId } = setup();
      const error = await failureOf(
        connector.fetchTournament(unknownExternalId),
      );
      expect(error).toMatchObject({ kind: "not_found", transient: false });
    });

    it("rejects an already aborted request as aborted", async () => {
      const { connector, knownExternalId } = setup();
      const controller = new AbortController();
      controller.abort();
      const error = await failureOf(
        connector.fetchTournament(knownExternalId, controller.signal),
      );
      expect(error.kind).toBe("aborted");
    });
  });
}
