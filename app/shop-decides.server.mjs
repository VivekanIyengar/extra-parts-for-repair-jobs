// Two pages of the shop itself: its settings, for the shop owner only, and the
// list of yeses that wait for an advisor. The role and the shop come from our own
// table, for each request again.
import { createHash } from "node:crypto";
import { makeCode, readCode, sentForm } from "./button-code.server.mjs";
import { ownerPrice } from "./offers.server.mjs";
import { page, partCard, priceRows, timeTag } from "./page-shell.server.mjs";
import {
  centsToText,
  escapeHtml,
  howLong,
  showMoney,
  textToCents,
} from "./page-text.mjs";
import { isAdvisor, isShopOwner } from "./phone-yes.server.mjs";

const SETTINGS = "settings-button";
const SAVED = "Saved.";
const HIGHEST = 20_000; // basis points, so 200%
const EXAMPLE = 3500; // cents, the shop's price in the example
const MARKUP_WORDS =
  "Type the markup in percent, like 40 or 37.50, and at most 200.";
/** @type {Record<string, boolean>} */
const CHOICES = { "at-once": false, "advisor-first": true };

/** @typedef {import("@prisma/client").PrismaClient} Db */
/** @typedef {import("./phone-yes.server.mjs").Person} Person */
/** @typedef {{ db: Db, request: Request, person: Person, who: string, base: string, buttonSecret: string, now: () => number }} Visit */
/** @typedef {{ markupBps: number | null, checksFirst: boolean }} Settings */

/** How many yeses of this shop wait. @param {Db} db @param {string} shopId */
export const countWaiting = (db, shopId) =>
  db.partRequest.count({ where: { status: "waiting", job: { shopId } } });

/** @param {Visit} visit */
export async function waitingList({ db, person, who, base, now }) {
  const back = `<p><a href="${base}">All jobs</a></p>`;
  if (!isAdvisor(person))
    return page(
      `${who}${back}<h1>Not allowed</h1><p>Only an advisor can see what is waiting.</p>`,
      { status: 403 },
    );
  const waiting = await db.partRequest.findMany({
    where: { status: "waiting", job: { shopId: person.shopId } },
    include: { offer: true, job: true },
    orderBy: [{ offer: { answeredAt: "asc" } }, { id: "asc" }],
  });
  const items = waiting.map(({ id, title, sku, pictureUrl, offer, job }) => {
    if (!offer?.answeredAt) throw new Error("A waiting yes has no answer.");
    return `<li><a class="card" href="${base}/${encodeURIComponent(job.id)}/requests/${encodeURIComponent(id)}/decide">
${partCard({ title, sku, pictureUrl }, `Repair order ${escapeHtml(job.repairOrderNumber)}, ${escapeHtml(job.vehicle)}`, "waiting")}
${priceRows([
  ["Car owner's price: part", showMoney(offer.ownerPriceCents)],
  ["Car owner's price: labor", showMoney(offer.laborCents)],
])}
<p class="small">Waiting for ${howLong(now() - offer.answeredAt.getTime())}, since ${timeTag(offer.answeredAt)}</p></a></li>`;
  });
  return page(
    `${who}${back}<h1>Waiting for an advisor</h1>
${items.length ? `<p>The car owner said yes to these. Nothing is ordered before an advisor decides.</p><ul class="two">${items.join("\n")}</ul>` : "<p>Nothing is waiting.</p>"}`,
  );
}

/** @param {Visit} visit */
export async function settingsPage(visit) {
  const { person, who, base, request } = visit;
  const isPress = request.method === "POST";
  if (!isShopOwner(person))
    return page(
      `${who}<p><a href="${base}">All jobs</a></p><h1>Not allowed</h1><p>Only the shop owner can see or change the settings.${isPress ? " Nothing was saved." : ""}</p>`,
      { status: 403 },
    );
  return isPress ? pressSettings(visit) : settingsForm(visit, person.shop);
}

/**
 * @param {Visit} visit
 * @param {Settings} settings as they are saved now
 * @param {string} [notice]
 * @param {{ markup: string, choice: string }} [typed] what a press had, if it was not saved
 */
