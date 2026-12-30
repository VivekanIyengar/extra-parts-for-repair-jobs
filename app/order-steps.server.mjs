// Turns one saved request into exactly one Shopify order, even with several
// programs, crashes, lost replies and slow programs. The only copy: M0's scripts
// and the app both use it. What to order is in the request's row. The addresses
// and the payment terms are the shop's own, from Shopify.
//
// The rules that make this work:
// 1. Only the draft saved in the request's row is ever completed.
// 2. "completing" is saved BEFORE the complete is sent, together with the stock.
//    So a row without that stock means that no complete was ever sent.
// 3. Every save checks the attempt number. When another program takes over, the
//    number goes up, and the old program cannot save or start anything new.
// 4. No database lock is held while Shopify answers. The turn is a saved value.
// 5. When a request stops, its reservation is removed first. Then its draft is
//    deleted, but only if no complete was ever sent. Otherwise the draft is
//    kept, as evidence.
// 6. The part is reserved for 5 minutes on the saved draft. The stock before and
//    after shows where. It is only ordered if the chosen location really still
//    has it. If anything else changed too, whoever did it, at least 2 must be
//    left there: one for this order and one spare. Otherwise a person must look.
// 7. The reservation is saved BEFORE it is asked for. A program that takes over
//    first lets go of it, so it never takes it for someone else's sale.
// 8. The result for the shop's own software is saved in the same step that ends
//    the request.
import {
  DRAFT,
  DRAFT_COMPLETE,
  DRAFT_CREATE,
  DRAFT_DELETE,
  DRAFT_UPDATE,
  FULFILLMENT_ORDERS,
  PREFLIGHT,
  REMOVE_RESERVATION,
  RESERVE,
  StockUnknown,
  Stop,
  findDrafts,
  mayOrderAt,
  moveOnce,
  readStock,
  sameStock,
  toMailingAddress,
  whereReserved,
} from "./order-shopify.server.mjs";
import { showMoney } from "./page-text.mjs";
import { saveResult } from "./shop-results.server.mjs";
import { exactPrice } from "./shop-parts.server.mjs";

const SECOND = 1000;

export const LIMITS = {
  request: 15 * SECOND, // give up on one Shopify request
  // Another program may take over a turn after this long without a sign of
  // life. One is saved right before every Shopify request, so this must be
  // longer than the longest request.
  takeover: 60 * SECOND,
  search: 60 * SECOND, // keep searching Shopify by request number
  confirm: 60 * SECOND, // keep reading a draft, an order or stock by ID
  settle: 30 * SECOND, // stock must stay the same this long to be trusted
  hold: 5 * 60 * SECOND, // a reservation ends by itself after this long
  poll: 2 * SECOND,
};
if (LIMITS.takeover < 2 * LIMITS.request)
  throw new Error("The takeover time must be longer than a Shopify request.");

// What must be left when it is not clear who changed the stock: one for this
// order, and one that a customer may buy in the last second.
const ENOUGH_IF_UNCLEAR = 2;

// After this many tries, a person must know about it.
const MOST_ATTEMPTS = 10;

export const FINISHED = ["done", "sold_out", "failed", "needs_person"];

/** @typedef {import("@prisma/client").PrismaClient} Db */
/** @typedef {import("@prisma/client").OrderRequest} OrderRequest */

/** What the order says about the job. */
export const noteOf = ({ poNumber, vehicle }) => `${poNumber}, ${vehicle}`;
export const detailsOf = ({ poNumber, vehicle }) => [
  { key: "Repair order", value: poNumber },
  { key: "Vehicle", value: vehicle },
];

// ---------- helpers ----------

/** The program no longer has the turn. It must stop working on the request. */
class LostTurn extends Error {}

/** Ends the request with a clear result. `reason`: see shop-results. */
class Finish extends Error {
  constructor(status, message, reason) {
    super(message);
    this.status = status;
    this.reason = reason ?? (status === "sold_out" ? "sold_out" : null);
  }
}

const userErrorText = (payload) =>
  payload?.userErrors?.length
    ? payload.userErrors.map((e) => e.message).join("; ")
    : null;

const isNet = (terms) =>
  terms?.paymentTermsType === "NET" && terms.dueInDays > 0;
