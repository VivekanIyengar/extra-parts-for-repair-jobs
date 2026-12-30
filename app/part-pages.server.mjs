// Picking a part for a job: the list, one part, and its button. The price and
// the stock are read from Shopify for the list, for one part, and again when the
// button is pressed. Only the last reading is ever saved. Nothing is ordered.
import { createHash, randomUUID } from "node:crypto";
import { makeCode, readCode, sentForm } from "./button-code.server.mjs";
import {
  page,
  partCard,
  pictureTag,
  priceRows,
  timeTag,
} from "./page-shell.server.mjs";
import { escapeHtml, showMoney } from "./page-text.mjs";
import { PART_SKUS, STOCK_PLACE } from "./part-list.mjs";
import {
  PartsNotRead,
  priceWords,
  readParts,
  stockWords,
} from "./shop-parts.server.mjs";

const BUTTON = "part-button";
const FIT = `<p class="notice">Fit has not been checked for this car.</p>`;

/** @typedef {import("@prisma/client").PrismaClient} Db */
/** @typedef {import("@prisma/client").Job} Job */
/** @typedef {import("@prisma/client").ShopPerson & { shop: import("@prisma/client").Shop }} Person */
/**
 * @typedef {object} Visit
 * @property {Db} db
 * @property {(query: string, variables: object) => Promise<any>} ask asks Shopify
 * @property {string} buttonSecret
 * @property {() => number} now
 * @property {Request} request
 * @property {Person} person
 * @property {Job} job already checked: it belongs to this person's shop
 * @property {string} who the line on top of every page
 * @property {string} base where the store pages live
 * @property {string} [sku]
 */

/** A request that is over does not block. @param {Job} job */
const isOpenFor = (job) => ({
  jobId: job.id,
  status: {
    notIn: [
      "stopped",
      "withdrawn",
      "removed",
      "ordered",
      "declined",
      "expired",
    ],
  },
});

/** @param {Visit} visit */
export async function partPages(visit) {
  const { request, person, job, who, base, sku } = visit;
  const jobPlace = `${base}/${encodeURIComponent(job.id)}`;
  const place = `${jobPlace}/parts${sku ? `/${encodeURIComponent(sku)}` : ""}`;
  const back = `<p><a href="${jobPlace}">Back to job ${escapeHtml(job.repairOrderNumber)}</a></p>`;

  if (sku !== undefined && !PART_SKUS.includes(sku))
    return page(`${who}${back}<h1>No such part</h1>`, { status: 404 });
  if (!job.isOpen) return closed(who, back, request.method === "POST");

  // While someone is choosing, the page only asks this: still the same person,
  // and is the job still open? Shopify is not asked.
  const same = createHash("sha256")
    .update(
      JSON.stringify([person.customerId, person.shopId, person.role, job.id]),
    )
    .digest("hex");
  const options = { check: `${jobPlace}/parts?check=1`, same };
  if (new URL(request.url).searchParams.get("check") === "1")
    return page(`${who}<p>Loading...</p>`, { same });

  const draw = { ...visit, back, jobPlace, place, options };
  if (request.method === "POST") return press(draw);
  return sku ? onePart(draw) : allParts(draw);
}

/**
 * @param {string} who
 * @param {string} back
 * @param {boolean} isPress
 */
const closed = (who, back, isPress) =>
  page(
    `${who}${back}<h1>This job is closed</h1><p>Parts can't be added to it.${isPress ? " Nothing was saved." : ""}</p>`,
  );

/** @typedef {Visit & { back: string, jobPlace: string, place: string, options: { check: string, same: string } }} Draw */

/**
 * @param {Draw} draw
 * @param {string} [saved]
 */
const notRead = ({ who, back, place, options }, saved = "") =>
  page(
    `${who}${back}<h1>Shopify could not be read</h1>
<p>${saved}The parts, prices and stock are not known right now.</p>
<p><a class="button" href="${place}">Read again</a></p>`,
    options,
  );

/** @param {Draw} draw */
async function allParts(draw) {
  const { ask, person, who, back, jobPlace, place, options } = draw;
  let read;
  try {
    read = await readParts(ask, person.shop.companyLocationId, PART_SKUS);
  } catch (error) {
    if (error instanceof PartsNotRead) return notRead(draw);
    throw error;
  }
  const items = read.parts.map(
    (part) => `<li><a class="card" href="${jobPlace}/parts/${part.sku}">
${partCard(part)}
${priceRows([[stockWords(part), priceWords(part)]])}</a></li>`,
  );
  const missing = PART_SKUS.length - items.length;
  return page(
    `${who}${back}<h1>Pick a part</h1>${FIT}
<p class="top"><span class="small">Your shop's prices, and the stock at ${STOCK_PLACE}, read at ${timeTag(read.readAt)}</span>
<a class="button light" href="${place}">Read again</a></p>
${missing ? `<p class="notice">${missing} part${missing === 1 ? "" : "s"} could not be found in the store.</p>` : ""}
<ul class="two">${items.join("\n")}</ul>`,
    options,
  );
}

/**
 * Reads this one part. Null if it is not in the store any more.
 * @param {Draw} draw
 */
async function readOne({ ask, person, sku }) {
  const { parts, ...read } = await readParts(
    ask,
    person.shop.companyLocationId,
    [/** @type {string} */ (sku)],
  );
  return parts.length ? { ...read, part: parts[0] } : null;
}

/** @param {Draw} draw */
async function onePart(draw) {
  try {
    return await drawPart(draw, await readOne(draw));
  } catch (error) {
    if (error instanceof PartsNotRead) return notRead(draw);
    throw error;
  }
}

/**
 * @param {Draw} draw
 * @param {Awaited<ReturnType<typeof readOne>>} read
 * @param {string} [notice] why a press did not save anything
 * @param {boolean} [isNewPrice]
 */
