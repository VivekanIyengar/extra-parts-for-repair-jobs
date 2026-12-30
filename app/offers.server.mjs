// What the car owner is asked, and the one answer that counts.
//
// 1. The part's price and labor are fixed when the link is sent, or when a phone
//    yes is recorded. The total is worked out each time, from what counts now.
// 2. A tap, a phone yes, a new link, a removal, a closing job and the expiry all
//    change the same row, "PartRequest". Whoever changes it first, counts.
// 3. An answer must name the total that was on the screen. If the total is
//    different now, nothing is saved.
// 4. Every answer first locks the job's row. So two yeses on one job come one
//    after the other, and the second one sees the first one's price.
// 5. The shop owner's settings are read, and kept as they are, in the same step
//    that saves a link or an answer. So each one has exactly one markup and one
//    choice, also if the settings change at the same moment.
// 6. A yes that waits for an advisor has its order's row already, but nobody has
//    said yes to that row. "Order it" does. There is never a second row.
//
// Nothing here is ever sent to Shopify.
import { createHash, createHmac, randomUUID } from "node:crypto";
import { makeRequestTag } from "./order-shopify.server.mjs";
import { sayYes } from "./order-steps.server.mjs";
import { STOCK_PLACE } from "./part-list.mjs";
import { saveAnswer, saveResult } from "./shop-results.server.mjs";

/** @typedef {import("@prisma/client").PrismaClient} Db */
/** @typedef {{ shopPriceCents: number, markupBps: number, ownerPriceCents: number, laborCents: number }} Prices */

export const LARGEST_LABOR = 1_000_000; // cents
const LINK_HOURS = 24;

/** It was too late: someone else was first, or the link has ended. */
class TooLate extends Error {}
/** The total is not the one that the person saw. */
class TotalChanged extends Error {}
/** The shop's markup is not the one that these prices were made with. */
class MarkupChanged extends Error {}

/** The shop's price with the markup, rounded once. Half a cent goes up. */
export const ownerPrice = (shopPriceCents, markupBps) =>
  Math.floor((shopPriceCents * (10_000 + markupBps) + 5000) / 10_000);

/** Why this shop can't ask a car owner yet, or "". */
export const notSetUp = (shop) =>
  shop.markupBps === null
    ? "This shop has no markup yet, so it is not set up for a car owner's price."
    : shop.companyContactId === null
      ? "This shop is not set up for ordering yet."
      : "";

// ---------- the total ----------

/**
 * For each job, the approved total: the price from the shop's own software, and
 * every yes that is ordered, being ordered, waits for an advisor or needs a
 * person. A yes that is in
 * the shop's price already is not added. M2's yeses have no car owner's price.
 * @param {any} db
 * @param {string[]} jobIds
 * @returns {Promise<Map<string, { totalCents: number, parts: { title: string, cents: number }[] }>>}
 */
export async function approvals(db, jobIds) {
  const rows = await db.$queryRaw`
    SELECT j."id", j."approvedCents" AS "cents", NULL AS "title"
    FROM "Job" j WHERE j."id" = ANY(${jobIds})
    UNION ALL
    SELECT j."id", o."ownerPriceCents" + o."laborCents", r."title"
    FROM "Job" j
    JOIN "PartRequest" r ON r."jobId" = j."id"
    JOIN "Offer" o ON o."id" = r."offerId"
    JOIN "OrderRequest" q ON q."partRequestId" = r."id"
    WHERE j."id" = ANY(${jobIds}) AND o."answer" = 'yes'
      AND r."status" IN ('waiting', 'ordering', 'ordered', 'needs_person')
      AND NOT q."id" = ANY(COALESCE(j."includedYeses", '{}'))`;
  const found = new Map();
  for (const { id, cents, title } of rows) {
    const job = found.get(id) ?? { totalCents: 0, parts: [] };
    job.totalCents += cents;
    if (title !== null) job.parts.push({ title, cents });
    found.set(id, job);
  }
  return found;
}

/** Only the totals. */
export const approvedTotals = async (db, jobIds) =>
  new Map(
    [...(await approvals(db, jobIds))].map(([id, x]) => [id, x.totalCents]),
  );

const totalWith = async (db, jobId, offer) =>
  (await approvedTotals(db, [jobId])).get(jobId) + costOf(offer);

/** What this part adds to the total. */
const costOf = (offer) => offer.ownerPriceCents + offer.laborCents;

