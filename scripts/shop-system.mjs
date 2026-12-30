// The simulated shop system: a small screen that stands in for a repair shop's
// own software. It runs only on this computer and knows only signed messages.
//   node scripts/shop-system.mjs <the app's public address> [port]
//
// It sends jobs to the app. Every few seconds it also asks the app how each
// shop's requests ended. The app never has to reach this computer.
//
// It must never import database code. The secrets stay in this program: the
// browser gets a form, and never a signature or a secret.
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import {
  centsToText,
  escapeHtml,
  showMoney,
  textToCents,
} from "../app/page-text.mjs";
import {
  ShopSecretError,
  answerText,
  isSigned,
  readShopSecrets,
  signAsk,
  signMessage,
} from "../app/shop-signing.mjs";
import { SHOPS } from "../app/shops.mjs";
import { CARS as NAMES } from "./m1-parts.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const STATE_FILE =
  process.env.SHOP_SYSTEM_STATE || path.join(ROOT, "shop-system-state.json");
const LARGEST_FORM = 10_000;
// The cars of the parts store's own list. Every VIN is invented.
const CARS = [
  { vehicle: NAMES.alder, vin: "1ALDR19X0BRAK4127" },
  { vehicle: NAMES.cinder, vin: "1CNDR21X0MLLR5308" },
  { vehicle: NAMES.birch, vin: "1BRCH17X0LANT2231" },
];
const EVERY_MS = Number(process.env.SHOP_SYSTEM_EVERY_MS) || 5000;

const stop = (why) => {
  console.log(`STOPPED: ${why}`);
  process.exit(1);
};

const [givenAddress, givenPort = "4127"] = process.argv.slice(2);
let app;
try {
  app = new URL(givenAddress);
} catch {
  stop(
    "give the app's public address, such as https://example.trycloudflare.com",
  );
}
const isHere = ["localhost", "127.0.0.1"].includes(app.hostname);
if (app.protocol !== "https:" && !(app.protocol === "http:" && isHere))
  stop("the app's address must start with https://");
const OLD_ADDRESS = `Its public address may be old. Address used: ${app.origin}.`;
const port = Number(givenPort);
if (!Number.isInteger(port) || port < 1 || port > 65_535)
  stop("that is not a port number.");

let secrets;
try {
  secrets = readShopSecrets({ folder: ROOT });
} catch (error) {
  stop(
    error instanceof ShopSecretError
      ? error.message
      : "the secrets could not be read.",
  );
}

// ---------- what it remembers between starts ----------

const isText = (v) => typeof v === "string" && v !== "";
const isObject = (v) =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const isCount = (v) => Number.isSafeInteger(v) && v >= 0;

/** The car owner's own answer, and not how an order ended. */
const isAnswer = (r) => r.outcome === "yes" || r.outcome === "no";

/** Is this a result with everything that its outcome needs? */
const isResult = (r) =>
  isObject(r) &&
  [r.resultNumber, r.repairOrderNumber, r.requestNumber, r.part, r.sku].every(
    isText,
  ) &&
  isCount(r.quantity) &&
  (r.outcome === "needs_person" ||
    (isAnswer(r) &&
      [r.ownerPriceCents, r.laborCents, r.totalCents].every(isCount) &&
      ["link", "phone"].includes(r.answeredHow) &&
      isText(r.answeredName) &&
      !Number.isNaN(Date.parse(r.answeredAt))) ||
    (r.outcome === "stopped" && isText(r.reason)) ||
    (r.outcome === "ordered" &&
      isText(r.orderNumber) &&
      isCount(r.shopPriceCents)));
const isJob = (j) =>
  isObject(j) && [j.repairOrderNumber, j.vehicle, j.status].every(isText);

/** For each shop: an own list, or for `last` an own text. */
const forShops = (make) =>
  Object.fromEntries(SHOPS.map(({ id }) => [id, make(id)]));
const emptyState = () => ({
  version: 2,
  changeNumber: 0, // the highest one ever used or heard of
  last: {}, // the last message of each shop, for "Send same again"
  jobs: forShops(() => []),
  results: forShops(() => []), // every result, in the order they came
  toConfirm: forShops(() => []), // saved here, and the app may not know it yet
  startedEmpty: null, // { at, why } if an earlier file was missing or damaged
  mustAsk: [], // shops whose last change number must first come from the app
});

