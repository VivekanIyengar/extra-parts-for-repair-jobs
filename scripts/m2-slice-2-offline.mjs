// M2 slice 2, offline tests: pick the part.
//   node scripts/m2-slice-2-offline.mjs <folder with initdb and pg_ctl> [test names]
//
// Everything real or invented that these use is in m2-offline-kit.mjs.
import { Buffer } from "node:buffer";
import path from "node:path";
import { PART_SKUS } from "../app/part-list.mjs";
import { clearJobs } from "./m2-clear-jobs.mjs";
import { MAIN, PICTURE } from "./m2-fake-shopify.mjs";
import {
  ADVISOR,
  CEDAR,
  MECHANIC,
  ROUNDS,
  STRANGER,
  TIN,
  TIN_ADVISOR,
  VIN,
  has,
  lacks,
  message,
  plain,
  runTests,
  secret,
  sleep,
  work,
} from "./m2-offline-kit.mjs";
import { PARTS, SENSOR } from "./m1-parts.mjs";
import { showPriceText } from "./m2-price-text.mjs";

const PADS = "MW-1140F"; // $46.40 for Cedar Street Auto, 8 at Millrace Main
const HOSE = "MW-1175F"; // 20.825 for Tin Lantern Garage
const HUB = "MW-0971F"; // 0 at Millrace Main, 2 at Millrace North
const MINUTE = 60_000;
const BUTTON = /<button[^>]*>Request/;

/** What is on the page, without the code around it. */
const words = (html) =>
  html
    .replace(/<(style|script)[\s\S]*?<\/\1>/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ");
const codeIn = (html) => html.match(/name="code" value="([^"]+)"/)?.[1];

/** A job, and short ways to open a part and press its button. */
async function openJob(t, changes) {
  const sent = message(changes);
  const reply = await t.send(sent);
  if (reply.status !== 200) throw new Error(`no job: ${plain(reply)}`);
  const job = await t.db.job.findFirst({
    where: { shopId: sent.shopId, repairOrderNumber: sent.repairOrderNumber },
  });
  const partPlace = (sku) => `/${job.id}/parts/${sku}`;
  return {
    job,
    list: (who, options) => t.visit(who, `/${job.id}/parts`, options),
    part: (who, sku, options) => t.visit(who, partPlace(sku), options),
    press: (who, sku, code, { form, ...options } = {}) =>
      t.visit(who, partPlace(sku), { form: { code, ...form }, ...options }),
    /** Opens the part's page and returns the code on its button. */
    async code(who, sku) {
      const { text } = await t.visit(who, partPlace(sku));
      const code = codeIn(text);
      if (!code) throw new Error(`no button for ${sku}: ${words(text)}`);
      return code;
    },
    change: (more) => t.send(message({ ...changes, ...more })),
  };
}