const sameTerms = (a, b) =>
  a?.paymentTermsType === b.paymentTermsType && a?.dueInDays === b.dueInDays;

/** True once "completing" was saved. From then on, an order can exist. */
const mayBeOrdered = (row) => row.stockBefore !== null;

/** M0's rows from before the app don't say what to order. */
const hasDetails = (row) => row.companyLocationId !== null;

const isOver = (row) =>
  row.status === "needs_person" ||
  (FINISHED.includes(row.status) && !row.holdsTurn);

/**
 * Tells the part's request on the job how its order ended, and saves the result
 * for the shop's own software. Always in the same transaction as the order's own
 * row, so these never disagree and no result is lost.
 */
export async function tellPartRequest(tx, row) {
  if (!row.partRequestId || !isOver(row)) return;
  const status =
    row.status === "done"
      ? "ordered"
      : row.status === "needs_person"
        ? "needs_person"
        : "stopped";
  const { count } = await tx.partRequest.updateMany({
    where: {
      id: row.partRequestId,
      status: { in: ["ordering", "needs_person"], not: status },
    },
    data: { status },
  });
  if (count === 1) return saveResult(tx, row, status);
  // Only the words for the person changed. That is no new result.
  const now = await tx.partRequest.findUnique({
    where: { id: row.partRequestId },
  });
  if (status !== "needs_person" || now?.status !== status)
    throw new Stop("The part's request is not being ordered.");
}

// ---------- the turn ----------

/** Puts the request in line. Returns true for the first yes only. */
export async function sayYes(db, id) {
  const changed = await db.$executeRaw`
    UPDATE "OrderRequest" SET "status" = 'claimed', "claimedAt" = clock_timestamp()
    WHERE "id" = ${id} AND "status" = 'waiting'`;
  return changed === 1;
}

/** Gives a free turn to the request that has waited longest. */
async function takeFreeTurn(db, { shop, variantId }) {
  try {
    const rows = await db.$queryRaw`
      UPDATE "OrderRequest"
      SET "holdsTurn" = true, "attempt" = "attempt" + 1, "aliveAt" = clock_timestamp()
      WHERE "id" = (
          SELECT "id" FROM "OrderRequest"
          WHERE "shop" = ${shop} AND "variantId" = ${variantId}
            AND "status" = 'claimed' AND NOT "holdsTurn"
            AND "companyLocationId" IS NOT NULL
          ORDER BY "claimedAt", "id" LIMIT 1)
        AND "status" = 'claimed' AND NOT "holdsTurn"
        AND NOT EXISTS (
          SELECT 1 FROM "OrderRequest"
          WHERE "shop" = ${shop} AND "variantId" = ${variantId} AND "holdsTurn")
      RETURNING *`;
    return rows[0];
  } catch (error) {
    // The database's own rule: another program took the turn first.
    if (error?.meta?.code === "23505" || error?.code === "P2002") return;
    throw error;
  }
}

/** Takes the turn of a program that has given no sign of life for too long. */
async function takeOver(db, holder, limits) {
  const rows = await db.$queryRaw`
    UPDATE "OrderRequest"
    SET "attempt" = "attempt" + 1, "aliveAt" = clock_timestamp()
    WHERE "id" = ${holder.id} AND "attempt" = ${holder.attempt}
      AND "holdsTurn" AND "status" <> 'needs_person'
      AND "aliveAt" < clock_timestamp() - ${limits.takeover} * interval '1 millisecond'
    RETURNING *`;
  return rows[0];
}

// ---------- the main loop ----------

/**
 * Works until request `id` has a result, and returns its row. While waiting in
 * line, it finishes whatever request a dead program left behind.
 *
 * `step(name)` is only for tests: it can kill or freeze the program.
 * `resend: false` never completes a draft a second time.
 */
