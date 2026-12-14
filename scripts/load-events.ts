import { randomUUID } from "node:crypto";
import http from "node:http";
import os from "node:os";
import { PrismaClient } from "@prisma/client";

/**
 * Measures how fast result events reach many spectators watching one
 * tournament. It starts N event-stream clients, records results through the
 * same writes `tournament.manage` makes, and times each delivery. It measures
 * only what exists today (the event stream); predictions and rankings are not
 * measured because those features do not exist.
 */

const USAGE = `Usage: npx tsx scripts/load-events.ts --clients <n> [--url http://127.0.0.1:3000] [--events 3] [--spacing-ms 3000] [--json]

Needs DATABASE_URL (the database the server uses) and a running production server
(\`npm run build && npm start\`). It creates one tournament and deletes it afterwards.`;

function fail(message: string): never {
  console.error(`${message}\n\n${USAGE}`);
  process.exit(1);
}

const args = new Map<string, string>();
let json = false;
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i]!;
  if (arg === "--json") json = true;
  else if (arg.startsWith("--") && argv[i + 1] !== undefined)
    args.set(arg.slice(2), argv[++i]!);
  else fail(`Unknown or incomplete argument "${arg}".`);
}
const positive = (name: string, fallback?: number) => {
  const raw = args.get(name);
  if (raw === undefined && fallback !== undefined) return fallback;
  const value = Number(raw);
  return Number.isInteger(value) && value > 0
    ? value
    : fail(`--${name} must be a positive whole number.`);
};
const clients = positive("clients");
const events = positive("events", 3);
const spacingMs = positive("spacing-ms", 3000);
const baseUrl = new URL(args.get("url") ?? "http://127.0.0.1:3000");
const CONNECT_TIMEOUT_MS = 60_000;

const db = new PrismaClient();
const agent = new http.Agent({ keepAlive: true, maxSockets: Infinity });

type Receipt = { seq: number; at: number };
type Client = {
  connectedAt: number | null;
  receipts: Receipt[];
  error: string | null;
  /** A `reset` or `closed` frame, or an unexpected end before the run finished. */
  ended: boolean;
};

function openClient(path: string, state: Client, onReady: () => void) {
  const request = http.get(
    new URL(path, baseUrl),
    { agent, headers: { accept: "text/event-stream" } },
    (response) => {
      if (response.statusCode !== 200) {
        state.error = `HTTP ${response.statusCode}`;
        response.resume();
        onReady();
        return;
      }
      state.connectedAt = Date.now();
      onReady();
      let buffer = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => {
        const now = Date.now();
        buffer += chunk;
        let end: number;
        while ((end = buffer.indexOf("\n\n")) !== -1) {
          const frame = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const event = /^event: (.+)$/m.exec(frame)?.[1];
          const id = /^id: (\d+)$/m.exec(frame)?.[1];
          if (event === "match.scored" && id)
            state.receipts.push({ seq: Number(id), at: now });
          else if (event === "reset" || event === "closed") state.ended = true;
        }
      });
      response.on("error", (error) => (state.error ??= error.message));
      response.on("end", () => (state.ended = true));
    },
  );
  request.on("error", (error) => {
    state.error ??= error.message;
    onReady();
  });
  return request;
}

function percentile(sorted: number[], p: number) {
  if (sorted.length === 0) return null;
  return sorted[
    Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)
  ]!;
}