const isGood = (s) =>
  isObject(s) &&
  s.version === 2 &&
  isCount(s.changeNumber) &&
  isObject(s.last) &&
  Object.values(s.last).every(isText) &&
  [
    [s.jobs, isJob],
    [s.results, isResult],
    [s.toConfirm, isText],
  ].every(
    ([lists, isRight]) =>
      isObject(lists) &&
      SHOPS.every(
        ({ id }) => Array.isArray(lists[id]) && lists[id].every(isRight),
      ),
  ) &&
  (s.startedEmpty === null ||
    (isText(s.startedEmpty?.at) && isText(s.startedEmpty.why))) &&
  Array.isArray(s.mustAsk);

/** The file as it was before it also kept jobs and results. */
function fromOldFile(s) {
  if (
    !isObject(s) ||
    s.version !== undefined ||
    !isCount(s.changeNumber) ||
    !isObject(s.last)
  )
    return null;
  const state = { ...emptyState(), changeNumber: s.changeNumber, last: s.last };
  try {
    for (const { id } of SHOPS)
      if (s.last[id]) noteJob(state, JSON.parse(s.last[id]));
  } catch {
    return null;
  }
  return isGood(state) ? state : null;
}

function noteJob(state, message) {
  const { shopId, repairOrderNumber } = message;
  const { vehicle, vin, work, status, approvedCents, includedYeses } = message;
  const others = state.jobs[shopId].filter(
    (job) => job.repairOrderNumber !== repairOrderNumber,
  );
  const job = { repairOrderNumber, vehicle, vin, work, status };
  state.jobs[shopId] = [{ ...job, approvedCents, includedYeses }, ...others];
}

/**
 * What the car owner said about each part of a job, and how its order ended. A
 * later result about the same order replaces the earlier one.
 */
function partsOf(shopId, repairOrderNumber) {
  const parts = new Map();
  for (const r of state.results[shopId]) {
    if (r.repairOrderNumber !== repairOrderNumber) continue;
    const part = parts.get(r.requestNumber) ?? {};
    if (isAnswer(r)) part.answer = r;
    else part.end = r;
    parts.set(r.requestNumber, part);
  }
  return parts;
}

/** The shop's price, and every yes that is not in it and did not stop. */
function approvedNow(shopId, job) {
  let cents = job.approvedCents;
  for (const [number, { answer, end }] of partsOf(
    shopId,
    job.repairOrderNumber,
  ))
    if (
      answer?.outcome === "yes" &&
      end?.outcome !== "stopped" &&
      !job.includedYeses?.includes(number)
    )
      cents += answer.ownerPriceCents + answer.laborCents;
  return cents;
}

/** The yeses that can be in a price: only those with an order. */
const orderedYeses = (shopId, repairOrderNumber) =>
  [...partsOf(shopId, repairOrderNumber)]
    .filter(
      ([, { answer, end }]) =>
        answer?.outcome === "yes" && end?.outcome === "ordered",
    )
    .map(([number]) => number);

/**
 * Reads the file. If it is missing or damaged, this never starts from empty
 * without a word: it says so here and on every page, for as long as that list is
 * used, and it first asks the app for the last change number.
 */
