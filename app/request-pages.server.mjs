// The requested parts on a job's page, and what can be done with one: send it to
// the car owner, record a phone yes, withdraw its link, remove it, or decide about
// a yes that waits for an advisor. The page answers at once. The order is
// made afterwards, by order-runner.server.mjs.
import { createHash, randomUUID } from "node:crypto";
import { makeCode, readCode, sentForm } from "./button-code.server.mjs";
import { page, partCard, priceRows, timeTag } from "./page-shell.server.mjs";
import {
  LARGEST_LABOR,
  TOTAL_CHANGED,
  WITH_PHOTO,
  approvedTotals,
  decideWaiting,
  hashCode,
  linkCode,
  notSetUp,
  ownerPrice,
  recordPhoneYes,
  sendLink,
  withdrawLink,
} from "./offers.server.mjs";
import {
  centsToText,
  escapeHtml,
  howLong,
  roleWords,
  showMoney,
  textToCents,
} from "./page-text.mjs";
import { isAdvisor, mayRemove, removeRequest } from "./phone-yes.server.mjs";
import { LARGEST_PHOTO_FORM, makePhoto } from "./photos.server.mjs";
import { STOCK_PLACE } from "./part-list.mjs";
import {
  PartsNotRead,
  priceWords,
  readParts,
  stockWords,
} from "./shop-parts.server.mjs";

const YES = "yes-button";
const REMOVE = "remove-button";
const SEND = "send-button";
const WITHDRAW = "withdraw-button";
const ORDER = "order-button";
const DONT = "dont-button";
const WAITING = ["started", "sent"]; // no answer yet
// What each page can still be used for.
const OPEN_FOR = {
  yes: WAITING,
  remove: WAITING,
  send: WAITING,
  withdraw: ["sent"],
  decide: ["waiting"], // the car owner said yes, and an advisor must decide
};
const ACTIONS = Object.keys(OPEN_FOR);
const LONGEST_REASON = 200; // characters. The database has the same rule.
const LONGEST_NOTE = 500; // characters. The database has the same rule.
const NOT_OWNERS = "This is not the car owner's price.";

/** @typedef {import("@prisma/client").PrismaClient} Db */
/** @typedef {import("@prisma/client").Job} Job */
/** @typedef {import("./phone-yes.server.mjs").Person} Person */
/** @typedef {import("@prisma/client").PartRequest & { phoneYes: import("@prisma/client").PhoneYes | null, orderRequest: import("@prisma/client").OrderRequest | null, results: import("@prisma/client").ShopResult[], offer: Offer_ | null, offers: { withdrawnAt: Date | null }[] }} Request_ */
/** @typedef {import("@prisma/client").Offer & { photo: { width: number, height: number } | null }} Offer_ */
/**
 * @typedef {object} Visit
 * @property {Db} db
 * @property {(query: string, variables: object) => Promise<any>} ask asks Shopify
 * @property {string} buttonSecret
 * @property {() => number} now
 * @property {(order: { id: string, shop: string }) => void} startOrder
 * @property {string} appUrl the app's own address, for the link
 * @property {Request} request
 * @property {Person} person
 * @property {Job} job already checked: it belongs to this person's shop
 * @property {string} who the line on top of every page
 * @property {string} base where the store pages live
 * @property {string} requestId
 * @property {string} action "yes", "remove", "send", "withdraw", "decide" or "photo"
 */

const EVERYTHING = {
  phoneYes: true,
  orderRequest: true,
  results: true,
  offer: { include: WITH_PHOTO },
  // The links that an advisor withdrew, the newest first.
  offers: {
    where: { withdrawnAt: { not: null } },
    orderBy: { withdrawnAt: "desc" },
    select: { withdrawnAt: true },
  },
};

/** Is an earlier order of the same part waiting for a person? @param {Db} db */
async function isHeldUp(db, order) {
  if (order?.status !== "claimed" || order.holdsTurn) return false;
  return Boolean(
    await db.orderRequest.findFirst({
      where: {
        shop: order.shop,
        variantId: order.variantId,
        holdsTurn: true,
        status: "needs_person",
      },
    }),
  );
}

/**
 * The part with the label that says where it is now, the prices, and then the
 * details in quieter text.
 * @param {Db} db
 * @param {Request_} request
 * @param {number} [now]
 */
async function partAndState(db, request, now = Date.now()) {
  const [state, ...lines] = await stateLines(db, request, now);
  const details = lines
    .filter(Boolean)
    .map((line) => `<span>${line}</span>`)
    .join(" ");
  return `${partCard(request, "", state)}
${pricesOf(request)}
${details ? `<p class="small">${details}</p>` : ""}`;
}