export async function driveRequest({
  db,
  gql,
  id,
  limits = LIMITS,
  log = console.log,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  step = async () => {},
  resend = true,
}) {
  let lastText;
  const sayOnce = (text) => {
    if (text !== lastText) log(text);
    lastText = text;
  };
  for (;;) {
    const mine = await db.orderRequest.findUnique({ where: { id } });
    if (!mine) throw new Stop(`Request ${id} is not saved.`);
    if (isOver(mine)) return mine;
    if (mine.status === "waiting")
      throw new Stop(`Nobody has said yes to request ${id}.`);
    if (!hasDetails(mine))
      throw new Stop(`Request ${id} does not say what to order.`);

    const holder = await db.orderRequest.findFirst({
      where: { shop: mine.shop, variantId: mine.variantId, holdsTurn: true },
    });
    if (holder && (holder.status === "needs_person" || !hasDetails(holder)))
      return {
        ...mine,
        message: `Still in line: request ${holder.id} needs a person first.`,
      };
    const row = holder
      ? await takeOver(db, holder, limits)
      : await takeFreeTurn(db, mine);
    if (!row) {
      sayOnce(
        holder && holder.id !== id
          ? `waiting: ${holder.id} has the turn for this part`
          : "waiting: another program is working on this request",
      );
      await sleep(limits.poll / 2);
      continue;
    }
    lastText = undefined;
    log(
      holder
        ? `TOOK OVER ${row.id} (${row.status}), attempt ${row.attempt}`
        : `took the turn for ${row.id}`,
    );
    try {
      await workOn({ db, gql, row, limits, log, sleep, step, resend });
    } catch (error) {
      if (!(error instanceof LostTurn)) throw error;
      log(`another program took over ${row.id}; stopped working on it`);
    }
  }
}

