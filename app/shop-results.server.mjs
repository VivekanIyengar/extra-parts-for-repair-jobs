// How a request ended goes back to the shop's own software. The shop system asks,
// because the app can't reach a shop's computer. It asks every few seconds, and
// says which results it has saved. Everything else is sent again. The car owner's
// yes or no goes the same way, with the car owner's price, because it is the
// shop's own.
//
// A message never has anything from the parts store, such as Shopify's own
// words, a draft or a location. And nothing of an answer ever goes to Shopify.
import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";
import { askText, isSigned, signAnswer } from "./shop-signing.mjs";

const LARGEST_ASK = 10_000; // bytes
const MOST_AT_ONCE = 50;
const MOST_OF_ALL = 1000; // after the shop system lost its file
const MOST_CONFIRMED = 100;
const LASTS_MS = 5 * 60_000; // two computers' clocks are never quite the same

/** @typedef {import("@prisma/client").PrismaClient} Db */

/** Why nothing was ordered, in words that are safe to send. */
export const REASONS = {
  sold_out: "Sold out.",
  price_changed: "The price changed.",
  price_unclear: "The price is not clear now.",
  not_set_up:
    "This shop or part is not set up for ordering. Ask the parts store.",
  stock_unknown: "The stock could not be read.",
  refused: "The parts store did not accept the order.",
  no_answer: "The parts store did not answer.",
  checked: "A person checked it. Nothing was ordered.",
  job_closed: "The job was closed.",
};
const OTHER = "It could not be ordered.";

/**
 * Saves the result. Must be in the same transaction as the end of the request,
 * so that there is never an end without a result, or a result without an end.
 * @param {any} tx
 * @param {import("@prisma/client").OrderRequest} row
 * @param {string} outcome
 */
export async function saveResult(tx, row, outcome) {
  const request = await tx.partRequest.findUniqueOrThrow({
    where: { id: row.partRequestId },
    include: { job: true },
  });
  const id = `res-${randomUUID()}`;
  const message = {
    resultNumber: id,
    repairOrderNumber: request.job.repairOrderNumber,
    requestNumber: row.id,
    outcome,
    part: request.title,
    sku: request.sku,
    quantity: 1,
    ...(outcome === "ordered"
      ? { shopPriceCents: row.priceCents, orderNumber: row.orderName }
      : {}),
    ...(outcome === "stopped"
      ? {
          reason: request.stopReason
            ? // The shop's own words, so its own software may have them.
              `An advisor decided: ${request.stopReason}`
            : Object.hasOwn(REASONS, row.reasonCode ?? "")
              ? REASONS[row.reasonCode]
              : OTHER,
        }
      : {}),
  };
  await tx.shopResult.create({
    data: {
      id,
      shopId: request.job.shopId,
      partRequestId: request.id,
      outcome,
      message: JSON.stringify(message),
    },
  });
}

/**
 * Saves the car owner's answer for the shop system. Must be in the same
 * transaction as the answer. A yes has the number of its order, so what happens
 * to that order later replaces nothing but itself.
 */
export async function saveAnswer(tx, { job, shop, request, offer, order }) {
  const id = `res-${randomUUID()}`;
  const message = {
    resultNumber: id,
    repairOrderNumber: job.repairOrderNumber,
    requestNumber: order?.id ?? request.id,
    outcome: offer.answer,
    part: request.title,
    sku: request.sku,
    quantity: 1,
    ownerPriceCents: offer.ownerPriceCents,
    laborCents: offer.laborCents,
    totalCents: offer.answeredTotalCents,
    answeredHow: offer.answeredHow,
    answeredName: offer.answeredName,
    answeredAt: offer.answeredAt.toISOString(),
  };
  await tx.shopResult.create({
    data: {
      id,
      shopId: shop.id,
      partRequestId: request.id,
      outcome: offer.answer,
      message: JSON.stringify(message),
    },
  });
}

/**
 * A shop system asks for its results. `secrets` has the secret of each shop.
 * @param {{ db: Db, secrets: Record<string, string>, now?: () => number }} parts
 * @param {Request} request
 */
export async function handleResultsAsk(
  { db, secrets, now = Date.now },
  request,
) {
  const reply = (status, body, headers = {}) =>
    new Response(body, {
      status,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        ...headers,
      },
    });
  const refuse = (status, error) => reply(status, JSON.stringify({ error }));

  if (Number(request.headers.get("Content-Length")) > LARGEST_ASK)
    return refuse(413, "Question too large");
  const body = Buffer.from(await request.arrayBuffer());
  if (body.length > LARGEST_ASK) return refuse(413, "Question too large");
  const text = body.toString("utf8");

  // First of all, before the question is even read.
  const shopId = request.headers.get("X-Shop") ?? "";
  const secret = Object.hasOwn(secrets, shopId) ? secrets[shopId] : "";
  if (!isSigned(secret, askText(text), request.headers.get("X-Signature")))
    return refuse(401, "Wrong signature");
  let ask;
  try {
    ask = JSON.parse(text);
  } catch {
    ask = null;
  }
  if (ask && ask.shopId !== shopId)
    return refuse(401, "Signed by another shop");
  const isText = (v) => typeof v === "string" && v !== "" && v.length <= 100;
  if (
    !isText(ask?.askNumber) ||
    !Number.isSafeInteger(ask.time) ||
    !["undefined", "boolean"].includes(typeof ask.all) ||
    !Array.isArray(ask.got) ||
    ask.got.length > MOST_CONFIRMED ||
    !ask.got.every(isText)
  )
    return refuse(400, "The question is not clear");
  if (Math.abs(now() - ask.time) > LASTS_MS)
    return refuse(401, "The question is too old, or a clock is wrong");

  try {
    if (ask.got.length)
      await db.shopResult.updateMany({
        where: { id: { in: ask.got }, shopId, receivedAt: null },
        data: { receivedAt: new Date() },
      });
    // A shop system that lost its file also needs what it once confirmed about
    // open jobs. Without the yeses, it could count one twice.
    const waiting = await db.shopResult.findMany({
      where: ask.all
        ? {
            shopId,
            OR: [
              { receivedAt: null },
              { partRequest: { job: { isOpen: true } } },
            ],
          }
        : { shopId, receivedAt: null },
      orderBy: { place: "asc" },
      take: ask.all ? MOST_OF_ALL : MOST_AT_ONCE,
    });
    // For a shop system that lost its file: its next number must be higher.
    const { _max } = await db.job.aggregate({
      where: { shopId },
      _max: { changeNumber: true },
    });
    const answer = JSON.stringify({
      askNumber: ask.askNumber, // so an old answer can't be played again
      shopId,
      lastChangeNumber: Number(_max.changeNumber ?? 0),
      results: waiting.map(({ message }) => JSON.parse(message)),
    });
    return reply(200, answer, { "X-Signature": signAnswer(secret, answer) });
  } catch {
    // A raw error can contain database details.
    console.error("shop-results: the results could not be read.");
    return refuse(500, "Not read. Ask again.");
  }
}
