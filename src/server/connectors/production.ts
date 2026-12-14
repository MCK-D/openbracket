import "server-only";
import { env } from "~/env";
import { createConnectorRegistry } from "./registry";
import { createStartggConnector } from "./startgg";

/**
 * The connectors administrators can import from. start.gg is offered only when
 * a token is configured; test fixtures are never registered here.
 */
export const connectors = createConnectorRegistry(
  env.START_GG_TOKEN
    ? [createStartggConnector({ token: env.START_GG_TOKEN })]
    : [],
);