/** The label's name, then the details, line by line. */
async function stateLines(db, request, now) {
  const { status, phoneYes, orderRequest: order, offer } = request;
  const said =
    offer?.answeredAt && offer.answeredHow === "link"
      ? ` by link, name typed: ${escapeHtml(offer.answeredName)}, ${timeTag(offer.answeredAt)}.`
      : "";
  const yes = phoneYes
    ? `Yes by phone, recorded by ${escapeHtml(phoneYes.name)}, ${timeTag(phoneYes.saidAt)}.`
    : said && `Yes${said}`;
  const decided = request.decidedAt
    ? `Decided by an advisor, ${timeTag(request.decidedAt)}.`
    : "";
  // A request that ended before slice 4 has no result, so this says nothing.
  const sent = request.results.some((r) => !r.receivedAt)
    ? "Not sent to your shop system yet."
    : "";
  if (status === "started")
    return [
      "open",
      `Requested by ${roleWords(request.requestedRole)}, ${timeTag(request.createdAt)}. Not ordered.`,
      request.offers.length &&
        `The link was withdrawn, ${timeTag(request.offers[0].withdrawnAt)}.`,
    ];
  if (status === "sent" && offer?.expiresAt)
    return [
      "asked",
      `The link works until ${timeTag(offer.expiresAt)}.`,
      `Sent by ${roleWords(offer.sentRole)}, ${timeTag(offer.sentAt)}.`,
    ];
  if (status === "waiting")
    return [
      "waiting",
      `Waiting for ${howLong(now - offer.answeredAt.getTime())}. Nothing is ordered yet.`,
      yes,
    ];
  if (status === "declined")
    return [
      "declined",
      "The car owner said no. Nothing was ordered.",
      `No${said}`,
      sent,
    ];
  if (status === "expired")
    return [
      "expired",
      "The link expired without an answer. Nothing was ordered. The part can be requested again.",
    ];
  if (status === "ordering")
    return [
      "ordering",
      (await isHeldUp(db, order))
        ? "Waiting for an earlier order of this part that needs a person."
        : "This can take a few minutes. You can leave this page.",
      yes,
      decided,
    ];
  if (status === "ordered")
    return [
      "ordered",
      `Order ${escapeHtml(order?.orderName)}.`,
      yes,
      decided,
      sent,
    ];
  if (status === "needs_person")
    return [
      "person",
      `<b>Don't order it again.</b> ${
        order?.orderName
          ? `Order ${escapeHtml(order.orderName)} exists, but something about it must be checked.`
          : // Only a message that says so. Someone may have completed the draft.
            /nothing was ordered/i.test(order?.message ?? "")
            ? escapeHtml(order.message)
            : "It is not known yet if there is an order."
      }`,
      `Request number: ${escapeHtml(order?.id)}.`,
      yes,
      decided,
      sent,
    ];
  if (status === "stopped") {
    const message = order?.message ?? "";
    const why = request.stopReason
      ? // An advisor's own words may have no full stop.
        message.replace(/[^.!?]$/, "$&.")
      : message.endsWith("Released by a person.")
        ? "A person checked it."
        : message;
    return [
      "stopped",
      `Nothing ordered. ${escapeHtml(why)}`,
      offer?.answer === "yes" ? "It is no longer in the approved total." : "",
      yes,
      decided,
      sent,
    ];
  }
  return [
    "removed",
    status === "withdrawn" ? "Because the job was closed." : "",
  ];
}

/** The shop's price, and with a link or a yes also the car owner's. */
const pricesOf = ({ priceCents, offer }) =>
  priceRows([
    ["Your shop's price", showMoney(priceCents)],
    ...(offer ? ownersRows(offer) : []),
  ]);
const ownersRows = ({ ownerPriceCents, laborCents }) => [
  ["Car owner's price: part", showMoney(ownerPriceCents)],
  ["Car owner's price: labor", showMoney(laborCents)],
];

/**
 * The requests on the job's own page, from our database only.
 * @param {Db} db
 * @param {Job} job
 * @param {Person} person
 * @param {string} jobPlace
 * @param {number} now
 */
export async function requestedParts(db, job, person, jobPlace, now) {
  const all = await db.partRequest.findMany({
    where: { jobId: job.id, status: { notIn: ["removed", "withdrawn"] } },
    orderBy: { createdAt: "asc" },
    include: EVERYTHING,
  });
  // One that is over is shown until the part is requested again.
  const shown = all.filter(
    (r, i) =>
      !["stopped", "declined", "expired"].includes(r.status) ||
      !all.slice(i + 1).some((later) => later.variantId === r.variantId),
  );
  if (!shown.length) return "";
  const items = await Promise.all(
    shown.map(async (r) => {
      const place = `${jobPlace}/requests/${encodeURIComponent(r.id)}`;
      const canChange = job.isOpen && WAITING.includes(r.status);
      // One main button. Withdrawing and removing are the quietest. A new link ends
      // the one that was sent, so it is not the main button.
      const buttons = [
        canChange
          ? r.status === "sent"
            ? `<a class="button light" href="${place}/send">Make a new link</a>`
            : `<a class="button" href="${place}/send">Send to car owner</a>`
          : "",
        job.isOpen && r.status === "waiting" && isAdvisor(person)
          ? `<a class="button" href="${place}/decide">Decide</a>`
          : "",
        canChange && isAdvisor(person)
          ? `<a class="button light" href="${place}/yes">Record phone yes</a>`
          : "",
        job.isOpen && r.status === "sent" && isAdvisor(person)
          ? `<a class="button quiet" href="${place}/withdraw">Withdraw link</a>`
          : "",
        canChange && mayRemove(person, r)
          ? `<a class="button quiet" href="${place}/remove">Remove</a>`
          : "",
      ].join("");
      return `<li><div class="card">${await partAndState(db, r, now)}${extras(r.offer, place)}${buttons ? `<p class="bar">${buttons}</p>` : ""}</div></li>`;
    }),
  );
  return `<h2>Requested parts</h2><ul>${items.join("\n")}</ul>`;
}

