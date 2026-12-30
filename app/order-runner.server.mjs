// Makes the orders on the server, after the page has answered. An order starts
// right after its yes. If the server stops halfway, a small helper program asks
// "continue unfinished orders" every few seconds, and the order goes on.
//
// The database decides who works on an order, so the start and the helper, or
// two servers, never do the same step twice. The list here only saves work.
import { isSigned, signMessage } from "./shop-signing.mjs";
import { safeMessage } from "./order-shopify.server.mjs";
import { driveRequest } from "./order-steps.server.mjs";

const LASTS_MS = 60_000;
/** @param {string} time */
const signed = (time) => `continue-orders.${time}`;

/** @typedef {import("@prisma/client").PrismaClient} Db */
/** @typedef {{ id: string, shop: string }} Order */

/**
 * @param {object} parts
 * @param {Db} parts.db
 * @param {(shop: string) => any} parts.gqlFor asks the shop's Shopify
 * @param {(text: string) => void} [parts.log]
 * @param {any} [parts.settings] only for tests: limits and faults
 */
export function orderRunner({ db, gqlFor, log = console.log, settings = {} }) {
  /** @type {Map<string, Promise<void>>} */
  const running = new Map();

  /** Returns at once. Does nothing if this program is already working on it. */
  const start = (/** @type {Order} */ { id, shop }) => {
    if (running.has(id)) return;
    const work = driveRequest({ db, gql: gqlFor(shop), id, log, ...settings })
      .then(
        () => {},
        // Never a raw error: it can contain secrets. The helper starts it again.
        (error) => log(`${id}: stopped for now. ${safeMessage(error)}`),
      )
      .finally(() => running.delete(id));
    running.set(id, work);
  };

  /** Starts every order that has a yes and no result. Returns how many. */
  const continueAll = async () => {
    const orders = await db.orderRequest.findMany({
      where: {
        partRequestId: { not: null },
        OR: [
          { status: { in: ["claimed", "drafted", "completing", "ordered"] } },
          // Stopped, but its draft is not dealt with yet.
          { status: { in: ["sold_out", "failed"] }, holdsTurn: true },
        ],
      },
      orderBy: { claimedAt: "asc" },
    });
    orders.forEach(start);
    return orders.length;
  };

  return { start, continueAll };
}

/** What the helper sends. @param {string} secret */
export const signedHeaders = (secret, now = Date.now()) => ({
  "X-Time": String(now),
  "X-Signature": signMessage(secret, signed(String(now))),
});

/**
 * Only our own helper may ask, because the app's address is public.
 * @param {{ secret: string, continueAll: () => Promise<number>, now?: () => number }} parts
 * @param {Request} request
 */
export async function handleContinue(
  { secret, continueAll, now = Date.now },
  request,
) {
  const time = request.headers.get("X-Time") ?? "";
  const isOurs =
    isSigned(secret, signed(time), request.headers.get("X-Signature")) &&
    Math.abs(now() - Number(time)) < LASTS_MS;
  if (!isOurs) return new Response("Refused", { status: 401 });
  try {
    return Response.json({ unfinished: await continueAll() });
  } catch {
    // A raw error can contain database details.
    console.error("continue-orders: the orders could not be read.");
    return new Response("Failed", { status: 500 });
  }
}