// ---------- the rows ----------

/**
 * The job, if it is this shop's and still open. Its row stays locked, so a
 * message that closes the job, and another answer on it, wait for this one.
 */
export const lockOpenJob = async (tx, { jobId, shopId }) =>
  (
    await tx.$queryRaw`
      SELECT "id", "repairOrderNumber", "vehicle" FROM "Job"
      WHERE "id" = ${jobId} AND "shopId" = ${shopId} AND "isOpen"
      FOR NO KEY UPDATE`
  )[0];

/** The shop's settings. They can't change until this step is saved. */
const lockSettings = async (tx, shopId) =>
  (
    await tx.$queryRaw`
      SELECT "markupBps", "checksFirst" FROM "Shop"
      WHERE "id" = ${shopId} FOR SHARE`
  )[0];

/** Only prices with the markup of this moment. */
async function checkMarkup(tx, shopId, prices) {
  const { markupBps } = await lockSettings(tx, shopId);
  if (markupBps !== prices.markupBps) throw new MarkupChanged();
}

/**
 * A link that nobody answered in time is over, so the part can be asked for
 * again. There is no timer: this runs whenever someone looks at the job.
 */
export const expireLinks = (db, jobId) => db.$executeRaw`
  UPDATE "PartRequest" r SET "status" = 'expired'
  WHERE r."jobId" = ${jobId} AND r."status" = 'sent'
    AND EXISTS (SELECT 1 FROM "Offer" o
      WHERE o."id" = r."offerId" AND o."expiresAt" <= clock_timestamp())`;

/** A new offer becomes the request's only one. Throws if it was too late. */
async function makeOffer(
  tx,
  { person, request, prices, codeHash = null, seen, note = null, photo },
) {
  const id = `offer-${randomUUID()}`;
  await tx.$executeRaw`
    INSERT INTO "Offer" ("id", "partRequestId", "shopPriceCents", "markupBps",
      "ownerPriceCents", "laborCents", "codeHash", "note", "sentBy", "sentRole", "expiresAt")
    VALUES (${id}, ${request.id}, ${prices.shopPriceCents}, ${prices.markupBps},
      ${prices.ownerPriceCents}, ${prices.laborCents}, ${codeHash}::text, ${note}::text,
      ${person.customerId}, ${person.role},
      CASE WHEN ${codeHash}::text IS NULL THEN NULL
        ELSE clock_timestamp() + ${LINK_HOURS} * interval '1 hour' END)`;
  if (photo) await tx.offerPhoto.create({ data: { offerId: id, ...photo } });
  const { count } = await tx.partRequest.updateMany({
    where: {
      id: request.id,
      status: request.status,
      offerId: request.offerId,
    },
    data: { status: "sent", offerId: id, ...seen },
  });
  if (count !== 1) throw new TooLate();
  return id;
}

/**
 * Saves the answer, and with a yes also the order to make. The job is locked.
 * Returns the order to start, or null after a no, and after a yes that waits for
 * an advisor. A phone yes never waits, because an advisor recorded it. Throws if
 * it doesn't count.
 */
async function answerOffer(
  tx,
  { job, shop, requestId, offerId, answer, how, name, totalCents },
) {
  const mustWait =
    how === "link" && (await lockSettings(tx, shop.id)).checksFirst;
  const yesStatus = mustWait ? "waiting" : "ordering";
  const changed = await tx.$executeRaw`
    UPDATE "PartRequest" r
    SET "status" = ${answer === "yes" ? yesStatus : "declined"}
    WHERE r."id" = ${requestId} AND r."jobId" = ${job.id}
      AND r."status" = 'sent' AND r."offerId" = ${offerId}
      AND EXISTS (SELECT 1 FROM "Offer" o
        WHERE o."id" = r."offerId" AND o."answer" IS NULL
          AND (o."expiresAt" IS NULL OR o."expiresAt" > clock_timestamp()))`;
  if (changed !== 1) throw new TooLate();
  const before = await tx.offer.findUniqueOrThrow({ where: { id: offerId } });
  // Its own price is not in the total yet, because it has no answer yet.
  if ((await totalWith(tx, job.id, before)) !== totalCents)
    throw new TotalChanged();
  const offer = await tx.offer.update({
    where: { id: offerId },
    data: {
      answer,
      answeredHow: how,
      answeredName: name,
      answeredAt: new Date(),
      answeredTotalCents: totalCents,
    },
  });
  const request = await tx.partRequest.findUniqueOrThrow({
    where: { id: requestId },
  });
  let order = null;
  if (answer === "yes") {
    order = await tx.orderRequest.create({
      data: {
        id: makeRequestTag(),
        shop: shop.store,
        variantId: request.variantId,
        locationId: request.locationId,
        locationName: STOCK_PLACE,
        partRequestId: requestId,
        companyLocationId: shop.companyLocationId,
        companyContactId: shop.companyContactId,
        priceCents: offer.shopPriceCents,
        poNumber: poNumberOf(job.repairOrderNumber),
        vehicle: job.vehicle,
      },
    });
    if (!mustWait) await sayYes(tx, order.id);
  }
  await saveAnswer(tx, { job, shop, request, offer, order });
  return mustWait ? null : order;
}

