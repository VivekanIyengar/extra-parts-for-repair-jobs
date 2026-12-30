// Shared by the offline tests of slices 3 and 4: the invented Shopify with its
// orders, the app as its own program, and a job with a requested part.
import { Buffer } from "node:buffer";
import { fork, spawn } from "node:child_process";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { signedHeaders } from "../app/order-runner.server.mjs";
import {
  ADVISOR,
  APP_SECRET,
  CEDAR,
  HERE,
  MECHANIC,
  TIN,
  contactOf,
  message,
  phoneRequest,
  readReply,
  secret,
  shopifyQuery,
  sleep,
  work,
} from "./m2-offline-kit.mjs";

export const SPEED = Number(process.env.ORDER_TEST_SPEED ?? 12); // times faster than real
export const APP_URL = "https://example.com";
export const real = (seconds) => Math.round((seconds * 1000) / SPEED);
export const PADS = "MW-1140F"; // $46.40 for Cedar Street Auto, $49.30 for Tin Lantern
export const SENSOR = "MW-0962R";
export const ADVISOR_2 = "1003"; // a second advisor's login at Cedar Street Auto
export const MECHANIC_2 = "1004";
export const placeOf = (shop) => `gid://shopify/CompanyLocation/${shop}`;
export const companyOf = (shop) => `gid://shopify/Company/${shop}`;

export const words = (html) =>
  html
    .replace(/<(style|script)[\s\S]*?<\/\1>/g, "")
    .replace(/<[^>]+>/g, " ")
    .replaceAll("&#39;", "'")
    .replace(/\s+/g, " ");
/** Every label of a part's card, longer ones first. */
const LABELS =
  /Not sent(?! to)|Waiting for the car owner|Waiting for an advisor|Being ordered|Ordered(?! by)|Stopped|Declined|Expired|Needs a person|Removed/g;
/**
 * Does a card with this label have these words below its prices?
 * @param {string} text from words()
 */
export const cardSays = (text, label, detail) =>
  [...text.matchAll(LABELS)].some(({ 0: found, index }, i, all) => {
    const card = text.slice(index, all[i + 1]?.index);
    return found === label && card.includes(detail);
  });
export const codeIn = (html) => html.match(/name="code" value="([^"]+)"/)?.[1];