/** The photo's address names its link, so another photo has another address. */
const photoTag = ({ id, photo }, place) =>
  `<img class="photo" src="${place}/photo?link=${encodeURIComponent(id)}" width="${photo.width}" height="${photo.height}" alt="Photo for the car owner">`;

/** What was sent besides the prices, for the job. */
const extras = (offer, place) =>
  offer?.note || offer?.photo
    ? `<div><p class="small">Sent to the car owner:</p>${offer.note ? `<p class="note">${escapeHtml(offer.note)}</p>` : ""}${offer.photo ? photoTag(offer, place) : ""}</div>`
    : "";

/**
 * Sending, recording a phone yes, withdrawing a link, deciding, removing, and the
 * photo.
 * @param {Visit} visit
 */
export async function requestPages(visit) {
  const { db, request, person, job, who, base, requestId, action } = visit;
  const jobPlace = `${base}/${encodeURIComponent(job.id)}`;
  const back = `<p><a href="${jobPlace}">Back to job ${escapeHtml(job.repairOrderNumber)}</a></p>`;
  const isPress = request.method === "POST";
  const nothing = isPress ? " Nothing was saved." : "";
  const found = await db.partRequest.findFirst({
    where: { id: requestId, jobId: job.id },
    include: EVERYTHING,
  });
  if (found && action === "photo" && !isPress) {
    const link = new URL(request.url).searchParams.get("link");
    const photo =
      link && link === found.offerId
        ? await db.offerPhoto.findUnique({ where: { offerId: link } })
        : null;
    if (photo)
      return new Response(photo.picture, {
        headers: {
          "Content-Type": "image/jpeg",
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
  }
  if (!found || !ACTIONS.includes(action))
    return page(`${who}${back}<h1>No such request</h1>`, { status: 404 });
  if (action === "yes" && !isAdvisor(person))
    return page(
      `${who}${back}<h1>Not allowed</h1><p>Only an advisor can record the car owner's yes.${nothing}</p>`,
      { status: 403 },
    );
  if (action === "withdraw" && !isAdvisor(person))
    return page(
      `${who}${back}<h1>Not allowed</h1><p>Only an advisor can withdraw a link.${nothing}</p>`,
      { status: 403 },
    );
  if (action === "decide" && !isAdvisor(person))
    return page(
      `${who}${back}<h1>Not allowed</h1><p>Only an advisor can decide about a waiting yes.${nothing}</p>`,
      { status: 403 },
    );
  if (action === "remove" && !mayRemove(person, found))
    return page(
      `${who}${back}<h1>Not allowed</h1><p>Only an advisor, or the login that asked for this part, can remove it.${nothing}</p>`,
      { status: 403 },
    );
  if (!OPEN_FOR[action].includes(found.status))
    return alreadyDone({ ...visit, back, jobPlace }, found, isPress);
  if (!job.isOpen)
    return page(
      `${who}${back}<h1>This job is closed</h1><p>Its parts can't be changed or ordered.${nothing}</p>`,
    );

  // While someone is choosing, the page only asks this: still the same person,
  // and can this still be done? Shopify is not asked. A new link changes the
  // answer too, so a page about an older one does not stay.
  const place = `${jobPlace}/requests/${encodeURIComponent(requestId)}/${action}`;
  const sameFor = (offerId) =>
    createHash("sha256")
      .update(
        JSON.stringify([
          person.customerId,
          person.shopId,
          person.role,
          requestId,
          action,
          offerId,
        ]),
      )
      .digest("hex");
  const same = sameFor(found.offerId);
  const options = { check: `${place}?check=1`, same };
  const query = new URL(request.url).searchParams;
  if (query.get("check") === "1") {
    // The page may not know yet that its own press made the newest link. Then it
    // must stay, or the link would be lost.
    const [hash, before] = (query.get("press") ?? "").split(".");
    const isOwn = Boolean(hash) && found.offer?.codeHash === hash;
    return page(`${who}<p>Loading...</p>`, {
      same: isOwn ? sameFor(before || null) : same,
    });
  }

  const draw = { ...visit, back, jobPlace, place, options, sameFor, found };
  if (action === "send") return isPress ? pressSend(draw) : sendForm(draw);
  if (action === "yes") return isPress ? pressYes(draw) : yesForm(draw);
  if (action === "withdraw")
    return isPress ? pressWithdraw(draw) : withdrawForm(draw);
  if (action === "decide")
    return isPress ? pressDecide(draw) : decideForm(draw);
  return isPress ? pressRemove(draw) : removeForm(draw);
}

/** @typedef {Visit & { back: string, jobPlace: string }} Placed */
/** @typedef {Placed & { place: string, options: { check: string, same: string }, sameFor: (offerId: string | null) => string, found: Request_ }} Draw */

/**
 * Someone was first, or this is the second press of the same button.
 * @param {Placed} draw
 * @param {Request_} found
 * @param {boolean} isPress
 */
async function alreadyDone({ db, who, back, jobPlace }, found, isPress) {
  const title =
    found.status === "removed" || found.status === "withdrawn"
      ? "This part was removed"
      : found.status === "declined"
        ? "The car owner already said no"
        : found.status === "expired"
          ? "The link has expired"
          : found.status === "started"
            ? "There is no open link"
            : found.status === "sent"
              ? "The car owner has not answered yet"
              : found.decidedAt
                ? "This was already decided"
                : "The yes is already recorded";
  return page(
    `${who}${back}<h1>${title}</h1><div class="card">${await partAndState(db, found)}</div>`,
    isPress ? { go: jobPlace } : {},
  );
}

/** After a press that came too late: says what is true now. @param {Draw} draw */
async function tooLate(draw) {
  const { db, who, back, found } = draw;
  const now = await db.partRequest.findUniqueOrThrow({
    where: { id: found.id },
    include: EVERYTHING,
  });
  if (!OPEN_FOR[draw.action].includes(now.status))
    return alreadyDone(draw, now, now.status !== "removed");
  const job = await db.job.findUniqueOrThrow({ where: { id: now.jobId } });
  if (job.isOpen)
    return page(
      `${who}${back}<h1>This part changed meanwhile</h1><p>Nothing was saved.</p>
<p><a class="button" href="${draw.place}">Open again</a></p>`,
      { ...draw.options, same: draw.sameFor(now.offerId) },
    );
  return page(
    `${who}${back}<h1>This job is closed</h1><p>Nothing was saved.</p>`,
  );
}

/** @param {Draw} draw */
const notAllowed = ({ who, back, place, options }) =>
  page(
    `${who}${back}<h1>Not allowed</h1><p>Nothing was saved. Open this page again and press its button.</p>
<p><a class="button" href="${place}">Open again</a></p>`,
    { ...options, status: 403 },
  );

/** @param {string} notice */
const noticeTag = (notice) =>
  notice
    ? `<p class="notice error" role="status">${notice} Nothing was saved.</p>`
    : "";

const LABOR_WORDS = `Type the labor in dollars, like 60.00, and at most ${showMoney(LARGEST_LABOR)}.`;
/** Whole cents, or null if it is not a clear amount. @param {unknown} text */
const laborOf = (text) => {
  const cents = textToCents(text);
  return cents !== null && cents <= LARGEST_LABOR ? cents : null;
};
const laborField = (value) =>
  `<label class="field">Labor for this part, in dollars<input name="labor" value="${escapeHtml(value)}" inputmode="decimal" maxlength="10" autocomplete="off" required></label>`;

/** What the car owner sees or hears. */
const ownersPrices = (prices, totalCents) =>
  priceRows([
    ["Part", showMoney(prices.ownerPriceCents)],
    ["Labor", showMoney(prices.laborCents)],
    ["New total", showMoney(totalCents), "", true],
  ]);

const totalFor = async (db, job, prices) =>
  ((await approvedTotals(db, [job.id])).get(job.id) ?? 0) +
  prices.ownerPriceCents +
  prices.laborCents;

// ---------- sending the link ----------

/** One kind of line end, and no signs that nobody can see. */
const noteOf = (text) =>
  String(text ?? "")
    .replace(/\r\n?/g, "\n")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, "")
    .trim();

/**
 * @param {Draw} draw
 * @param {string} [notice] why a press did not send anything
 * @param {{ labor?: string, note?: string, isPhotoBad?: boolean }} [typed] what
 *   that press had, so that nothing must be typed again
 */
function sendForm(draw, notice = "", typed = {}) {
  const { person, job, who, back, jobPlace, place, options, found } = draw;
  const { offer } = found;
  const problem = notSetUp(person.shop);
  const press = randomUUID();
  const code = makeCode(
    draw.buttonSecret,
    SEND,
    {
      who: person.customerId,
      jobId: job.id,
      requestId: found.id,
      offerId: found.offerId ?? "",
      withdrawn: found.offers.length,
      press,
    },
    draw.now(),
  );
  const end = problem
    ? `<p class="notice">${problem}</p>
<p><a class="button light" href="${jobPlace}">Back to the job</a></p>`
    : `<form method="post" action="${place}" data-send${typed.isPhotoBad ? " data-photo-problem" : ""}><input type="hidden" name="code" value="${code}">
${laborField(typed.labor ?? "0.00")}
<label class="field">Note for the car owner (optional)<textarea name="note" rows="4" maxlength="${LONGEST_NOTE}">
${escapeHtml(typed.note ?? offer?.note ?? "")}</textarea></label>
<div data-photo hidden><label class="field">Photo (optional)<input type="file" accept="image/jpeg,image/png"></label>
<div data-preview></div><button class="button light" type="button" data-drop hidden>Remove photo</button></div>
<p role="status" data-tell></p>
<p class="bar"><button class="button">${offer ? "End the old link and make a new one" : "Send to car owner"}</button>
<button class="button light" data-without hidden>Send without photo</button></p></form>
<p class="small">The price is read again when you press. Nothing is ordered before the car owner says yes.</p>`;
  return page(
    `${who}${back}${noticeTag(notice)}
<h1>${offer ? "Make a new link" : "Send to car owner"}</h1>
${partCard(found)}
${offer ? `<p>A link was sent by ${roleWords(offer.sentRole)}, ${timeTag(offer.sentAt)}. It can't be shown again. A new one ends the old link.${offer.photo ? " Its photo must be added again." : ""}</p>` : ""}${end}`,
    {
      ...options,
      check: `${options.check}&press=${hashCode(linkCode(draw.buttonSecret, press))}.${found.offerId ?? ""}`,
    },
  );
}

/**
 * The text message with the link. Shown here only, and never sent. What it shows
 * is what was saved, and not what this press had.
 */
async function showLink(draw, offer, link, isFirst = true) {
  const { db, person, job, who, back, jobPlace, options, found } = draw;
  const place = `${jobPlace}/requests/${encodeURIComponent(found.id)}`;
  const address = `${new URL(draw.appUrl).origin}/approve#${link}`;
  return page(
    `${who}${back}<h1>Text message for the car owner</h1>
<p><b>Nothing was sent.</b> Copy this message. The link is shown only here.</p>
<p class="message">${escapeHtml(person.shop.name)}: your ${escapeHtml(job.vehicle)} needs one more part. Please look and answer yes or no: ${escapeHtml(address)}</p>
<p>The link works until ${timeTag(offer.expiresAt)}.</p>
${isFirst ? "" : '<p class="notice">This link was made by your first press. This page shows what was really sent.</p>'}
${partCard(found)}
${ownersPrices(offer, await totalFor(db, job, offer))}
<h2>Also sent</h2>
${offer.note ? `<p class="note">${escapeHtml(offer.note)}</p>` : "<p>No note</p>"}
${offer.photo ? photoTag(offer, place) : "<p>No photo</p>"}`,
    { ...options, same: draw.sameFor(offer.id) },
  );
}

/** @param {Draw} draw */
async function pressSend(draw) {
  const { db, ask, request, person, job, found } = draw;
  const problem = notSetUp(person.shop);
  if (problem) return sendForm(draw, problem);
  const form = await sentForm(request, LARGEST_PHOTO_FORM);
  const pressed = readCode(
    draw.buttonSecret,
    SEND,
    String(form?.get("code") ?? ""),
    { who: person.customerId, jobId: job.id, requestId: found.id },
    draw.now(),
  );
  if (!pressed) return notAllowed(draw);
  const link = linkCode(draw.buttonSecret, pressed.press);
  const codeHash = hashCode(link);
  // The same press once more: the same link, and nothing new.
  if (found.offer?.codeHash === codeHash)
    return showLink(draw, found.offer, link, false);
  const note = noteOf(form?.get("note"));
  const typed = { labor: String(form?.get("labor") ?? ""), note };
  const again = (why, isPhotoBad = false) =>
    sendForm(draw, why, { ...typed, isPhotoBad });
  if (pressed.isTooOld)
    return again("This page was open for more than 30 minutes.");
  // A page from before a link was withdrawn does not send a new one either.
  if (
    pressed.offerId !== (found.offerId ?? "") ||
    pressed.withdrawn !== found.offers.length
  )
    return again(alreadySent(found.offer));
  const laborCents = laborOf(typed.labor);
  if (laborCents === null) return again(LABOR_WORDS);
  if (note.length > LONGEST_NOTE)
    return again(`The note is too long: at most ${LONGEST_NOTE} characters.`);
  const sentPhoto = form?.get("photo");
  const { photo, problem: photoProblem } = sentPhoto
    ? await makePhoto(sentPhoto)
    : {};
  if (photoProblem) return again(escapeHtml(photoProblem), true);

  let read;
  try {
    read = await readParts(ask, person.shop.companyLocationId, [found.sku]);
  } catch (error) {
    if (error instanceof PartsNotRead)
      return again("Shopify could not be read.");
    throw error;
  }
  const part = read.parts.find((p) => p.variantId === found.variantId);
  if (!part) return again("This part is not in the store now.");
  if (part.priceCents === null) return again("The price is not clear now.");
  if (part.stock !== null && part.stock <= 0)
    return again(`Sold out at ${STOCK_PLACE}.`);

  const { markupBps } = person.shop;
  const { offer, isNewMarkup } = await sendLink(db, {
    person,
    jobId: job.id,
    requestId: found.id,
    offerId: pressed.offerId,
    codeHash,
    note: note || null,
    photo,
    prices: {
      shopPriceCents: part.priceCents,
      markupBps,
      ownerPriceCents: ownerPrice(part.priceCents, markupBps),
      laborCents,
    },
    seen: {
      priceCents: part.priceCents,
      stockSeen: part.stock,
      readAt: read.readAt,
      locationId: read.locationId,
    },
  });
  if (offer) return showLink(draw, offer, link);
  if (isNewMarkup) return again("The shop's markup changed at this moment.");
  // Someone was faster, or this is the second of two quick presses.
  const now = await db.partRequest.findUniqueOrThrow({
    where: { id: found.id },
    include: EVERYTHING,
  });
  if (now.status !== "sent" || now.offerId === found.offerId)
    return tooLate(draw);
  if (now.offer.codeHash === codeHash)
    return showLink(draw, now.offer, link, false);
  return sendForm(
    {
      ...draw,
      found: now,
      options: { ...draw.options, same: draw.sameFor(now.offerId) },
    },
    alreadySent(now.offer),
    typed,
  );
}

const alreadySent = (offer) =>
  offer
    ? `A link was already sent by a ${roleWords(offer.sentRole)}, ${timeTag(offer.sentAt)}. It still works.`
    : "This part changed meanwhile.";

// ---------- the phone yes ----------

/**
 * This part in Shopify at this moment, in words. `changed` says why the price or
 * the stock of the request is not right any more, or is "".
 * @param {Draw} draw
 */
async function partNow({ ask, person, found }) {
  try {
    const read = await readParts(ask, person.shop.companyLocationId, [
      found.sku,
    ]);
    const part = read.parts.find((p) => p.variantId === found.variantId);
    if (!part)
      return { now: "", changed: "This part is not in the store now." };
    const now = `${priceWords(part)}, ${stockWords(part)}, read at ${timeTag(read.readAt)}`;
    if (part.priceCents !== found.priceCents)
      return {
        now,
        changed:
          part.priceCents === null
            ? `The price was ${showMoney(found.priceCents)}, and is not clear now.`
            : `The price changed from ${showMoney(found.priceCents)} to ${showMoney(part.priceCents)}.`,
      };
    const isSoldOut = part.stock !== null && part.stock <= 0;
    if (isSoldOut) return { now, changed: `Sold out at ${STOCK_PLACE}.` };
    return { now, changed: "" };
  } catch (error) {
    if (!(error instanceof PartsNotRead)) throw error;
    return {
      now: "Shopify could not be read. The price and stock are checked again before anything is ordered.",
      changed: "",
    };
  }
}

/**
 * With an open link, its own prices are read aloud. Otherwise they are worked
 * out here, with the labor that the advisor types.
 * @param {Draw} draw
 * @param {string} [notice] why a press did not save anything
 * @param {number} [pressedLabor] the labor of that press
 */
async function yesForm(draw, notice = "", pressedLabor = undefined) {
  const { db, person, job, who, back, jobPlace, place, options, found } = draw;
  const { offer } = found;
  const names = await db.shopName.findMany({
    where: { shopId: person.shopId },
    orderBy: { name: "asc" },
  });
  const typed = new URL(draw.request.url).searchParams.get("labor");
  const laborCents =
    offer?.laborCents ?? pressedLabor ?? (typed === null ? 0 : laborOf(typed));
  let problem = notSetUp(person.shop);
  if (!problem && !names.length)
    problem = "This shop is not set up for ordering yet.";
  if (!problem && laborCents === null) problem = LABOR_WORDS;
  const { now, changed } = await partNow(draw);
  if (changed)
    problem = `${changed} ${offer ? "Make a new link." : "Remove it and request it again."}`;

  let aloud = "";
  let end = `<p class="notice">${problem}</p>
<p><a class="button light" href="${jobPlace}">Back to the job</a></p>`;
  if (!problem) {
    const { markupBps } = offer ?? person.shop;
    const prices = {
      shopPriceCents: found.priceCents,
      markupBps,
      ownerPriceCents:
        offer?.ownerPriceCents ?? ownerPrice(found.priceCents, markupBps),
      laborCents,
    };
    const totalCents = await totalFor(db, job, prices);
    aloud = `<h2>Read this to the car owner</h2>${ownersPrices(prices, totalCents)}`;
    const code = makeCode(
      draw.buttonSecret,
      YES,
      {
        who: person.customerId,
        jobId: job.id,
        requestId: found.id,
        offerId: found.offerId ?? "",
        prices,
        totalCents,
      },
      draw.now(),
    );
    end = `<form method="post" action="${place}"><input type="hidden" name="code" value="${code}">
<fieldset><legend>Who took the call?</legend>
${names.map(({ name }) => `<label class="choice"><input type="radio" name="name" value="${escapeHtml(name)}" required> ${escapeHtml(name)}</label>`).join("\n")}
</fieldset>
<button class="button">The car owner said yes: order it</button></form>
<p class="small">This orders the part. It can't be removed after this.</p>`;
  }
  const laborForm = offer
    ? `<p class="small">These are the prices of the link that was sent.</p>`
    : `<form method="get" action="${place}">${laborField(laborCents === null ? "0.00" : centsToText(laborCents))}
<button class="button light">Work out the total</button></form>`;
  return page(
    `${who}${back}${noticeTag(notice)}
<h1>Record the phone yes</h1>
${partCard(found)}
${aloud}${laborForm}
${priceRows([["Your shop's price", showMoney(found.priceCents), NOT_OWNERS]])}
<dl class="facts">
<div><dt>Now</dt><dd>${now || "Not known"}</dd></div>
<div><dt>Quantity</dt><dd>1</dd></div>
</dl>${end}`,
    options,
  );
}

/** @param {Draw} draw */
async function pressYes(draw) {
  const { db, request, person, job, who, jobPlace, found } = draw;
  const form = await sentForm(request);
  const pressed = readCode(
    draw.buttonSecret,
    YES,
    String(form?.get("code") ?? ""),
    { who: person.customerId, jobId: job.id, requestId: found.id },
    draw.now(),
  );
  if (!pressed || !person.shop.companyContactId) return notAllowed(draw);
  const { prices, offerId, totalCents } = pressed;
  if (pressed.isTooOld)
    return yesForm(
      draw,
      "This page was open for more than 30 minutes.",
      prices.laborCents,
    );
  const name = String(form?.get("name") ?? "");
  if (!name)
    return yesForm(draw, "Choose who took the call.", prices.laborCents);
  // Only a name on this shop's own list.
  const isOnList = await db.shopName.findUnique({
    where: { shopId_name: { shopId: person.shopId, name } },
  });
  if (!isOnList) return notAllowed(draw);

  const { order, isChanged, isNewMarkup } = await recordPhoneYes(db, {
    person,
    jobId: job.id,
    requestId: found.id,
    name,
    offerId,
    prices,
    totalCents,
  });
  if (isChanged) return yesForm(draw, TOTAL_CHANGED, prices.laborCents);
  if (isNewMarkup) {
    const shop = await db.shop.findUniqueOrThrow({
      where: { id: person.shopId },
    });
    return yesForm(
      { ...draw, person: { ...person, shop } },
      "The shop's markup changed, so the price is another one now. Read it to the car owner again.",
      prices.laborCents,
    );
  }
  if (!order) return tooLate(draw);
  // Not waited for: the page answers now, and the order goes on by itself.
  draw.startOrder(order);
  return page(
    `${who}<h1>Saved</h1><p>The yes is recorded. The part is being ordered.</p>
<p><a class="button" href="${jobPlace}">Back to job ${escapeHtml(job.repairOrderNumber)}</a></p>`,
    { ...draw.options, go: jobPlace },
  );
}

/**
 * @param {Draw} draw
 * @param {string} [notice]
 */
function removeForm(draw, notice = "") {
  const { person, job, who, back, jobPlace, place, options, found } = draw;
  const code = makeCode(
    draw.buttonSecret,
    REMOVE,
    { who: person.customerId, jobId: job.id, requestId: found.id },
    draw.now(),
  );
  return page(
    `${who}${back}${notice ? `<p class="notice error" role="status">${notice} Nothing was saved.</p>` : ""}
<h1>Remove this part?</h1>
${partCard(found)}
<p>It is not ordered. It can be requested again later.${found.offer ? " The car owner's link ends." : ""}</p>
<form method="post" action="${place}"><input type="hidden" name="code" value="${code}">
<p class="bar"><button class="button light">Remove it</button>
<a class="button" href="${jobPlace}">Keep it</a></p></form>`,
    options,
  );
}

/** @param {Draw} draw */
async function pressRemove(draw) {
  const { db, request, person, job, who, jobPlace, found } = draw;
  const form = await sentForm(request);
  const pressed = readCode(
    draw.buttonSecret,
    REMOVE,
    String(form?.get("code") ?? ""),
    { who: person.customerId, jobId: job.id, requestId: found.id },
    draw.now(),
  );
  if (!pressed) return notAllowed(draw);
  if (pressed.isTooOld)
    return removeForm(draw, "This page was open for more than 30 minutes.");
  if (
    !(await removeRequest(db, { person, jobId: job.id, requestId: found.id }))
  )
    return tooLate(draw);
  return page(
    `${who}<h1>Removed</h1><p>The part was removed. Nothing was ordered.</p>
<p><a class="button" href="${jobPlace}">Back to job ${escapeHtml(job.repairOrderNumber)}</a></p>`,
    { ...draw.options, go: jobPlace },
  );
}

// ---------- withdrawing a link ----------

/**
 * @param {Draw} draw
 * @param {string} [notice]
 */
function withdrawForm(draw, notice = "") {
  const { person, job, who, back, jobPlace, place, options, found } = draw;
  const { offer } = found;
  const code = makeCode(
    draw.buttonSecret,
    WITHDRAW,
    {
      who: person.customerId,
      jobId: job.id,
      requestId: found.id,
      offerId: offer.id,
    },
    draw.now(),
  );
  return page(
    `${who}${back}${noticeTag(notice)}
<h1>Withdraw this link?</h1>
${partCard(found)}
<p>It was sent by ${roleWords(offer.sentRole)}, ${timeTag(offer.sentAt)}, and has no answer yet. The car owner can't answer it after this.</p>
<p>The part stays on the job, and can be sent again.</p>
<form method="post" action="${place}"><input type="hidden" name="code" value="${code}">
<p class="bar"><button class="button light">Withdraw link</button>
<a class="button" href="${jobPlace}">Keep it</a></p></form>`,
    options,
  );
}

/** @param {Draw} draw */
async function pressWithdraw(draw) {
  const { db, request, person, job, who, jobPlace, found } = draw;
  const form = await sentForm(request);
  const pressed = readCode(
    draw.buttonSecret,
    WITHDRAW,
    String(form?.get("code") ?? ""),
    { who: person.customerId, jobId: job.id, requestId: found.id },
    draw.now(),
  );
  if (!pressed) return notAllowed(draw);
  if (pressed.isTooOld)
    return withdrawForm(draw, "This page was open for more than 30 minutes.");
  const { offerId } = pressed;
  if (
    !(await withdrawLink(db, {
      person,
      jobId: job.id,
      requestId: found.id,
      offerId,
    }))
  )
    return tooLate(draw);
  return page(
    `${who}<h1>Link withdrawn</h1><p>The car owner can't answer it any more. Nothing was ordered.</p>
<p><a class="button" href="${jobPlace}">Back to job ${escapeHtml(job.repairOrderNumber)}</a></p>`,
    { ...draw.options, go: jobPlace },
  );
}

// ---------- a yes that waits for an advisor ----------

/**
 * Two forms, each with a code of its own. So a page that offers only "Don't order
 * it" can't be used to order.
 * @param {Draw} draw
 * @param {string} [notice]
 * @param {string} [typed] the reason of a press that did not count
 */
async function decideForm(draw, notice = "", typed = "") {
  const { db, person, job, who, back, place, options, found } = draw;
  const { answeredName, answeredAt } = found.offer;
  const { now, changed } = await partNow(draw);
  const codeFor = (button) =>
    makeCode(
      draw.buttonSecret,
      button,
      { who: person.customerId, jobId: job.id, requestId: found.id },
      draw.now(),
    );
  const total = (await approvedTotals(db, [job.id])).get(job.id) ?? 0;
  const orderIt = changed
    ? `<p class="notice">${changed} It can't be ordered while that is so. The yes keeps waiting.</p>`
    : `<form method="post" action="${place}"><input type="hidden" name="code" value="${codeFor(ORDER)}">
<button class="button" name="do" value="order">Order it</button></form>
<p class="small">This orders the part. It can't be stopped after this.</p>`;
  return page(
    `${who}${back}${noticeTag(notice)}
<h1>The car owner said yes</h1>
<div class="card">${partCard(found, "", "waiting")}
${priceRows([
  ...ownersRows(found.offer),
  ["Approved total, with this part", showMoney(total)],
  ["Your shop's price", showMoney(found.priceCents), NOT_OWNERS],
])}
<p class="small"><span>Waiting for ${howLong(draw.now() - answeredAt.getTime())}.</span> <span>Yes by link, name typed: ${escapeHtml(answeredName)}, ${timeTag(answeredAt)}.</span></p>
<dl class="facts">
<div><dt>Car</dt><dd>${escapeHtml(job.vehicle)}</dd></div>
<div><dt>Now</dt><dd>${now || "Not known"}</dd></div>
<div><dt>Quantity</dt><dd>1</dd></div>
</dl></div>${orderIt}
<h2>Or don't order it</h2>
<form method="post" action="${place}"><input type="hidden" name="code" value="${codeFor(DONT)}">
<label class="field">Why not?<textarea name="reason" rows="2" maxlength="${LONGEST_REASON}" required>
${escapeHtml(typed)}</textarea></label>
<button class="button light" name="do" value="dont">Don't order it</button></form>
<p class="small">The part leaves the approved total. Your shop system gets the reason. The car owner is not told, so please call them.</p>`,
    options,
  );
}

/** @param {Draw} draw */
async function pressDecide(draw) {
  const { db, request, person, job, who, jobPlace, found, startOrder } = draw;
  const form = await sentForm(request);
  const isOrder = form?.get("do") === "order";
  const pressed = readCode(
    draw.buttonSecret,
    isOrder ? ORDER : DONT,
    String(form?.get("code") ?? ""),
    { who: person.customerId, jobId: job.id, requestId: found.id },
    draw.now(),
  );
  if (!pressed) return notAllowed(draw);
  const reason = noteOf(form?.get("reason")).replace(/\s+/g, " ");
  if (pressed.isTooOld)
    return decideForm(
      draw,
      "This page was open for more than 30 minutes.",
      reason,
    );
  if (!isOrder && (!reason || reason.length > LONGEST_REASON))
    return decideForm(
      draw,
      `Type why not, in at most ${LONGEST_REASON} characters.`,
      reason,
    );
  const { order, isTooLate } = await decideWaiting(db, {
    person,
    jobId: job.id,
    requestId: found.id,
    reason: isOrder ? null : reason,
  });
  if (isTooLate) return tooLate(draw);
  // Not waited for: the page answers now, and the order goes on by itself.
  if (order) startOrder(order);
  return page(
    `${who}<h1>Saved</h1><p>${order ? "The part is being ordered." : "Nothing is ordered."}</p>
<p><a class="button" href="${jobPlace}">Back to job ${escapeHtml(job.repairOrderNumber)}</a></p>`,
    { ...draw.options, go: jobPlace },
  );
}
