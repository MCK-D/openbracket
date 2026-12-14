import { ConnectorError } from "./errors";
import { sourceTournamentSchema } from "./schema";
import type { TournamentConnector } from "./types";

export type ConnectorRegistry = {
  get(id: string): TournamentConnector;
  list(): readonly TournamentConnector[];
  resolve(
    input: string,
  ): { connector: TournamentConnector; externalId: string } | null;
};

export function createConnectorRegistry(
  adapters: readonly TournamentConnector[],
): ConnectorRegistry {
  const byId = new Map<string, TournamentConnector>();
  for (const connector of adapters) {
    const id = JSON.stringify(connector.id);
    if (
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(connector.id) ||
      connector.id.length > 32
    )
      throw new Error(
        `Connector id ${id} must be up to 32 lowercase letters, digits and inner hyphens.`,
      );
    if (byId.has(connector.id))
      throw new Error(`Connector id ${id} is registered twice.`);
    const declared = sourceTournamentSchema.shape.capabilities.safeParse(
      connector.capabilities,
    );
    if (!declared.success)
      throw new Error(
        `Connector ${id} declares invalid capabilities: ${declared.error.issues[0]?.message}`,
      );
    byId.set(connector.id, connector);
  }
  const all = Object.freeze([...adapters]);

  return {
    get(id) {
      const connector = byId.get(id);
      if (!connector)
        throw new ConnectorError(
          "not_found",
          "No connector is registered under that id.",
        );
      return connector;
    },
    list: () => all,
    resolve(input) {
      for (const connector of all) {
        const externalId = connector.resolve(input);
        if (externalId !== null) return { connector, externalId };
      }
      return null;
    },
  };
}

/** The connectors administrators can import from. Test fixtures are never registered here. */
export const connectors = createConnectorRegistry([]);
