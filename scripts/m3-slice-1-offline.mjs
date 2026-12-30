// M3 slice 1, offline tests: the link and the car owner's yes.
//   node scripts/m3-slice-1-offline.mjs <folder with initdb and pg_ctl> [test names]
//
// The app is its own program, so two phones can ask two of them at once. Shopify
// is the invented one, and it keeps every word that the app sends.
import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { ownerPrice } from "../app/offers.server.mjs";
import { handleOwnerPage } from "../app/owner-page.server.mjs";
import { SHOP } from "./b2b-order-test.mjs";
import { migrate } from "./local-postgres.mjs";
import { CARS } from "./m1-parts.mjs";
import { clearJobs } from "./m2-clear-jobs.mjs";
import {
  ADVISOR,
  CEDAR,
  MECHANIC,
  ROOT,
  STRANGER,
  TIN,
  TIN_ADVISOR,
  VIN,
  admin,
  base,
  contactOf,
  has,
  message,
  phoneRequest,
  plain,
  run,
  runTests,
  same,
  sleep,
  work,
} from "./m2-offline-kit.mjs";
import {
  cardSays,
  PADS,
  SENSOR,
  codeIn,
  expectOrders,
  linkIn,
  openShop,
  placeOf,
  requestPart,
  words,
} from "./m2-order-kit.mjs";
import { markup } from "./m3-markup.mjs";
import { openBrowser } from "./small-browser.mjs";

const SAVED = "Your answer is saved. The shop will take it from here.";
const CHANGED = "The total has changed. Please check it and answer again.";
const NAME = "Avery Fields"; // an invented car owner

async function wait(look, ms = 10_000) {
  const end = Date.now() + ms;
  let value = await look();
  while (!value && Date.now() < end) {
    await sleep(40);
    value = await look();
  }
  return value;
}
/** Opens the link and answers with the total that it shows. */
async function tap(on, code, answer = "yes", changes = {}) {
  const { totalCents } = await on.link(code);
  return on.link(code, { answer, name: NAME, totalCents, ...changes });
}
const expire = (t, r) =>
  t.db.offer.updateMany({
    where: { partRequestId: r.request.id },
    data: { expiresAt: new Date(Date.now() - 1000) },
  });
/** A second requested part on the same job. */
async function alsoRequest(t, app, first, sku) {
  const place = `/${first.job.id}/parts/${sku}`;
  const { text } = await app.visit(MECHANIC, place);
  await app.visit(MECHANIC, place, { code: codeIn(text) });
  const request = await t.db.partRequest.findFirstOrThrow({
    where: { jobId: first.job.id, sku, status: "started" },
  });
  const own = (action) => `/${first.job.id}/requests/${request.id}/${action}`;
  return {
    job: first.job,
    request,
    page: first.page,
    place: own,
    async send(by = MECHANIC, labor = "0.00") {
      const { text: form } = await app.visit(by, own("send"));
      const answer = await app.visit(by, own("send"), {
        code: codeIn(form) ?? "",
        labor,
      });
      return { ...answer, link: linkIn(answer.text) };
    },
    now: () =>
      t.db.partRequest.findUniqueOrThrow({
        where: { id: request.id },
        include: { phoneYes: true, orderRequest: true, offer: true },
      }),
  };
}
const answers = (t) => t.db.offer.count({ where: { answer: { not: null } } });
const screen = async (system) => words(await system.jobs());

/** The tap against something else, on two programs, close to the same moment. */
async function raceTap(
  t,
  w,
  check,
  rival,
  { rounds = 14, finish = false, step = 3 } = {},
) {
  const [a, b] = [
    await w.app("A", { isIdle: true }),
    await w.app("B", { isIdle: true }),
  ];
  let lead = 0; // milliseconds that the tap waits
  let wrong = "";
  const won = { tap: 0, rival: 0 };
  const ordered = [];
  for (let i = 0; i < rounds; i++) {
    const r = await requestPart(t, a);
    const { link } = await r.send();
    const [mine, theirs] = i % 2 ? [a, b] : [b, a];
    const act = await rival.prepare(r, theirs, link);
    const { totalCents } = await mine.link(link);
    if ((await r.now()).status !== "sent") wrong ||= "start: not sent";
    const [said, other] = await Promise.all([
      sleep(Math.max(0, lead)).then(() =>
        mine.link(link, { answer: "yes", name: NAME, totalCents }),
      ),
      sleep(Math.max(0, -lead)).then(act),
    ]);
    const now = await r.now();
    const offers = await r.offers();
    const isTap = offers.some(
      (o) => o.answeredHow === "link" && o.answeredName === NAME,
    );
    won[isTap ? "tap" : "rival"]++;
    lead += isTap ? step : -step;
    const isRight =
      offers.filter((o) => o.answer).length <= 1 &&
      Boolean(now.orderRequest) === offers.some((o) => o.answer === "yes") &&
      (isTap ? now.status === "ordering" : rival.isWon(now, offers)) &&
      (said.answer === "yes") ===
        offers.some((o) => o.id === offers[0].id && o.answer === "yes") &&
      (rival.isTold?.(other, isTap) ?? true);
    if (!isRight)
      wrong ||= `round ${i}: ${plain([now, offers, said, other?.text && words(other.text)])}`;
    if (now.orderRequest) ordered.push(r);
  }
  check("only one of the two counts, in every round", !wrong, wrong);
  check(
    "start: both really won some rounds",
    won.tap >= 2 && won.rival >= 2,
    plain(won),
  );
  check(
    "one order row for each yes, and no other",
    (await t.db.orderRequest.count()) === ordered.length,
  );
  if (!finish) return;
  await a.stop();
  await b.stop();
  const app = await w.app("C");
  await app.continue();
  check("all orders finish", await w.settled(3000), w.lines.join("\n"));
  await expectOrders(t, w, check, ordered);
}