/** The code of the link on a page, or undefined. */
export const linkIn = (html) => html.match(/\/approve#([\w-]{43})\b/)?.[1];

// ---------- the world of one test ----------

/** The invented Shopify, and the app as its own program. */
export async function openShop(t, config = {}) {
  await t.db.shopPerson.createMany({
    data: [
      { customerId: ADVISOR_2, shopId: CEDAR, role: "advisor" },
      { customerId: MECHANIC_2, shopId: CEDAR, role: "mechanic" },
    ],
  });
  const { main = 8, north = 4, ...more } = config;
  const shopify = fork(
    path.join(HERE, "one-order-fake-shopify.mjs"),
    [
      JSON.stringify({
        shops: [
          { shop: CEDAR, days: 30, street: "12 Cedar St" },
          { shop: TIN, days: 15, street: "9 Lantern Rd" },
        ].map(({ shop, ...rest }) => ({
          place: placeOf(shop),
          company: companyOf(shop),
          contact: contactOf(shop),
          ...rest,
        })),
        parts: [
          {
            id: "gid://shopify/ProductVariant/101",
            sku: PADS,
            title: "Front Brake Pad Set",
            normal: "58.0",
            prices: { [placeOf(CEDAR)]: "46.4", [placeOf(TIN)]: "49.3" },
            main,
            north,
          },
          {
            id: "gid://shopify/ProductVariant/102",
            sku: SENSOR,
            title: "Wheel Speed Sensor",
            normal: "45.0",
            prices: { [placeOf(CEDAR)]: "35.0", [placeOf(TIN)]: "38.0" },
            main: 9,
            north: 9,
          },
        ],
        ...more,
      }),
    ],
    { silent: true },
  );
  t.cleanUps.push(() => shopify.disconnect());
  const { url } = await new Promise((resolve) =>
    shopify.once("message", resolve),
  );
  const lines = [];
  const w = {
    lines,
    shopify: url,
    fake: async (name, variables) =>
      (
        await (
          await fetch(url, {
            method: "POST",
            body: JSON.stringify({ name, variables }),
          })
        ).json()
      ).data,
    state: () => w.fake("STATE"),
    set: (changes) => w.fake("SET", changes),
    said: (text) => lines.join("\n").split(text).length - 1,

    /** One app program. `faults`: killAt, freezeAt, loseReplyTo, isIdle. */
    async app(name = "A", faults = {}) {
      const child = fork(
        path.join(HERE, "m2-app-server.mjs"),
        [
          JSON.stringify({
            name,
            shopify: url,
            database: t.databaseUrl,
            secret: APP_SECRET,
            speed: SPEED,
            wakeFile: path.join(work, `${secret()}.wake`),
            ...faults,
          }),
        ],
        {
          silent: true,
          execArgv: faults.noSharp
            ? ["--import", pathToFileURL(path.join(HERE, "no-sharp.mjs")).href]
            : [],
        },
      );
      for (const stream of [child.stdout, child.stderr])
        stream.on("data", (x) => lines.push(String(x).trimEnd()));
      const seen = {};
      const ended = new Promise((resolve) => child.once("exit", resolve));
      const ready = new Promise((resolve) =>
        child.on("message", (m) => {
          Object.assign(seen, m);
          if (m.url) resolve();
        }),
      );
      await Promise.race([ready, ended]);
      if (!seen.url) throw new Error(`the app stopped: ${lines.join("\n")}`);
      const stop = async () => {
        child.kill();
        await ended;
      };
      t.cleanUps.push(stop);
      const show = (place, query, init) =>
        fetch(`${seen.url}/storefront/jobs${place}?${query}`, init);
      return {
        url: seen.url,
        seen,
        ended,
        stop,
        show,
        /** A page, or with `form` a press, as Shopify would pass it on. */
        async visit(who, place, form, options = {}) {
          const response = await show(
            place,
            shopifyQuery(who, options),
            form && { method: "POST", body: new URLSearchParams(form) },
          );
          return { status: response.status, text: await response.text() };
        },
        /** The car owner's phone: opens a link, or answers it. */
        async link(code, answer) {
          const { method, headers, body } = phoneRequest(APP_URL, code, answer);
          return readReply(
            await fetch(`${seen.url}/approve`, {
              method,
              headers,
              body,
              duplex: "half",
            }),
          );
        },
        /** The car owner's page asks for the photo. */
        async photo(code) {
          const response = await fetch(`${seen.url}/approve`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: APP_URL },
            body: JSON.stringify({ code, photo: true }),
          });
          return {
            status: response.status,
            type: response.headers.get("Content-Type") ?? "",
            headers: response.headers,
            bytes: Buffer.from(await response.arrayBuffer()),
          };
        },
        continue: (headers = signedHeaders(APP_SECRET)) =>
          fetch(`${seen.url}/continue-orders`, { method: "POST", headers }),
      };
    },
    /** The real helper program. Nobody presses anything. */
    helper(app, every = 200) {
      const child = spawn(
        process.execPath,
        [path.join(HERE, "continue-orders.mjs"), app.url],
        {
          windowsHide: true,
          env: {
            SystemRoot: process.env.SystemRoot,
            SHOPIFY_API_SECRET: APP_SECRET,
            CONTINUE_EVERY_MS: String(every),
          },
        },
      );
      for (const stream of [child.stdout, child.stderr])
        stream.on("data", (x) => lines.push(String(x).trimEnd()));
      const ended = new Promise((resolve) => child.once("exit", resolve));
      t.cleanUps.push(async () => {
        child.kill();
        await ended;
      });
    },
    /** Waits until no order is being made. */
    async settled(seconds = 400) {
      for (const end = Date.now() + real(seconds); Date.now() < end;) {
        const open = await t.db.orderRequest.count({
          where: {
            OR: [
              {
                status: {
                  in: ["claimed", "drafted", "completing", "ordered"],
                },
              },
              {
                status: { in: ["sold_out", "failed"] },
                holdsTurn: true,
              },
            ],
          },
        });
        if (!open) return true;
        await sleep(50);
      }
      return false;
    },
  };
  return w;
}

