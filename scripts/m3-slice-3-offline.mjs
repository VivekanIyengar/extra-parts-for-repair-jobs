// M3 slice 3, offline tests: the shop decides.
//   node scripts/m3-slice-3-offline.mjs <folder with initdb and pg_ctl> [test names]
//
// The shop owner's settings, a yes that waits for an advisor, and a withdrawn link.
// Also the shop system's page in a GitHub Codespace. Everyone here is invented.
import { Buffer } from "node:buffer";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { hashCode, linkCode } from "../app/offers.server.mjs";
import { SHOP } from "./b2b-order-test.mjs";
import { migrate } from "./local-postgres.mjs";
import { clearJobs } from "./m2-clear-jobs.mjs";
import {
  ADVISOR,
  APP_SECRET,
  CEDAR,
  MECHANIC,
  ROOT,
  STRANGER,
  TIN,
  TIN_ADVISOR,
  admin,
  base,
  has,
  message,
  plain,
  run,
  runTests,
  same,
  sleep,
  work,
} from "./m2-offline-kit.mjs";
import {
  ADVISOR_2,
  PADS,
  SENSOR,
  codeIn,
  expectOrders,
  linkIn,
  openShop,
  requestPart,
  words,
} from "./m2-order-kit.mjs";

const SAVED = "Your answer is saved. The shop will take it from here.";
const ENDED = "This link has ended. Please call the shop.";
const NAME = "Avery Fields"; // an invented car owner
const OWNER = "1010"; // the shop owner of Cedar Street Auto
const TIN_OWNER = "2010";
const REASON = "Zebrawood: the customer brings <b>their own</b> part";

const addOwners = (t) =>
  t.db.shopPerson.createMany({
    data: [
      { customerId: OWNER, shopId: CEDAR, role: "shop-owner" },
      { customerId: TIN_OWNER, shopId: TIN, role: "shop-owner" },
    ],
  });
async function open(t, config) {
  await addOwners(t);
  return openShop(t, config);
}
const settingsOf = async (t, id = CEDAR) => {
  const { markupBps, checksFirst } = await t.db.shop.findUniqueOrThrow({
    where: { id },
  });
  return [markupBps, checksFirst];
};
/** The shop owner presses "Save" on the settings page. */
async function saveSettings(app, { markup = "40.00", choice }, who = OWNER) {
  const { text } = await app.visit(who, "/settings");
  return app.visit(who, "/settings", {
    code: codeIn(text) ?? "",
    markup,
    choice,
  });
}
const checkFirst = (app) => saveSettings(app, { choice: "advisor-first" });
async function tap(app, code, answer = "yes") {
  const { totalCents } = await app.link(code);
  return app.link(code, { answer, name: NAME, totalCents });
}
/** The codes on the page of a waiting yes. Either can be missing. */
const codesIn = (html) => {
  const form = (value) =>
    html.split("<form").find((x) => x.includes(`name="do" value="${value}"`));
  return {
    order: codeIn(form("order") ?? ""),
    dont: codeIn(form("dont") ?? ""),
  };
};
const decideCodes = async (r, who, app) =>
  codesIn((await app.visit(who, r.place("decide"))).text);
const orderIt = async (r, who, app) =>
  r.press(
    who,
    "decide",
    { do: "order", code: (await decideCodes(r, who, app)).order ?? "" },
    app,
  );
const dont = async (r, who, app, reason = REASON) =>
  r.press(
    who,
    "decide",
    { do: "dont", code: (await decideCodes(r, who, app)).dont ?? "", reason },
    app,
  );
/** A part with a yes by link that waits. The shop checks first already. */
async function waitingPart(t, app, changes = {}) {
  const r = await requestPart(t, app, { sku: SENSOR, ...changes });
  const { link } = await r.send();
  await tap(app, link);
  const { status } = await r.now();
  if (status !== "waiting") throw new Error(`it does not wait: ${status}`);
  return { ...r, link };
}
/** What the shop's own software was told about one request. */
const resultsOf = async (t, r) =>
  (
    await t.db.shopResult.findMany({
      where: { partRequestId: r.request.id },
      orderBy: { place: "asc" },
    })
  ).map((x) => JSON.parse(x.message));
const totalOn = async (r, who = ADVISOR) =>
  (await r.page(who)).match(/Approved so far \$([\d,.]+)/)?.[1];
const nothingSent = async (w) => {
  const { made, open: drafts, counts } = await w.state();
  return !made.length && !drafts.length && !counts.CreateDraft;
};

/**
 * Two things at close to the same moment, on two programs. `prepare` returns the
 * two presses. `winner` says who won, or null if the result is not right.
 */
async function race(
  t,
  w,
  check,
  { rounds = 12, make, prepare, winner, mustBothWin = true, isTold },
) {
  const [a, b] = [
    await w.app("A", { isIdle: true }),
    await w.app("B", { isIdle: true }),
  ];
  const won = { first: 0, second: 0 };
  const all = [];
  let lead = 0;
  let wrong = "";
  for (let i = 0; i < rounds; i++) {
    // Two parts, because orders of one part wait for each other.
    const r = await make(a, i % 2 ? PADS : SENSOR);
    all.push(r);
    const [first, second] = await prepare(r, ...(i % 2 ? [a, b] : [b, a]));
    const said = await Promise.all([
      sleep(Math.max(0, lead)).then(first),
      sleep(Math.max(0, -lead)).then(second),
    ]);
    const now = await r.now();
    const who = winner(now, await r.offers());
    if (!who || !(isTold?.(said, who, now) ?? true))
      wrong ||= `round ${i}: ${who} ${plain([now, said.map((x) => words(x?.text ?? ""))])}`;
    if (who) won[who]++;
    lead += who === "first" ? 3 : -3;
  }
  check("only one of the two counts, in every round", !wrong, wrong);
  if (mustBothWin)
    check(
      "start: both really won some rounds",
      won.first >= 2 && won.second >= 2,
      plain(won),
    );
  await a.stop();
  await b.stop();
  // Now everything that was said yes to is really ordered.
  const app = await w.app("C");
  await app.continue();
  check("all orders finish", await w.settled(3000), w.lines.join("\n"));
  const ordered = [];
  for (const r of all)
    if ((await r.now()).status === "ordered") ordered.push(r);
  await expectOrders(t, w, check, ordered);
  return { won, all, ordered };
}