/** @param {string} number the repair order's number, as the shop writes it */
const poNumberOf = (number) => (/^RO-/i.test(number) ? number : `RO-${number}`);

/** Runs it whole or not at all, and says why nothing was saved. */
async function saved(db, work) {
  try {
    return { order: await db.$transaction(work) };
  } catch (error) {
    if (error instanceof TooLate) return { isTooLate: true };
    if (error instanceof TotalChanged) return { isChanged: true };
    if (error instanceof MarkupChanged) return { isNewMarkup: true };
    throw error;
  }
}

// ---------- the phone yes ----------

/**
 * Saves the yes and the order to make, together. The caller has checked the
 * name, and that this person is an advisor. `offerId` is the open link's, or ""
 * without a link. `prices` and `totalCents` are what was read aloud.
 * @param {Db} db
 * @param {{ person: any, jobId: string, requestId: string, name: string, offerId: string, prices: Prices, totalCents: number }} yes
 * @returns {Promise<{ order?: any, isTooLate?: boolean, isChanged?: boolean, isNewMarkup?: boolean }>}
 */
export const recordPhoneYes = (
  db,
  { person, jobId, requestId, name, offerId, prices, totalCents },
) =>
  saved(db, async (tx) => {
    const { shop, shopId, customerId } = person;
    const job = await lockOpenJob(tx, { jobId, shopId });
    if (!job) throw new TooLate();
    let answered = offerId;
    if (!offerId) {
      const request = await tx.partRequest.findFirst({
        where: { id: requestId, jobId, status: "started" },
      });
      if (request?.priceCents !== prices.shopPriceCents) throw new TooLate();
      await checkMarkup(tx, shopId, prices);
      answered = await makeOffer(tx, { person, request, prices });
    }
    const order = await answerOffer(tx, {
      job,
      shop,
      requestId,
      offerId: answered,
      answer: "yes",
      how: "phone",
      name,
      totalCents,
    });
    await tx.phoneYes.create({
      data: {
        partRequestId: requestId,
        name,
        customerId,
        priceCents: prices.shopPriceCents,
      },
    });
    return order;
  });

// ---------- the link ----------

/** That there is a photo, and its size. The picture itself is read on its own. */
export const WITH_PHOTO = { photo: { select: { width: true, height: true } } };

export const hashCode = (code) =>
  createHash("sha256").update(code).digest("hex");

/**
 * The code of a link. It belongs to one opened "Send" page, so pressing its
 * button twice gives the same link twice, and never a second one.
 */
export const linkCode = (secret, press) => {
  if (!secret) throw new Error("The app's secret is missing.");
  return createHmac("sha256", secret)
    .update(`owner-link.${press}`)
    .digest("base64url");
};

/**
 * Saves the offer, with its note and photo. `offerId` is the open link's that the
 * page knew about, or "". Only that one can be ended by this. Without an offer in
 * the answer it was too late, or the markup is another one now.
 * @param {Db} db
 * @param {{ person: any, jobId: string, requestId: string, offerId: string, codeHash: string, prices: Prices, seen: object, note: string | null, photo?: { picture: Uint8Array<ArrayBuffer>, width: number, height: number } }} link
 */