async function workOn({ db, gql, row, limits, log, sleep, step, resend }) {
  const { id, attempt, variantId } = row;
  const chosen = { id: row.locationId, name: row.locationName };
  // Shopify may have a draft that is not saved in the row.
  let mayHaveLostDraft = attempt > 1 && !row.draftId;

  // Saves only while this program still has the turn.
  const save = async (data) => {
    const ends = isOver({ ...row, ...data });
    if (ends) await step("ending");
    await db.$transaction(async (tx) => {
      const { count } = await tx.orderRequest.updateMany({
        where: { id, attempt, holdsTurn: true },
        data,
      });
      if (count !== 1) throw new LostTurn();
      await tellPartRequest(tx, { ...row, ...data });
    });
    Object.assign(row, data);
    if (data.status) {
      log(`${id}: ${data.status}${data.message ? ` (${data.message})` : ""}`);
      await step(`saved:${data.status}`);
    }
    if (ends) await step("ended");
  };
  const signOfLife = async () => {
    const changed = await db.$executeRaw`
      UPDATE "OrderRequest" SET "aliveAt" = clock_timestamp()
      WHERE "id" = ${id} AND "attempt" = ${attempt} AND "holdsTurn"`;
    if (changed !== 1) throw new LostTurn();
  };

  // Every Shopify request goes through here. Reading is safe to repeat.
  // A change is sent once and never repeated here.
  const ask = async (query, variables) => {
    const [, kind, name] = query.match(/(query|mutation)\s+(\w+)/);
    for (let tries = 1; ; tries++) {
      await gql.prepare?.(); // may renew the token, which can be slow
      // A program that was frozen here checks again that it has the turn.
      for (let alive = 0; Date.now() - alive > limits.request;) {
        await signOfLife();
        alive = Date.now();
        await step(`before:${name}`);
      }
      try {
        const data = await gql(query, variables);
        await step(`after:${name}`);
        return data;
      } catch (error) {
        if (kind === "mutation" || !error.requestFailed || tries >= 3)
          throw error;
        await sleep(limits.poll);
      }
    }
  };
  const until = async (read, isDone, ms) => {
    const start = Date.now();
    for (;;) {
      const value = await read();
      if (isDone(value)) return value;
      if (Date.now() - start >= ms) return null;
      await sleep(limits.poll);
    }
  };

  const readDraft = async (draftId = row.draftId) =>
    (await ask(DRAFT, { id: draftId })).draftOrder;
  const stockAtChosen = async () => {
    const levels = await readStock(ask, variantId);
    const level = levels.find((l) => l.id === chosen.id);
    // Not kept there is unknown, never 0.
    if (!level) throw new StockUnknown(`No stock number at ${chosen.name}.`);
    log(`${id}: ${level.available} available at ${chosen.name}`);
    return { levels, available: level.available };
  };
  const show = (levels) =>
    levels.map((l) => `${l.name} ${l.available}`).join(", ");
  // Only said if no complete was ever sent. Otherwise nobody knows that yet.
  const unsure = (why) =>
    new Finish(
      "needs_person",
      mayBeOrdered(row) ? why : `${why} Nothing was ordered.`,
    );

  /** Returns Shopify's reason if it clearly refused. The stock tells the rest. */
  const changeReservation = async (query, variables) => {
    try {
      return userErrorText(
        (await ask(query, { id: row.draftId, ...variables })).draftOrderUpdate,
      );
    } catch (error) {
      if (!error.requestFailed) throw error;
      log(`${id}: no clear answer about the reservation; reading the stock`);
      return null;
    }
  };

  /**
   * Lets go of the reservation, and waits until the stock shows it. If it does
   * not go, it ends by itself, so with `mayWait` this waits for that. Only then
   * is a change that is left really someone else's. Returns false if it was not
   * seen to go.
   */
  const clearReservation = async ({ mayWait = true } = {}) => {
    const ends = new Date(row.reservedUntil).getTime() + limits.settle;
    let isGone = Date.now() >= ends;
    if (!isGone) {
      const held = await readStock(ask, variantId);
      log(`${id}: removing the reservation. Stock: ${show(held)}`);
      const refused = await changeReservation(REMOVE_RESERVATION);
      if (refused) log(`${id}: Shopify refused: ${refused}`);
      const look = async () => {
        // Once a complete was sent, the draft may have become the order.
        if (mayBeOrdered(row) && (await readDraft())?.order) return "ordered";
        const levels = await readStock(ask, variantId);
        return sameStock(levels, row.stockFree) || whereReserved(levels, held)
          ? "free"
          : null;
      };
      isGone = await until(look, Boolean, limits.confirm);
      if (!isGone && mayWait) {
        log(`${id}: it is still there; waiting until it ends by itself`);
        await until(look, Boolean, ends - Date.now());
        isGone = true;
      }
    }
    if (isGone) await save({ reservedUntil: null });
    return Boolean(isGone);
  };

  /** Reserves the part, and waits until the stock shows it and stays the same. */
  const holdPart = async () => {
    // An earlier program may have reserved it, for this same request.
    if (row.reservedUntil) await clearReservation();
    if ((await stockAtChosen()).available < 1)
      throw new Finish("sold_out", `Sold out at ${chosen.name}.`);
    await step("reserve:checked");

    const before = await readStock(ask, variantId);
    log(`${id}: stock just before reserving: ${show(before)}`);
    const reservedUntil = new Date(Date.now() + limits.hold);
    await save({ reservedUntil, stockFree: before });
    const refused = await changeReservation(RESERVE, {
      until: reservedUntil.toISOString(),
    });
    if (refused)
      throw new Finish(
        "failed",
        `Shopify refused to reserve the part: ${refused}`,
        "refused",
      );
    // A sale can show a moment before the reservation does, and then looks just
    // like it. So the stock must also stay the same for a while.
    const free = JSON.stringify(before);
    let last = free;
    let sameSince = Date.now();
    const isSettled = await until(
      () => readStock(ask, variantId),
      (levels) => {
        const now = JSON.stringify(levels);
        if (now !== last) sameSince = Date.now();
        last = now;
        return now !== free && Date.now() - sameSince >= limits.settle;
      },
      limits.confirm + limits.settle,
    );
    if (last === free)
      throw unsure("The reservation never showed in the stock.");
    if (!isSettled) log(`${id}: the stock kept changing`);
    await step("reserve:shown");
    return { before, reservedUntil, isSettled: Boolean(isSettled) };
  };

  /** The last look before a complete. Throws unless the part is really ours. */
  const decide = async ({ before, reservedUntil, isSettled }) => {
    const { levels, available: left } = await stockAtChosen();
    log(`${id}: stock at the decision: ${show(levels)}`);
    if (Date.now() > reservedUntil.getTime() - limits.settle)
      throw unsure("The reservation ran out before the app could order.");
    // Clear: our own reservation is the only change, and it has settled.
    const reservedAt = isSettled && whereReserved(before, levels);
    if (!reservedAt) {
      // Someone else changed it too. More must be committed than before, or our
      // reservation can't be in these numbers.
      const isShown = levels.some(
        (now) =>
          now.committed > before.find((old) => old.id === now.id)?.committed,
      );
      if (!isShown)
        throw unsure("The reservation is not in the stock numbers.");
      if (left < ENOUGH_IF_UNCLEAR)
        throw unsure(
          isSettled
            ? "The stock changed in a way that one reservation can't explain."
            : "The stock kept changing, and too few are left to be sure.",
        );
      log(
        `${id}: the change is not clear, but ${left} are left at ${chosen.name}`,
      );
      return;
    }
    log(`${id}: the reservation is at ${reservedAt.name}`);
    const isOurs = reservedAt.id === chosen.id ? left >= 0 : left >= 1;
    if (!isOurs)
      throw new Finish(
        "sold_out",
        `Sold out at ${chosen.name}. Someone else took the last one.`,
      );
  };

  /** Any other price than the one that was seen stops the request. */
  const checkPrice = (amount) => {
    const now = exactPrice(amount);
    if (now === row.priceCents * 100) return;
    throw new Finish(
      "failed",
      now && now % 100 === 0
        ? `The price changed from ${showMoney(row.priceCents)} to ${showMoney(now / 100)}.`
        : `The price was ${showMoney(row.priceCents)}, and is not clear now.`,
      now && now % 100 === 0 ? "price_changed" : "price_unclear",
    );
  };

  /** The shop as Shopify has it now, or the reason why it can't order. */
  const readBuyer = async () => {
    const {
      companyLocation: place,
      companyContact: contact,
      productVariant: part,
    } = await ask(PREFLIGHT, {
      locationId: row.companyLocationId,
      contactId: row.companyContactId,
      variantId,
    });
    if (!place?.shippingAddress || !place.billingAddress || !part)
      throw new Finish(
        "failed",
        "The shop, its address or the part is gone.",
        "not_set_up",
      );
    if (
      contact?.company.id !== place.company.id ||
      !mayOrderAt(contact.roleAssignments?.nodes, place.id)
    )
      throw new Finish(
        "failed",
        "The shop's contact may not order for it.",
        "not_set_up",
      );
    const terms = place.buyerExperienceConfiguration?.paymentTermsTemplate;
    if (!isNet(terms))
      throw new Finish(
        "failed",
        "The shop has no payment terms in Shopify.",
        "not_set_up",
      );
    const price = part.contextualPricing?.price;
    checkPrice(price?.currencyCode === "USD" ? price.amount : null);
    return { place, terms };
  };

  // ---- claimed -> drafted
  const searchDrafts = async () => {
    const start = Date.now();
    const seconds = () => ((Date.now() - start) / 1000).toFixed(1);
    log(`${id}: searching Shopify for a draft with this request number`);
    const found = await until(
      () => findDrafts(ask, id),
      (drafts) => drafts.length > 0,
      limits.search,
    );
    log(
      found
        ? `${id}: search found ${found.map((d) => d.name).join(", ")} after ${seconds()} s`
        : `${id}: search found nothing in ${seconds()} s`,
    );
    return found ?? [];
  };
  const makeDraft = async () => {
    const { place } = await readBuyer();
    if ((await stockAtChosen()).available < 1)
      throw new Finish("sold_out", `Sold out at ${chosen.name}.`);

    const search = async () => {
      const found = await searchDrafts();
      return (found.find((d) => d.order) ?? found[0])?.id;
    };
    // An earlier program may have made a draft and stopped before saving it.
    let draftId = attempt > 1 ? await search() : undefined;
    for (let sent = 0; !draftId; sent++) {
      // Another draft is harmless: an unsaved draft is never completed.
      if (sent === 2)
        throw new Finish(
          "failed",
          "Shopify did not confirm a draft twice.",
          "no_answer",
        );
      try {
        const made = (
          await ask(DRAFT_CREATE, {
            input: {
              purchasingEntity: {
                purchasingCompany: {
                  companyId: place.company.id,
                  companyLocationId: place.id,
                  companyContactId: row.companyContactId,
                },
              },
              lineItems: [{ variantId, quantity: 1 }],
              shippingAddress: toMailingAddress(place.shippingAddress),
              billingAddress: toMailingAddress(place.billingAddress),
              poNumber: row.poNumber,
              note: noteOf(row),
              customAttributes: detailsOf(row),
              tags: [id],
            },
          })
        ).draftOrderCreate;
        const refused = userErrorText(made);
        if (refused)
          throw new Finish(
            "failed",
            `Shopify refused the draft: ${refused}`,
            "refused",
          );
        draftId = made?.draftOrder?.id;
      } catch (error) {
        if (!error.requestFailed) throw error;
        log(`${id}: no clear answer to the draft`);
      }
      if (!draftId) {
        mayHaveLostDraft = true;
        draftId = await search();
      }
    }
    await save({ status: "drafted", draftId });
  };

  // ---- drafted -> completing -> ordered
  const readyDraft = async () => {
    const draft = await until(readDraft, (d) => !d || d.ready, limits.confirm);
    if (!draft) throw new Finish("failed", "The draft is gone or never ready.");
    return draft;
  };
  const draftProblem = (draft, place) => {
    const [line, ...more] = draft.lineItems.nodes;
    const who = draft.purchasingEntity;
    if (more.length || line?.variant?.id !== variantId || line.quantity !== 1)
      return "the part or quantity";
    if (
      who?.company?.id !== place.company.id ||
      who.location?.id !== place.id ||
      who.contact?.id !== row.companyContactId
    )
      return "the company";
    if (
      draft.poNumber !== row.poNumber ||
      draft.note2 !== noteOf(row) ||
      !draft.tags.includes(id) ||
      !detailsOf(row).every((d) =>
        draft.customAttributes.some(
          (a) => a.key === d.key && a.value === d.value,
        ),
      )
    )
      return "the PO number, note, details or request number";
    return null;
  };
  const addTerms = async (terms) => {
    try {
      const refused = userErrorText(
        (
          await ask(DRAFT_UPDATE, {
            id: row.draftId,
            input: {
              paymentTerms: {
                paymentTermsTemplateId: terms.id,
                paymentSchedules: [{ issuedAt: new Date().toISOString() }],
              },
            },
          })
        ).draftOrderUpdate,
      );
      if (refused)
        throw new Finish(
          "failed",
          `Shopify refused the terms: ${refused}`,
          "refused",
        );
    } catch (error) {
      if (!error.requestFailed) throw error;
      log(`${id}: no clear answer to the terms; reading the draft`);
    }
  };
  const saveOrder = (order) =>
    save({ status: "ordered", orderId: order.id, orderName: order.name });
  // Reads the draft by its ID. This does not use Shopify's search.
  const waitForOrder = async () =>
    (await until(readDraft, (d) => !d || d.order, limits.confirm))?.order;
  // Returns Shopify's reason if it clearly refused.
  const sendComplete = async () => {
    try {
      const refused = userErrorText(
        (await ask(DRAFT_COMPLETE, { id: row.draftId })).draftOrderComplete,
      );
      // Someone is completing this same draft now, so an order can still come.
      if (/another staff member|process/i.test(refused ?? "")) {
        log(`${id}: ${refused} Reading the draft by ID`);
        return null;
      }
      return refused;
    } catch (error) {
      if (!error.requestFailed) throw error;
      log(`${id}: no clear answer to the complete; reading the draft by ID`);
      return null;
    }
  };

  const checkDraft = (draft, { place, terms }) => {
    if (!sameTerms(draft.paymentTerms, terms))
      throw new Finish("failed", "The payment terms did not save.");
    const problem = draftProblem(draft, place);
    if (problem) throw new Finish("failed", `Wrong on the draft: ${problem}.`);
    const [line] = draft.lineItems.nodes;
    checkPrice(line.originalUnitPriceSet?.shopMoney.amount);
    checkPrice(line.approximateDiscountedUnitPriceSet?.shopMoney.amount);
  };

  const completeDraft = async () => {
    let draft = await readyDraft();
    if (draft.order) throw completedByOther(row.draftId);
    const buyer = await readBuyer();
    const { terms } = buyer;
    if (!sameTerms(draft.paymentTerms, terms)) {
      await addTerms(terms);
      draft = await readyDraft();
    }
    checkDraft(draft, buyer);

    const hold = await holdPart();
    // Reserving took a while, so everything is checked again.
    draft = await readyDraft();
    if (draft.order) throw completedByOther(row.draftId);
    checkDraft(draft, await readBuyer());
    await decide(hold);

    await step("before-completing");
    await save({ status: "completing", stockBefore: hold.before });
    const refused = await sendComplete();
    if (refused) {
      // This was the only complete ever sent, and Shopify clearly refused it.
      const order = (await readDraft())?.order;
      if (order) return saveOrder(order);
      const isSoldOut = /stock|inventor|sold out|oversell/i.test(refused);
      throw new Finish(
        isSoldOut ? "sold_out" : "failed",
        `Shopify refused the order: ${refused}`,
        isSoldOut ? "sold_out" : "refused",
      );
    }
    const order = await waitForOrder();
    if (order) return saveOrder(order);
    await completeAgain();
  };
  const completedByOther = (draftId) =>
    new Finish("needs_person", `Someone else completed draft ${draftId}.`);

  // A complete may have been sent, and its result is not known.
  const completeAgain = async () => {
    const doubt = (why) =>
      new Finish("needs_person", `${why} Check draft ${row.draftId}.`);
    if (!resend) throw doubt("No order appeared, and sending again is off.");
    let problem;
    try {
      await decide(await holdPart());
    } catch (error) {
      if (!(error instanceof Finish || error instanceof StockUnknown))
        throw error;
      problem = error;
    }
    // This took a while, so the first complete may have made its order.
    const late = (await readDraft())?.order;
    if (late) return saveOrder(late);
    if (problem instanceof StockUnknown) throw problem;
    if (problem) throw doubt(`No order appeared. ${problem.message}`);
    log(`${id}: still no order; completing the SAME draft again`);
    const refused = await sendComplete();
    const order = await waitForOrder();
    if (!order) throw doubt(`No order appeared. ${refused ?? ""}`);
    await saveOrder(order);
  };

  // ---- ordered -> done
  const placeAtLocation = async () => {
    const doubt = (why) =>
      new Finish("needs_person", `Order ${row.orderName} exists. ${why}`);
    const readParts = async () =>
      (await ask(FULFILLMENT_ORDERS, { id: row.orderId })).order
        ?.fulfillmentOrders.nodes ?? [];
    const isThere = (nodes) =>
      nodes.length === 1 &&
      nodes[0].assignedLocation.location?.id === chosen.id;
    const nodes = await until(readParts, (n) => n.length > 0, limits.confirm);
    if (nodes?.length !== 1)
      throw doubt(`It has ${nodes?.length ?? 0} locations, not 1.`);
    log(`${id}: Shopify chose ${nodes[0].assignedLocation.name}`);
    if (!isThere(nodes)) {
      if ((await stockAtChosen()).available < 1)
        throw doubt(`${chosen.name} has no stock to move it to.`);
      await moveOnce(ask, nodes[0].id, chosen, (text) => log(`${id}: ${text}`));
      if (!(await until(readParts, isThere, limits.confirm)))
        throw doubt(`It is not at ${chosen.name}.`);
      log(`${id}: moved to ${chosen.name}`);
    }
    // The next request must not see old stock numbers. A website sale at the
    // same moment can lower the stock more, and that is no problem by itself.
    const at = (levels) => levels.find((l) => l.id === chosen.id);
    const before = at(row.stockBefore);
    const isShown = (levels) => {
      const now = at(levels);
      return (
        now?.available <= before.available - 1 ||
        now?.committed >= before.committed + 1
      );
    };
    const levels = await until(
      () => readStock(ask, variantId),
      isShown,
      limits.confirm,
    );
    if (!levels) throw doubt("The stock numbers do not show it as expected.");
    if (at(levels).available < 0)
      throw doubt(
        `${chosen.name} is below zero, so the last part was sold twice.`,
      );
    await save({ status: "done", holdsTurn: false });
  };

  // ---- stopping: no order was made
  /** Null when the draft is gone. Otherwise the draft, still open or completed. */
  const deleteDraft = async (draftId) => {
    let wait = 0;
    try {
      const refused = userErrorText(
        (await ask(DRAFT_DELETE, { id: draftId })).draftOrderDelete,
      );
      if (!refused) return null;
      log(`${id}: Shopify refused to delete the draft: ${refused}`);
    } catch (error) {
      if (!error.requestFailed) throw error;
      log(`${id}: no clear answer to deleting the draft; reading it`);
      wait = limits.confirm;
    }
    let draft;
    await until(
      async () => (draft = await readDraft(draftId)),
      (d) => !d || d.order,
      wait,
    );
    return draft;
  };
  /** Lets go of the part, then deletes the drafts, and only then ends it. */
  const endStopped = async () => {
    let note = "";
    if (mayBeOrdered(row)) {
      note = " Its draft is kept in Shopify.";
      try {
        if (row.reservedUntil) await clearReservation();
      } catch (error) {
        if (!(error instanceof Stop)) throw error;
        log(`${id}: ${error.message} The reservation ends by itself.`);
      }
    } else {
      try {
        if (row.reservedUntil) await clearReservation();
        const drafts = new Set(row.draftId ? [row.draftId] : []);
        if (mayHaveLostDraft) {
          const found = await searchDrafts();
          for (const draft of found) drafts.add(draft.id);
          // Not found is not proof.
          if (!found.length)
            note = " A draft may still be open in Shopify. It is not an order.";
        }
        for (const draftId of drafts) {
          const left = await deleteDraft(draftId);
          if (left?.order) {
            const { status, message } = completedByOther(draftId);
            return await save({ status, message });
          }
          if (left)
            note =
              " Its draft could not be deleted and is still open in Shopify. It is not an order.";
        }
      } catch (error) {
        if (!(error instanceof Stop)) throw error;
        log(`${id}: ${error.message}`);
        note =
          " Its draft could not be deleted and may still be open in Shopify. It is not an order.";
      }
    }
    await save({ message: `${row.message}${note}`, holdsTurn: false });
  };

  try {
    // Stopped by a program that ended before the draft was deleted.
    if (["sold_out", "failed"].includes(row.status)) return await endStopped();
    if (attempt > MOST_ATTEMPTS)
      throw row.orderName
        ? new Finish(
            "needs_person",
            `Order ${row.orderName} exists. It could not be checked in ${MOST_ATTEMPTS} tries.`,
          )
        : mayBeOrdered(row)
          ? new Finish(
              "needs_person",
              `It is not known if there is an order, after ${MOST_ATTEMPTS} tries. Check draft ${row.draftId}.`,
            )
          : new Finish(
              "failed",
              `Shopify could not be reached in ${MOST_ATTEMPTS} tries.`,
              "no_answer",
            );
    if (row.status === "claimed") await makeDraft();
    if (row.status === "drafted") await completeDraft();
    if (row.status === "completing") {
      log(`${id}: a complete may have been sent; reading the draft by ID`);
      const order = await waitForOrder();
      if (order) await saveOrder(order);
      else await completeAgain();
    }
    if (row.status === "ordered") await placeAtLocation();
  } catch (error) {
    let end = error;
    if (error instanceof StockUnknown)
      end = row.orderName
        ? new Finish(
            "needs_person",
            `Order ${row.orderName} exists. The stock could not be read.`,
          )
        : mayBeOrdered(row)
          ? new Finish(
              "needs_person",
              `No order appeared, and the stock could not be read. Check draft ${row.draftId}.`,
            )
          : new Finish(
              "failed",
              "The stock could not be read.",
              "stock_unknown",
            );
    if (!(end instanceof Finish)) throw error;
    const { status, message, reason: reasonCode } = end;
    // "needs_person" keeps the turn, so nothing else is ordered meanwhile. So
    // does a stopped request, until its draft is dealt with.
    await save({ status, message, reasonCode });
    if (status !== "needs_person") return await endStopped();
    // Nobody else should wait for a part that is not being ordered now. The
    // draft stays, for the person to see.
    if (row.reservedUntil && !mayBeOrdered(row)) {
      let isGone = false;
      try {
        isGone = await clearReservation({ mayWait: false });
      } catch (problem) {
        if (!(problem instanceof Stop)) throw problem;
        log(`${id}: ${problem.message}`);
      }
      if (!isGone)
        await save({
          message: `${message} The reservation was not seen to go. It ends by itself after 5 minutes.`,
        });
    }
  }
}