function openState() {
  const startEmpty = (why, changeNumber = 0) => {
    const at = new Date().toISOString();
    console.log(`WARNING: ${why} This list started empty.`);
    const state = {
      ...emptyState(),
      changeNumber,
      startedEmpty: { at, why },
      mustAsk: SHOPS.map(({ id }) => id),
    };
    writeState(state);
    return state;
  };
  let text;
  try {
    text = fs.readFileSync(STATE_FILE, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") stop("its saved file could not be read.");
    return startEmpty(
      "No saved file was found. That is normal on the very first start. Otherwise the file was lost.",
    );
  }
  let saved = null;
  try {
    saved = JSON.parse(text);
  } catch {
    // Damaged, see below.
  }
  if (isGood(saved)) return saved;
  const old = fromOldFile(saved);
  if (old) return old;

  const kept = `${STATE_FILE}.damaged-${Date.now()}`;
  fs.renameSync(STATE_FILE, kept);
  const seen = Number(text.match(/"changeNumber":\s*(\d{1,16})\b/)?.[1] ?? 0);
  return startEmpty(
    `The saved file was damaged. It was kept as ${path.basename(kept)}.`,
    isCount(seen) ? seen : 0,
  );
}

function writeState(next) {
  const half = `${STATE_FILE}.new`;
  fs.writeFileSync(half, JSON.stringify(next, null, 2));
  fs.renameSync(half, STATE_FILE); // all of it or none of it
}

let state;
try {
  state = openState();
} catch {
  stop("its saved file could not be moved or written.");
}

/** Changes what it remembers. In the file first, so nothing counts unsaved. */
function change(edit) {
  const next = structuredClone(state);
  edit(next);
  if (JSON.stringify(next) === JSON.stringify(state)) return;
  writeState(next);
  state = next;
}

/**
 * Always higher than the last one. It follows the clock, the file, and what the
 * app says, so it goes up if the clock goes back or the file is lost.
 */
const nextChangeNumber = () => Math.max(state.changeNumber + 1, Date.now());

// ---------- asking how requests ended ----------

/** What the last question to the app gave, for the screen. */
const contact = forShops(() => "has not asked the app yet.");

/** Asks once. Returns how many results came, or throws with a reason to show. */
async function askForResults(shopId) {
  const askNumber = `ask-${randomUUID()}`;
  const got = state.toConfirm[shopId].slice(0, 100);
  const body = JSON.stringify({
    askNumber,
    shopId,
    time: Date.now(),
    got,
    // After a lost file: everything about open jobs, once more.
    all: state.mustAsk.includes(shopId),
  });
  let response;
  let text;
  try {
    response = await fetch(new URL("/shop-results", app), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Shop": shopId,
        "X-Signature": signAsk(secrets[shopId], body),
      },
      body,
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    });
    text = await response.text();
  } catch {
    throw new Error(`the app does not answer. ${OLD_ADDRESS}`);
  }
  let answer = null;
  try {
    answer = JSON.parse(text);
  } catch {
    // Not from the app, see below.
  }
  if (!response.ok)
    throw new Error(
      answer?.error
        ? `the app refused the question (${response.status}): ${String(answer.error).slice(0, 200)}.`
        : `the app does not answer (${response.status}). ${OLD_ADDRESS}`,
    );
  // Only the app's own answer, to this question, for this shop.
  if (
    !isSigned(
      secrets[shopId],
      answerText(text),
      response.headers.get("X-Signature"),
    )
  )
    throw new Error("an answer with a wrong signature was thrown away.");
  if (answer?.askNumber !== askNumber || answer.shopId !== shopId)
    throw new Error("an answer to another question was thrown away.");
  if (
    !isCount(answer.lastChangeNumber) ||
    !Array.isArray(answer.results) ||
    !answer.results.every(isResult)
  )
    throw new Error("an answer that is not clear was thrown away.");

  try {
    change((next) => {
      const known = new Set(next.results[shopId].map((r) => r.resultNumber));
      next.results[shopId].push(
        ...answer.results.filter((r) => !known.has(r.resultNumber)),
      );
      // Confirmed in the next question, so only after they are in the file.
      next.toConfirm[shopId] = [
        ...new Set([
          ...next.toConfirm[shopId].filter((n) => !got.includes(n)),
          ...answer.results.map((r) => r.resultNumber),
        ]),
      ];
      next.changeNumber = Math.max(next.changeNumber, answer.lastChangeNumber);
      next.mustAsk = next.mustAsk.filter((id) => id !== shopId);
    });
  } catch {
    throw new Error(
      "the results could not be saved here. They are asked for again.",
    );
  }
  return answer.results.length;
}

async function askForever(shopId) {
  for (;;) {
    let count = 0;
    const time = () => new Date().toLocaleTimeString("en-US");
    try {
      count = await askForResults(shopId);
      contact[shopId] = `connected. Last answer ${time()}.`;
    } catch (error) {
      contact[shopId] = `${error.message} Last try ${time()}.`;
    }
    // New results are confirmed at once.
    if (!count) await new Promise((resolve) => setTimeout(resolve, EVERY_MS));
  }
}

// ---------- sending ----------

const RESULTS = {
  created: "Saved. The app has a new job.",
  updated: "Saved. The app changed the job.",
  repeat: "No change. The app already had this message.",
  older: "No change. The app already has something newer.",
};

async function send(shopId, body) {
  let response;
  let reply;
  try {
    response = await fetch(new URL("/shop-messages", app), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Shop": shopId,
        "X-Signature": signMessage(secrets[shopId], body),
      },
      body,
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    });
    reply = await response.json();
  } catch {
    return `No clear answer from the app. ${OLD_ADDRESS} “Send same again” is safe.`;
  }
  if (response.ok && RESULTS[reply.result]) return RESULTS[reply.result];
  return `Refused by the app (${response.status}): ${String(reply.error ?? "no reason given").slice(0, 200)}`;
}