async function main() {
  const tournament = await db.tournament.create({
    data: {
      name: `Load ${randomUUID().slice(0, 8)}`,
      game: "Load test",
      format: "SINGLE_ELIMINATION",
      status: "LIVE",
      visibility: "PUBLIC",
      startsAt: new Date("2099-01-01T00:00:00Z"),
      entryMode: "SOLO",
    },
  });
  const states: Client[] = [];
  const requests: http.ClientRequest[] = [];
  const dbConnections: number[] = [];
  try {
    // Connect in waves so the harness itself is not what overloads the server.
    const connectStart = Date.now();
    let settled = 0;
    const path = `/api/v1/tournaments/${tournament.id}/events?after=0`;
    const WAVE = 100;
    for (let i = 0; i < clients; i += WAVE) {
      const wave = Math.min(WAVE, clients - i);
      const before = settled;
      for (let j = 0; j < wave; j++) {
        const state: Client = {
          connectedAt: null,
          receipts: [],
          error: null,
          ended: false,
        };
        states.push(state);
        requests.push(openClient(path, state, () => settled++));
      }
      const deadline = Date.now() + CONNECT_TIMEOUT_MS;
      while (settled < before + wave && Date.now() < deadline)
        await new Promise((r) => setTimeout(r, 20));
    }
    const connectMs = Date.now() - connectStart;
    const connected = states.filter((s) => s.connectedAt !== null).length;

    const sample = setInterval(() => {
      void db.$queryRaw<
        { count: bigint }[]
      >`SELECT count(*) AS count FROM pg_stat_activity WHERE datname = current_database()`
        .then((rows) => dbConnections.push(Number(rows[0]?.count ?? 0)))
        .catch(() => undefined);
    }, 500);

    const commits: { seq: number; at: number }[] = [];
    for (let seq = 1; seq <= events; seq++) {
      await new Promise((r) => setTimeout(r, spacingMs));
      await db.$transaction([
        db.tournament.update({
          where: { id: tournament.id },
          data: { revision: seq },
        }),
        db.tournamentEvent.create({
          data: {
            tournamentId: tournament.id,
            seq,
            type: "match.scored",
            payload: { v: 1, complete: false },
          },
        }),
      ]);
      commits.push({ seq, at: Date.now() });
    }
    // Let the last event propagate before reading the receipts.
    await new Promise((r) => setTimeout(r, 4000));
    clearInterval(sample);

    const latencies: number[] = [];
    let missed = 0;
    let duplicates = 0;
    const perEvent = commits.map(({ seq, at }) => {
      const own: number[] = [];
      for (const state of states) {
        if (state.connectedAt === null) continue;
        const hits = state.receipts.filter((r) => r.seq === seq);
        if (hits.length === 0) missed++;
        else {
          duplicates += hits.length - 1;
          own.push(hits[0]!.at - at);
        }
      }
      latencies.push(...own);
      own.sort((a, b) => a - b);
      return {
        seq,
        delivered: own.length,
        p50: percentile(own, 50),
        p95: percentile(own, 95),
        max: own.at(-1) ?? null,
      };
    });
    latencies.sort((a, b) => a - b);
    const errors = new Map<string, number>();
    for (const state of states)
      if (state.error)
        errors.set(state.error, (errors.get(state.error) ?? 0) + 1);

    return {
      hardware: {
        cpu: os.cpus()[0]?.model ?? "unknown",
        cores: os.cpus().length,
        memoryGiB: Math.round(os.totalmem() / 2 ** 30),
        platform: `${os.platform()} ${os.release()}`,
        node: process.version,
        note: "The server, the database and this client all ran on this one machine.",
      },
      profile: { clients, events, spacingMs, baseUrl: baseUrl.origin },
      connections: {
        requested: clients,
        connected,
        failed: clients - connected,
        connectPhaseMs: connectMs,
        errors: Object.fromEntries(errors),
      },
      delivery: {
        expected: connected * events,
        delivered: latencies.length,
        missed,
        duplicates,
        latencyMs: {
          p50: percentile(latencies, 50),
          p95: percentile(latencies, 95),
          p99: percentile(latencies, 99),
          max: latencies.at(-1) ?? null,
        },
        perEvent,
      },
      database: {
        maxConnections: dbConnections.length
          ? Math.max(...dbConnections)
          : null,
        samples: dbConnections.length,
      },
    };
  } finally {
    for (const request of requests) request.destroy();
    agent.destroy();
    await db.tournament.delete({ where: { id: tournament.id } });
  }
}

try {
  const report = await main();
  if (json) console.log(JSON.stringify(report, null, 2));
  else {
    const { connections: c, delivery: d } = report;
    console.log(
      `${report.profile.clients} clients, ${report.profile.events} events every ${report.profile.spacingMs} ms on ${report.hardware.cpu} (${report.hardware.cores} cores, ${report.hardware.memoryGiB} GiB)`,
    );
    console.log(
      `connected ${c.connected}/${c.requested} in ${c.connectPhaseMs} ms; errors ${JSON.stringify(c.errors)}`,
    );
    console.log(
      `delivered ${d.delivered}/${d.expected} (missed ${d.missed}, duplicates ${d.duplicates}); latency ms p50 ${d.latencyMs.p50} p95 ${d.latencyMs.p95} p99 ${d.latencyMs.p99} max ${d.latencyMs.max}`,
    );
    console.log(
      `database connections seen: max ${report.database.maxConnections} over ${report.database.samples} samples`,
    );
  }
} finally {
  await db.$disconnect();
}
