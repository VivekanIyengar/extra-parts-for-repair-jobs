// Connects the item 5 programs. Normally: Neon `dev` and the real store.
// With ORDER_TEST_OFFLINE set: a local database and a fake Shopify, and nothing
// else is possible, because both addresses must be on this computer.
import process from "node:process";
import { Stop, connect } from "./b2b-order-test.mjs";
import { LIMITS } from "./one-order.mjs";

const setting = process.env.ORDER_TEST_OFFLINE;
/** null, or { shopify, database, speed, progress } */
export const OFFLINE = setting ? JSON.parse(setting) : null;

const speed = OFFLINE?.speed ?? 1;
export const RUN_LIMITS = Object.fromEntries(
  Object.entries(LIMITS).map(([name, ms]) => [name, ms / speed]),
);

export async function openConnection() {
  if (!OFFLINE) return connect({ timeoutMs: RUN_LIMITS.request });
  for (const address of [OFFLINE.shopify, OFFLINE.database])
    if (new URL(address).hostname !== "127.0.0.1")
      throw new Stop("Offline tests may only use this computer.");
  const { PrismaClient } = await import("@prisma/client");
  const db = new PrismaClient({ datasourceUrl: OFFLINE.database });
  const gql = async (query, variables) => {
    const name = query.match(/(?:query|mutation)\s+(\w+)/)[1];
    try {
      const response = await fetch(OFFLINE.shopify, {
        method: "POST",
        headers: { connection: "close" }, // a new line, so it always gets there
        body: JSON.stringify({ name, variables }),
        signal: AbortSignal.timeout(RUN_LIMITS.request),
      });
      const { data, error } = await response.json();
      if (!data) throw new Error(error);
      return data;
    } catch (error) {
      const stop = new Stop(`Fake Shopify request ${name}: ${error.message}`);
      stop.requestFailed = true;
      throw stop;
    }
  };
  return { gql, db, close: () => db.$disconnect() };
}