export async function sendLink(
  db,
  { person, jobId, requestId, offerId, codeHash, prices, seen, note, photo },
) {
  const { order: id, isNewMarkup } = await saved(db, async (tx) => {
    if (!(await lockOpenJob(tx, { jobId, shopId: person.shopId })))
      throw new TooLate();
    const request = await tx.partRequest.findFirst({
      where: {
        id: requestId,
        jobId,
        status: offerId ? "sent" : "started",
        offerId: offerId || null,
      },
    });
    // The same press again, after its link was withdrawn: it stays withdrawn.
    if (!request || (await tx.offer.findUnique({ where: { codeHash } })))
      throw new TooLate();
    await checkMarkup(tx, person.shopId, prices);
    return makeOffer(tx, {
      person,
      request,
      prices,
      codeHash,
      seen,
      note,
      photo,
    });
  });
  return {
    isNewMarkup,
    offer: id
      ? await db.offer.findUniqueOrThrow({
          where: { id },
          include: WITH_PHOTO,
        })
      : null,
  };
}

/**
 * Ends the open link before there is an answer. The part stays on the job, and
 * can be sent again. False if it was too late. `offerId` is the link that the
 * advisor saw.
 * @param {Db} db
 * @param {{ person: any, jobId: string, requestId: string, offerId: string }} link
 */
export async function withdrawLink(db, { person, jobId, requestId, offerId }) {
  const { order: isDone } = await saved(db, async (tx) => {
    if (!(await lockOpenJob(tx, { jobId, shopId: person.shopId })))
      throw new TooLate();
    const { count } = await tx.partRequest.updateMany({
      where: { id: requestId, jobId, status: "sent", offerId },
      data: { status: "started", offerId: null },
    });
    if (count !== 1) throw new TooLate();
    await tx.offer.update({
      where: { id: offerId },
      data: { withdrawnBy: person.customerId, withdrawnAt: new Date() },
    });
    return true;
  });
  return Boolean(isDone);
}

// ---------- a yes that waits for an advisor ----------

/**
 * Nothing is ordered for this waiting yes. The caller's step has the job locked.
 * @param {any} tx
 * @param {string} requestId
 * @param {{ reasonCode: "job_closed" | "advisor", message: string, decided?: object }} why
 */
async function stopWaiting(
  tx,
  requestId,
  { reasonCode, message, decided = {} },
) {
  const { count } = await tx.partRequest.updateMany({
    where: { id: requestId, status: "waiting" },
    data: { status: "stopped", ...decided },
  });
  if (count !== 1) throw new TooLate();
  const row = await tx.orderRequest.update({
    where: { partRequestId: requestId, status: "waiting" },
    data: { status: "failed", reasonCode, message },
  });
  await saveResult(tx, row, "stopped");
}

/** The job is closed in this same step, so its row is locked. */
export async function stopWaitingOn(tx, jobId) {
  const waiting = await tx.partRequest.findMany({
    where: { jobId, status: "waiting" },
  });
  for (const { id } of waiting)
    await stopWaiting(tx, id, {
      reasonCode: "job_closed",
      message: "The job was closed.",
    });
}

/**
 * An advisor's decision about a waiting yes. The first one counts. `reason` is
 * why not, or null for "Order it". Returns the order to start after "Order it".
 * @param {Db} db
 * @param {{ person: any, jobId: string, requestId: string, reason: string | null }} decision
 * @returns {Promise<{ order?: any, isTooLate?: boolean }>}
 */
export const decideWaiting = (db, { person, jobId, requestId, reason }) =>
  saved(db, async (tx) => {
    if (!(await lockOpenJob(tx, { jobId, shopId: person.shopId })))
      throw new TooLate();
    const decided = { decidedBy: person.customerId, decidedAt: new Date() };
    const where = { id: requestId, jobId, status: "waiting" };
    if (reason !== null) {
      if (!(await tx.partRequest.findFirst({ where }))) throw new TooLate();
      await stopWaiting(tx, requestId, {
        reasonCode: "advisor",
        message: `An advisor decided: ${reason}`,
        decided: { ...decided, stopReason: reason },
      });
      return null;
    }
    const { count } = await tx.partRequest.updateMany({
      where,
      data: { status: "ordering", ...decided },
    });
    if (count !== 1) throw new TooLate();
    const order = await tx.orderRequest.findUniqueOrThrow({
      where: { partRequestId: requestId },
    });
    if (!(await sayYes(tx, order.id))) throw new TooLate();
    return order;
  });