const tests = {
  // ---- the settings ----

  "only-the-shop-owner-changes-settings": async (t, check) => {
    await addOwners(t);
    const start = [await settingsOf(t), await settingsOf(t, TIN)];
    check(
      "start: both shops order at once",
      same(start, [
        [4000, false],
        [3500, false],
      ]),
      plain(start),
    );
    const wanted = { markup: "55.00", choice: "advisor-first" };
    const page = await t.visit(OWNER, "/settings");
    const code = codeIn(page.text);
    check(
      "start: the shop owner sees the settings",
      page.status === 200 &&
        page.text.includes('value="40.00"') &&
        page.noStore &&
        Boolean(code),
      words(page.text),
    );
    for (const [who, login] of [
      ["an advisor", ADVISOR],
      ["a mechanic", MECHANIC],
      ["the other shop's advisor", TIN_ADVISOR],
      ["the other shop's owner", TIN_OWNER],
      ["a stranger", STRANGER],
      ["nobody", ""],
    ]) {
      const seen = await t.visit(login, "/settings");
      const pressed = await t.visit(login, "/settings", {
        form: { ...wanted, code },
      });
      check(
        `${who} can't see or change them`,
        !seen.text.includes('value="40.00"') &&
          !seen.text.includes("Settings for Cedar") &&
          !pressed.text.includes("Saved.") &&
          same(start, [await settingsOf(t), await settingsOf(t, TIN)]),
        words(pressed.text),
      );
    }
    for (const [what, form, headers] of [
      ["without a code", wanted],
      ["with a changed code", { ...wanted, code: `x${code}` }],
      [
        "from another website",
        { ...wanted, code },
        { "Sec-Fetch-Site": "cross-site" },
      ],
    ]) {
      await t.visit(OWNER, "/settings", { form, headers });
      check(
        `a press ${what} saves nothing`,
        same(start[0], await settingsOf(t)),
      );
    }
    for (const markup of ["", "abc", "-1", "40.5", "200.01", "4e1", "40,00"]) {
      const { text } = await t.visit(OWNER, "/settings", {
        form: { ...wanted, markup, code },
      });
      check(
        `an unclear markup saves nothing: "${markup}"`,
        text.includes("Type the markup") && same(start[0], await settingsOf(t)),
        words(text),
      );
    }
    for (const choice of ["", "maybe", "constructor"]) {
      await t.visit(OWNER, "/settings", { form: { ...wanted, choice, code } });
      check(
        `an unknown choice saves nothing: "${choice}"`,
        same(start[0], await settingsOf(t)),
      );
    }
    t.clock.ahead = 31 * 60_000;
    await t.visit(OWNER, "/settings", { form: { ...wanted, code } });
    check("an old page saves nothing", same(start[0], await settingsOf(t)));
    t.clock.ahead = 0;

    const twice = await Promise.all(
      [1, 2].map(() =>
        t.visit(OWNER, "/settings", {
          form: { markup: "37.50", choice: "advisor-first", code },
        }),
      ),
    );
    check(
      "saved, exactly, and a double press says so twice",
      same(await settingsOf(t), [3750, true]) &&
        twice.every(({ text }) => text.includes("Saved.")),
      words(twice[1].text),
    );
    check(
      "the other shop keeps its own",
      same(await settingsOf(t, TIN), [3500, false]),
    );
    const older = await t.visit(OWNER, "/settings", {
      form: { ...wanted, code },
    });
    check(
      "a page about older settings saves nothing, and shows the new ones",
      same(await settingsOf(t), [3750, true]) &&
        older.text.includes("changed meanwhile") &&
        older.text.includes('value="37.50"'),
      words(older.text),
    );
    const list = async (who) => (await t.page(who)).text;
    check(
      "only the shop owner's list links to the settings",
      (await list(OWNER)).includes("/settings") &&
        !(await list(ADVISOR)).includes("/settings") &&
        !(await list(MECHANIC)).includes("/settings"),
    );
  },

  "a-new-markup-counts-from-now": async (t, check) => {
    const w = await open(t);
    const app = await w.app();
    const [sent, next, phone] = [
      await requestPart(t, app, { sku: SENSOR }),
      await requestPart(t, app, { sku: SENSOR }),
      await requestPart(t, app, { sku: SENSOR }),
    ];
    const { link } = await sent.send();
    const openPage = await phone.code(ADVISOR, "yes");
    const linkPage = await sent.code(ADVISOR, "yes");
    check("start: 40%", (await app.link(link)).partCents === 4900);
    await saveSettings(app, { markup: "50.00", choice: "at-once" });
    check("start: 50% now", (await settingsOf(t))[0] === 5000);
    check(
      "a sent link keeps its price",
      (await app.link(link)).partCents === 4900,
    );
    const again = await next.send();
    check(
      "the next link has the new markup",
      (await app.link(again.link)).partCents === 5250,
    );
    const old = await phone.press(ADVISOR, "yes", {
      code: openPage,
      name: "Dana",
    });
    check(
      "an open phone page with the old markup saves nothing, and shows the new price",
      (await phone.now()).status === "started" &&
        words(old.text).includes("markup changed") &&
        words(old.text).includes("$52.50"),
      words(old.text),
    );
    await phone.press(ADVISOR, "yes", {
      code: codeIn(old.text) ?? "",
      name: "Dana",
    });
    check(
      "then the phone yes has the new markup",
      (await phone.now()).offer?.ownerPriceCents === 5250,
      plain(await phone.now()),
    );
    await sent.press(ADVISOR, "yes", { code: linkPage, name: "Dana" });
    const now = await sent.now();
    check(
      "a phone yes to an open link keeps the link's price",
      now.offer.ownerPriceCents === 4900 && now.offer.answer === "yes",
      plain(now),
    );
    check("the orders finish", await w.settled(), w.lines.join("\n"));
    const made = await expectOrders(t, w, check, [sent, phone]);
    check(
      "Shopify never gets the markup or the car owner's price",
      !/5250|4900|52\.5|49\.0|markup/i.test(
        plain(made) + (await w.fake("ASKED")).join(),
      ),
    );
  },

  "settings-saved-at-the-same-moment": async (t, check) => {
    const w = await open(t);
    const app = await w.app("A", { isIdle: true });
    /** Starts a change of the settings, does `act`, and only then saves it. */
    const during = async (data, act) => {
      let done;
      await t.db.$transaction(async (tx) => {
        await tx.shop.update({ where: { id: CEDAR }, data });
        done = act();
        await sleep(700);
      });
      return done;
    };
    const r = await requestPart(t, app, { sku: SENSOR });
    const code = await r.code(MECHANIC, "send");
    const press = await during({ markupBps: 5000 }, () =>
      r.press(MECHANIC, "send", { code, labor: "0.00" }),
    );
    check(
      "no link is made with a markup that ended before it was saved",
      (await r.offers()).every((o) => o.markupBps === 5000),
      words(press.text),
    );
    const { link } = await r.send();
    const { totalCents } = await app.link(link);
    check("start: at once", (await settingsOf(t))[1] === false);
    await during({ checksFirst: true }, () =>
      app.link(link, { answer: "yes", name: NAME, totalCents }),
    );
    check(
      "a yes has the choice that was saved before it",
      (await r.now()).status === "waiting",
      plain(await r.now()),
    );
  },

  // ---- a yes that waits ----

  "a-yes-waits-and-then-orders": async (t, check) => {
    const w = await open(t);
    const app = await w.app();
    const first = await requestPart(t, app, { sku: SENSOR });
    const atOnce = await first.send();
    await tap(app, atOnce.link);
    check(
      "start: at once, a yes is ordered without an advisor",
      (await w.settled()) && (await first.now()).status === "ordered",
      w.lines.join("\n"),
    );
    await checkFirst(app);
    const r = await requestPart(t, app, { sku: SENSOR });
    const { link } = await r.send(MECHANIC, "60.00");
    const before = await totalOn(r);
    const answer = await tap(app, link);
    const later = await app.link(link);
    check(
      "the car owner sees the same words as always",
      answer.message === SAVED && later.message === SAVED,
      answer.text,
    );
    check(
      "the car owner's page never has ordered, waiting, the shop's price or the markup",
      [answer.text, later.text].every(
        (x) =>
          !/order(?!Number)(ed|ing)|waiting|advisor|3500|4000|markup/i.test(x),
      ),
      later.text,
    );
    await app.continue();
    await sleep(1200);
    await app.stop();
    const b = await w.app("B");
    w.helper(b);
    await sleep(1500);
    const now = await r.now();
    check(
      "it waits, also after a restart, and nothing more is ordered",
      now.status === "waiting" &&
        now.orderRequest.status === "waiting" &&
        (await w.state()).made.length === 1 &&
        (await w.state()).counts.CreateDraft === 1,
      plain(now),
    );
    check(
      "it counts in the approved total",
      before === "462.00" &&
        (await b.visit(ADVISOR, `/${r.job.id}`)).text.includes("$571.00"),
      before,
    );
    const seen = words((await b.visit(MECHANIC, `/${r.job.id}`)).text);
    check(
      "a mechanic sees that it waits, and no button to decide",
      /Waiting for an advisor Your shop's price [^]*? Waiting for (less|\d)/.test(
        seen,
      ) && !seen.includes("Decide"),
      seen,
    );
    const place = `/${r.job.id}/parts/${SENSOR}`;
    check(
      "the same part can't be requested again meanwhile",
      words((await b.visit(MECHANIC, place)).text).includes(
        "already requested",
      ),
    );
    await saveSettings(b, { choice: "at-once" });
    await b.continue();
    await sleep(800);
    check(
      "a new setting does not change a yes that waits",
      (await r.now()).status === "waiting",
    );
    const press = await orderIt(r, ADVISOR, b);
    check(
      "Order it: says so, and who did it is saved",
      words(press.text).includes("The part is being ordered") &&
        (await r.now()).decidedBy === ADVISOR,
      words(press.text),
    );
    check("it is ordered", await w.settled(), w.lines.join("\n"));
    await expectOrders(t, w, check, [first, r]);
    const results = await resultsOf(t, r);
    check(
      "the shop system gets the yes and then the order, with one number",
      same(
        results.map((x) => x.outcome),
        ["yes", "ordered"],
      ) && results[0].requestNumber === results[1].requestNumber,
      plain(results),
    );
    check(
      "the total stays",
      (await b.visit(ADVISOR, `/${r.job.id}`)).text.includes("$571.00"),
    );
    check(
      "the link still says the same",
      (await b.link(link)).message === SAVED,
    );
  },

  "a-yes-keeps-its-choice": async (t, check) => {
    const w = await open(t);
    const app = await w.app("A", { isIdle: true });
    const early = await requestPart(t, app);
    const earlyLink = (await early.send()).link;
    const made = await requestPart(t, app);
    await tap(app, (await made.send()).link);
    await checkFirst(app);
    check(
      "a yes from before the change still orders at once",
      (await made.now()).status === "ordering",
    );
    await tap(app, earlyLink);
    check(
      "the choice at the yes counts, not the one when the link was sent",
      (await early.now()).status === "waiting",
    );
    const phone = await requestPart(t, app);
    await phone.yes();
    const onLink = await requestPart(t, app);
    await onLink.send();
    await onLink.yes(ADVISOR, "Lee");
    check(
      "a phone yes never waits, with or without a link",
      (await phone.now()).status === "ordering" &&
        (await onLink.now()).status === "ordering",
      plain([await phone.now(), await onLink.now()]),
    );
    const no = await requestPart(t, app);
    await tap(app, (await no.send()).link, "no");
    check("a no never waits", (await no.now()).status === "declined");
  },

  "dont-order-it": async (t, check) => {
    const w = await open(t);
    const app = await w.app();
    await checkFirst(app);
    const r = await waitingPart(t, app);
    check("start: it counts", (await totalOn(r)) === "511.00");
    for (const reason of ["", "  \n ", "x".repeat(201)]) {
      const { text } = await dont(r, ADVISOR, app, reason);
      check(
        `a reason is needed, not ${reason.length} characters`,
        (await r.now()).status === "waiting" && text.includes("Type why not"),
        words(text),
      );
    }
    const codes = await decideCodes(r, ADVISOR, app);
    await r.press(ADVISOR, "decide", { do: "order", code: codes.dont });
    check(
      "the button for no can't order",
      (await r.now()).status === "waiting",
    );
    const press = await dont(r, ADVISOR, app);
    const now = await r.now();
    check(
      "it is stopped, with who and why",
      words(press.text).includes("Nothing is ordered") &&
        now.status === "stopped" &&
        now.decidedBy === ADVISOR &&
        now.stopReason === REASON,
      plain(now),
    );
    const { text } = await app.visit(MECHANIC, `/${r.job.id}`);
    check(
      "the job shows the reason, as plain text",
      text.includes("&lt;b&gt;their own&lt;/b&gt;") &&
        !text.includes("<b>their"),
    );
    check("it leaves the approved total", (await totalOn(r)) === "462.00");
    const results = await resultsOf(t, r);
    check(
      "the shop system gets the reason",
      same(
        results.map((x) => x.outcome),
        ["yes", "stopped"],
      ) && results[1].reason === `An advisor decided: ${REASON}`,
      plain(results),
    );
    const late = await r.press(ADVISOR, "decide", {
      do: "order",
      code: codes.order,
    });
    check(
      "it can't be ordered after that",
      (await r.now()).status === "stopped" &&
        words(late.text).includes("already decided"),
      words(late.text),
    );
    await app.continue();
    await sleep(600);
    check("nothing was ordered", await nothingSent(w), w.lines.join("\n"));
    check(
      "the car owner's page says what it always says",
      (await app.link(r.link)).message === SAVED,
    );
    const again = await r.ask();
    check("the part can be requested again", again.status === "started");
    await r.press(ADVISOR, "yes", {}); // nothing: the old request is over
    const place = r.place("yes", again.id);
    const page = await app.visit(ADVISOR, place);
    await app.visit(ADVISOR, place, { code: codeIn(page.text), name: "Dana" });
    check("start: something is ordered", await w.settled());
    const asked = (await w.fake("ASKED")).join("\n");
    check(
      "the reason never goes to Shopify",
      asked.includes("CompleteDraft") && !asked.includes("Zebrawood"),
    );
  },

  "who-may-decide": async (t, check) => {
    const w = await open(t);
    const app = await w.app("A", { isIdle: true });
    await checkFirst(app);
    const [young, old] = [await waitingPart(t, app), await waitingPart(t, app)];
    const ago = (r, minutes) =>
      t.db.offer.updateMany({
        where: { partRequestId: r.request.id },
        data: { answeredAt: new Date(Date.now() - minutes * 60_000) },
      });
    await ago(young, 5);
    await ago(old, 185);
    const list = words((await app.visit(ADVISOR, "/waiting")).text);
    const at = (r) => list.indexOf(r.job.repairOrderNumber);
    check(
      "an advisor sees what waits and for how long, the oldest first",
      at(old) > 0 &&
        at(old) < at(young) &&
        list.includes("Waiting for 3 hours") &&
        list.includes("Waiting for 5 minutes") &&
        list.includes("Wheel Speed Sensor"),
      list,
    );
    check(
      "the job list says how many",
      words((await app.visit(ADVISOR, "")).text).includes(
        "Waiting for an advisor: 2",
      ),
    );
    const codes = await decideCodes(old, ADVISOR, app);
    for (const [who, login] of [
      ["a mechanic", MECHANIC],
      ["the other shop's advisor", TIN_ADVISOR],
      ["the other shop's owner", TIN_OWNER],
      ["a stranger", STRANGER],
      ["nobody", ""],
    ]) {
      const texts = [
        await app.visit(login, "/waiting"),
        await app.visit(login, ""),
        await old.press(login, "decide"),
        await old.press(login, "decide", { do: "order", code: codes.order }),
        await old.press(login, "decide", {
          do: "dont",
          code: codes.dont,
          reason: "x",
        }),
      ].map((x) => words(x.text));
      check(
        `${who} can't decide`,
        (await old.now()).status === "waiting",
        texts[3],
      );
      check(
        `${who} sees nothing of the list`,
        !texts[0].includes(old.job.repairOrderNumber) &&
          !texts[1].includes("Waiting for an advisor: 2"),
        texts[0],
      );
    }
    await old.press(ADVISOR_2, "decide", { do: "order", code: codes.order });
    check(
      "another login's button does not work",
      (await old.now()).status === "waiting",
    );
    const press = await orderIt(old, OWNER, app);
    check(
      "the shop owner may decide too",
      (await old.now()).status === "ordering",
      words(press.text),
    );
  },

  "the-price-and-the-stock-while-it-waits": async (t, check) => {
    const w = await open(t);
    const app = await w.app();
    await checkFirst(app);
    const r = await waitingPart(t, app);
    const page = async () => (await app.visit(ADVISOR, r.place("decide"))).text;
    const good = codesIn(await page());
    check("start: both buttons", Boolean(good.order && good.dont));
    const { [`gid://shopify/CompanyLocation/${CEDAR}`]: price, ...others } = {
      [`gid://shopify/CompanyLocation/${CEDAR}`]: "35.0",
      [`gid://shopify/CompanyLocation/${TIN}`]: "38.0",
    };
    const setPrice = (value) =>
      w.set({
        sku: SENSOR,
        prices: {
          ...others,
          [`gid://shopify/CompanyLocation/${CEDAR}`]: value,
        },
      });
    await setPrice("37.0");
    let text = await page();
    check(
      "another price: only Don't order it, and the yes keeps waiting",
      words(text).includes("The price changed from $35.00 to $37.00") &&
        !codesIn(text).order &&
        Boolean(codesIn(text).dont) &&
        (await r.now()).status === "waiting",
      words(text),
    );
    await setPrice(price);
    await w.set({ sku: SENSOR, main: 0 });
    text = await page();
    check(
      "sold out: only Don't order it, and the yes keeps waiting",
      words(text).includes("Sold out") &&
        !codesIn(text).order &&
        (await r.now()).status === "waiting",
      words(text),
    );
    await w.set({ sku: SENSOR, main: 9 });
    check(
      "back again: it can be ordered",
      Boolean(codesIn(await page()).order),
    );
    await setPrice("37.0");
    await r.press(ADVISOR, "decide", { do: "order", code: good.order });
    check("it ends", await w.settled(), w.lines.join("\n"));
    const now = await r.now();
    check(
      "a change after the page was opened: the order steps stop it",
      now.status === "stopped" &&
        now.orderRequest.reasonCode === "price_changed" &&
        (await w.state()).made.length === 0,
      plain(now),
    );
    check("and it leaves the total", (await totalOn(r)) === "462.00");
  },

  "the-job-closes-while-it-waits": async (t, check) => {
    const w = await open(t);
    const app = await w.app();
    await checkFirst(app);
    const r = await waitingPart(t, app);
    const other = await waitingPart(t, app);
    const codes = await decideCodes(r, ADVISOR, app);
    await r.close();
    let now = await r.now();
    check(
      "it stops, because the job was closed",
      now.status === "stopped" &&
        now.decidedBy === null &&
        (await r.page(ADVISOR)).includes("The job was closed."),
      plain(now),
    );
    check(
      "another job's yes still waits",
      (await other.now()).status === "waiting",
    );
    const results = await resultsOf(t, r);
    check(
      "the shop system is told",
      results.at(-1).outcome === "stopped" &&
        results.at(-1).reason === "The job was closed.",
      plain(results),
    );
    check("it leaves the total", (await totalOn(r)) === "462.00");
    await t.send(message({ repairOrderNumber: r.job.repairOrderNumber }));
    check(
      "start: the job is open again",
      (await t.db.job.findUnique({ where: { id: r.job.id } })).isOpen,
    );
    await r.press(ADVISOR, "decide", { do: "order", code: codes.order });
    await app.continue();
    await sleep(600);
    now = await r.now();
    check(
      "opening the job again does not bring it back",
      now.status === "stopped" && (await nothingSent(w)),
      plain(now),
    );
  },

  // ---- at the same moment ----

  "two-advisors-order-it": async (t, check) => {
    const w = await open(t, { main: 60 });
    await checkFirst(await w.app("S", { isIdle: true }));
    const { ordered, all } = await race(t, w, check, {
      make: (app, sku) => waitingPart(t, app, { sku }),
      prepare: async (r, a, b) => {
        const [one, two] = [
          (await decideCodes(r, ADVISOR, a)).order,
          (await decideCodes(r, ADVISOR_2, b)).order,
        ];
        return [
          () => r.press(ADVISOR, "decide", { do: "order", code: one }, a),
          () => r.press(ADVISOR_2, "decide", { do: "order", code: two }, b),
        ];
      },
      winner: (now) =>
        now.status !== "ordering"
          ? null
          : now.decidedBy === ADVISOR
            ? "first"
            : "second",
      isTold: (said, who) => {
        const right = said.map((x) => words(x.text).includes("being ordered"));
        return same(right, [who === "first", who === "second"]);
      },
    });
    check("each yes has its order", ordered.length === all.length);
  },

  "order-it-and-dont-order-it": async (t, check) => {
    const w = await open(t, { main: 60 });
    await checkFirst(await w.app("S", { isIdle: true }));
    const { won, ordered } = await race(t, w, check, {
      make: (app, sku) => waitingPart(t, app, { sku }),
      prepare: async (r, a, b) => {
        const [one, two] = [
          (await decideCodes(r, ADVISOR, a)).order,
          (await decideCodes(r, ADVISOR_2, b)).dont,
        ];
        return [
          () => r.press(ADVISOR, "decide", { do: "order", code: one }, a),
          () =>
            r.press(
              ADVISOR_2,
              "decide",
              { do: "dont", code: two, reason: "No" },
              b,
            ),
        ];
      },
      winner: (now) =>
        now.status === "ordering" &&
        now.decidedBy === ADVISOR &&
        now.orderRequest.status === "claimed"
          ? "first"
          : now.status === "stopped" &&
              now.decidedBy === ADVISOR_2 &&
              now.orderRequest.status === "failed"
            ? "second"
            : null,
      // Only the winner's page may say that it worked.
      isTold: ([order, no], who) =>
        words(order.text).includes("being ordered") === (who === "first") &&
        words(no.text).includes("Nothing is ordered") === (who === "second"),
    });
    check("only those with Order it are ordered", ordered.length === won.first);
  },

  "order-it-pressed-twice": async (t, check) => {
    const w = await open(t, { main: 60 });
    const app = await w.app();
    await checkFirst(app);
    const all = [];
    for (let i = 0; i < 6; i++) {
      const r = await waitingPart(t, app, { sku: PADS });
      all.push(r);
      const { order: code } = await decideCodes(r, ADVISOR, app);
      await Promise.all(
        [1, 2, 3].map(() =>
          r.press(ADVISOR, "decide", { do: "order", code }, app),
        ),
      );
    }
    check("all finish", await w.settled(1500), w.lines.join("\n"));
    await expectOrders(t, w, check, all);
  },

  "a-decision-and-a-closing-job": async (t, check) => {
    const w = await open(t, { main: 60 });
    await checkFirst(await w.app("S", { isIdle: true }));
    const { won, ordered } = await race(t, w, check, {
      make: (app, sku) => waitingPart(t, app, { sku }),
      prepare: async (r, a) => {
        const { order: code } = await decideCodes(r, ADVISOR, a);
        return [
          () => r.press(ADVISOR, "decide", { do: "order", code }, a),
          r.close,
        ];
      },
      winner: (now) =>
        now.status === "ordering" &&
        now.decidedBy === ADVISOR &&
        now.orderRequest.status === "claimed"
          ? "first"
          : now.status === "stopped" &&
              now.decidedBy === null &&
              now.orderRequest.reasonCode === "job_closed"
            ? "second"
            : null,
    });
    check("only those with Order it are ordered", ordered.length === won.first);
  },

  "a-yes-and-a-withdrawal": async (t, check) => {
    const w = await open(t, { main: 60 });
    const { won, ordered } = await race(t, w, check, {
      make: async (app, sku) => {
        const r = await requestPart(t, app, { sku });
        return { ...r, link: (await r.send()).link };
      },
      prepare: async (r, a, b) => {
        const code = await r.code(ADVISOR, "withdraw", b);
        const { totalCents } = await a.link(r.link);
        return [
          () => a.link(r.link, { answer: "yes", name: NAME, totalCents }),
          () => r.press(ADVISOR, "withdraw", { code }, b),
        ];
      },
      winner: (now, [offer]) =>
        now.status === "ordering" &&
        offer.answer === "yes" &&
        !offer.withdrawnAt
          ? "first"
          : now.status === "started" &&
              !now.orderRequest &&
              !offer.answer &&
              offer.withdrawnBy === ADVISOR
            ? "second"
            : null,
      isTold: ([tapped, pressed], who) =>
        (tapped.message === SAVED) === (who === "first") &&
        words(pressed.text).includes("Link withdrawn") === (who === "second"),
    });
    check("only the yeses are ordered", ordered.length === won.first);
  },

  "killed-right-after-order-it": async (t, check) => {
    const w = await open(t);
    const a = await w.app("A", { killAt: "before:Preflight" });
    await checkFirst(a);
    const r = await waitingPart(t, a);
    await orderIt(r, ADVISOR, a).catch(() => {});
    await Promise.race([a.ended, sleep(15_000)]);
    check(
      "start: it was decided, the app was killed, and nothing was ordered",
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

  // ---- withdrawing a link ----

  "a-withdrawn-link": async (t, check) => {
    const w = await open(t);
    const app = await w.app();
    const r = await requestPart(t, app, { sku: SENSOR });
    const never = await r.code(MECHANIC, "send"); // open, and not pressed yet
    const form = { code: await r.code(MECHANIC, "send"), labor: "0.00" };
    const first = linkIn((await r.press(MECHANIC, "send", form)).text);
    const { totalCents } = await app.link(first);
    const code = await r.code(ADVISOR, "withdraw");
    for (const [who, login] of [
      ["the mechanic who sent it", MECHANIC],
      ["the other shop's advisor", TIN_ADVISOR],
      ["another advisor with this button", ADVISOR_2],
    ]) {
      await r.press(login, "withdraw", { code });
      check(
        `${who} can't withdraw it`,
        (await r.now()).status === "sent" &&
          (await app.link(first)).status === 200,
      );
    }
    await r.press(ADVISOR, "withdraw", { code });
    const now = await r.now();
    check(
      "the part stays on the job, ready to be sent again",
      now.status === "started" &&
        now.offerId === null &&
        (await r.page(MECHANIC)).includes("The link was withdrawn"),
      plain(now),
    );
    const answer = await app.link(first, {
      answer: "yes",
      name: NAME,
      totalCents,
    });
    check(
      "a withdrawn link takes no answer, and says that it has ended",
      answer.status === 410 &&
        answer.message === ENDED &&
        (await app.link(first)).message === ENDED &&
        (await r.now()).status === "started" &&
        !(await r.offers())[0].answer,
      answer.text,
    );
    const same_ = await r.press(MECHANIC, "send", form);
    const older = await r.press(MECHANIC, "send", {
      code: never,
      labor: "0.00",
    });
    check(
      "an older Send page can't bring it back, or make a new one",
      !linkIn(same_.text) &&
        !linkIn(older.text) &&
        (await r.offers()).length === 1 &&
        (await r.now()).status === "started" &&
        (await app.link(first)).status === 410,
      words(same_.text) + words(older.text),
    );
    const second = (await r.send()).link;
    check(
      "a new link works, and the old one still does not",
      (await app.link(second)).status === 200 &&
        (await app.link(first)).message === ENDED,
    );
    await r.press(ADVISOR, "withdraw", { code });
    check(
      "a page about the older link does not end the new one",
      (await app.link(second)).status === 200 &&
        (await r.now()).status === "sent",
    );
    await tap(app, second);
    await r.press(ADVISOR, "withdraw", {
      code: await r.code(ADVISOR, "withdraw").catch(() => ""),
    });
    check(
      "after the yes it can't be withdrawn",
      (await r.now()).status !== "started",
    );
    check("it is ordered", await w.settled(), w.lines.join("\n"));
    await expectOrders(t, w, check, [r]);
  },

  "the-same-send-while-it-is-withdrawn": async (t, check) => {
    const w = await open(t);
    const app = await w.app("A", { isIdle: true });
    const r = await requestPart(t, app);
    const code = await r.code(MECHANIC, "send");
    const { press } = JSON.parse(
      Buffer.from(code.split(".")[0], "base64url").toString("utf8"),
    );
    // The press has looked at the request, and waits for the job. Meanwhile, the
    // link of the same button is made and withdrawn.
    let pressed;
    await t.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "Job" WHERE "id" = ${r.job.id} FOR UPDATE`;
      pressed = r.press(MECHANIC, "send", { code, labor: "0.00" });
      await sleep(900);
      await tx.offer.create({
        data: {
          id: "offer-withdrawn",
          partRequestId: r.request.id,
          shopPriceCents: 4640,
          markupBps: 4000,
          ownerPriceCents: 6496,
          laborCents: 0,
          codeHash: hashCode(linkCode(APP_SECRET, press)),
          expiresAt: new Date(Date.now() + 60_000),
          sentBy: MECHANIC,
          sentRole: "mechanic",
          withdrawnBy: ADVISOR,
          withdrawnAt: new Date(),
        },
      });
    });
    const { status, text } = await pressed;
    check(
      "it stays withdrawn, and the page says so without an error",
      status === 200 &&
        words(text).includes("Nothing was saved") &&
        (await r.offers()).length === 1 &&
        (await r.now()).status === "started",
      `${status} ${words(text)}`,
    );
  },

  // ---- the shop owner ----

  "the-shop-owner-is-an-advisor-too": async (t, check) => {
    const w = await open(t);
    const app = await w.app();
    const r = await requestPart(t, app, { who: OWNER, sku: SENSOR });
    const page = await r.page(OWNER);
    check(
      "the pages say Shop owner, in words",
      page.includes("Cedar Street Auto · Shop owner") &&
        page.includes("Requested by shop owner"),
      page,
    );
    const { link } = await r.send(OWNER);
    await r.press(OWNER, "withdraw", { code: await r.code(OWNER, "withdraw") });
    check(
      "the shop owner can send a link and withdraw it",
      Boolean(link) && (await app.link(link)).message === ENDED,
    );
    await r.yes(OWNER, "Dana");
    check("and record a phone yes", await w.settled(), w.lines.join("\n"));
    await expectOrders(t, w, check, [r]);
    const theirs = await requestPart(t, app, {
      who: TIN_ADVISOR,
      shopId: TIN,
      vehicle: "2021 Cinder Ridge",
    });
    check(
      "but sees nothing of the other shop",
      (await theirs.page(OWNER)).includes("No such job") &&
        !words((await app.visit(OWNER, "")).text).includes(
          theirs.job.repairOrderNumber,
        ),
    );
  },

  "clearing-keeps-a-waiting-yes": async (t, check) => {
    const w = await open(t);
    const app = await w.app("A", { isIdle: true });
    const free = await requestPart(t, app);
    await free.send();
    await free.press(ADVISOR, "withdraw", {
      code: await free.code(ADVISOR, "withdraw"),
    });
    await checkFirst(app);
    const r = await waitingPart(t, app);
    const lines = [];
    await clearJobs(t.db, {
      remove: true,
      ask: async () => "1",
      log: (x) => lines.push(x),
    });
    const left = (await t.jobs()).map((j) => j.id);
    check(
      "a job with a waiting yes is kept, and one with only a withdrawn link goes",
      same(left, [r.job.id]) && (await r.now()).status === "waiting",
      lines.join("\n"),
    );
  },

  "the-tables-of-slice-2": async (t, check) => {
    const folder = path.join(work, "slice-2-prisma");
    fs.cpSync(path.join(ROOT, "prisma"), folder, { recursive: true });
    for (const name of fs.readdirSync(path.join(folder, "migrations")))
      if (/^\d+/.test(name) && name >= "20270101")
        fs.rmSync(path.join(folder, "migrations", name), { recursive: true });
    const database = `${run}_slice_2_tables`;
    await admin.$executeRawUnsafe(`CREATE DATABASE ${database}`);
    const url = `${base}/${database}`;
    migrate(url, path.join(folder, "schema.prisma"));
    const db = new PrismaClient({ datasourceUrl: `${url}?connection_limit=2` });
    t.cleanUps.push(() => db.$disconnect());
    await db.$executeRaw`INSERT INTO "Shop" ("id", "name", "store", "companyLocationId", "markupBps") VALUES (${CEDAR}, 'Cedar Street Auto', ${SHOP}, 'x', 4000)`;
    await db.$executeRaw`INSERT INTO "ShopPerson" ("customerId", "shopId", "role") VALUES ('1', ${CEDAR}, 'advisor'), ('2', ${CEDAR}, 'mechanic')`;
    await db.$executeRaw`INSERT INTO "Job" ("id", "shopId", "messageNumber", "repairOrderNumber", "vehicle", "vin", "work", "approvedCents", "isOpen", "changeNumber")
      VALUES ('j', ${CEDAR}, 'm', '1', 'x', 'x', 'x', 46200, true, 1)`;
    for (const id of ["a", "b"]) {
      await db.$executeRaw`INSERT INTO "PartRequest" ("id", "jobId", "status", "variantId", "sku", "title", "priceCents", "locationId", "readAt", "requestedBy", "requestedRole")
        VALUES (${id}, 'j', 'started', ${id}, 's', 't', 3500, 'l', now(), '1', 'advisor')`;
      await db.$executeRaw`INSERT INTO "Offer" ("id", "partRequestId", "shopPriceCents", "markupBps", "ownerPriceCents", "laborCents", "sentBy", "sentRole") VALUES (${id}, ${id}, 3500, 4000, 4900, 0, '1', 'advisor')`;
    }
    const rows = async () =>
      plain([
        await db.$queryRaw`SELECT "id", "markupBps" FROM "Shop"`,
        await db.$queryRaw`SELECT * FROM "ShopPerson" ORDER BY 1`,
        await db.$queryRaw`SELECT "id", "status", "offerId" FROM "PartRequest" ORDER BY 1`,
        await db.$queryRaw`SELECT "id", "ownerPriceCents", "answer" FROM "Offer" ORDER BY 1`,
      ]);
    const before = await rows();
    const { ok, output } = migrate(url);
    check("the change works on today's tables", ok, output);
    check("no row is changed", (await rows()) === before);
    check(
      "a shop from before keeps order at once",
      same(
        (await db.shop.findMany()).map((s) => s.checksFirst),
        [false],
      ),
    );
    await db.$executeRaw`INSERT INTO "Shop" ("id", "name", "store", "companyLocationId") VALUES ('new', 'New', ${SHOP}, 'new')`;
    check(
      "a new shop starts with an advisor's check",
      (await db.shop.findUniqueOrThrow({ where: { id: "new" } }))
        .checksFirst === true,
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
      "an unknown role",
      () =>
        db.$executeRaw`UPDATE "ShopPerson" SET "role" = 'boss' WHERE "customerId" = '1'`,
    );
    await refused(
      "a waiting request without a link",
      () =>
        db.$executeRaw`UPDATE "PartRequest" SET "status" = 'waiting' WHERE "id" = 'a'`,
    );
    await refused(
      "a decision without who",
      () =>
        db.$executeRaw`UPDATE "PartRequest" SET "decidedAt" = now() WHERE "id" = 'a'`,
    );
    await refused(
      "a reason of 201 characters",
      () =>
        db.$executeRaw`UPDATE "PartRequest" SET "decidedAt" = now(), "decidedBy" = '1', "stopReason" = ${"x".repeat(201)} WHERE "id" = 'a'`,
    );
    await db.$executeRaw`UPDATE "Offer" SET "withdrawnAt" = now(), "withdrawnBy" = '1' WHERE "id" = 'a'`;
    await refused(
      "an answer to a withdrawn link",
      () =>
        db.$executeRaw`UPDATE "Offer" SET "answer" = 'yes', "answeredHow" = 'link', "answeredName" = 'x', "answeredAt" = now(), "answeredTotalCents" = 1 WHERE "id" = 'a'`,
    );
  },

  // ---- the shop system's page ----

  "the-shop-system-in-a-codespace": async (t, check) => {
    const store = await t.startStore();
    const plainOne = await t.startShopSystem(store.address);
    const inside = await t.startShopSystem(store.address, {
      env: {
        CODESPACE_NAME: "test-space-abc",
        GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN: "app.github.dev",
      },
    });
    /** A request with any address, as a tunnel or a wrong website sends it. */
    const ask = (system, headers, form) =>
      new Promise((resolve, reject) => {
        const request = http.request(
          {
            host: "127.0.0.1",
            port: system.port,
            path: form ? "/send" : "/",
            method: form ? "POST" : "GET",
            headers,
          },
          (response) => {
            let text = "";
            response.on("data", (x) => (text += x));
            response.on("end", () =>
              resolve({ status: response.statusCode, text }),
            );
          },
        );
        request.on("error", reject);
        request.end(form && String(new URLSearchParams(form)));
      });
    const count = () => t.db.job.count();
    let number = 7000;
    const press = (system, headers, changes = {}) =>
      ask(system, headers, {
        ...system.form,
        repairOrderNumber: String(++number),
        action: "send",
        ...changes,
      });
    const own = `test-space-abc-${inside.port}.app.github.dev`;
    const local = `localhost:${inside.port}`;
    const exact = `127.0.0.1:${inside.port}`;
    for (const [what, headers] of [
      [
        "GitHub's tunnel with localhost",
        { Host: local, "X-Forwarded-Host": own, Origin: `http://${local}` },
      ],
      [
        "the tunnel with https in the origin",
        { Host: local, "X-Forwarded-Host": own, Origin: `https://${local}` },
      ],
      ["its own address", { Host: own, Origin: `https://${own}` }],
      ["this computer", { Host: exact, Origin: `http://${exact}` }],
    ]) {
      const seen = await ask(inside, headers);
      const before = await count();
      const sent = await press(inside, headers);
      check(
        `in a Codespace it works through ${what}`,
        seen.status === 200 &&
          seen.text.includes("<form") &&
          sent.status === 200 &&
          (await count()) === before + 1,
        sent.text.slice(-600),
      );
    }
    const before = await count();
    const good = {
      Host: local,
      "X-Forwarded-Host": own,
      Origin: `http://${local}`,
    };
    for (const [what, headers] of [
      ["another host", { ...good, Host: "example.com" }],
      [
        "another Codespace",
        {
          ...good,
          Host: `other-space-${inside.port}.app.github.dev`,
        },
      ],
      [
        "another forwarded address",
        { ...good, "X-Forwarded-Host": "example.com" },
      ],
    ]) {
      const seen = await ask(inside, headers);
      const sent = await press(inside, headers);
      check(
        `refused: ${what}`,
        seen.status === 403 &&
          !seen.text.includes("formCode") &&
          sent.status === 403 &&
          (await count()) === before,
        seen.text.slice(0, 200),
      );
    }
    for (const [what, origin] of [
      ["another website's origin", "https://example.com"],
      ["another Codespace's origin", "https://other-space-4127.app.github.dev"],
    ]) {
      const sent = await press(inside, { ...good, Origin: origin });
      check(
        `refused: ${what}`,
        sent.status === 403 && (await count()) === before,
      );
    }
    for (const [what, formCode] of [
      ["no form code", ""],
      ["another program's form code", plainOne.form.formCode],
    ]) {
      const sent = await press(inside, good, { formCode });
      check(
        `refused, also with a right origin: ${what}`,
        sent.status === 403 && (await count()) === before,
        sent.text.slice(0, 200),
      );
    }
    check(
      "a refused address is said, so that a wrong one can be found",
      inside.seen.output.includes("Refused this address") &&
        inside.seen.output.includes("example.com"),
      inside.seen.output,
    );
    const outsideHeaders = {
      Host: `localhost:${plainOne.port}`,
      Origin: `http://localhost:${plainOne.port}`,
    };
    check(
      "outside a Codespace only the one address works, as before",
      (await ask(plainOne, outsideHeaders)).status === 403 &&
        (await press(plainOne, outsideHeaders)).status === 403 &&
        (await plainOne.press("send", { repairOrderNumber: "7999" })).status ===
          200 &&
        (await count()) === before + 1,
    );
  },

  // ---- by hand ----

  "by-hand-in-a-browser": async (t, check) => {
    await addOwners(t);
    const { store, browser, list } = await t.openStoreInBrowser();
    await t.send(message());
    const [job] = await t.jobs();
    await browser.size(360, 740);
    const click = (text) =>
      browser.run(
        `[...document.querySelectorAll("main a, main button")].find((x) => x.textContent.includes(${JSON.stringify(text)})).click()`,
      );
    store.loggedIn = OWNER;
    await browser.go(list);
    await browser.until(has("Settings"));
    await click("Settings");
    await browser.until(has("Markup on parts"));
    await browser.run(
      `document.querySelector("input[name=markup]").value = "37.50"; document.querySelector("input[value=advisor-first]").click()`,
    );
    await sleep(6500);
    const typed = await browser.run(
      `[document.querySelector("input[name=markup]").value, document.querySelector("input[value=advisor-first]").checked]`,
    );
    check(
      "what is typed stays while the page asks the app",
      same(typed, ["37.50", true]),
      plain(typed),
    );
    await click("Save");
    let text = await browser.until(has("Saved."));
    check(
      "saved",
      text.includes("Saved.") && same(await settingsOf(t), [3750, true]),
      text,
    );
    store.loggedIn = MECHANIC;
    await browser.go(`${list}/${job.id}/parts/${SENSOR}`);
    await browser.until(has("Request this part"));
    await click("Request this part");
    await browser.until(has("Send to car owner"));
    await click("Send to car owner");
    await browser.until(has("Labor"));
    await click("Send to car owner");
    text = await browser.until(has("/approve#"));
    const link = text.match(/https?:\S+\/approve#[\w-]{43}/)?.[0];
    await browser.go(link);
    await browser.until(has("Your car needs one more part"));
    await browser.run(`document.getElementById("name").value = "Avery Fields"`);
    await browser.run(`document.getElementById("yes").click()`);
    text = await browser.until(has("You said yes"));
    check(
      "the car owner's page: saved, and never ordered",
      text.includes(SAVED) && !/ordered|waiting|\$35\.00|37\.5/i.test(text),
      text,
    );
    store.loggedIn = ADVISOR;
    await browser.go(list);
    await browser.until(has("Waiting for an advisor: 1"));
    await click("Waiting for an advisor: 1");
    text = await browser.until(has("less than a minute"));
    check(
      "the advisor's list",
      text.includes("Wheel Speed Sensor") && text.includes("4127"),
      text,
    );
    await click("Wheel Speed Sensor");
    await browser.until(has("Order it"));
    await browser.run(
      `document.querySelector("textarea[name=reason]").value = "Wrong side"`,
    );
    await sleep(5500);
    check(
      "the typed reason stays",
      (await browser.run(
        `document.querySelector("textarea[name=reason]").value`,
      )) === "Wrong side",
    );
    check(
      "it fits on a phone",
      await browser.run(
        `document.documentElement.scrollWidth <= document.documentElement.clientWidth`,
      ),
    );
    await click("Don't order it");
    text = await browser.until(has("An advisor decided: Wrong side."));
    check(
      "then the job shows it",
      /Stopped[^]*Nothing ordered\./.test(text) && text.includes("$462.00"),
      text,
    );
  },
};

await runTests(tests);