let jobNumber = 5000;
/** A job with one requested part, and the presses for it on any program. */
export async function requestPart(
  t,
  app,
  { who = MECHANIC, sku = PADS, shopId = CEDAR, system, ...changes } = {},
) {
  const sent = message({
    shopId,
    repairOrderNumber: String(++jobNumber),
    ...changes,
  });
  // From the real shop system program, or straight to the app.
  if (system)
    await system.press("send", {
      shopId,
      repairOrderNumber: sent.repairOrderNumber,
    });
  else await t.send(sent);
  const job = await t.db.job.findFirstOrThrow({
    where: { shopId, repairOrderNumber: sent.repairOrderNumber },
  });
  const partPlace = `/${job.id}/parts/${sku}`;
  const ask = async () => {
    const { text } = await app.visit(who, partPlace);
    const pressed = await app.visit(who, partPlace, { code: codeIn(text) });
    const request = await t.db.partRequest.findFirst({
      where: { jobId: job.id, status: "started" },
    });
    if (!request) throw new Error(`not requested: ${words(pressed.text)}`);
    return request;
  };
  const request = await ask();
  const place = (action, id = request.id) =>
    `/${job.id}/requests/${id}/${action}`;
  return {
    job,
    request,
    ask,
    place,
    page: async (by, on = app) =>
      words((await on.visit(by, `/${job.id}`)).text),
    /** Opens the page of the button, and returns its code. */
    async code(by, action, on = app) {
      const { text } = await on.visit(by, place(action));
      const code = codeIn(text);
      if (!code) throw new Error(`no button: ${words(text)}`);
      return code;
    },
    press: (by, action, form, on = app) => on.visit(by, place(action), form),
    async yes(by = ADVISOR, name = "Dana", on = app) {
      const { text } = await on.visit(by, place("yes"));
      return on.visit(by, place("yes"), { code: codeIn(text) ?? "", name });
    },
    /** Presses "Send to car owner". Returns the link's code too. */
    async send(by = MECHANIC, labor = "0.00", on = app, more = {}) {
      const { text } = await on.visit(by, place("send"));
      const answer = await on.visit(by, place("send"), {
        code: codeIn(text) ?? "",
        labor,
        ...more, // a note, a photo
      });
      return { ...answer, link: linkIn(answer.text) };
    },
    offers: () =>
      t.db.offer.findMany({
        where: { partRequestId: request.id },
        orderBy: { sentAt: "asc" },
      }),
    close: () =>
      t.send(
        message({
          ...sent,
          status: "closed",
          messageNumber: undefined,
          changeNumber: undefined,
          ...nextMessage(),
        }),
      ),
    now: () =>
      t.db.partRequest.findUniqueOrThrow({
        where: { id: request.id },
        include: { phoneYes: true, orderRequest: true, offer: true },
      }),
  };
}
const nextMessage = () => {
  const { messageNumber, changeNumber } = message();
  return { messageNumber, changeNumber };
};

/** What Shopify really holds, for requests that must have one order each. */
export async function expectOrders(t, w, check, requests, { open = 0 } = {}) {
  const { made, orders, open: drafts, lowest } = await w.state();
  const ids = await Promise.all(
    requests.map(async (r) => (await r.now()).orderRequest?.id),
  );
  check(
    `Shopify has exactly ${requests.length} order(s), one for each yes`,
    made.length === requests.length &&
      ids.every((id) => orders.filter((x) => x === id).length === 1),
    `${orders} / ${ids}\n${w.lines.join("\n")}`,
  );
  check(`${open} open draft(s) left`, drafts.length === open, drafts.join());
  check("the stock was never below zero", lowest >= 0, `${lowest}`);
  return made;
}