/** Returns what to show, and what to keep in the form. */
async function press(form) {
  const get = (name) => String(form.get(name) ?? "").trim();
  const shop = SHOPS.find(({ id }) => id === get("shopId"));
  const values = Object.fromEntries(
    Object.keys(EXAMPLE).map((name) => [name, get(name)]),
  );
  if (!shop) return ["Not sent. Choose a shop.", values];
  const known = state.jobs[shop.id].find(
    (job) => job.repairOrderNumber === values.repairOrderNumber,
  );

  if (get("action") === "again") {
    const body = state.last[shop.id];
    if (typeof body !== "string")
      return [`Not sent. Nothing was sent for ${shop.name} yet.`, values];
    return [await send(shop.id, body), formValues(JSON.parse(body))];
  }

  if (state.mustAsk.includes(shop.id)) {
    await askForResults(shop.id).catch(() => {}); // the answer is in `state`
    if (state.mustAsk.includes(shop.id))
      return [
        `Not sent. This list started empty, so the app must first say its last change number, and it did not. ${OLD_ADDRESS}`,
        values,
      ];
  }
  const approvedCents = textToCents(values.approved);
  if (approvedCents === null)
    return ["Not sent. Type the price like 462.00", values];
  // The VIN always comes from here, so it can't belong to another car.
  const car = carsFor(known).find((c) => c.vehicle === values.vehicle);
  if (!car) return ["Not sent. Choose a car from the list.", values];
  const message = {
    messageNumber: `msg-${randomUUID()}`,
    changeNumber: nextChangeNumber(),
    shopId: shop.id,
    repairOrderNumber: values.repairOrderNumber,
    vehicle: values.vehicle,
    vin: car.vin,
    work: values.work,
    approvedCents,
    status: values.status === "closed" ? "closed" : "open",
    includedYeses:
      values.includes === "yes"
        ? orderedYeses(shop.id, values.repairOrderNumber)
        : [],
  };
  const body = JSON.stringify(message);
  // Saved BEFORE it is sent, so a stop in between never reuses a number.
  change((next) => {
    next.changeNumber = message.changeNumber;
    next.last[shop.id] = body;
    if (values.repairOrderNumber && values.vehicle) noteJob(next, message);
  });
  return [await send(shop.id, body), values];
}

// ---------- the screen ----------

const EXAMPLE = {
  shopId: SHOPS[0].id,
  repairOrderNumber: "4127",
  vehicle: CARS[0].vehicle,
  work: "Front brakes",
  approved: "462.00",
  includes: "",
  status: "open",
};
const formValues = ({ approvedCents, includedYeses, ...message }) => ({
  ...message,
  approved: centsToText(approvedCents),
  includes: includedYeses?.length ? "yes" : "",
});

/** The list, and the car that this job already has. */
const carsFor = (job) =>
  !job?.vin || CARS.some((c) => c.vehicle === job.vehicle)
    ? CARS
    : [...CARS, { vehicle: job.vehicle, vin: job.vin }];

/** The form for a job that was sent before, with its total as it is now. */
function changeValues(shopId, number) {
  const job = state.jobs[shopId]?.find((j) => j.repairOrderNumber === number);
  if (!job || job.approvedCents === undefined) return EXAMPLE;
  // Yeses without an order yet are not in the price. The app adds them.
  const inPrice = new Set([
    ...(job.includedYeses ?? []),
    ...orderedYeses(shopId, number),
  ]);
  let approvedCents = job.approvedCents;
  for (const [n, { answer }] of partsOf(shopId, number))
    if (inPrice.has(n) && !job.includedYeses?.includes(n))
      approvedCents += answer.ownerPriceCents + answer.laborCents;
  return {
    ...formValues({ ...job, approvedCents, includedYeses: [...inPrice] }),
    shopId,
  };
}

/** "2:05 PM", with the date if it isn't today. */
function timeWords(text) {
  const date = new Date(text);
  const clock = { hour: "numeric", minute: "2-digit" };
  return date.toDateString() === new Date().toDateString()
    ? date.toLocaleTimeString("en-US", clock)
    : date.toLocaleString("en-US", {
        month: "short",
        day: "numeric",
        ...clock,
      });
}

const field = (name, label, values) =>
  `<label>${label}<input name="${name}" value="${escapeHtml(values[name] ?? "")}" maxlength="200" required></label>`;
const radio = (value, label, values) =>
  `<label class="radio"><input type="radio" name="status" value="${value}"${(values.status === "closed") === (value === "closed") ? " checked" : ""}> ${label}</label>`;