const ENDED = {
  wrong: [404, "This link doesn't work."],
  expired: [410, "This link has expired. Please call the shop."],
  replaced: [
    410,
    "This link was replaced by a newer one. Please use the newest message from the shop.",
  ],
  ended: [410, "This link has ended. Please call the shop."],
};
const ended = (state) => ({
  status: ENDED[state][0],
  body: { state, message: ENDED[state][1] },
});
export const ANSWER_SAVED =
  "Your answer is saved. The shop will take it from here.";
export const TOTAL_CHANGED =
  "The total has changed. Please check it and answer again.";
/** The question of an open link. */
export const QUESTION = "Do you want this part?";
/** From one total, so the numbers on the car owner's page always add up. */
const withTotal = (offer, totalCents) => ({
  approvedCents: totalCents - costOf(offer),
  totalCents,
});

const findOffer = (db, code) =>
  typeof code === "string" && /^[\w-]{43}$/.test(code)
    ? db.offer.findUnique({
        where: { codeHash: hashCode(code) },
        include: {
          ...WITH_PHOTO,
          partRequest: { include: { job: { include: { shop: true } } } },
        },
      })
    : null;

/**
 * What the car owner's page may show, and nothing else. This only reads. The
 * fields are written out one by one, so a new column never gets there by itself.
 * @param {Db} db
 * @param {unknown} code
 */
export async function readLink(db, code) {
  const offer = await findOffer(db, code);
  if (!offer) return ended("wrong");
  const { partRequest: request } = offer;
  const { job } = request;
  const [{ isOver }] = await db.$queryRaw`
    SELECT "expiresAt" <= clock_timestamp() AS "isOver"
    FROM "Offer" WHERE "id" = ${offer.id}`;
  const about = {
    shopName: job.shop.name,
    vehicle: job.vehicle,
    repairOrderNumber: job.repairOrderNumber,
    part: request.title,
    partCents: offer.ownerPriceCents,
    laborCents: offer.laborCents,
    // After its 24 hours, an answered link shows only the answer.
    note: isOver ? null : offer.note,
    hasPhoto: !isOver && offer.photo !== null,
  };
  if (offer.answer)
    return {
      status: 200,
      body: {
        state: "answered",
        ...about,
        ...withTotal(offer, offer.answeredTotalCents),
        answer: offer.answer,
        message: ANSWER_SAVED,
      },
    };
  if (offer.withdrawnAt) return ended("ended");
  if (request.offerId !== offer.id) return ended("replaced");
  if (isOver) return ended("expired");
  if (request.status !== "sent") return ended("ended");
  return {
    status: 200,
    body: {
      state: "open",
      ...about,
      ...withTotal(offer, await totalWith(db, job.id, offer)),
      message: QUESTION,
    },
  };
}

/**
 * The photo, by the same rules as the page. Without one: what to say.
 * @param {Db} db
 * @param {unknown} code
 */
export async function readLinkPhoto(db, code) {
  const { status, body } = await readLink(db, code);
  if (status !== 200) return { status, body };
  const photo = body.hasPhoto
    ? await db.offerPhoto.findFirst({
        where: { offer: { codeHash: hashCode(code) } },
      })
    : null;
  return photo
    ? { status, picture: photo.picture }
    : {
        status: 404,
        body: { state: "refused", message: "There is no photo." },
      };
}

/**
 * A tap. Returns what the page must show now, and the order to start, if any. The
 * page is the same for a yes that waits.
 * @param {Db} db
 * @param {{ code: unknown, answer: "yes" | "no", name: string, totalCents: number }} tap
 */
export async function answerLink(db, { code, answer, name, totalCents }) {
  const offer = await findOffer(db, code);
  if (!offer) return { ...ended("wrong"), order: null };
  const { job, id: requestId } = offer.partRequest;
  const { shop } = job;
  if (!offer.answer && notSetUp(shop))
    return { ...ended("ended"), order: null };
  const { order = null, isChanged } = await saved(db, async (tx) => {
    const open = await lockOpenJob(tx, { jobId: job.id, shopId: shop.id });
    if (!open) throw new TooLate();
    return answerOffer(tx, {
      job: open,
      shop,
      requestId,
      offerId: offer.id,
      answer,
      how: "link",
      name,
      totalCents,
    });
  });
  const now = await readLink(db, code);
  if (isChanged && now.body.state === "open")
    return {
      status: 409,
      body: { ...now.body, message: TOTAL_CHANGED },
      order,
    };
  return { ...now, order };
}