const tests = {
  "own-price-and-stock": async (t, check) => {
    const cedar = await openJob(t);
    const tin = await openJob(t, { shopId: TIN, repairOrderNumber: "88" });
    check(
      "start: the app's list is the store's 13 parts",
      PART_SKUS.length === 13 &&
        plain([...PART_SKUS].sort()) ===
          plain([SENSOR, ...PARTS].map((p) => p.sku).sort()),
    );
    const mine = words((await cedar.list(MECHANIC)).text);
    const theirs = words((await tin.list(TIN_ADVISOR)).text);
    check(
      "the list has all 13 parts",
      [SENSOR, ...PARTS].every(
        ({ sku, title }) => mine.includes(sku) && mine.includes(title),
      ),
      mine,
    );
    check(
      "parts that only look alike are left out",
      !mine.includes("-OLD"),
      mine,
    );
    check(
      "each shop sees its own price",
      mine.includes("$46.40") &&
        !mine.includes("$49.30") &&
        theirs.includes("$49.30") &&
        !theirs.includes("$46.40"),
      `${mine}\n${theirs}`,
    );
    check(
      "the normal price is not shown as the shop's price",
      !mine.includes("$58.00") && !theirs.includes("$58.00"),
    );
    const page = await cedar.part(MECHANIC, PADS);
    const part = words(page.text);
    check(
      "one part: price, stock at Millrace Main and when it was read",
      part.includes("$46.40") &&
        /8 available/.test(part) &&
        part.includes("Millrace Main") &&
        !/\b4 available/.test(part) &&
        /<time datetime="\d{4}-\d\d-\d\dT[\d:.]+Z"/.test(page.text),
      page.text,
    );
    check(
      "one part: quantity 1, and fit has not been checked",
      /Quantity 1\b/.test(part) &&
        part.includes("Fit has not been checked") &&
        mine.includes("Fit has not been checked"),
      part,
    );
    check("start: no requests", (await t.requests()).length === 0);
    const before = Date.now();
    const saved = await cedar.press(
      MECHANIC,
      PADS,
      await cedar.code(MECHANIC, PADS),
    );
    const [request, ...others] = await t.requests();
    check(
      "the button saves one request with what was seen",
      saved.status === 200 &&
        !others.length &&
        request?.jobId === cedar.job.id &&
        request.status === "started" &&
        request.sku === PADS &&
        request.title === "Front Brake Pad Set" &&
        request.variantId === t.shopify.parts[PADS].id &&
        request.priceCents === 4640 &&
        request.stockSeen === 8 &&
        request.locationId === MAIN &&
        request.requestedBy === MECHANIC &&
        request.requestedRole === "mechanic" &&
        Math.abs(request.readAt - before) < 10_000,
      plain(request),
    );
    check(
      "nothing is ordered",
      (await t.db.orderRequest.count()) === 0 &&
        words(saved.text).includes("Not ordered"),
    );
    const job = words((await t.page(ADVISOR, cedar.job.id)).text);
    check(
      "the job shows the request to the whole shop",
      job.includes("Front Brake Pad Set") &&
        job.includes("$46.40") &&
        job.includes("Requested by mechanic"),
      job,
    );
    check(
      "every new page: who, log out, and not saved by the browser",
      [page, saved, await cedar.list(MECHANIC)].every(
        ({ text, noStore }) =>
          noStore &&
          text.includes("Cedar Street Auto · Mechanic") &&
          text.includes("Not you? Log out"),
      ),
    );
  },

  "changed-price-saves-nothing": async (t, check) => {
    const { code, press } = await openJob(t);
    for (const [what, text, shown] of [
      ["higher", "47.2", "$47.20"],
      ["lower", "40.0", "$40.00"],
    ]) {
      t.shopify.parts[PADS].prices[CEDAR] = "46.4";
      const old = await code(MECHANIC, PADS);
      t.shopify.parts[PADS].prices[CEDAR] = text;
      const answer = await press(MECHANIC, PADS, old);
      check(
        `a ${what} price: nothing is saved`,
        (await t.requests()).length === 0,
      );
      check(
        `a ${what} price: both prices are shown, with a new button`,
        words(answer.text).includes("from $46.40 to") &&
          words(answer.text).includes(shown) &&
          answer.text.includes(`Request at ${shown}`),
        words(answer.text),
      );
      if (what === "lower") {
        await press(MECHANIC, PADS, codeIn(answer.text), {
          form: { priceCents: "1", price: "0.01", sku: HOSE, stock: "99" },
        });
        const [request] = await t.requests();
        check(
          "the new button saves Shopify's price, whatever else is sent",
          request?.priceCents === 4000 && request.sku === PADS,
          plain(request),
        );
      }
    }
  },

  "unknown-stock-is-not-zero": async (t, check) => {
    const { list, part, press, code } = await openJob(t);
    const pads = t.shopify.parts[PADS];
    const start = words((await part(MECHANIC, PADS)).text);
    check("start: the stock is shown", start.includes("8 available"), start);
    for (const [what, changes] of [
      ["no number", { main: null }],
      ["not kept at Millrace Main", { main: undefined }],
      ["stock is not counted", { isTracked: false, main: 0 }],
    ]) {
      Object.assign(pads, { isTracked: true, main: 8 }, changes);
      const one = words((await part(MECHANIC, PADS)).text);
      const all = words((await list(MECHANIC)).text);
      check(
        `${what}: it says unknown, never 0 or sold out`,
        /unknown/i.test(one) &&
          !/\b0 available|sold out/i.test(one) &&
          /MW-1140F Stock unknown \$46\.40/.test(all),
        one,
      );
    }
    await press(MECHANIC, PADS, await code(MECHANIC, PADS));
    const [request] = await t.requests();
    check(
      "with unknown stock a request is saved, and the stock is left empty",
      request?.sku === PADS && request.stockSeen === null,
      plain(request),
    );
  },

  "sold-out-cannot-be-requested": async (t, check) => {
    const { list, part, press, code } = await openJob(t);
    const all = words((await list(MECHANIC)).text);
    const hub = await part(MECHANIC, HUB);
    check(
      "0 at Millrace Main is sold out, even with 2 at Millrace North",
      /MW-0971F Sold out \$89\.60/.test(all) &&
        words(hub.text).includes("Sold out") &&
        !/available/.test(words(hub.text)),
      words(hub.text),
    );
    check("no button when sold out", !BUTTON.test(hub.text));
    const pads = await part(MECHANIC, PADS);
    check("start: there is a button with stock", BUTTON.test(pads.text));
    const old = await code(MECHANIC, PADS);
    for (const left of [0, -2]) {
      t.shopify.parts[PADS].main = left;
      const answer = await press(MECHANIC, PADS, old);
      check(
        `${left} left when the button is pressed: nothing is saved`,
        (await t.requests()).length === 0 &&
          words(answer.text).includes("Sold out") &&
          words(answer.text).includes("Nothing was saved") &&
          !BUTTON.test(answer.text),
        words(answer.text),
      );
    }
    t.shopify.parts[PADS].main = 1;
    await press(MECHANIC, PADS, old);
    check("start again: 1 left is saved", (await t.requests()).length === 1);
  },

  "part-of-a-cent-needs-checking": async (t, check) => {
    const cedar = await openJob(t);
    const tin = await openJob(t, { shopId: TIN, repairOrderNumber: "88" });
    const all = words((await tin.list(TIN_ADVISOR)).text);
    const bad = ["MW-1175F", "MW-1186K", "MW-1197P", "MW-1962F"];
    for (const sku of bad) {
      const one = await tin.part(TIN_ADVISOR, sku);
      check(
        `${sku}: "Price needs checking", no price and no button`,
        new RegExp(
          `${sku} (\\d+ available|Sold out) Price needs checking`,
        ).test(all) &&
          words(one.text).includes("Price needs checking") &&
          !words(one.text).includes("$") &&
          !BUTTON.test(one.text),
        words(one.text),
      );
    }
    check(
      "only those four",
      all.split("Price needs checking").length === 5,
      all,
    );
    check(
      "start: Cedar Street Auto's price for the same part is fine",
      BUTTON.test((await cedar.part(MECHANIC, HOSE)).text),
    );
    const old = await cedar.code(MECHANIC, HOSE);
    const hose = t.shopify.parts[HOSE];
    for (const [what, changes, shown] of [
      ["part of a cent", { price: "19.601" }, "Price needs checking"],
      ["not below the normal price", { price: "24.5" }, "Price needs checking"],
      ["another currency", { currency: "CAD" }, "Price unknown"],
      ["no price", { price: null }, "Price unknown"],
      ["a price of 0", { price: "0.0" }, "Price unknown"],
    ]) {
      const { price = "19.6", currency = "USD" } = changes;
      hose.prices[CEDAR] = price;
      hose.currency = currency;
      const answer = await cedar.press(MECHANIC, HOSE, old);
      check(
        `${what}, when the button is pressed: nothing is saved`,
        (await t.requests()).length === 0 &&
          words(answer.text).includes(shown) &&
          !BUTTON.test(answer.text),
        words(answer.text),
      );
    }
    hose.prices[CEDAR] = "19.600";
    hose.currency = "USD";
    await cedar.press(MECHANIC, HOSE, old);
    check(
      "19.600 is exactly 19.60",
      (await t.requests())[0]?.priceCents === 1960,
    );
  },

  "refused-by-hand": async (t, check) => {
    const cedar = await openJob(t);
    const code = await cedar.code(ADVISOR, PADS);
    const nothing = async () => (await t.requests()).length === 0;

    for (const [who, what] of [
      [TIN_ADVISOR, "another shop"],
      [STRANGER, "a stranger"],
      ["", "nobody"],
    ]) {
      const calls = t.shopify.calls;
      const pages = [
        await cedar.list(who),
        await cedar.part(who, PADS),
        await cedar.press(who, PADS, code),
      ];
      check(
        `${what}: sees no part and saves nothing`,
        (await nothing()) &&
          pages.every(({ text }) => !/4127|MW-|\$/.test(words(text))),
        pages.map(({ text }) => words(text)).join("\n"),
      );
      check(`${what}: Shopify is not asked`, t.shopify.calls === calls);
    }

    for (const sku of ["MW-9999X", `${PADS}-OLD`, "constructor"]) {
      const page = await cedar.part(ADVISOR, sku);
      const answer = await cedar.press(ADVISOR, sku, code);
      check(
        `unknown part ${sku} is refused`,
        page.status === 404 && answer.status === 404 && (await nothing()),
        `${page.status} ${answer.status}`,
      );
    }
    t.shopify.parts[PADS].status = "ARCHIVED";
    const gone = await cedar.press(ADVISOR, PADS, code);
    check(
      "a part no longer sold is refused",
      (await nothing()) && !BUTTON.test(gone.text),
      words(gone.text),
    );
    t.shopify.parts[PADS].status = "ACTIVE";

    // The shop closes the job while Shopify is still answering.
    t.shopify.meanwhile = async () => {
      t.shopify.meanwhile = async () => {};
      await cedar.change({ status: "closed" });
    };
    const late = await cedar.press(ADVISOR, PADS, code);
    check(
      "closed while the price is read: nothing is saved",
      (await nothing()) && words(late.text).includes("closed"),
      words(late.text),
    );
    const calls = t.shopify.calls;
    const closed = await cedar.press(ADVISOR, PADS, code);
    check(
      "a closed job is refused, and Shopify is not asked",
      (await nothing()) &&
        words(closed.text).includes("closed") &&
        t.shopify.calls === calls,
      words(closed.text),
    );
    check(
      "a closed job has no way to add a part",
      !(await t.page(ADVISOR, cedar.job.id)).text.includes("Add a part") &&
        !BUTTON.test((await cedar.part(ADVISOR, PADS)).text),
    );
    await cedar.change({ status: "open" });
    check(
      "start again: an open job has a way to add a part",
      (await t.page(ADVISOR, cedar.job.id)).text.includes("Add a part"),
    );
    await cedar.press(ADVISOR, PADS, code);
    check("the same press on the open job is saved", !(await nothing()));
  },

  "pressing-twice-makes-one": async (t, check) => {
    let right = 0;
    let wrong = "";
    for (let i = 0; i < ROUNDS; i++) {
      const { job, code, press } = await openJob(t, {
        repairOrderNumber: `twice-${i}`,
      });
      const mine = await code(MECHANIC, PADS);
      const theirs = await code(ADVISOR, PADS);
      // The same button twice, and a second person, all at the same moment.
      const answers = await Promise.all([
        press(MECHANIC, PADS, mine),
        press(MECHANIC, PADS, mine),
        press(ADVISOR, PADS, theirs),
      ]);
      const saved = await t.db.partRequest.count({ where: { jobId: job.id } });
      if (
        saved === 1 &&
        answers.every(
          (a) => a.status === 200 && words(a.text).includes("Not ordered"),
        )
      )
        right++;
      else wrong ||= `${saved} ${answers.map((a) => words(a.text))}`;
    }
    check(
      "at the same moment: one request",
      right === ROUNDS,
      `${right} of ${ROUNDS}. ${wrong}`,
    );

    const { job, code, press, part } = await openJob(t);
    const old = await code(MECHANIC, PADS);
    await press(MECHANIC, PADS, old);
    await press(MECHANIC, PADS, old);
    const count = () => t.db.partRequest.count({ where: { jobId: job.id } });
    check("one after the other: one request", (await count()) === 1);
    const again = await part(ADVISOR, PADS);
    check(
      "an open request is shown instead of a button",
      words(again.text).includes("already requested") &&
        !BUTTON.test(again.text),
      words(again.text),
    );
    await press(MECHANIC, HOSE, await code(MECHANIC, HOSE));
    check("another part on the same job is saved", (await count()) === 2);
  },

  "only-an-open-request-blocks": async (t, check) => {
    const { job, code, press } = await openJob(t);
    const other = await openJob(t, { repairOrderNumber: "4128" });
    await press(MECHANIC, PADS, await code(MECHANIC, PADS));
    const [first] = await t.requests();
    check("start: one open request", first?.status === "started");

    const add = (changes) =>
      t.db.partRequest
        .create({ data: { ...first, id: secret(), ...changes } })
        .then(
          () => "saved",
          () => "refused",
        );
    check(
      "the database refuses a second open one for the same job and part",
      (await add({})) === "refused",
    );
    check(
      "but not for another part or another job",
      (await add({ variantId: "another" })) === "saved" &&
        (await add({ jobId: other.job.id })) === "saved",
    );
    await t.db.partRequest.deleteMany({ where: { id: { not: first.id } } });

    const over = ["stopped", "withdrawn", "removed", "ordered"];
    for (const status of over) {
      await t.db.partRequest.updateMany({
        where: { status: "started" },
        data: {
          status,
          ...(status === "removed"
            ? { removedBy: MECHANIC, removedAt: new Date() }
            : {}),
        },
      });
      const before = await t.db.partRequest.count({
        where: { status: "started" },
      });
      await press(MECHANIC, PADS, await code(MECHANIC, PADS));
      const open = await t.db.partRequest.count({
        where: { jobId: job.id, status: "started" },
      });
      check(
        `a ${status} request does not block a new one`,
        before === 0 && open === 1,
        plain(await t.requests()),
      );
    }
    check(
      "four over and one open are all kept",
      (await t.requests()).map((r) => r.status).join() ===
        `${over.join()},started`,
      plain(await t.requests()),
    );
    check(
      "an old one cannot be opened again next to the open one",
      (await t.db.partRequest
        .update({ where: { id: first.id }, data: { status: "started" } })
        .then(
          () => "saved",
          () => "refused",
        )) === "refused",
    );
    const good = { variantId: "good" };
    check("start: a good row is accepted", (await add(good)) === "saved");
    for (const [what, changes] of [
      ["an unknown status", { status: "maybe" }],
      ["a price of 0", { priceCents: 0 }],
      ["a stock of 0", { stockSeen: 0 }],
      ["an unknown role", { requestedRole: "boss" }],
      ["a job that does not exist", { jobId: "nobody" }],
    ])
      check(
        `the database refuses ${what}`,
        (await add({ variantId: `bad ${what}`, ...changes })) === "refused",
      );
    check(
      "the database refuses to delete a job with requests",
      (await t.db.job.delete({ where: { id: job.id } }).then(
        () => "deleted",
        () => "refused",
      )) === "refused",
    );
  },

  "button-belongs-to-this-person": async (t, check) => {
    const { code, press, part } = await openJob(t);
    const other = await openJob(t, { repairOrderNumber: "4128" });
    const good = await code(MECHANIC, PADS);
    const [body, signature] = good.split(".");
    const changed = Buffer.from(
      JSON.stringify({
        ...JSON.parse(Buffer.from(body, "base64url").toString()),
        who: ADVISOR,
      }),
    ).toString("base64url");
    for (const [what, who, sent, options] of [
      ["no code", MECHANIC, ""],
      ["a made-up code", MECHANIC, `${body}.${"0".repeat(64)}`],
      ["a changed code", ADVISOR, `${changed}.${signature}`],
      ["another person's code", ADVISOR, good],
      ["another job's code", MECHANIC, await other.code(MECHANIC, PADS)],
      ["another part's code", MECHANIC, await code(MECHANIC, HOSE)],
      [
        "a press from another website",
        MECHANIC,
        good,
        { headers: { "Sec-Fetch-Site": "cross-site" } },
      ],
      ["a request Shopify did not sign", MECHANIC, good, { key: secret() }],
    ]) {
      const calls = t.shopify.calls;
      const answer = await press(who, PADS, sent, options);
      check(
        `refused: ${what}`,
        [400, 403].includes(answer.status) &&
          (await t.requests()).length === 0 &&
          t.shopify.calls === calls,
        `${answer.status} ${words(answer.text)}`,
      );
    }
    const looked = await part(MECHANIC, PADS, { extra: { code: good } });
    check(
      "opening an address with the code saves nothing",
      looked.status === 200 && (await t.requests()).length === 0,
    );
    await press(MECHANIC, PADS, good, {
      headers: { "Sec-Fetch-Site": "same-origin" },
    });
    check(
      "the right person's press from our page is saved",
      (await t.requests()).length === 1,
    );
  },

  "button-stops-after-30-minutes": async (t, check) => {
    const { code, press } = await openJob(t);
    const old = await code(MECHANIC, PADS);
    t.clock.ahead = 30 * MINUTE;
    const same = await press(MECHANIC, PADS, old);
    check(
      "after 30 minutes, with the same price: nothing is saved",
      (await t.requests()).length === 0 && BUTTON.test(same.text),
      words(same.text),
    );
    t.shopify.parts[PADS].prices[CEDAR] = "47.2";
    const calls = t.shopify.calls;
    const answer = await press(MECHANIC, PADS, old);
    check(
      "after 30 minutes: nothing is saved, and it says why",
      (await t.requests()).length === 0 &&
        words(answer.text).includes("30 minutes") &&
        words(answer.text).includes("Nothing was saved"),
      words(answer.text),
    );
    check(
      "the price is read again",
      t.shopify.calls === calls + 1 && words(answer.text).includes("$47.20"),
      words(answer.text),
    );
    const fresh = codeIn(answer.text);
    t.clock.ahead += 30 * MINUTE - 5000;
    await press(MECHANIC, PADS, fresh);
    check(
      "the new button works, until just before 30 minutes",
      (await t.requests())[0]?.priceCents === 4720,
    );
  },

  "shopify-does-not-answer": async (t, check) => {
    const { list, part, press, code } = await openJob(t);
    const old = await code(MECHANIC, PADS);
    const { admin } = t.shopify;
    for (const [what, set] of [
      ["no connection", () => (t.shopify.isDown = true)],
      ["no saved session", () => (t.shopify.admin = undefined)],
      ["Millrace Main is missing", () => t.shopify.locations.pop()],
    ]) {
      Object.assign(t.shopify, { isDown: false, admin });
      set();
      const all = await list(MECHANIC);
      check(
        `${what}: the list says so and offers "Read again"`,
        words(all.text).includes("Shopify could not be read") &&
          all.text.includes("Read again") &&
          !/MW-|\$|<ul|sold out/i.test(words(all.text) + all.text),
        words(all.text),
      );
      const one = await part(MECHANIC, PADS);
      const pressed = await press(MECHANIC, PADS, old);
      check(
        `${what}: one part says so too, and a press saves nothing`,
        [one, pressed].every(
          ({ text }) =>
            words(text).includes("Shopify could not be read") &&
            text.includes("Read again") &&
            !BUTTON.test(text),
        ) &&
          words(pressed.text).includes("Nothing was saved") &&
          (await t.requests()).length === 0,
        words(pressed.text),
      );
    }
    Object.assign(t.shopify, { isDown: false, admin });
    t.shopify.locations.push({ id: MAIN, name: "Millrace Main" });
    check(
      "start again: with an answer, the list has parts",
      words((await list(MECHANIC)).text).includes(PADS),
    );
    t.shopify.parts[PADS].status = "DRAFT";
    const less = words((await list(MECHANIC)).text);
    check(
      "a missing part is said, not hidden",
      less.includes("1 part could not be found") && less.includes(HOSE),
      less,
    );
    for (const one of Object.values(t.shopify.parts)) one.status = "DRAFT";
    const none = await list(MECHANIC);
    check(
      "no parts at all is never an empty list",
      words(none.text).includes("Shopify could not be read") &&
        none.text.includes("Read again"),
      words(none.text),
    );
  },

  "pictures-from-shopify": async (t, check) => {
    const { job, list, part, press, code } = await openJob(t);
    t.shopify.parts[HOSE].picture = null;
    t.shopify.parts[HUB].picture = "https://example.com/spy.png";
    const all = await list(MECHANIC);
    check(
      "the list and the part show Shopify's picture",
      [all, await part(MECHANIC, PADS)].every(({ text }) =>
        text.includes(`src="${PICTURE}${PADS}.jpg"`),
      ),
      all.text,
    );
    check(
      "pictures may only come from Shopify",
      /img-src https:\/\/cdn\.shopify\.com;/.test(all.policy) &&
        !all.text.includes("example.com/spy"),
      all.policy,
    );
    check(
      "a part without a picture says so",
      all.text.split("No picture").length === 3,
    );
    await press(MECHANIC, PADS, await code(MECHANIC, PADS));
    const calls = t.shopify.calls;
    const page = await t.page(MECHANIC, job.id);
    check(
      "the job shows the picture without asking Shopify",
      page.text.includes(`src="${PICTURE}${PADS}.jpg"`) &&
        t.shopify.calls === calls,
      page.text,
    );
  },

  "large-amounts-and-closed-jobs": async (t, check) => {
    const big = await openJob(t, { approvedCents: 480000 });
    await openJob(t, {
      repairOrderNumber: "1",
      approvedCents: 123456789 % 1e8,
    });
    for (const [n, cents] of [
      ["2", 5],
      ["3", 99999],
    ])
      await openJob(t, { repairOrderNumber: n, approvedCents: cents });
    const all = words((await t.page(ADVISOR)).text);
    check(
      "amounts have commas",
      ["$4,800.00", "$234,567.89", "$0.05", "$999.99"].every((x) =>
        all.includes(x),
      ),
      all,
    );
    check(
      "one job has it too",
      words((await t.page(ADVISOR, big.job.id)).text).includes("$4,800.00"),
    );
    check("start: no link without closed jobs", !/closed jobs/i.test(all));
    await big.change({ status: "closed", approvedCents: 480000 });
    await openJob(t, {
      shopId: TIN,
      repairOrderNumber: "88",
      status: "closed",
    });
    const open = await t.page(ADVISOR);
    check(
      "a closed job is not in the list, and a link counts this shop's",
      !words(open.text).includes("4127") &&
        words(open.text).includes("Show closed jobs (1)"),
      words(open.text),
    );
    const link = open.text.match(/href="[^"]*(\?closed=1)"/);
    const closed = words(
      (await t.visit(ADVISOR, "", { extra: { closed: "1" } })).text,
    );
    check(
      "the link shows only this shop's closed jobs",
      Boolean(link) &&
        closed.includes("4127") &&
        !closed.includes("$999.99") &&
        !closed.includes("88 "),
      closed,
    );
    const tin = words((await t.page(TIN_ADVISOR)).text);
    check(
      "with only closed jobs it says so",
      tin.includes("No open jobs") && tin.includes("Show closed jobs (1)"),
      tin,
    );
  },

  "shop-system-says-old-address": async (t, check) => {
    const store = await t.startStore();
    const system = await t.startShopSystem(store.address, {
      stateFile: path.join(work, "address-state.json"),
    });
    const said = async (action, changes) =>
      words((await system.press(action, changes)).text);
    const good = await said("send", { approved: "4800.00" });
    check(
      "start: with an answer, no word about the address",
      good.includes("Saved.") && !good.includes("address may be old"),
      good,
    );
    store.broken = true;
    const answers = [await said("send")];
    store.broken = false;
    const gone = await t.startShopSystem("http://127.0.0.1:9", {
      stateFile: path.join(work, "address-state-2.json"),
    });
    answers.push(words((await gone.press("send")).text));
    check(
      "without a clear answer: the address may be old, and which one",
      answers.every((x) => x.includes("public address may be old")) &&
        answers[0].includes(store.address) &&
        answers[1].includes("http://127.0.0.1:9"),
      answers.join("\n"),
    );
    // What "Send same again" puts back in the form must be good to send.
    const { text } = await system.press("again");
    const approved = text.match(/name="approved" value="([^"]*)"/)?.[1];
    check(
      "a large amount in the form can be sent again",
      (await said("send", { approved })).includes("Saved."),
      approved,
    );
  },

  "refresh-keeps-the-choice": async (t, check) => {
    const { store, list, browser } = await t.openStoreInBrowser();
    const { job, change } = await openJob(t);
    store.loggedIn = MECHANIC;
    const mark = () =>
      browser.run(`document.querySelector("main button").dataset.mine = "1"`);
    const isMarked = () =>
      browser.run(
        `document.querySelector("main button")?.dataset.mine === "1"`,
      );
    const open = async () => {
      await browser.go(`${list}/${job.id}/parts/${PADS}`);
      return browser.until(has("Request this part"));
    };
    let text = await open();
    check("start: a part is open", has("Request this part")(text), text);
    check(
      "the time is shown the way this device writes it",
      /read at \d{1,2}:\d\d/.test(text),
      text,
    );
    await mark();
    const calls = t.shopify.calls;
    store.seen.length = 0;
    await sleep(11_500);
    check(
      "start: the page asked the app twice meanwhile",
      store.seen.length >= 2,
      store.seen.join("\n"),
    );
    check("the refresh does not ask Shopify", t.shopify.calls === calls);
    check("and does not touch the choice", await isMarked());

    store.broken = true;
    text = await browser.until(lacks("46.40"));
    check("no answer from the store: hidden", lacks("46.40")(text), text);
    store.broken = false;
    text = await browser.until(has("46.40"));
    check(
      "with an answer again: the same choice is back",
      has("46.40")(text) && (await isMarked()),
      text,
    );
    store.loggedIn = ADVISOR;
    text = await browser.until(lacks("Mechanic"));
    check(
      "another person of the same shop: the old choice is gone",
      !(await isMarked()) && lacks("Mechanic")(text),
      text,
    );
    store.loggedIn = "";
    text = await browser.until(has("Please log in"));
    check(
      "after a logout elsewhere: cleared",
      has("Please log in")(text) && lacks("46.40")(text),
      text,
    );
    store.loggedIn = MECHANIC;
    text = await open();
    check("start: open again", has("Request this part")(text), text);
    await change({ status: "closed" });
    text = await browser.until(has("closed"));
    check(
      "the job is closed meanwhile: no button any more",
      has("closed")(text) && lacks("Request this part")(text),
      text,
    );
  },

  "list-refresh-does-not-ask-shopify": async (t, check) => {
    const { store, list, browser } = await t.openStoreInBrowser();
    const { job } = await openJob(t);
    store.loggedIn = MECHANIC;
    await browser.go(`${list}/${job.id}/parts`);
    let text = await browser.until(has(PADS));
    check("start: the list is open", has(PADS)(text), text);
    await browser.run(`document.querySelector("main li").dataset.mine = "1"`);
    const calls = t.shopify.calls;
    store.seen.length = 0;
    await sleep(11_500);
    check(
      "two refreshes: Shopify is not asked and the list stays",
      store.seen.length >= 2 &&
        t.shopify.calls === calls &&
        (await browser.run(
          `document.querySelector("main li")?.dataset.mine === "1"`,
        )),
      `${store.seen.length} ${t.shopify.calls - calls}`,
    );
    t.shopify.isDown = true;
    await browser.go(`${list}/${job.id}/parts`);
    text = await browser.until(has("Shopify could not be read"));
    const failedCalls = t.shopify.calls;
    await sleep(6000);
    check(
      "when Shopify is down, only a person asks again",
      has("Shopify could not be read")(text) && t.shopify.calls === failedCalls,
      text,
    );
    t.shopify.isDown = false;
    await browser.run(
      `[...document.querySelectorAll("a")].find((a) => a.textContent === "Read again").click()`,
    );
    text = await browser.until(has(PADS));
    check('"Read again" brings the parts', has(PADS)(text), text);
  },

  "phone-and-tablet": async (t, check) => {
    const { store, list, browser } = await t.openStoreInBrowser();
    const { job } = await openJob(t, {
      work: "Frontbrakesandaverylongwordwithoutanyspacesinitatall".repeat(2),
    });
    store.loggedIn = MECHANIC;
    const look = () =>
      browser.run(`(() => {
        const items = [...document.querySelectorAll("main li")];
        const top = items[0]?.getBoundingClientRect().top;
        const taps = [...document.querySelectorAll("main .button, main li a")];
        return {
          fits: document.documentElement.scrollWidth <= innerWidth,
          columns: items.filter((x) => x.getBoundingClientRect().top === top).length,
          smallest: Math.min(...taps.map((x) => x.getBoundingClientRect().height)),
        };
      })()`);
    for (const [what, width, height, columns] of [
      ["phone", 360, 740, 1],
      ["tablet", 820, 1180, 2],
    ]) {
      await browser.size(width, height);
      await browser.go(`${list}/${job.id}/parts`);
      await browser.until(has(PADS));
      const parts = await look();
      check(
        `${what}: the list has ${columns} column(s), fits, and is easy to tap`,
        parts.fits && parts.columns === columns && parts.smallest >= 44,
        plain(parts),
      );
      await browser.go(`${list}/${job.id}/parts/${PADS}`);
      await browser.until(has("Request this part"));
      const one = await look();
      check(
        `${what}: one part fits, and its button is easy to tap`,
        one.fits && one.smallest >= 44,
        plain(one),
      );
      await browser.go(`${list}/${job.id}`);
      await browser.until(has("Add a part"));
      check(`${what}: the job fits`, (await look()).fits);
    }

    // The whole way, by hand, with a double tap at the end.
    await browser.size(360, 740);
    const tap = (words) =>
      browser.run(
        `[...document.querySelectorAll("main a, main button")].find((x) => x.textContent.includes(${JSON.stringify(words)})).click()`,
      );
    await browser.go(list);
    await browser.until(has("4127"));
    await tap("4127");
    await browser.until(has("Add a part"));
    await tap("Add a part");
    await browser.until(has(PADS));
    await tap(PADS);
    await browser.until(has("Request this part"));
    await browser.run(
      `(() => { const b = document.querySelector("main button"); b.click(); b.click(); })()`,
    );
    const text = await browser.until(has("Requested parts"));
    check(
      "by hand: back on the job, with the part listed once",
      text.split("Front Brake Pad Set").length === 2 &&
        (await browser.run("location.pathname")).endsWith(`/${job.id}`) &&
        (await t.requests()).length === 1,
      text,
    );
    check(
      "by hand: the press came from our own page",
      store.seen.some((x) => x.startsWith("POST ")),
    );
  },

  "clear-jobs-with-requests": async (t, check) => {
    const { db } = t;
    const { job, press, code } = await openJob(t);
    let other = await openJob(t, { repairOrderNumber: "4128" });
    let lines = [];
    const clear = async (answer) => {
      lines = [];
      return clearJobs(db, {
        remove: answer !== undefined,
        log: (x) => lines.push(x),
        ask: async (question) => {
          lines.push(question);
          return typeof answer === "function" ? answer() : answer;
        },
      }).catch((error) => `stopped: ${error.message}`);
    };
    await press(MECHANIC, PADS, await code(MECHANIC, PADS));
    await db.partRequest.updateMany({ data: { status: "stopped" } });
    await press(MECHANIC, PADS, await code(MECHANIC, PADS));
    const all = async () =>
      `${await db.job.count()} jobs, ${await db.partRequest.count()} requests`;
    const full = "2 jobs, 2 requests";
    check("start: two jobs, two requests", (await all()) === full);

    await clear();
    check(
      "listing shows how many requests, and deletes nothing",
      /Requests never sent for ordering: 2/.test(lines.join("\n")) &&
        (await all()) === full,
      lines.join("\n"),
    );
    await clear("no");
    check(
      "the question names the requests too",
      /2 job\(s\) and 2 request\(s\)/.test(lines.join("\n")) &&
        (await all()) === full,
      lines.join("\n"),
    );

    const [, request] = await t.requests(); // the open one
    const keeps = async (what) => {
      await clear();
      const said = lines.join("\n");
      check(
        `${what} keeps its job, and only that one`,
        said.includes("Kept: 1 job(s).") &&
          said.includes("Together: 1 job(s).") &&
          said.indexOf("4127") < said.indexOf("Can be cleared:") &&
          said.indexOf("4128") > said.indexOf("Can be cleared:") &&
          (await all()) === full,
        said,
      );
    };
    const setStatus = (status) =>
      db.partRequest.update({ where: { id: request.id }, data: { status } });
    for (const status of ["ordering", "ordered", "needs_person"]) {
      await setStatus(status);
      await keeps(`a request that is "${status}"`);
    }
    await setStatus("stopped");
    for (const [what, column] of [
      [
        "a foreign key",
        `"forRequest" TEXT REFERENCES "PartRequest"("id") ON DELETE CASCADE`,
      ],
      ["a column with no foreign key", `"partRequestId" TEXT`],
    ]) {
      const name = column.match(/"(\w+)"/)[1];
      await db.$executeRawUnsafe(`CREATE TABLE "Later" (${column})`);
      await db.$executeRaw`INSERT INTO "Later" VALUES (NULL)`;
      await clear();
      check(
        `${what}: a row with no request keeps nothing`,
        lines.join("\n").includes("Together: 2 job(s)."),
      );
      await db.$executeRawUnsafe(
        `UPDATE "Later" SET "${name}" = '${request.id}'`,
      );
      await keeps(`${what}: a request with an order`);
      await db.$executeRaw`DROP TABLE "Later"`;
    }
    await db.orderRequest.create({
      data: {
        id: "stopped-order",
        shop: "s",
        variantId: "v",
        locationId: "l",
        locationName: "n",
        status: "failed",
        partRequestId: request.id,
        companyLocationId: "c",
        companyContactId: "c",
        priceCents: 1,
        poNumber: "RO-1",
        vehicle: "v",
      },
    });
    await keeps("a stopped request with an order row");
    check(
      "clearing deletes the other job, and nothing of the kept one",
      (await clear("1")) === 1 &&
        (await all()) === "1 jobs, 2 requests" &&
        (await db.orderRequest.count()) === 1,
      await all(),
    );
    await db.orderRequest.deleteMany();
    other = await openJob(t, { repairOrderNumber: "4128" });

    const late = await clear(async () => {
      await other.press(MECHANIC, HOSE, await other.code(MECHANIC, HOSE));
      return "2";
    });
    check(
      "a request added while it asks: nothing is deleted",
      String(late).includes("changed meanwhile") &&
        (await all()) === "2 jobs, 3 requests",
      late,
    );
    const ordering = await clear(async () => {
      await db.partRequest.update({
        where: { id: request.id },
        data: { status: "ordering" },
      });
      return "2";
    });
    check(
      "a request sent for ordering while it asks: nothing is deleted",
      String(ordering).includes("just sent for ordering") &&
        (await all()) === "2 jobs, 3 requests",
      ordering,
    );
    await db.partRequest.update({
      where: { id: request.id },
      data: { status: "stopped" },
    });
    const done = await clear("2");
    check(
      "the right number deletes the jobs and their requests",
      done === 2 && (await all()) === "0 jobs, 0 requests",
      `${done} ${await all()}`,
    );
    check(
      "and nothing else",
      (await db.shop.count()) === 2 && (await db.shopPerson.count()) === 3,
    );
    check(
      "the job is really gone",
      !(await db.job.findUnique({ where: { id: job.id } })),
    );
  },

  "price-text-script": async (t, check) => {
    const lines = [];
    const gql = async (query, variables) =>
      (await (await t.shopify.admin.graphql(query, { variables })).json()).data;
    await showPriceText(gql, t.db, (x) => lines.push(x));
    const text = lines.join("\n");
    for (const [sku, price] of [
      ["MW-1175F", "20.825"],
      ["MW-1186K", "12.5375"],
      ["MW-1197P", "39.3125"],
      ["MW-1962F", "40.375"],
    ])
      check(
        `${sku}: the exact text "${price}" and what the app makes of it`,
        new RegExp(`${sku}.*"${price}".*Price needs checking`).test(text),
        text,
      );
    lines.length = 0;
    t.shopify.parts[HOSE].prices[TIN] = "20.83";
    await showPriceText(gql, t.db, (x) => lines.push(x));
    check(
      "a whole price is shown as it is",
      /MW-1175F.*"20\.83".*\$20\.83/.test(lines.join("\n")),
      lines.join("\n"),
    );
    check(
      "it saves nothing",
      (await t.requests()).length === 0 && VIN.length === 17,
    );
  },
};

await runTests(tests);