const frame = (content, head = "") => `<!doctype html>
<html lang="en"><head><meta charset="utf-8">${head}
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Shop system (simulated)</title>
<style>
body { font: 18px/1.5 system-ui, sans-serif; margin: 0 auto; max-width: 32rem; padding: 16px; color: #1a1a1a; background: #f3f1ea; }
label { display: block; margin: 12px 0; }
input:not([type=radio]):not([type=checkbox]), select { display: block; box-sizing: border-box; width: 100%; padding: 8px; font: inherit; }
.radio { display: inline-block; margin-right: 20px; }
button { padding: 12px 20px; margin: 8px 8px 8px 0; font: inherit; }
[role=status], [role=alert] { padding: 12px; border: 1px solid #1a1a1a; background: #fff; overflow-wrap: anywhere; }
[role=alert] { border-width: 3px; }
li { margin: 12px 0; overflow-wrap: anywhere; }
</style></head><body>
<h1>Shop system (simulated)</h1>
<p>Stands in for a repair shop's own software. Invented data only.</p>
<p><a href="/">Send a job</a> · <a href="/jobs">Jobs and results</a></p>
${
  state.startedEmpty
    ? `<p role="alert"><b>${escapeHtml(state.startedEmpty.why)}</b> This list started empty on ${escapeHtml(state.startedEmpty.at.slice(0, 16).replace("T", " "))} UTC. Older jobs and results are not here, but they are still on the store's job pages.</p>`
    : ""
}
${content}
</body></html>`;

// Only a page from this program has it. Another website can send a form here, but
// it can't read this. GitHub may change the origin, so that alone proves nothing.
const FORM_CODE = randomUUID();

const screen = (values, result = "") =>
  frame(`
${result ? `<p role="status">${escapeHtml(result)}</p>` : ""}
<form method="post" action="/send"><input type="hidden" name="formCode" value="${FORM_CODE}">
<label>Shop<select name="shopId">${SHOPS.map(({ id, name }) => `<option value="${id}"${id === values.shopId ? " selected" : ""}>${escapeHtml(name)}</option>`).join("")}</select></label>
${field("repairOrderNumber", "Repair order", values)}
<label>Car, each with its own invented VIN<select name="vehicle">${carsFor(
    state.jobs[values.shopId]?.find(
      (job) => job.repairOrderNumber === values.repairOrderNumber,
    ),
  )
    .map(
      ({ vehicle, vin }) =>
        `<option value="${escapeHtml(vehicle)}"${vehicle === values.vehicle ? " selected" : ""}>${escapeHtml(vehicle)} (${escapeHtml(vin)})</option>`,
    )
    .join("")}</select></label>
${field("work", "Work", values)}
${field("approved", "Approved so far, in dollars", values)}
<label class="radio"><input type="checkbox" name="includes" value="yes"${values.includes === "yes" ? " checked" : ""}> This price already has the ordered parts in it that the car owner said yes to</label>
<p>${radio("open", "Open", values)}${radio("closed", "Closed", values)}</p>
<button name="action" value="send">Send</button>
<button name="action" value="again" formnovalidate>Send same again</button>
</form>
<p>“Send same again” repeats the last message sent for the chosen shop.</p>`);

const answerWords = (r) =>
  `${r.part}. ${r.outcome === "yes" ? "Yes" : "No"} by ${r.answeredHow}, ${r.answeredHow === "link" ? "name typed" : "recorded by"}: ${r.answeredName}, ${timeWords(r.answeredAt)}. Car owner's price: part ${showMoney(r.ownerPriceCents)}, labor ${showMoney(r.laborCents)}. Total answered: ${showMoney(r.totalCents)}.`;
const outcomeWords = (r) =>
  r.outcome === "ordered"
    ? `${r.part}, ${r.quantity} × ${showMoney(r.shopPriceCents)}, your shop's price. Ordered, ${r.orderNumber}.`
    : r.outcome === "stopped"
      ? `${r.part}, ${r.quantity}. Stopped, nothing ordered. ${r.reason}`
      : `${r.part}, ${r.quantity}. Needs a person. This is not an order.`;