const tests = {
  "the-price-and-the-total": async (t, check) => {
    for (const [cents, bps, expected] of [
      [3500, 4000, 4900],
      [4930, 3500, 6656], // 6655.5: half a cent goes up
      [4640, 4000, 6496],
      [1, 4999, 1],
      [1, 5000, 2],
      [3500, 0, 3500],
    ])
      check(
        `${cents} cents with ${bps} basis points is ${expected}`,
        ownerPrice(cents, bps) === expected,
        ownerPrice(cents, bps),
      );
    const w = await openShop(t);
    const app = await w.app();
    const plainOne = await requestPart(t, app, { sku: SENSOR });
    const labor = await requestPart(t, app, { sku: SENSOR });
    const tin = await requestPart(t, app, { shopId: TIN, who: TIN_ADVISOR });
    check(
      "start: three requests, and no offer",
      (await t.db.offer.count()) === 0,
    );
    const sent = await plainOne.send(MECHANIC);
    const withLabor = await labor.send(ADVISOR, "60.00");
    const tins = await tin.send(TIN_ADVISOR);
    for (const [what, answer, part, work_, total] of [
      ["35.00 becomes 49.00, 462.00 becomes 511.00", sent, 4900, 0, 51100],
      ["with 60.00 of labor: 571.00", withLabor, 4900, 6000, 57100],
      ["Tin Lantern's own markup, half a cent up", tins, 6656, 0, 52856],
    ]) {
      const page = await app.link(answer.link);
      check(
        what,
        page.partCents === part &&
          page.laborCents === work_ &&
          page.totalCents === total,
        page.text + words(answer.text),
      );
    }
    const text = words(withLabor.text);
    check(
      "the screen: the text message, not sent, and every price",
      text.includes("Nothing was sent") &&
        text.includes("Cedar Street Auto") &&
        text.includes("2019 Alder Crossing") &&
        text.includes("https://example.com/approve#") &&
        text.includes("$49.00") &&
        text.includes("$60.00") &&
        text.includes("$571.00"),
      text,
    );
    const [offer] = await labor.offers();
    check(
      "everything is saved, in whole cents, for 24 hours",
      offer.shopPriceCents === 3500 &&
        offer.markupBps === 4000 &&
        offer.ownerPriceCents === 4900 &&
        offer.laborCents === 6000 &&
        offer.answer === null &&
        Math.abs(offer.expiresAt - Date.now() - 24 * 3_600_000) < 20_000,
      plain(offer),
    );
    await t.db.shop.update({
      where: { id: CEDAR },
      data: { markupBps: 9000 },
    });
    const later = await app.link(sent.link);
    check(
      "a later markup does not touch the link",
      later.partCents === 4900 && later.totalCents === 51100,
      later.text,
    );
    await t.db.shop.update({
      where: { id: CEDAR },
      data: { markupBps: 4000 },
    });

    // The price is read again at the press.
    const other = await requestPart(t, app);
    const prices = { [placeOf(CEDAR)]: "40.0", [placeOf(TIN)]: "49.3" };
    await w.set({ sku: PADS, prices });
    const fresh = await other.send();
    check(
      "the shop's price is read again when it is sent",
      (await app.link(fresh.link)).partCents === 5600 &&
        (await other.now()).priceCents === 4000,
      plain(await other.now()),
    );
    await w.set({ sku: PADS, prices: { ...prices, [placeOf(CEDAR)]: "46.4" } });
  },

  "what-cannot-be-sent": async (t, check) => {
    const w = await openShop(t);
    const app = await w.app();
    const r = await requestPart(t, app);
    const nothing = async (what, answer, said) =>
      check(
        `not sent: ${what}`,
        !answer.link &&
          words(answer.text).includes(said) &&
          (await r.now()).status === "started" &&
          (await r.offers()).length === 0,
        words(answer.text),
      );
    for (const labor of ["abc", "-1", "1.234", "1.5", "20000.00", "1e3", " "])
      await nothing(`labor "${labor}"`, await r.send(MECHANIC, labor), "labor");
    await w.set({ sku: PADS, main: 0 });
    await nothing("sold out", await r.send(), "Sold out");
    await w.set({ sku: PADS, main: 8, prices: { [placeOf(CEDAR)]: "46.401" } });
    await nothing("no clear price", await r.send(), "not clear");
    await w.set({
      sku: PADS,
      prices: { [placeOf(CEDAR)]: "46.4", [placeOf(TIN)]: "49.3" },
    });
    await w.set({ isDown: true });
    await nothing("Shopify is silent", await r.send(), "could not be read");
    await w.set({ isDown: false });
    for (const [what, data, back] of [
      ["no markup", { markupBps: null }, { markupBps: 4000 }],
      [
        "nobody to order for",
        { companyContactId: null },
        { companyContactId: contactOf(CEDAR) },
      ],
    ]) {
      await t.db.shop.update({ where: { id: CEDAR }, data });
      await nothing(what, await r.send(), "not set up");
      const yes = await app.visit(ADVISOR, r.place("yes"));
      check(`and no phone yes: ${what}`, !codeIn(yes.text), words(yes.text));
      await t.db.shop.update({ where: { id: CEDAR }, data: back });
    }
    const code = await r.code(MECHANIC, "send");
    const removeCode = await r.code(MECHANIC, "remove");
    for (const [what, who, form, options] of [
      ["another shop's advisor", TIN_ADVISOR, { code }],
      ["a stranger", STRANGER, { code }],
      ["nobody", "", { code }],
      ["no code", MECHANIC, {}],
      ["another login's code", ADVISOR, { code }],
      ["the remove button's code", MECHANIC, { code: removeCode }],
      ["not signed by Shopify", MECHANIC, { code }, { key: "x" }],
    ]) {
      const answer = await app.visit(
        who,
        r.place("send"),
        { labor: "0", ...form },
        options,
      );
      check(
        `refused: ${what}`,
        !linkIn(answer.text) && (await r.now()).status === "started",
        words(answer.text),
      );
    }
    const good = await r.send(MECHANIC, "0");
    check("start: a good press does send", Boolean(good.link), good.text);
  },

  "a-tap-makes-one-order": async (t, check) => {
    const w = await openShop(t);
    const app = await w.app();
    const r = await requestPart(t, app, { sku: SENSOR });
    const { link } = await r.send(MECHANIC, "60.00");
    const waiting = await r.page(MECHANIC);
    check(
      "the job waits for the car owner, and says until when",
      cardSays(
        waiting,
        "Waiting for the car owner",
        "The link works until 20",
      ) &&
        waiting.includes("Approved so far $462.00") &&
        waiting.includes("$49.00") &&
        waiting.includes("$60.00"),
      waiting,
    );
    for (let i = 0; i < 4; i++) await app.link(link);
    check(
      "opening the link answers nothing",
      (await r.now()).status === "sent" && (await answers(t)) === 0,
    );
    const noName = await tap(app, link, "yes", { name: "  " });
    const longName = await tap(app, link, "yes", { name: "x".repeat(101) });
    const odd = await tap(app, link, "maybe");
    const noTotal = await tap(app, link, "yes", { totalCents: undefined });
    const textTotal = await tap(app, link, "yes", { totalCents: "57100" });
    check(
      "no name, a far too long one, another word, or no total: nothing saved",
      [noName, longName, odd, noTotal, textTotal].every(
        (x) => x.status === 400,
      ) && (await answers(t)) === 0,
      noName.text,
    );
    const from = Date.now();
    const said = await tap(app, link);
    const now = await r.now();
    check(
      "the tap is saved with the name, the time and the exact total",
      said.message === SAVED &&
        now.offer.answer === "yes" &&
        now.offer.answeredHow === "link" &&
        now.offer.answeredName === NAME &&
        now.offer.answeredTotalCents === 57100 &&
        Math.abs(now.offer.answeredAt - from) < 5000,
      said.text + plain(now),
    );
    check(
      "the page never says ordered",
      !/order(ed|ing)\b/i.test(said.message),
      said.message,
    );
    check("the order finishes", await w.settled(), w.lines.join("\n"));
    const [order] = await expectOrders(t, w, check, [r]);
    check(
      "the shop pays its own price",
      order.lineItems.nodes[0].originalUnitPriceSet.shopMoney.amount === "35.0",
      plain(order.lineItems),
    );
    const again = await tap(app, link, "no");
    check(
      "later the link shows the saved answer, and a no changes nothing",
      again.answer === "yes" &&
        again.message === SAVED &&
        again.totalCents === 57100 &&
        (await r.now()).offer.answer === "yes",
      again.text,
    );
    const done = await r.page(ADVISOR);
    check(
      "the job: the new approved total, the order, and who said yes",
      done.includes("Approved so far $571.00") &&
        cardSays(done, "Ordered", "Order #") &&
        done.includes(`Yes by link, name typed: ${NAME}`),
      done,
    );
    const list = words((await app.visit(ADVISOR, "")).text);
    check(
      "the list of jobs has the new total too",
      list.includes("Approved $571.00"),
      list,
    );

    // The proof that slice 4 of M2 asked for.
    const asked = (await w.fake("ASKED")).join("\n");
    check(
      "start: Shopify got the order's words",
      asked.includes("CompleteDraft") && asked.includes("Alder Crossing"),
    );
    check(
      "no car owner's price, labor, total, name or link ever gets to Shopify",
      !/49\.0|4900|60\.0|6000|571|57100|462|46200|markup|labor/i.test(
        asked.replaceAll(/gid:[^"]*|req-[\w-]+|20\d\d-[\d:.TZ-]+/g, ""),
      ) &&
        !asked.includes(NAME) &&
        !asked.includes(link),
      asked.slice(0, 3000),
    );
  },

  "what-the-link-page-receives": async (t, check) => {
    const w = await openShop(t);
    const app = await w.app();
    const r = await requestPart(t, app, { repairOrderNumber: "4127" });
    const { link } = await r.send(MECHANIC, "60.00");
    const page = await app.link(link);
    const { status, text, ...body } = page;
    check(
      "exactly these fields",
      status === 200 &&
        Object.keys(body).sort().join() ===
          "approvedCents,hasPhoto,laborCents,message,note,part,partCents,repairOrderNumber,shopName,state,totalCents,vehicle",
      text,
    );
    check(
      "the right values",
      body.shopName === "Cedar Street Auto" &&
        body.vehicle === "2019 Alder Crossing" &&
        body.repairOrderNumber === "4127" &&
        body.part === "Front Brake Pad Set",
      text,
    );
    const shell = await fetch(`${app.url}/approve`);
    const html = await shell.text();
    const answered = await tap(app, link);
    const hidden = [VIN, "4640", "46.40", "4000", "Millrace", PADS, "gid:"];
    const about = [text, html, answered.text];
    check(
      "never the shop's price, the markup, the VIN, the stock or the SKU",
      !about.some((x) => hidden.some((h) => x.includes(h))) &&
        !/stock|markup|available/i.test(about.join()),
      about.join("\n"),
    );
    check(
      "the page itself: no cache, no address sent on, its own scripts only",
      shell.status === 200 &&
        shell.headers.get("Cache-Control") === "no-store" &&
        /no-referrer|same-origin/.test(shell.headers.get("Referrer-Policy")) &&
        /default-src 'none'/.test(shell.headers.get("Content-Security-Policy")),
    );
    await w.settled();
    // Every table, every word the app wrote, and every word to Shopify.
    const tables = await t.db.$queryRaw`
      SELECT table_name::text AS "name" FROM information_schema.tables
      WHERE table_schema = 'public'`;
    let everything = "";
    for (const { name } of tables)
      everything += plain(
        await t.db.$queryRawUnsafe(`SELECT x::text FROM "${name}" x`),
      );
    check(
      "start: the tables were read",
      everything.includes("Front Brake Pad Set") && everything.includes(NAME),
    );
    check(
      "the link's code is in no table, no log and not at Shopify",
      !everything.includes(link) &&
        !w.lines.join("\n").includes(link) &&
        !(await w.fake("ASKED")).join().includes(link),
    );

    for (const [what, request] of [
      ["another website", { Origin: "https://elsewhere.example" }],
      ["no origin", {}],
    ]) {
      const { body: sent } = phoneRequest("https://example.com", link);
      const answer = await handleOwnerPage(
        { db: t.db, startOrder: () => {}, appUrl: "https://example.com" },
        new Request("https://example.com/approve", {
          method: "POST",
          headers: request,
          body: sent,
          duplex: "half",
        }),
      );
      check(`refused: ${what}`, answer.status === 403);
    }
    for (const code of ["", "x".repeat(43), 5, null, link.slice(1), [link]]) {
      const answer = await app.link(code);
      check(
        `a wrong code (${plain(code)?.slice(0, 12)}) shows nothing`,
        answer.status === 404 && !answer.shopName,
        answer.text,
      );
    }
  },

  // ---- one answer counts ----

  "two-phones-yes-and-yes": async (t, check) => {
    const w = await openShop(t, { main: 60 });
    const [a, b] = [await w.app("A"), await w.app("B")];
    let wrong = "";
    const requests = [];
    for (let i = 0; i < 8; i++) {
      const r = await requestPart(t, a);
      requests.push(r);
      const { link } = await r.send();
      const { totalCents } = await a.link(link);
      if ((await r.now()).offer.answer) wrong ||= "start: answered too early";
      const both = await Promise.all(
        [
          [a, "Avery Fields"],
          [b, "Jordan Fields"],
          [a, "Avery Fields"],
        ].map(([on, name]) =>
          on.link(link, { answer: "yes", name, totalCents }),
        ),
      );
      if (!both.every((x) => x.answer === "yes" && x.message === SAVED))
        wrong ||= both.map((x) => x.text).join("\n");
    }
    check("every phone is told that the answer is saved", !wrong, wrong);
    check(
      "one saved answer and one order row for each link",
      (await answers(t)) === 8 && (await t.db.orderRequest.count()) === 8,
    );
    check("all finish", await w.settled(1500), w.lines.join("\n"));
    await expectOrders(t, w, check, requests);
  },

  "two-phones-yes-and-no": async (t, check) => {
    const w = await openShop(t, { main: 60 });
    await raceTap(
      t,
      w,
      check,
      {
        prepare: async (r, on, link) => {
          const { totalCents } = await on.link(link);
          return () =>
            on.link(link, { answer: "no", name: "Jordan Fields", totalCents });
        },
        isWon: (now, [o]) => now.status === "declined" && o.answer === "no",
        isTold: (other, isTap) => other.answer === (isTap ? "yes" : "no"),
      },
      { finish: true },
    );
  },

  "a-tap-and-a-phone-yes": async (t, check) => {
    const w = await openShop(t, { main: 60 });
    await raceTap(
      t,
      w,
      check,
      {
        prepare: async (r, on) => {
          const code = await r.code(ADVISOR, "yes", on);
          return () => r.press(ADVISOR, "yes", { code, name: "Dana" }, on);
        },
        isWon: (now, [o]) =>
          now.status === "ordering" &&
          now.phoneYes?.name === "Dana" &&
          o.answeredHow === "phone",
        isTold: (other, isTap) =>
          words(other.text).includes(isTap ? "already recorded" : "Saved"),
      },
      { finish: true },
    );
    check(
      "a phone yes is there only where it counted",
      (await t.db.phoneYes.count()) ===
        (await t.db.offer.count({ where: { answeredHow: "phone" } })),
    );
  },

  "a-tap-and-a-new-link": async (t, check) => {
    const w = await openShop(t);
    // Making a link first reads Shopify, so the tap must wait longer.
    const slower = { rounds: 20, step: 15 };
    const newLink = {
      prepare: async (r, on) => {
        const code = await r.code(ADVISOR, "send", on);
        return () => r.press(ADVISOR, "send", { code, labor: "0.00" }, on);
      },
      isWon: (now, offers) =>
        now.status === "sent" &&
        offers.length === 2 &&
        now.offerId === offers[1].id &&
        !offers.some((o) => o.answer),
      isTold: (other, isTap) => Boolean(linkIn(other.text)) === !isTap,
    };
    await raceTap(t, w, check, newLink, slower);
  },

  "a-tap-and-a-removal": async (t, check) => {
    const w = await openShop(t);
    await raceTap(t, w, check, {
      prepare: async (r, on) => {
        const code = await r.code(MECHANIC, "remove", on);
        return () => r.press(MECHANIC, "remove", { code }, on);
      },
      isWon: (now) => now.status === "removed",
      isTold: (other, isTap) =>
        words(other.text).includes("The part was removed") === !isTap,
    });
  },

  "a-tap-and-a-closing-job": async (t, check) => {
    const w = await openShop(t);
    await raceTap(t, w, check, {
      prepare: async (r) => r.close,
      isWon: (now) => now.status === "withdrawn",
    });
  },

  "a-tap-and-the-expiry": async (t, check) => {
    const w = await openShop(t);
    // The link ends 120 ms after the round starts. The tap comes around then.
    const app = await w.app("A", { isIdle: true });
    const seen = { yes: 0, over: 0 };
    let wrong = "";
    let at = 100;
    for (let i = 0; i < 16; i++) {
      const r = await requestPart(t, app);
      const { link } = await r.send();
      const { totalCents } = await app.link(link);
      const end = Date.now() + 120;
      await t.db.offer.updateMany({
        where: { partRequestId: r.request.id },
        data: { expiresAt: new Date(end) },
      });
      await sleep(Math.max(0, end - 120 + at - Date.now()));
      const tappedAt = Date.now();
      const said = await app.link(link, {
        answer: "yes",
        name: NAME,
        totalCents,
      });
      const now = await r.now();
      const isYes = now.offer.answer === "yes";
      seen[isYes ? "yes" : "over"]++;
      at += isYes ? 12 : -12;
      if (
        isYes !== (said.answer === "yes") ||
        isYes !== Boolean(now.orderRequest) ||
        // A tap that only starts after the end never counts.
        (isYes && tappedAt >= end) ||
        (!isYes && (said.status !== 410 || Date.now() < end))
      )
        wrong ||= said.text + plain(now);
    }
    check("a yes counts only before the end, in every round", !wrong, wrong);
    check(
      "start: some were in time, and some too late",
      seen.yes >= 2 && seen.over >= 2,
      plain(seen),
    );
  },

  "no-answer-no-order": async (t, check) => {
    const w = await openShop(t);
    const app = await w.app();
    const gone = async (what, r, link, said, status) => {
      const answer = await tap(app, link, "yes", { totalCents: 52696 });
      const now = await r.now();
      check(
        `${what}: the link says so, and shows no price`,
        answer.status === 410 &&
          answer.text.includes(said) &&
          answer.partCents === undefined,
        answer.text,
      );
      check(
        `${what}: nothing is saved or ordered`,
        now.status === status && !now.orderRequest && !now.offer?.answer,
        plain(now),
      );
    };
    const no = await requestPart(t, app);
    const noSent = await no.send();
    const said = await tap(app, noSent.link, "no");
    const after = await no.now();
    check(
      "a no is saved, with the total on the screen, and orders nothing",
      said.message === SAVED &&
        after.status === "declined" &&
        after.offer.answer === "no" &&
        after.offer.answeredTotalCents === 52696 &&
        !after.orderRequest,
      said.text + plain(after),
    );
    const page = await no.page(ADVISOR);
    check(
      "the job says no, and the approved total stays",
      page.includes("The car owner said no") &&
        page.includes("Approved so far $462.00") &&
        !page.includes("Record phone yes"),
      page,
    );
    const again = await no.ask();
    check(
      "after a no, the part can be requested again",
      again.id !== no.request.id,
    );

    const late = await requestPart(t, app);
    const lateSent = await late.send();
    const code = await late.code(ADVISOR, "yes");
    await expire(t, late);
    await gone("expired", late, lateSent.link, "expired", "sent");
    const press = await late.press(ADVISOR, "yes", { code, name: "Dana" });
    check(
      "expired: a phone yes with its price is refused too",
      !(await late.now()).phoneYes && !words(press.text).includes("Saved"),
      words(press.text),
    );
    const latePage = await late.page(ADVISOR);
    check(
      "the job says that it expired",
      latePage.includes("The link expired without an answer") &&
        (await late.now()).status === "expired",
      latePage,
    );
    check(
      "after the expiry, the part can be requested again",
      (await late.ask()).id !== late.request.id,
    );

    // Nobody looked at the job after the link expired.
    const unseen = await requestPart(t, app);
    await unseen.send();
    await expire(t, unseen);
    check(
      "an expired request that nobody looked at does not block a new one",
      (await unseen.ask()).id !== unseen.request.id,
    );

    const replaced = await requestPart(t, app);
    const first = await replaced.send();
    const second = await replaced.send(ADVISOR, "10.00");
    check(
      "start: a second link with another price",
      Boolean(second.link) && second.link !== first.link,
    );
    await gone("replaced", replaced, first.link, "newer", "sent");
    check(
      "the new link works",
      (await tap(app, second.link)).totalCents === 46200 + 6496 + 1000,
    );
    const removed = await requestPart(t, app);
    const removedSent = await removed.send();
    await removed.press(ADVISOR, "remove", {
      code: await removed.code(ADVISOR, "remove"),
    });
    await gone("removed", removed, removedSent.link, "ended", "removed");
    const closed = await requestPart(t, app);
    const closedSent = await closed.send();
    await closed.close();
    await gone("job closed", closed, closedSent.link, "ended", "withdrawn");
    await w.settled();
    await expectOrders(t, w, check, [replaced]);
  },

  "killed-right-after-the-tap": async (t, check) => {
    const w = await openShop(t);
    const a = await w.app("A", { killAt: "before:Preflight" });
    const r = await requestPart(t, a);
    const { link } = await r.send();
    await tap(a, link);
    await Promise.race([a.ended, sleep(15_000)]);
    check(
      "start: the yes was saved, the app was killed, and nothing was ordered",
      a.seen.killed === "before:Preflight" &&
        (await r.now()).status === "ordering" &&
        (await w.state()).made.length === 0,
      plain(a.seen),
    );
    const b = await w.app("B");
    w.helper(b);
    check("another one finishes it", await w.settled(900), w.lines.join("\n"));
    await expectOrders(t, w, check, [r]);
  },

  // ---- the total ----

  "two-parts-on-one-job": async (t, check) => {
    const w = await openShop(t);
    const app = await w.app();
    const pads = await requestPart(t, app);
    const sensor = await alsoRequest(t, app, pads, SENSOR);
    const one = await pads.send();
    const two = await sensor.send(ADVISOR, "60.00");
    const before = await app.link(two.link);
    check(
      "start: both are sent, and each counts from 462.00",
      (await app.link(one.link)).totalCents === 52696 &&
        before.totalCents === 57100,
      before.text,
    );
    await tap(app, one.link);
    const after = await app.link(two.link);
    check(
      "after a yes to the first, the second shows the new total",
      after.totalCents === 63596 &&
        after.partCents === 4900 &&
        after.laborCents === 6000,
      after.text,
    );
    for (const answer of ["yes", "no"]) {
      const old = await app.link(two.link, {
        answer,
        name: NAME,
        totalCents: 57100,
      });
      check(
        `a ${answer} with the old total saves nothing, and shows the new one`,
        old.status === 409 &&
          old.message === CHANGED &&
          old.totalCents === 63596 &&
          !old.answer &&
          (await sensor.now()).status === "sent" &&
          !(await sensor.now()).orderRequest,
        old.text,
      );
    }
    const said = await tap(app, two.link);
    const now = await sensor.now();
    check(
      "the same link takes the yes to the new total, and that is saved",
      said.message === SAVED && now.offer.answeredTotalCents === 63596,
      plain(now),
    );
    check("both finish", await w.settled(), w.lines.join("\n"));
    await expectOrders(t, w, check, [pads, sensor]);
    const page = await pads.page(ADVISOR);
    check("both count", page.includes("Approved so far $635.96"), page);
  },

  "two-yeses-on-one-job-at-the-same-moment": async (t, check) => {
    const w = await openShop(t, { main: 60 });
    const [a, b] = [
      await w.app("A", { isIdle: true }),
      await w.app("B", { isIdle: true }),
    ];
    let wrong = "";
    for (let i = 0; i < 12; i++) {
      const pads = await requestPart(t, a);
      const sensor = await alsoRequest(t, a, pads, SENSOR);
      const links = [(await pads.send()).link, (await sensor.send()).link];
      const totals = [
        (await a.link(links[0])).totalCents,
        (await b.link(links[1])).totalCents,
      ];
      if (!same(totals, [52696, 51100])) wrong ||= plain(totals);
      const said = await Promise.all(
        [a, b].map((on, n) =>
          on.link(links[n], {
            answer: "yes",
            name: NAME,
            totalCents: totals[n],
          }),
        ),
      );
      const saved = said.filter((x) => x.message === SAVED);
      const changed = said.filter((x) => x.message === CHANGED);
      if (
        saved.length !== 1 ||
        changed.length !== 1 ||
        changed[0].totalCents !== 57596
      )
        wrong ||= said.map((x) => x.text).join("\n");
      const left = said.indexOf(changed[0]);
      await tap(a, links[left]);
      const rows = [await pads.now(), await sensor.now()];
      const answered = rows.map((x) => x.offer.answeredTotalCents);
      if (
        !rows.every((x) => x.status === "ordering" && x.orderRequest) ||
        Math.max(...answered) !== 57596 ||
        !answered.includes(totals[1 - left])
      )
        wrong ||= plain(rows);
      const page = await pads.page(ADVISOR);
      if (!page.includes("Approved so far $575.96")) wrong ||= page;
    }
    check(
      "one counts, the other sees the new total and then counts too",
      !wrong,
      wrong,
    );
  },

  "the-shop-changes-its-price": async (t, check) => {
    const w = await openShop(t);
    const app = await w.app();
    const r = await requestPart(t, app, { sku: SENSOR });
    const { link } = await r.send();
    const phone = await r.code(ADVISOR, "yes");
    const { totalCents } = await app.link(link);
    await t.send(
      message({
        repairOrderNumber: r.job.repairOrderNumber,
        approvedCents: 50000,
      }),
    );
    const old = await app.link(link, { answer: "yes", name: NAME, totalCents });
    check(
      "a tap with the old total saves nothing",
      totalCents === 51100 && old.status === 409 && old.totalCents === 54900,
      old.text,
    );
    const press = await r.press(ADVISOR, "yes", { code: phone, name: "Dana" });
    const text = words(press.text);
    check(
      "a phone yes with the old total saves nothing, and shows the new one",
      text.includes(CHANGED) &&
        text.includes("$549.00") &&
        (await r.now()).status === "sent" &&
        !(await r.now()).phoneYes,
      text,
    );
    const good = await r.press(ADVISOR, "yes", {
      code: codeIn(press.text),
      name: "Dana",
    });
    const now = await r.now();
    check(
      "with the new total it is saved, exactly",
      words(good.text).includes("Saved") &&
        now.offer.answeredTotalCents === 54900 &&
        now.offer.answeredHow === "phone" &&
        now.phoneYes.name === "Dana",
      plain(now),
    );
    await w.settled();
    await expectOrders(t, w, check, [r]);
  },

  "the-phone-yes-reads-the-owners-price": async (t, check) => {
    const w = await openShop(t);
    const app = await w.app();
    const r = await requestPart(t, app, { sku: SENSOR });
    const form = await app.visit(ADVISOR, r.place("yes"));
    check(
      "without a link: the car owner's price to read aloud",
      /Read this to the car owner Part \$49\.00 Labor \$0\.00 New total \$511\.00/.test(
        words(form.text),
      ),
      words(form.text),
    );
    const withLabor = await app.visit(ADVISOR, r.place("yes"), undefined, {
      extra: { labor: "60.00" },
    });
    check(
      "with labor: the new total",
      /Part \$49\.00 Labor \$60\.00 New total \$571\.00/.test(
        words(withLabor.text),
      ),
      words(withLabor.text),
    );
    const bad = await app.visit(ADVISOR, r.place("yes"), undefined, {
      extra: { labor: "abc" },
    });
    check("labor that is not clear: no button", !codeIn(bad.text));
    await r.press(ADVISOR, "yes", {
      code: codeIn(withLabor.text),
      name: "Lee",
    });
    const now = await r.now();
    check(
      "saved: the car owner's price, labor and total",
      now.offer.ownerPriceCents === 4900 &&
        now.offer.laborCents === 6000 &&
        now.offer.answeredTotalCents === 57100 &&
        now.offer.answer === "yes" &&
        now.offer.codeHash === null &&
        now.phoneYes.priceCents === 3500,
      plain(now),
    );
    const sent = await requestPart(t, app, { sku: SENSOR });
    await sent.send(MECHANIC, "20.00");
    await t.db.shop.update({
      where: { id: CEDAR },
      data: { markupBps: 9000 },
    });
    const same_ = words((await app.visit(ADVISOR, sent.place("yes"))).text);
    check(
      "with an open link: that link's price, not a new one",
      /Part \$49\.00 Labor \$20\.00 New total \$531\.00/.test(same_),
      same_,
    );
    await w.settled();
  },

  "a-stopped-order-lowers-the-total": async (t, check) => {
    const w = await openShop(t);
    const app = await w.app();
    const pads = await requestPart(t, app);
    const sensor = await alsoRequest(t, app, pads, SENSOR);
    const one = await pads.send();
    const two = await sensor.send();
    await w.set({
      whenDrafted: {
        sku: PADS,
        prices: { [placeOf(CEDAR)]: "47.2", [placeOf(TIN)]: "49.3" },
      },
    });
    await tap(app, one.link);
    const during = await app.link(two.link);
    check(
      "start: while it is ordered, the yes counts",
      during.totalCents === 57596,
      during.text,
    );
    await w.settled();
    check(
      "start: the order stopped",
      (await pads.now()).status === "stopped",
      w.lines.join("\n"),
    );
    const page = await pads.page(ADVISOR);
    check(
      "the approved total goes down again, and the job says why",
      page.includes("Approved so far $462.00") &&
        page.includes("The price changed from $46.40 to $47.20") &&
        page.includes("no longer in the approved total"),
      page,
    );
    const after = await app.link(two.link);
    check("the open link follows", after.totalCents === 51100, after.text);
    const old = await app.link(two.link, {
      answer: "yes",
      name: NAME,
      totalCents: during.totalCents,
    });
    check(
      "a yes to the higher total saves nothing",
      old.message === CHANGED && old.totalCents === 51100,
      old.text,
    );
    check(
      "the first car owner's page still shows the saved answer",
      (await app.link(one.link)).message === SAVED,
    );
  },

  // ---- pressing send ----

  "send-pressed-twice": async (t, check) => {
    const w = await openShop(t);
    const [a, b] = [await w.app("A"), await w.app("B")];
    let wrong = "";
    for (let i = 0; i < 8; i++) {
      const r = await requestPart(t, a);
      const code = await r.code(MECHANIC, "send");
      if ((await r.offers()).length) wrong ||= "start: already sent";
      const both = await Promise.all(
        [a, b].map((on) =>
          r.press(MECHANIC, "send", { code, labor: "10.00" }, on),
        ),
      );
      const links = both.map((x) => linkIn(x.text));
      const page = links[0] ? await a.link(links[0]) : { text: "no link" };
      if (
        !links[0] ||
        links[0] !== links[1] ||
        (await r.offers()).length !== 1 ||
        page.state !== "open"
      )
        wrong ||= `${both.map((x) => words(x.text)).join("\n")} ${page.text}`;
    }
    check(
      "the same press twice: one link, on both screens, and it works",
      !wrong,
      wrong,
    );

    const r = await requestPart(t, a);
    const [mine, theirs] = [
      await r.code(MECHANIC, "send"),
      await r.code(ADVISOR, "send"),
    ];
    const first = await r.press(MECHANIC, "send", { code: mine, labor: "0" });
    const second = await r.press(ADVISOR, "send", { code: theirs, labor: "5" });
    const link = linkIn(first.text);
    const text = words(second.text);
    check(
      "another person's older page does not end the link: it says so",
      !linkIn(second.text) &&
        text.includes("already sent by a mechanic") &&
        text.includes("still works") &&
        (await r.offers()).length === 1 &&
        (await a.link(link)).state === "open",
      text,
    );
    check(
      "it offers a new link, and says that this ends the old one",
      text.includes("ends the old link") && Boolean(codeIn(second.text)),
      text,
    );
    // The screen with the link keeps asking if it is still right.
    const same_ = (html) => html.match(/data-same="([^"]+)"/)?.[1];
    const ask = async () =>
      same_(
        (
          await a.visit(MECHANIC, r.place("send"), undefined, {
            extra: { check: "1" },
          })
        ).text,
      );
    check(
      "start: the screen with a working link stays",
      Boolean(same_(first.text)) && (await ask()) === same_(first.text),
    );
    const third = await r.press(ADVISOR, "send", {
      code: codeIn(second.text),
      labor: "5",
    });
    check(
      "a new link on purpose ends the first",
      Boolean(linkIn(third.text)) &&
        (await a.link(link)).status === 410 &&
        (await a.link(linkIn(third.text))).state === "open",
      words(third.text),
    );
    check(
      "a dead link does not stay on the first screen",
      (await ask()) !== same_(first.text),
    );
    const late = await r.press(MECHANIC, "send", { code: mine, labor: "0" });
    check(
      "the first press once more never shows its dead link",
      !linkIn(late.text) && (await r.offers()).length === 2,
      words(late.text),
    );
  },

  // ---- the shop system ----

  "the-shop-system-gets-the-answer": async (t, check) => {
    const w = await openShop(t);
    const app = await w.app();
    const store = await t.startStore();
    const system = await t.startShopSystem(store.address);
    const yes = await requestPart(t, app, { system, sku: SENSOR });
    const no = await requestPart(t, app, { system });
    const tin = await requestPart(t, app, {
      system,
      shopId: TIN,
      who: TIN_ADVISOR,
    });
    await tap(app, (await no.send()).link, "no");
    await tap(app, (await tin.send(TIN_ADVISOR)).link);
    await tap(app, (await yes.send(MECHANIC, "60.00")).link);
    await w.settled();
    check(
      "every message is received",
      await wait(async () => {
        const rows = await t.db.shopResult.findMany();
        return rows.length === 5 && rows.every((x) => x.receivedAt);
      }),
      plain(await t.db.shopResult.findMany()),
    );
    const shown = await screen(system);
    const of = (r) =>
      shown
        .split("Repair order ")
        .find((x) => x.startsWith(r.job.repairOrderNumber)) ?? "";
    check(
      "a yes: the car owner's price, the labor, the name and the new total",
      of(yes).includes("Yes by link") &&
        of(yes).includes(NAME) &&
        of(yes).includes("part $49.00, labor $60.00") &&
        of(yes).includes("Approved total now $571.00") &&
        of(yes).includes("$35.00, your shop's price. Ordered, #"),
      shown,
    );
    check(
      "a no: nothing is approved and nothing is ordered",
      of(no).includes("No by link") &&
        of(no).includes("Approved total now $462.00") &&
        !of(no).includes("Ordered"),
      shown,
    );
    check(
      "times are shown like 2:05 PM",
      /\b\d{1,2}:\d\d [AP]M/.test(of(yes)),
      of(yes),
    );
    const sent = store.messages
      .filter((x) => x.includes('"resultNumber"'))
      .map((x) => JSON.parse(x));
    const FIELDS =
      "answeredAt,answeredHow,answeredName,laborCents,outcome,ownerPriceCents,part,quantity,repairOrderNumber,requestNumber,resultNumber,sku,totalCents";
    const answered = sent
      .flatMap((x) => x.results)
      .filter((x) => ["yes", "no"].includes(x.outcome));
    check(
      "an answer has these fields and no others, and each shop gets its own",
      answered.length === 3 &&
        answered.every((x) => Object.keys(x).sort().join() === FIELDS) &&
        sent.every((x) =>
          x.results.every(
            (y) =>
              (y.repairOrderNumber === tin.job.repairOrderNumber) ===
              (x.shopId === TIN),
          ),
        ),
      plain(answered),
    );

    // The shop's price already has the yes in it, and says so.
    const number = yes.job.repairOrderNumber;
    const total = async () =>
      /Approved so far (\$[\d,.]+)/.exec(await yes.page(ADVISOR))?.[1];
    const { text } = await system.press("send", {
      repairOrderNumber: number,
      approved: "571.00",
      includes: "yes",
    });
    check(
      "a new price that includes the yes: it is not counted twice",
      words(text).includes("The app changed the job") &&
        (await total()) === "$571.00" &&
        (await screen(system)).includes("Approved total now $571.00"),
      words(text) + (await total()),
    );
    await system.press("again");
    check("sent again: the same total", (await total()) === "$571.00");
    const change = await fetch(
      `${system.home}/?shop=${CEDAR}&job=${number}`,
    ).then((x) => x.text());
    check(
      "changing the job later starts from its own price, and says it is included",
      change.includes('value="571.00"') &&
        /name="includes" value="yes" checked/.test(change),
      words(change),
    );
    await system.press("send", {
      repairOrderNumber: number,
      approved: "480.00",
    });
    check(
      "a new price without it: the app adds the yes",
      (await total()) === "$589.00" &&
        (await screen(system)).includes("Approved total now $589.00"),
      await total(),
    );

    // Straight to the app, as other software could send it.
    const plainMessage = message({
      repairOrderNumber: number,
      approvedCents: 57100,
      changeNumber: Date.now() + 60_000,
    });
    const requestNumber = (await yes.now()).orderRequest.id;
    for (const wrong of ["all", [5], [""], Array(201).fill("x"), {}])
      check(
        `refused: a list that is not clear (${plain(wrong).slice(0, 12)})`,
        (await t.send({ ...plainMessage, includedYeses: wrong })).status ===
          400,
      );
    const listed = { ...plainMessage, includedYeses: [requestNumber, "x-1"] };
    check(
      "a list with the yes, and one that nobody knows: counted once",
      (await t.send(listed)).result === "updated" &&
        (await total()) === "$571.00",
      await total(),
    );
    check(
      "a repeat is a repeat, and another list under the same number is not",
      (await t.send(listed)).result === "repeat" &&
        (await t.send({ ...listed, includedYeses: [] })).status === 409 &&
        (await total()) === "$571.00",
    );
  },

  "a-lost-file-and-the-yeses": async (t, check) => {
    const w = await openShop(t);
    const app = await w.app();
    const store = await t.startStore();
    let system = await t.startShopSystem(store.address);
    const r = await requestPart(t, app, { system, sku: SENSOR });
    await tap(app, (await r.send()).link);
    await w.settled();
    await wait(async () =>
      (await t.db.shopResult.findMany()).every((x) => x.receivedAt),
    );
    await system.stop();
    fs.rmSync(system.stateFile);
    system = await t.startShopSystem(store.address, {
      stateFile: system.stateFile,
    });
    check(
      "the answers of open jobs come again, although they were confirmed",
      await wait(async () => (await screen(system)).includes("Yes by link")),
      await screen(system),
    );
    await system.press("send", {
      repairOrderNumber: r.job.repairOrderNumber,
      approved: "511.00",
      includes: "yes",
    });
    const page = await r.page(ADVISOR);
    check(
      "so a price that includes the yes is still not counted twice",
      page.includes("Approved so far $511.00"),
      page,
    );
    const other = await t.ask(TIN, { changes: { all: true } });
    check("asking for all gives only the own shop's", !other.results.length);
  },

  "the-cars": async (t, check) => {
    const store = await t.startStore();
    const system = await t.startShopSystem(store.address);
    const html = await system.show();
    const names = [...html.matchAll(/<option value="(20\d\d [^"]+)"/g)].map(
      (m) => m[1],
    );
    check(
      "the short list: the three cars of our parts",
      same(names, [
        "2019 Alder Crossing",
        "2021 Cinder Pass",
        "2017 Birch Vale",
      ]) && names.every((n) => Object.values(CARS).includes(n)),
      names.join(),
    );
    const vins = [];
    for (const [i, vehicle] of names.entries()) {
      // The form can say what it wants about the VIN.
      await system.press("send", {
        repairOrderNumber: `car-${i}`,
        vehicle,
        vin: VIN,
      });
      const job = await t.db.job.findFirstOrThrow({
        where: { repairOrderNumber: `car-${i}` },
      });
      if (job.vehicle === vehicle) vins.push(job.vin);
    }
    check(
      "each car has its own VIN, whatever the form says",
      vins.length === 3 && new Set(vins).size === 3 && vins[0] === VIN,
      vins.join(),
    );
    const { text } = await system.press("send", {
      repairOrderNumber: "car-9",
      vehicle: "2020 Cinder Pass",
    });
    check(
      "another car is not sent",
      words(text).includes("Not sent. Choose a car") &&
        (await t.jobs()).length === 3,
      words(text),
    );
  },

  // ---- the rest ----

  "clearing-jobs-with-links": async (t, check) => {
    const w = await openShop(t);
    const app = await w.app("A", { isIdle: true });
    const make = async (what) => {
      const r = await requestPart(t, app);
      const { link } = await r.send();
      if (what.startsWith("yes")) await tap(app, link);
      if (what.startsWith("no")) await tap(app, link, "no");
      if (what === "expired") await expire(t, r);
      if (what === "replaced and removed") {
        await r.send();
        await r.press(ADVISOR, "remove", {
          code: await r.code(ADVISOR, "remove"),
        });
      }
      if (what.endsWith("received"))
        await t.db.shopResult.updateMany({
          where: { partRequestId: r.request.id },
          data: { receivedAt: new Date() },
        });
      return [what, r.job.repairOrderNumber];
    };
    const kept = [
      await make("yes"),
      await make("yes, received"),
      await make("open"),
      await make("no, waiting"),
    ];
    const cleared = [
      await make("no, received"),
      await make("expired"),
      await make("replaced and removed"),
    ];
    check(
      "start: seven jobs, each with a link",
      (await t.jobs()).length === 7 && (await t.db.offer.count()) === 8,
    );
    const lines = [];
    const clear = (answer) =>
      clearJobs(t.db, {
        remove: true,
        log: (x) => lines.push(x),
        ask: async () => (typeof answer === "function" ? answer() : answer),
      }).catch((error) => `stopped: ${error.message}`);
    // While it asks, a car owner says yes on another phone. Nothing may go.
    const racing = await requestPart(t, app);
    const { link } = await racing.send();
    await expire(t, racing);
    const stopped = await clear(async () => {
      await t.db.offer.updateMany({
        where: { partRequestId: racing.request.id },
        data: { expiresAt: new Date(Date.now() + 60_000) },
      });
      await tap(app, link);
      return "4";
    });
    check(
      "a yes while it asks: nothing is deleted",
      String(stopped).startsWith("stopped") && (await t.jobs()).length === 8,
      String(stopped),
    );
    const gone = await clear("3");
    const left = (await t.jobs()).map((j) => j.repairOrderNumber);
    check(
      "kept: every yes, an open link, and a no that is not received yet",
      kept.every(([, number]) => left.includes(number)) && left.length === 5,
      lines.join("\n") + left,
    );
    check(
      "cleared: a received no, an expired link and a removed part",
      gone === 3 && !cleared.some(([, number]) => left.includes(number)),
      `${gone} ${left}`,
    );
    const text = lines.join("\n");
    check(
      "it says why a job is kept, and what goes with the others",
      text.includes("a link that can still be answered") &&
        text.includes("an answer that the shop system does not have yet") &&
        /Links without a yes: 4/.test(text),
      text,
    );
    check(
      "nothing is left behind",
      (await t.db.offer.count()) === 5 &&
        (await t.db.partRequest.count()) === 5,
    );
  },

  "the-tables-of-m2": async (t, check) => {
    const folder = path.join(work, "m2-prisma");
    fs.cpSync(path.join(ROOT, "prisma"), folder, { recursive: true });
    for (const name of fs.readdirSync(path.join(folder, "migrations")))
      if (/^\d+/.test(name) && name >= "20261230")
        fs.rmSync(path.join(folder, "migrations", name), { recursive: true });
    const database = run + "_m2_tables";
    await admin.$executeRawUnsafe("CREATE DATABASE " + database);
    const url = base + "/" + database;
    migrate(url, path.join(folder, "schema.prisma"));
    const db = new PrismaClient({ datasourceUrl: url + "?connection_limit=2" });
    t.cleanUps.push(() => db.$disconnect());
    await db.$executeRaw`INSERT INTO "Shop" ("id", "name", "store", "companyLocationId", "companyContactId") VALUES (${CEDAR}, 'Cedar Street Auto', ${SHOP}, 'x', 'y')`;
    await db.$executeRaw`INSERT INTO "Job" ("id", "shopId", "messageNumber", "repairOrderNumber", "vehicle", "vin", "work", "approvedCents", "isOpen", "changeNumber")
      VALUES ('j', ${CEDAR}, 'm', '1', 'x', 'x', 'x', 46200, true, 1)`;
    for (const status of ["ordered", "started", "stopped", "withdrawn"])
      await db.$executeRaw`INSERT INTO "PartRequest" ("id", "jobId", "status", "variantId", "sku", "title", "priceCents", "locationId", "readAt", "requestedBy", "requestedRole")
        VALUES (${status}, 'j', ${status}, ${status}, 's', 't', 3500, 'l', now(), '1', 'advisor')`;
    await db.$executeRaw`INSERT INTO "Approval" ("codeHash", "shopName", "car", "part", "totalCents", "expiresAt") VALUES ('h', 's', 'c', 'p', 1, now())`;
    const before = plain(
      await db.$queryRaw`SELECT "id", "status", "priceCents" FROM "PartRequest" ORDER BY "id"`,
    );
    const { ok, output } = migrate(url);
    check("the change works on today's tables", ok, output);
    check(
      "no row is changed, and M0's Approval table keeps its rows",
      plain(
        await db.$queryRaw`SELECT "id", "status", "priceCents" FROM "PartRequest" ORDER BY "id"`,
      ) === before && (await db.approval.count()) === 1,
    );
    const { approvedTotals } = await import("../app/offers.server.mjs");
    const totals = await approvedTotals(db, ["j"]);
    check(
      "M2's orders have no car owner's price, so the total stays",
      totals.get("j") === 46200,
      plain([...totals]),
    );
    const refused = async (what, run_) =>
      check(
        `the database refuses ${what}`,
        (await run_().then(
          () => "saved",
          () => "refused",
        )) === "refused",
      );
    await refused(
      "a sent request without an offer",
      () =>
        db.$executeRaw`UPDATE "PartRequest" SET "status" = 'sent' WHERE "id" = 'started'`,
    );
    await refused(
      "an answer without a name",
      () =>
        db.$executeRaw`INSERT INTO "Offer" ("id", "partRequestId", "shopPriceCents", "markupBps", "ownerPriceCents", "laborCents", "sentBy", "sentRole", "answer") VALUES ('o', 'started', 1, 1, 1, 0, '1', 'advisor', 'yes')`,
    );
    await refused(
      "a negative markup",
      () => db.$executeRaw`UPDATE "Shop" SET "markupBps" = -1`,
    );
    await refused(
      "negative labor",
      () =>
        db.$executeRaw`INSERT INTO "Offer" ("id", "partRequestId", "shopPriceCents", "markupBps", "ownerPriceCents", "laborCents", "sentBy", "sentRole") VALUES ('o', 'started', 1, 1, 1, -1, '1', 'advisor')`,
    );
  },

  "the-markup-script": async (t, check) => {
    const lines = [];
    const run_ = (...args) =>
      markup(t.db, args, (x) => lines.push(x)).then(
        () => "ok",
        (error) => error.message,
      );
    const of = async (id) =>
      (await t.db.shop.findUnique({ where: { id } })).markupBps;
    await t.db.shop.updateMany({ data: { markupBps: null } });
    check("start: no markup", (await of(CEDAR)) === null);
    await run_("save", CEDAR, "4000");
    await run_("save", TIN, "3500");
    check(
      "each shop gets its own",
      (await of(CEDAR)) === 4000 && (await of(TIN)) === 3500,
    );
    for (const wrong of ["40%", "-1", "1.5", "", "100001"])
      check(
        `refused: "${wrong}"`,
        (await run_("save", CEDAR, wrong)) !== "ok" &&
          (await of(CEDAR)) === 4000,
      );
    check(
      "refused: an unknown shop",
      (await run_("save", "nobody", "4000")) !== "ok",
    );
    lines.length = 0;
    await run_();
    check(
      "without a word it only shows them",
      lines.join("\n").includes("40.00%") &&
        lines.join("\n").includes("35.00%"),
      lines.join("\n"),
    );
  },

  "by-hand-in-a-browser": async (t, check) => {
    const { store, browser, list } = await t.openStoreInBrowser();
    await t.send(message());
    const [job] = await t.jobs();
    store.loggedIn = MECHANIC;
    const click = (words_) =>
      browser.run(
        `[...document.querySelectorAll("a, button")].find((x) => x.textContent.includes(${JSON.stringify(words_)})).click()`,
      );
    await browser.go(`${list}/${job.id}/parts/${SENSOR}`);
    await browser.until(has("Request this part"));
    await click("Request this part");
    await browser.until(has("Send to car owner"));
    // The phone yes, with labor. Only looked at.
    const [asked] = await t.requests();
    store.loggedIn = ADVISOR;
    await browser.go(`${list}/${job.id}/requests/${asked.id}/yes`);
    await browser.until(has("$511.00"));
    await browser.run(
      `document.querySelector('input[name="labor"]').value = "60.00"`,
    );
    await click("Work out the total");
    const aloud = await browser.until(has("$571.00"));
    await sleep(6000);
    check(
      "a phone yes with labor: the new total to read aloud, and it stays",
      aloud.includes("$571.00") && (await browser.text()).includes("$571.00"),
      aloud,
    );
    store.loggedIn = MECHANIC;
    await browser.go(`${list}/${job.id}`);
    await browser.until(has("Send to car owner"));
    await click("Send to car owner");
    await browser.until(has("Labor"));
    await browser.run(
      `document.querySelector('input[name="labor"]').value = "60.00"`,
    );
    await click("Send to car owner");
    let text = await browser.until(has("/approve#"));
    const link = text.match(/https?:\S+\/approve#[\w-]{43}/)?.[0];
    check("the link is on the screen", Boolean(link), text);
    await sleep(11_500);
    text = await browser.text();
    check("it stays there while the page asks the app twice", has(link)(text));
    await browser.go(`${list}/${job.id}`);
    text = await browser.until(has("The link works until"));
    check(
      "times are like 2:05 PM, with the date for tomorrow",
      /Waiting for the car owner[^]*The link works until [A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d\d\s[AP]M/.test(
        text,
      ) && /mechanic, \d{1,2}:\d\d\s[AP]M/.test(text),
      text,
    );

    const phone = await openBrowser();
    t.cleanUps.push(phone.close);
    await phone.size(360, 740);
    await phone.go(link);
    let shown = await phone.until(has("$571.00"));
    check(
      "the phone: shop, car, repair order, part, labor and total",
      [
        "Cedar Street Auto",
        "2019 Alder Crossing",
        "4127",
        "Wheel Speed Sensor",
        "$49.00",
        "$60.00",
        "$571.00",
      ].every((x) => shown.includes(x)),
      shown,
    );
    check(
      "it fits on a phone",
      await phone.run("document.documentElement.scrollWidth <= innerWidth"),
    );
    const press = (id) => phone.run(`document.getElementById("${id}").click()`);
    await press("yes");
    shown = await phone.until(has("type your name"));
    check(
      "without a name it asks for one, and saves nothing",
      /type your name/i.test(shown) && (await answers(t)) === 0,
      shown,
    );
    await phone.run(
      `document.getElementById("name").value = ${JSON.stringify(NAME)}`,
    );
    await t.send(message({ approvedCents: 50000 }));
    await press("yes");
    shown = await phone.until(has("$609.00"));
    check(
      "the total changed meanwhile: it says so, shows it, and keeps the name",
      shown.includes(CHANGED) &&
        shown.includes("$609.00") &&
        (await answers(t)) === 0 &&
        (await phone.run(`document.getElementById("name").value`)) === NAME,
      shown,
    );
    await press("yes");
    shown = await phone.until(has(SAVED));
    const [offer] = await t.db.offer.findMany();
    check(
      "the second tap is saved, with the total that was on the screen",
      shown.includes(SAVED) &&
        offer.answer === "yes" &&
        offer.answeredTotalCents === 60900 &&
        !(await phone.run(
          `document.getElementById("yes").offsetParent !== null`,
        )),
      shown + plain(offer),
    );
    check(
      "the code was never in an address that a server saw",
      store.seen.some((x) => x.includes("/approve")) &&
        !store.seen.join().includes(link.split("#")[1]),
      store.seen.join("\n"),
    );
    text = await browser.until(has("Approved so far\n$609.00"));
    check(
      "the job shows it by itself",
      text.includes("$609.00") && text.includes(NAME),
      text,
    );
    // Words from outside are only words.
    await t.db.offer.updateMany({
      data: { answeredName: `<img src=x onerror=alert(1)>` },
    });
    await browser.until(has("<img src=x"));
    check(
      "code typed as a name is only text on the job",
      (await browser.text()).includes("<img src=x") &&
        !(await browser.run(`Boolean(document.querySelector('img[src="x"]'))`)),
    );
  },

  "the-page-of-m0-is-gone": async (t, check) => {
    const files = ["app/approval.server.mjs", "scripts/approval-test.mjs"];
    check(
      "its code and its test are gone",
      files.every((f) => !fs.existsSync(path.join(ROOT, f))),
    );
    const route = fs.readFileSync(
      path.join(ROOT, "app/routes/approve.tsx"),
      "utf8",
    );
    check(
      "the address /approve is the new page",
      route.includes("handleOwnerPage") && !/approval/i.test(route),
    );
    await t.db
      .$executeRaw`INSERT INTO "Approval" ("codeHash", "shopName", "car", "part", "totalCents", "expiresAt") VALUES ('h', 's', 'c', 'p', 1, now())`;
    check("its table is still there", (await t.db.approval.count()) === 1);
  },
};

await runTests(tests);