async function drawPart(draw, read, notice = "", isNewPrice = false) {
  const { db, person, job, who, back, jobPlace, place, options } = draw;
  const list = `<p><a href="${jobPlace}/parts">All parts</a></p>`;
  const said = notice
    ? `<p class="notice error" role="status">${notice} Nothing was saved.</p>`
    : "";
  if (!read)
    return page(
      `${who}${back}${list}${said}<h1>This part is not in the store now</h1>`,
      options,
    );

  const { part, readAt } = read;
  const isRequested = await db.partRequest.findFirst({
    where: { ...isOpenFor(job), variantId: part.variantId },
  });
  const before = await db.partRequest.findFirst({
    where: { jobId: job.id, variantId: part.variantId, status: "ordered" },
    orderBy: { createdAt: "desc" },
    include: { orderRequest: true },
  });
  const ordered = before
    ? `<p class="notice">Already ordered on this job, ${escapeHtml(before.orderRequest?.orderName)}.</p>`
    : "";
  let end;
  if (isRequested)
    end = `<p class="notice">This part is already requested for this job.</p>`;
  else if (part.priceCents === null)
    end = `<p class="notice">It can't be requested until the price is clear.</p>`;
  else if (part.stock !== null && part.stock <= 0)
    end = `<p class="notice">It can't be requested while it is sold out.</p>`;
  else {
    const code = makeCode(
      draw.buttonSecret,
      BUTTON,
      {
        who: person.customerId,
        jobId: job.id,
        sku: part.sku,
        variantId: part.variantId,
        priceCents: part.priceCents,
      },
      draw.now(),
    );
    end = `<form method="post" action="${place}"><input type="hidden" name="code" value="${code}">
<button class="button">${isNewPrice ? `Request at ${showMoney(part.priceCents)}` : "Request this part"}</button></form>
<p class="small">Nothing is ordered yet.</p>`;
  }
  return page(
    `${who}${back}${list}${said}
${pictureTag(part.pictureUrl, part.title, "large")}
<h1>${escapeHtml(part.title)} <span class="small sku">${part.sku}</span></h1>
${priceRows([["Your shop's price", priceWords(part), "", true]])}
<dl>
<dt>${STOCK_PLACE}</dt><dd>${stockWords(part)}, read at ${timeTag(readAt)}</dd>
<dt>Quantity</dt><dd>1</dd>
</dl>
${ordered}${FIT}${end}`,
    options,
  );
}

/** The button. Nothing in it is trusted except our own signed code. @param {Draw} draw */
async function press(draw) {
  const { db, request, person, job, who, back, jobPlace, place } = draw;
  const sku = draw.sku ?? "";
  const pressed = readCode(
    draw.buttonSecret,
    BUTTON,
    String((await sentForm(request))?.get("code") ?? ""),
    { who: person.customerId, jobId: job.id, sku },
    draw.now(),
  );
  if (!pressed)
    return page(
      `${who}${back}<h1>Not allowed</h1><p>Nothing was saved. Open the part again and press its button.</p>
<p><a class="button" href="${place}">Open the part</a></p>`,
      { ...draw.options, status: 403 },
    );

  const done = () =>
    page(
      `${who}<h1>Saved</h1><p>The part is requested. Not ordered.</p>
<p><a class="button" href="${jobPlace}">Back to job ${escapeHtml(job.repairOrderNumber)}</a></p>`,
      { ...draw.options, go: jobPlace },
    );
  const mine = { ...isOpenFor(job), variantId: pressed.variantId };
  if (await db.partRequest.findFirst({ where: mine })) return done();

  let read;
  try {
    read = await readOne(draw);
  } catch (error) {
    if (error instanceof PartsNotRead)
      return notRead(draw, "Nothing was saved. ");
    throw error;
  }
  if (pressed.isTooOld)
    return drawPart(
      draw,
      read,
      "This page was open for more than 30 minutes, so the price was read again.",
    );
  if (!read || read.part.variantId !== pressed.variantId)
    return drawPart(draw, read, "This part changed in the store.");
  const { part, readAt, locationId } = read;
  if (part.priceCents !== pressed.priceCents)
    return drawPart(
      draw,
      read,
      part.priceCents === null
        ? `The price was ${showMoney(pressed.priceCents)}, and is not clear now.`
        : `The price changed from ${showMoney(pressed.priceCents)} to ${showMoney(part.priceCents)}.`,
      true,
    );
  if (part.stock !== null && part.stock <= 0)
    return drawPart(draw, read, `Sold out at ${STOCK_PLACE}.`);

  // One statement: the job is still this shop's and still open, and there is no
  // open request for this part. FOR SHARE waits for a message changing the job.
  const count = await db.$executeRaw`
    INSERT INTO "PartRequest" ("id", "jobId", "variantId", "sku", "title",
      "pictureUrl", "priceCents", "locationId", "stockSeen", "readAt",
      "requestedBy", "requestedRole")
    SELECT ${randomUUID()}, "id", ${part.variantId}, ${part.sku}, ${part.title},
      ${part.pictureUrl}::text, ${part.priceCents}::int, ${locationId}, ${part.stock}::int, ${readAt}::timestamptz,
      ${person.customerId}, ${person.role}
    FROM "Job"
    WHERE "id" = ${job.id} AND "shopId" = ${person.shopId} AND "isOpen"
    FOR SHARE
    ON CONFLICT ("jobId", "variantId") WHERE "status" NOT IN ('stopped', 'withdrawn', 'removed', 'ordered', 'declined', 'expired')
    DO NOTHING`;
  // Without a new row, another press was first, or the job was just closed.
  if (count || (await db.partRequest.findFirst({ where: mine }))) return done();
  return closed(who, back, true);
}