/** Every job of every shop, with the newest result of each request. */
const jobsScreen = () =>
  frame(
    SHOPS.map(({ id, name }) => {
      const numbers = new Set([
        ...state.jobs[id].map((job) => job.repairOrderNumber),
        ...state.results[id].map((r) => r.repairOrderNumber),
      ]);
      const items = [...numbers].map((number) => {
        const job = state.jobs[id].find((j) => j.repairOrderNumber === number);
        const about = job
          ? `${job.vehicle} · ${job.status === "closed" ? "Closed" : "Open"}`
          : "Not sent from this list";
        const total =
          job?.approvedCents === undefined
            ? ""
            : `<br>Approved total now ${showMoney(approvedNow(id, job))} · <a href="/?shop=${id}&amp;job=${encodeURIComponent(number)}">Change this job</a>`;
        const lines = [...partsOf(id, number).values()].flatMap(
          ({ answer, end }) => [
            ...(answer ? [answerWords(answer)] : []),
            ...(end ? [outcomeWords(end)] : []),
          ],
        );
        return `<li><b>Repair order ${escapeHtml(number)}</b> · ${escapeHtml(about)}${total}${lines.map((x) => `<br>${escapeHtml(x)}`).join("")}</li>`;
      });
      return `<h2>${escapeHtml(name)}</h2>
<p>${escapeHtml(`${name}: ${contact[id]}`)}</p>
${items.length ? `<ul>${items.join("\n")}</ul>` : "<p>No jobs yet.</p>"}`;
    }).join("\n"),
    // The form is on its own page, so this never clears what someone types.
    `<meta http-equiv="refresh" content="${Math.max(1, Math.round(EVERY_MS / 1000))}">`,
  );

const home = `http://127.0.0.1:${port}`;
// In a GitHub Codespace, GitHub passes the page on. People report that it then
// changes the address and the origin to localhost. So there, both that and this
// Codespace's own address count too, and no other one.
const { CODESPACE_NAME, GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN } =
  process.env;
const outside = CODESPACE_NAME
  ? `${CODESPACE_NAME}-${port}.${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN || "app.github.dev"}`
  : null;
const HOSTS = [
  `127.0.0.1:${port}`,
  ...(outside ? [`localhost:${port}`, outside] : []),
];
const ORIGINS = [
  home,
  ...(outside
    ? [
        `http://localhost:${port}`,
        `https://localhost:${port}`,
        `https://${outside}`,
      ]
    : []),
];

/** Said once for each address, so that a wrong one can be found. */
const refused = new Set();
function noteRefused({ host, origin, "x-forwarded-host": passedOn }) {
  const seen = JSON.stringify({ host, passedOn, origin }).slice(0, 500);
  if (refused.has(seen) || refused.size >= 20) return;
  refused.add(seen);
  console.log(`Refused this address: ${seen}`);
}

const server = http.createServer(async (request, response) => {
  const show = (status, text) => {
    response.writeHead(status, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy":
        "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    });
    response.end(text);
  };
  try {
    // Only this computer, by its exact addresses, and only its own form.
    const passedOn = request.headers["x-forwarded-host"];
    if (
      !HOSTS.includes(request.headers.host) ||
      (passedOn !== undefined && !HOSTS.includes(passedOn))
    ) {
      noteRefused(request.headers);
      return show(403, "Not allowed.");
    }
    const { pathname, searchParams: query } = new URL(request.url, home);
    if (request.method === "GET" && pathname === "/")
      return show(
        200,
        screen(changeValues(query.get("shop"), query.get("job"))),
      );
    if (request.method === "GET" && request.url === "/jobs")
      return show(200, jobsScreen());
    if (request.method !== "POST" || request.url !== "/send")
      return show(404, "Not found.");
    if (!ORIGINS.includes(request.headers.origin)) {
      noteRefused(request.headers);
      return show(403, "Not allowed.");
    }
    let text = "";
    for await (const chunk of request) {
      text += chunk;
      if (text.length > LARGEST_FORM) return show(413, "Too large.");
    }
    const form = new URLSearchParams(text);
    if (form.get("formCode") !== FORM_CODE)
      return show(
        403,
        "Not allowed. Nothing was sent. Open the page again, and press its button.",
      );
    const [result, values] = await press(form);
    show(200, screen(values, result));
  } catch {
    show(500, "The shop system had an error. Nothing more is known.");
  }
});
server.on("error", () => stop(`port ${port} is in use. Give another one.`));
server.listen(port, "127.0.0.1", () => {
  console.log(
    `Shop system (simulated): ${home}\nJobs and results: ${home}/jobs${outside ? `\nIn this Codespace: https://${outside}` : ""}\nSends to: ${app.origin}\nStop it with Ctrl+C.`,
  );
  for (const { id } of SHOPS) askForever(id);
});