async function settingsForm(visit, settings, notice = "", typed) {
  const { db, person, who, base, buttonSecret, now } = visit;
  const { markupBps, checksFirst } = settings;
  const place = `${base}/settings`;
  const waiting = await countWaiting(db, person.shopId);
  const code = makeCode(
    buttonSecret,
    SETTINGS,
    {
      who: person.customerId,
      shopId: person.shopId,
      markup: String(markupBps),
      choice: String(checksFirst),
    },
    now(),
  );
  const markup =
    typed?.markup ?? (markupBps === null ? "" : centsToText(markupBps));
  const chosen =
    typed && Object.hasOwn(CHOICES, typed.choice)
      ? CHOICES[typed.choice]
      : checksFirst;
  /** @param {string} value @param {string} label */
  const choice = (value, label) =>
    `<label class="choice"><input type="radio" name="choice" value="${value}"${chosen === CHOICES[value] ? " checked" : ""} required> ${label}</label>`;
  // While someone is typing, the page only asks if it is still the same person
  // and the same settings.
  const same = createHash("sha256")
    .update(
      JSON.stringify([
        person.customerId,
        person.shopId,
        person.role,
        markupBps,
        checksFirst,
      ]),
    )
    .digest("hex");
  return page(
    `${who}<p><a href="${base}">All jobs</a></p>${notice ? `<p class="notice${notice === SAVED ? "" : " error"}" role="status">${notice}</p>` : ""}
<h1>Settings for ${escapeHtml(person.shop.name)}</h1>
<form class="card" method="post" action="${place}"><input type="hidden" name="code" value="${code}">
<label class="field">Markup on parts, in percent<input name="markup" value="${escapeHtml(markup)}" inputmode="decimal" maxlength="6" autocomplete="off" required></label>
${markupBps === null ? "" : `<p>Example with the saved markup: a part at ${showMoney(EXAMPLE)} becomes ${showMoney(ownerPrice(EXAMPLE, markupBps))} at ${centsToText(markupBps).replace(/\.00$/, "")}%.</p>`}
<p class="small">It counts for links sent and phone yeses recorded from now on. A link that was sent keeps its price, also for a phone yes.</p>
<fieldset><legend>When the car owner says yes by link</legend>
${choice("at-once", "Order at once")}
${choice("advisor-first", "An advisor checks first")}
</fieldset>
<p class="small">It counts for yeses from now on.${waiting ? ` Waiting now: ${waiting}. That does not change.` : ""} A phone yes always orders at once.</p>
<button class="button">Save</button></form>`,
    { check: `${place}?check=1`, same },
  );
}

/** @param {Visit} visit */
async function pressSettings(visit) {
  const { db, request, person, buttonSecret, now } = visit;
  const { shopId } = person;
  const form = await sentForm(request);
  const pressed = readCode(
    buttonSecret,
    SETTINGS,
    String(form?.get("code") ?? ""),
    { who: person.customerId, shopId },
    now(),
  );
  if (!pressed)
    return settingsForm(
      visit,
      person.shop,
      "Not allowed. Nothing was saved. Use the button on this page.",
    );
  const typed = {
    markup: String(form?.get("markup") ?? "").trim(),
    choice: String(form?.get("choice") ?? ""),
  };
  /** @param {string} why */
  const again = (why) =>
    settingsForm(visit, person.shop, `${why} Nothing was saved.`, typed);
  if (pressed.isTooOld)
    return again("This page was open for more than 30 minutes.");
  const markupBps = textToCents(typed.markup); // 37.50 is 3750 basis points
  if (markupBps === null || markupBps > HIGHEST) return again(MARKUP_WORDS);
  if (!Object.hasOwn(CHOICES, typed.choice))
    return again("Choose what a yes does.");
  const wanted = { markupBps, checksFirst: CHOICES[typed.choice] };

  // Only if they are still what this page showed.
  const { count } = await db.shop.updateMany({
    where: {
      id: shopId,
      markupBps: pressed.markup === "null" ? null : Number(pressed.markup),
      checksFirst: pressed.choice === "true",
    },
    data: wanted,
  });
  const saved = await db.shop.findUniqueOrThrow({ where: { id: shopId } });
  const isSaved =
    count === 1 ||
    // The second of two quick presses.
    (saved.markupBps === wanted.markupBps &&
      saved.checksFirst === wanted.checksFirst);
  return settingsForm(
    visit,
    saved,
    isSaved
      ? SAVED
      : "The settings changed meanwhile. Nothing was saved. These are the settings now.",
  );
}
