// M2 slice 4, offline tests: the result goes back to the shop's own software.
//   node scripts/m2-slice-4-offline.mjs <folder with initdb and pg_ctl> [test names]
//
// The shop system is the real program, and so is the app that makes the orders.
// Shopify is the invented one.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { tellPartRequest } from "../app/order-steps.server.mjs";
import { signAnswer, signMessage } from "../app/shop-signing.mjs";
import { SHOP } from "./b2b-order-test.mjs";
import { migrate } from "./local-postgres.mjs";
import { clearJobs } from "./m2-clear-jobs.mjs";
import {
  ADVISOR,
  CEDAR,
  ROOT,
  TIN,
  TIN_ADVISOR,
  VIN,
  admin,
  base,
  contactOf,
  has,
  message,
  plain,
  run,
  runTests,
  same,
  secret,
  sleep,
  work,
} from "./m2-offline-kit.mjs";
import {
  cardSays,
  PADS,
  SENSOR,
  expectOrders,
  openShop,
  placeOf,
  real,
  requestPart,
  words,
} from "./m2-order-kit.mjs";
import { openBrowser } from "./small-browser.mjs";

const NOT_SENT = "Not sent to your shop system yet";
const HOUR = 3_600_000;

/** Waits until it is true. Returns the last value either way. */
async function wait(look, ms = 10_000) {
  const end = Date.now() + ms;
  let value = await look();
  while (!value && Date.now() < end) {
    await sleep(40);
    value = await look();
  }
  return value;
}
const screen = async (system) => words(await system.jobs());
/** How the orders ended. Since M3 a yes is a result of its own, not one of these. */
const results = (t) =>
  t.db.shopResult.findMany({
    where: { outcome: { notIn: ["yes", "no"] } },
    orderBy: { place: "asc" },
  });

let endedNumber = 7000;
/** A request with a yes that ends now, without making a real order. */
async function endRequest(
  t,
  { shopId = CEDAR, status = "done", isTold = true, ...order } = {},
) {
  const number = String(++endedNumber);
  await t.send(message({ shopId, repairOrderNumber: number }));
  const job = await t.db.job.findFirstOrThrow({
    where: { shopId, repairOrderNumber: number },
  });
  const request = await t.db.partRequest.create({
    data: {
      id: "request-" + number,
      jobId: job.id,
      status: "ordering",
      variantId: "gid://shopify/ProductVariant/101",
      sku: PADS,
      title: "Front Brake Pad Set",
      priceCents: 4640,
      locationId: "gid://shopify/Location/2",
      readAt: new Date(),
      requestedBy: ADVISOR,
      requestedRole: "advisor",
    },
  });
  const row = await t.db.orderRequest.create({
    data: {
      id: "req-" + number,
      shop: SHOP,
      variantId: request.variantId,
      locationId: request.locationId,
      locationName: "Millrace Main",
      partRequestId: request.id,
      companyLocationId: placeOf(shopId),
      companyContactId: contactOf(shopId),
      priceCents: 4640,
      poNumber: "RO-" + number,
      vehicle: "2019 Alder Crossing",
      status,
      ...(status === "done"
        ? { orderId: "gid://shopify/Order/" + number, orderName: "#" + number }
        : {}),
      ...order,
    },
  });
  if (isTold) await t.db.$transaction((tx) => tellPartRequest(tx, row));
  else
    await t.db.partRequest.update({
      where: { id: request.id },
      data: {
        status: {
          done: "ordered",
          needs_person: "needs_person",
          sold_out: "stopped",
          failed: "stopped",
        }[status],
      },
    });
  return { job, request, row, number };
}

const page = async (t, job, who = ADVISOR) =>
  words((await t.page(who, job.id)).text);

const tests = {
  "each-result-reaches-its-own-shop": async (t, check) => {
    const w = await openShop(t);
    const app = await w.app();
    const store = await t.startStore();
    let system = await t.startShopSystem(store.address);
    const { stateFile } = system;
    const cedar = await requestPart(t, app, { system });
    const tin = await requestPart(t, app, {
      system,
      who: TIN_ADVISOR,
      shopId: TIN,
    });
    const soldOut = await requestPart(t, app, { system, sku: SENSOR });
    const unclear = await requestPart(t, app, { system });
    check(
      "start: four jobs from the shop system, and no result",
      (await t.jobs()).length === 4 &&
        (await results(t)).length === 0 &&
        (await screen(system)).includes(cedar.job.repairOrderNumber),
    );
    await system.stop(); // the shop's computer is off

    await cedar.yes();
    await tin.yes(TIN_ADVISOR, "Robin");
    check("both orders finish", await w.settled(), w.lines.join("\n"));
    await w.set({ whenDrafted: { sku: SENSOR, main: 0, north: 0 } });
    await soldOut.yes();
    await w.settled();
    await w.set({ whenDrafted: null, saleAsReserved: "Millrace Main" });
    await w.set({ sku: PADS, main: 3, north: 0 });
    await unclear.yes();
    await w.settled();
    const all = [
      [cedar, ADVISOR, "ordered", ["Ordered", "Order #"]],
      [tin, TIN_ADVISOR, "ordered", ["Ordered", "Order #"]],
      [soldOut, ADVISOR, "stopped", ["Stopped", "Nothing ordered."]],
      [
        unclear,
        ADVISOR,
        "needs_person",
        ["Needs a person", "Don't order it again."],
      ],
    ];
    for (const [r, who, status, text] of all) {
      const shown = await r.page(who);
      check(
        status + " with the shop system off: the job says it was not sent",
        (await r.now()).status === status &&
          cardSays(shown, ...text) &&
          shown.includes(NOT_SENT),
        shown,
      );
    }
    system = await t.startShopSystem(store.address, { stateFile });
    check(
      "the shop system is on again: every result is confirmed",
      await wait(async () => {
        const rows = await results(t);
        return rows.length === 4 && rows.every((r) => r.receivedAt);
      }),
      plain(await results(t)),
    );
    for (const [r, who, , text] of all) {
      const shown = await r.page(who);
      check(
        "after that, the job no longer says so",
        cardSays(shown, ...text) && !shown.includes(NOT_SENT),
        shown,
      );
    }
    const [one, two] = [
      (await cedar.now()).orderRequest.orderName,
      (await tin.now()).orderRequest.orderName,
    ];
    const shown = await screen(system);
    const of = (r) =>
      shown
        .split("Repair order ")
        .find((x) => x.startsWith(r.job.repairOrderNumber)) ?? "";
    check(
      "ordered: the part, the quantity, the shop's own price, the order number",
      one !== two &&
        of(cedar).includes("Front Brake Pad Set, 1 × $46.40") &&
        of(cedar).includes("Ordered, " + one) &&
        of(tin).includes("Front Brake Pad Set, 1 × $49.30") &&
        of(tin).includes("Ordered, " + two),
      shown,
    );
    check(
      "stopped: the reason",
      of(soldOut).includes("Wheel Speed Sensor") &&
        of(soldOut).includes("Stopped, nothing ordered. Sold out."),
      shown,
    );
    check(
      "needs a person: it says so, and is not called an order",
      of(unclear).includes("Needs a person. This is not an order.") &&
        !/Ordered|#\d/.test(of(unclear)),
      shown,
    );
    const answers = store.messages.filter((x) => x.includes("resultNumber"));
    const everything = answers.flatMap((x) => JSON.parse(x).results);
    const yeses = everything.filter((x) => x.outcome === "yes");
    const sent = everything.filter((x) => x.outcome !== "yes");
    const FIELDS = {
      ordered:
        "orderNumber,outcome,part,quantity,repairOrderNumber,requestNumber,resultNumber,shopPriceCents,sku",
      stopped:
        "outcome,part,quantity,reason,repairOrderNumber,requestNumber,resultNumber,sku",
      needs_person:
        "outcome,part,quantity,repairOrderNumber,requestNumber,resultNumber,sku",
    };
    check(
      "a message has these fields and no others",
      sent.length === 4 &&
        sent.every((x) => Object.keys(x).sort().join() === FIELDS[x.outcome]),
      plain(sent),
    );
    check(
      "nothing from the parts store or the car, and no other price of the shop",
      !/gid:|Millrace|Shopify|draft|reserv|\$|46200|462\.00/i.test(
        answers.join(),
      ) && !answers.join().includes(VIN),
      answers.join("\n"),
    );
    // Since M3 the shop's own software gets the car owner's price, with the yes.
    // The parts store still never does.
    check(
      "the car owner's price goes to the shop, with the yes and nowhere else",
      same(
        yeses.map((x) => x.ownerPriceCents).sort(),
        [4900, 6496, 6496, 6656],
      ) && !sent.some((x) => "ownerPriceCents" in x || "totalCents" in x),
      plain(everything),
    );
    const asked = (await w.fake("ASKED"))
      .join("\n")
      .replaceAll(/gid:[^"]*|req-[\w-]+|20\d\d-[\d:.TZ-]+/g, "");
    check(
      "start: Shopify was sent the orders",
      asked.includes("CompleteDraft") && asked.includes("Alder Crossing"),
    );
    check(
      "the car owner's price, the markup and the total never reach Shopify",
      !/64\.96|6496|66\.56|6656|49\.0|4900|526\.96|52696|528\.56|52856|511|462|markup/i.test(
        asked,
      ),
      asked.slice(0, 2000),
    );
    check(
      "each answer has only the asking shop's results",
      answers.every((x) => {
        const answer = JSON.parse(x);
        const own = answer.shopId === TIN ? [tin] : [cedar, soldOut, unclear];
        return answer.results.every((r) =>
          own.some((o) => o.job.repairOrderNumber === r.repairOrderNumber),
        );
      }),
      answers.join("\n"),
    );
  },

  ...Object.fromEntries(
    ["ending", "ended"].flatMap((killAt) =>
      ["ordered", "stopped", "needs_person"].map((outcome) => [
        "killed-" +
          (killAt === "ending" ? "before" : "after") +
          "-saving-" +
          outcome.replace("_", "-"),
        async (t, check) => {
          const w = await openShop(
            t,
            {
              ordered: {},
              stopped: { whenDrafted: { sku: PADS, main: 0, north: 0 } },
              needs_person: {
                main: 3,
                north: 0,
                saleAsReserved: "Millrace Main",
              },
            }[outcome],
          );
          const a = await w.app("A", { killAt });
          const r = await requestPart(t, a);
          await r.yes();
          await Promise.race([a.ended, sleep(20_000)]);
          const isEnded = (await r.now()).status === outcome;
          check(
            "start: killed " + killAt,
            a.seen.killed === killAt && isEnded === (killAt === "ended"),
            plain([a.seen, await r.now()]),
          );
          check(
            "the request has ended and its result is saved, or neither",
            (await results(t)).length === (isEnded ? 1 : 0),
            plain(await results(t)),
          );
          const b = await w.app("B");
          w.helper(b);
          check("it finishes", await w.settled(900), w.lines.join("\n"));
          const rows = await results(t);
          check(
            "exactly one result, the right one",
            (await r.now()).status === outcome &&
              rows.length === 1 &&
              rows[0].outcome === outcome,
            plain(rows),
          );
        },
      ]),
    ),
  ),

  "reasons-are-from-a-fixed-list": async (t, check) => {
    const w = await openShop(t, { main: 9 });
    const app = await w.app();
    const prices = { [placeOf(CEDAR)]: "47.2", [placeOf(TIN)]: "49.3" };
    for (const [reason, changes, back] of [
      [
        "The price changed.",
        { whenDrafted: { sku: PADS, prices } },
        { whenDrafted: null },
      ],
      [
        "The parts store did not accept the order.",
        { refuseCompletes: [{ message: "Hidden words of the parts store" }] },
        {},
      ],
      [
        "This shop or part is not set up for ordering. Ask the parts store.",
        { contactRole: null },
        { contactRole: "Ordering only" },
      ],
    ]) {
      await w.set({
        sku: PADS,
        prices: { [placeOf(CEDAR)]: "46.4", [placeOf(TIN)]: "49.3" },
      });
      const r = await requestPart(t, app);
      await w.set(changes);
      await r.yes();
      await w.settled();
      await w.set(back);
      const row = (await results(t)).at(-1);
      check(
        reason,
        (await r.now()).status === "stopped" &&
          JSON.parse(row.message).reason === reason &&
          !/Hidden|draft|\$/.test(row.message),
        plain([row, (await r.now()).orderRequest]),
      );
    }
    await endRequest(t, { status: "failed", reasonCode: "a new one" });
    check(
      "a reason that is not on the list says nothing about the parts store",
      JSON.parse((await results(t)).at(-1).message).reason ===
        "It could not be ordered.",
    );
  },

  "off-lost-and-twice": async (t, check) => {
    const store = await t.startStore();
    const system = await t.startShopSystem(store.address);
    store.broken = true;
    check(
      "the app can't be reached: the shop system says so",
      await wait(async () =>
        (await screen(system)).includes(
          "Cedar Street Auto: the app does not answer",
        ),
      ),
      await screen(system),
    );
    // Only now: a question from before could still bring the result.
    const { job, row } = await endRequest(t);
    check(
      "start: the result waits",
      !(await results(t))[0].receivedAt &&
        (await page(t, job)).includes(NOT_SENT),
    );
    store.loseAnswers = 3;
    store.broken = false;
    check(
      "it arrives after three lost answers",
      (await wait(async () => (await results(t))[0].receivedAt)) &&
        store.lost === 3,
      String(store.lost),
    );
    const numbers = store.messages
      .filter((x) => x.includes('"resultNumber"'))
      .flatMap((x) => JSON.parse(x).results.map((r) => r.resultNumber));
    check(
      "it was sent again with the same number",
      numbers.length >= 4 && new Set(numbers).size === 1,
      numbers.join(),
    );
    // As if the confirmation was lost: the same result once more.
    const before = JSON.parse(
      fs.readFileSync(system.stateFile, "utf8"),
    ).results;
    await t.db.shopResult.updateMany({ data: { receivedAt: null } });
    check(
      "received twice: confirmed again, and nothing changes there",
      (await wait(async () => (await results(t))[0].receivedAt)) &&
        same(
          before,
          JSON.parse(fs.readFileSync(system.stateFile, "utf8")).results,
        ) &&
        (await screen(system)).split("Ordered, " + row.orderName).length === 2,
      await screen(system),
    );
    const count = (await results(t)).length;
    await t.db.$transaction((tx) => tellPartRequest(tx, row)).catch(() => {});
    check(
      "telling it twice makes no second result",
      count === 1 && (await results(t)).length === 1,
    );
  },

  "saved-there-before-it-is-confirmed": async (t, check) => {
    const store = await t.startStore();
    const system = await t.startShopSystem(store.address);
    // Its file can't be written now: the half-written one is a folder.
    fs.mkdirSync(system.stateFile + ".new");
    await endRequest(t);
    const from = store.messages.length;
    await wait(() => store.messages.length > from + 8);
    check(
      "a result that it can't save is not confirmed",
      !(await results(t))[0].receivedAt &&
        store.messages.some((x) => x.includes('"resultNumber"')),
    );
    check(
      "and the shop system says that it can't save",
      (await screen(system)).includes("could not be saved"),
      await screen(system),
    );
    fs.rmdirSync(system.stateFile + ".new");
    check(
      "it arrives when the file can be written again",
      await wait(async () => (await results(t))[0].receivedAt),
    );
  },

  "only-the-right-shop-may-ask": async (t, check) => {
    const cedar = await endRequest(t);
    const tin = await endRequest(t, { shopId: TIN });
    const good = await t.ask(CEDAR);
    const [mine] = good.results;
    check(
      "start: a right question gets the shop's own result, signed",
      good.status === 200 &&
        good.results.length === 1 &&
        mine.repairOrderNumber === cedar.number &&
        good.signature === signAnswer(t.secrets[CEDAR], good.text),
      good.text,
    );
    const theirs = (await t.ask(TIN)).results[0];
    check(
      "the other shop gets only its own",
      theirs.repairOrderNumber === tin.number,
    );
    const refused = {
      "wrong secret": await t.ask(CEDAR, { key: secret() }),
      "no signature": await t.ask(CEDAR, { signature: "" }),
      "Tin Lantern's secret, asked as Cedar": await t.ask(CEDAR, {
        key: t.secrets[TIN],
      }),
      "asked as Tin Lantern, but it says Cedar": await t.ask(TIN, {
        changes: { shopId: CEDAR },
      }),
      "an unknown shop": await t.ask("nobody", { key: secret() }),
      "a built-in word as the shop": await t.ask("constructor", {
        key: secret(),
      }),
      "ten minutes old": await t.ask(CEDAR, { now: Date.now() - 600_000 }),
      "ten minutes ahead": await t.ask(CEDAR, { now: Date.now() + 600_000 }),
    };
    const body = JSON.stringify({
      askNumber: "ask-1",
      shopId: CEDAR,
      time: Date.now(),
      got: [mine.resultNumber],
    });
    refused["signed like a job"] = await t.ask(CEDAR, {
      body,
      signature: signMessage(t.secrets[CEDAR], body),
    });
    refused["signed like an answer"] = await t.ask(CEDAR, {
      body,
      signature: signAnswer(t.secrets[CEDAR], body),
    });
    for (const [what, reply] of Object.entries(refused))
      check(
        "refused: " + what,
        reply.status === 401 && !reply.text.includes("resultNumber"),
        reply.text,
      );
    for (const [what, options] of [
      ["unreadable", { body: "{" }],
      ["no question number", { changes: { askNumber: "" } }],
      ["a list that is not a list", { changes: { got: "all" } }],
      ["far too many numbers", { got: Array(101).fill("x") }],
    ]) {
      const reply = await t.ask(CEDAR, options);
      check("not clear: " + what, reply.status === 400, reply.text);
    }
    const huge = await t.ask(CEDAR, { body: "x".repeat(20_000) });
    check("not clear: huge", huge.status === 413);
    check(
      "none of these confirmed anything",
      (await results(t)).every((r) => !r.receivedAt),
    );
    await t.ask(TIN, { got: [mine.resultNumber] });
    check(
      "one shop can't confirm another shop's result",
      (await results(t)).filter((r) => r.receivedAt).length === 0,
    );
    const next = await t.ask(CEDAR, { got: [mine.resultNumber] });
    const rows = await results(t);
    check(
      "its own confirmation counts, and that result is not sent again",
      next.results.length === 0 &&
        Boolean(rows.find((r) => r.shopId === CEDAR).receivedAt) &&
        !rows.find((r) => r.shopId === TIN).receivedAt,
      plain(rows),
    );
  },

  "only-the-apps-own-answer-counts": async (t, check) => {
    // An invented app that can answer wrongly.
    const result = {
      resultNumber: "res-1",
      repairOrderNumber: "4127",
      requestNumber: "req-1",
      outcome: "ordered",
      part: "Invented Part",
      sku: "X",
      quantity: 1,
      shopPriceCents: 100,
      orderNumber: "#1",
    };
    let answer;
    let asks = 0;
    let firstText;
    const server = http.createServer(async (request, response) => {
      let body = "";
      for await (const chunk of request) body += chunk;
      const ask = JSON.parse(body);
      if (ask.shopId === CEDAR) asks++;
      const own = {
        askNumber: ask.askNumber,
        shopId: ask.shopId,
        lastChangeNumber: 0,
        results: ask.shopId === CEDAR ? [result] : [],
      };
      const { text = JSON.stringify(own), signature } = answer(own, ask) ?? {};
      response.writeHead(200, {
        "X-Signature": signature ?? signAnswer(t.secrets[ask.shopId], text),
      });
      response.end(text);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.cleanUps.push(() => {
      server.closeAllConnections();
      server.close();
    });
    answer = (own) => ({ text: JSON.stringify({ ...own, results: [] }) });
    const system = await t.startShopSystem(
      "http://127.0.0.1:" + server.address().port,
    );
    for (const [what, wrong] of [
      ["no signature", () => ({ signature: "" })],
      [
        "another secret",
        (own) => ({ signature: signAnswer(secret(), JSON.stringify(own)) }),
      ],
      [
        "the other shop's secret",
        (own) => ({
          signature: signAnswer(t.secrets[TIN], JSON.stringify(own)),
        }),
      ],
      [
        "signed like a job",
        (own) => ({
          signature: signMessage(t.secrets[CEDAR], JSON.stringify(own)),
        }),
      ],
      [
        "changed after signing",
        (own) => ({
          text: JSON.stringify(own),
          signature: signAnswer(
            t.secrets[CEDAR],
            JSON.stringify({ ...own, results: [] }),
          ),
        }),
      ],
      [
        "an old answer, played again",
        (own) => ({
          text: (firstText ??= JSON.stringify({
            ...own,
            askNumber: "ask-of-yesterday",
          })),
        }),
      ],
      [
        "for the other shop",
        (own) => ({ text: JSON.stringify({ ...own, shopId: TIN }) }),
      ],
      [
        "a result with an unknown outcome",
        (own) => ({
          text: JSON.stringify({
            ...own,
            results: [{ ...result, outcome: "maybe" }],
          }),
        }),
      ],
      [
        "an order without a number",
        (own) => ({
          text: JSON.stringify({
            ...own,
            results: [{ ...result, orderNumber: undefined }],
          }),
        }),
      ],
      [
        "a price with decimals",
        (own) => ({
          text: JSON.stringify({
            ...own,
            results: [{ ...result, shopPriceCents: 1.5 }],
          }),
        }),
      ],
    ]) {
      answer = (own, ask) => (ask.shopId === CEDAR ? wrong(own) : undefined);
      const from = asks;
      await wait(() => asks >= from + 3);
      const shown = await screen(system);
      check(
        "thrown away: " + what,
        asks >= from + 3 &&
          !shown.includes("Invented Part") &&
          shown.includes("thrown away") &&
          !fs.readFileSync(system.stateFile, "utf8").includes("Invented Part"),
        shown,
      );
    }
    answer = () => undefined;
    check(
      "start: the right answer is saved",
      await wait(async () => (await screen(system)).includes("Invented Part")),
      await screen(system),
    );
  },

  "no-secret-anywhere": async (t, check) => {
    const store = await t.startStore();
    const system = await t.startShopSystem(store.address);
    await system.press("send");
    await endRequest(t);
    await wait(async () => (await results(t))[0].receivedAt);
    const seen = [
      await system.show(),
      await system.jobs(),
      (await system.press("send")).text,
      system.seen.output,
      fs.readFileSync(system.stateFile, "utf8"),
      ...store.messages,
      plain(await results(t)),
    ];
    check(
      "start: results, asks and answers were really there",
      seen.join().includes("resultNumber") && seen.join().includes("askNumber"),
    );
    check(
      "no secret is in a page, a message, its output, its file or the table",
      Object.values(t.secrets).every((s) => !seen.some((x) => x.includes(s))),
    );
    check(
      "no signature reaches the browser",
      !/[0-9a-f]{64}/.test(seen.slice(0, 3).join()),
    );
    const foreign = await fetch(system.home + "/jobs", { method: "POST" });
    check("the jobs page takes no press", foreign.status === 404);
  },

  "closing-a-job-withdraws": async (t, check) => {
    const w = await openShop(t);
    const app = await w.app();
    const store = await t.startStore();
    const system = await t.startShopSystem(store.address);
    const plainOne = await requestPart(t, app, { system });
    const withYes = await requestPart(t, app, { system });
    const other = await requestPart(t, app, { system });
    const code = await plainOne.code(ADVISOR, "yes");
    check(
      "start: three requests without a yes",
      (await t.requests()).every((r) => r.status === "started"),
    );
    await withYes.yes();
    const close = (r, status = "closed") =>
      system.press("send", {
        repairOrderNumber: r.job.repairOrderNumber,
        status,
      });
    await close(plainOne);
    await close(withYes);
    check(
      "without a yes: withdrawn",
      (await plainOne.now()).status === "withdrawn",
      plain(await plainOne.now()),
    );
    check(
      "another job's request stays",
      (await other.now()).status === "started",
    );
    const press = await plainOne.press(ADVISOR, "yes", { code, name: "Dana" });
    const shown = await plainOne.page(ADVISOR);
    check(
      "a late yes by hand is refused, and the job shows no part to order",
      cardSays(words(press.text), "Removed", "Because the job was closed.") &&
        !(await plainOne.now()).phoneYes &&
        !shown.includes("Front Brake Pad Set"),
      words(press.text) + shown,
    );
    check("with a yes: it goes on", await w.settled(), w.lines.join("\n"));
    await expectOrders(t, w, check, [withYes]);
    const { orderName } = (await withYes.now()).orderRequest;
    check(
      "and its result still reaches the closed job",
      await wait(async () =>
        (await screen(system)).includes("Ordered, " + orderName),
      ),
      await screen(system),
    );
    check(
      "the withdrawn one makes no result",
      (await results(t)).length === 1,
      plain(await results(t)),
    );
    await close(plainOne, "open");
    check(
      "open again: still withdrawn, and the part can be requested again",
      (await plainOne.now()).status === "withdrawn" &&
        (await plainOne.ask()).id !== plainOne.request.id,
    );
    const late = await t.send(
      message({
        repairOrderNumber: other.job.repairOrderNumber,
        status: "closed",
      }),
    );
    check(
      "an older message that closes the job withdraws nothing",
      late.result === "older" && (await other.now()).status === "started",
      plain(late),
    );
  },

  "closing-and-a-yes-at-the-same-moment": async (t, check) => {
    const w = await openShop(t);
    const app = await w.app("A", { isIdle: true });
    const seen = { yes: 0, closed: 0 };
    let bad = "";
    for (let i = 0; i < 24; i++) {
      const r = await requestPart(t, app);
      const code = await r.code(ADVISOR, "yes");
      const press = () => r.press(ADVISOR, "yes", { code, name: "Dana" });
      const [said] =
        i % 2
          ? await Promise.all([press(), sleep(i / 2).then(r.close)])
          : await Promise.all([sleep(i / 4).then(press), r.close()]);
      const now = await r.now();
      const isYes =
        now.status === "ordering" && now.phoneYes && now.orderRequest;
      const isClosed =
        now.status === "withdrawn" && !now.phoneYes && !now.orderRequest;
      if (isYes) seen.yes++;
      if (isClosed) seen.closed++;
      if (
        Boolean(isYes) === Boolean(isClosed) ||
        words(said.text).includes("Saved") !== Boolean(isYes)
      )
        bad ||= words(said.text) + plain(now);
    }
    check("only one of the two counts, each time", !bad, bad);

    // The yes is being saved while the message arrives, and the other way.
    const one = await requestPart(t, app);
    let closing;
    let isClosed = false;
    await t.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Job" WHERE "id" = ${one.job.id} FOR SHARE`;
      await tx.partRequest.update({
        where: { id: one.request.id },
        data: { status: "ordering" },
      });
      closing = one.close().finally(() => (isClosed = true));
      await sleep(500);
      check("start: the message waits for the yes", !isClosed);
    });
    await closing;
    check(
      "a yes that was first stays",
      (await one.now()).status === "ordering" &&
        !(await t.db.job.findUnique({ where: { id: one.job.id } })).isOpen,
    );
  },

  "a-person-releases-it": async (t, check) => {
    const store = await t.startStore();
    const w = await openShop(t, {
      main: 1,
      north: 0,
      saleAtComplete: PADS,
      websiteOversells: true,
    });
    const app = await w.app();
    const system = await t.startShopSystem(store.address);
    const r = await requestPart(t, app, { system });
    await r.yes();
    await w.settled();
    check(
      "start: it needs a person, and the shop system knows",
      await wait(async () =>
        (await screen(system)).includes(
          "Needs a person. This is not an order.",
        ),
      ),
      await screen(system),
    );
    const { orderRequest: row } = await r.now();
    const { releaseRequest } = await import("./one-order-release.mjs");
    const { makeGql } = await import("../app/order-shopify.server.mjs");
    const { fakeAdmin } = await import("./m2-fake-admin.mjs");
    const release = (id) =>
      releaseRequest({
        gql: makeGql(async () => fakeAdmin(w.shopify), { timeoutMs: 2000 }),
        db: t.db,
        id,
        limits: { search: 200, poll: 20, takeover: 5000 },
        ask: async () => id,
        log: () => {},
      });
    await release(row.id);
    const shown = await wait(async () => {
      const text = await screen(system);
      return text.includes("Ordered, " + row.orderName) && text;
    });
    check(
      "released with an order: the second result replaces the first",
      shown && !shown.includes("Needs a person"),
      await screen(system),
    );
    const rows = await results(t);
    check(
      "two results with their own numbers, for one request",
      rows.length === 2 &&
        rows[0].id !== rows[1].id &&
        same(
          rows.map((x) => x.outcome),
          ["needs_person", "ordered"],
        ) &&
        (await r.now()).status === "ordered",
      plain(rows),
    );
    const none = await endRequest(t, {
      status: "needs_person",
      holdsTurn: true,
    });
    await release(none.row.id);
    const last = (await results(t)).at(-1);
    check(
      "released without an order: stopped, and by whom",
      last.outcome === "stopped" &&
        JSON.parse(last.message).reason ===
          "A person checked it. Nothing was ordered.",
      plain(last),
    );
  },

  "requests-from-before-say-nothing": async (t, check) => {
    const old = [];
    for (const status of ["done", "sold_out", "needs_person"])
      old.push(
        await endRequest(t, {
          status,
          isTold: false,
          ...(status === "needs_person" ? { holdsTurn: true } : {}),
        }),
      );
    check(
      "start: they ended without a result",
      (await results(t)).length === 0,
    );
    const pages = await Promise.all(old.map(({ job }) => page(t, job)));
    check(
      "their jobs say how they ended, and nothing about sending",
      cardSays(pages[0], "Ordered", "Order #") &&
        pages[1].includes("Stopped") &&
        pages[2].includes("Needs a person") &&
        !pages.some((x) => /shop system|sent to/i.test(x)),
      pages.join("\n"),
    );
    check(
      "nothing is sent for them",
      (await t.ask(CEDAR)).results.length === 0,
    );
    const fresh = await endRequest(t);
    check(
      "start: a new one does say it",
      (await page(t, fresh.job)).includes(NOT_SENT),
    );
  },

  "the-tables-of-today": async (t, check) => {
    // The tables as they are on Neon now, with rows, then this slice's change.
    const folder = path.join(work, "slice-3-prisma");
    fs.cpSync(path.join(ROOT, "prisma"), folder, { recursive: true });
    for (const name of fs.readdirSync(path.join(folder, "migrations")))
      if (/^\d+/.test(name) && name >= "20261229")
        fs.rmSync(path.join(folder, "migrations", name), { recursive: true });
    const database = run + "_slice_3_tables";
    await admin.$executeRawUnsafe("CREATE DATABASE " + database);
    const url = base + "/" + database;
    migrate(url, path.join(folder, "schema.prisma"));
    const db = new PrismaClient({ datasourceUrl: url + "?connection_limit=2" });
    t.cleanUps.push(() => db.$disconnect());
    await db.$executeRaw`INSERT INTO "Shop" ("id", "name", "store", "companyLocationId") VALUES ('s', 's', 's', 's')`;
    const add = async (id, isOpen, status) => {
      await db.$executeRaw`INSERT INTO "Job" ("id", "shopId", "messageNumber", "repairOrderNumber", "vehicle", "vin", "work", "approvedCents", "isOpen", "changeNumber")
        VALUES (${id}, 's', ${id}, ${id}, 'x', 'x', 'x', 1, ${isOpen}, 1)`;
      await db.$executeRaw`INSERT INTO "PartRequest" ("id", "jobId", "status", "variantId", "sku", "title", "priceCents", "locationId", "readAt", "requestedBy", "requestedRole")
        VALUES (${id}, ${id}, ${status}, 'v', 's', 't', 1, 'l', now(), '1', 'advisor')`;
    };
    await add("closed-started", false, "started");
    await add("open-started", true, "started");
    await add("closed-ordering", false, "ordering");
    await add("closed-ordered", false, "ordered");
    await add("open-stopped", true, "stopped");
    const { ok, output } = migrate(url);
    check("the change works on today's tables", ok, output);
    const now = Object.fromEntries(
      (await db.$queryRaw`SELECT "id", "status" FROM "PartRequest"`).map(
        (r) => [r.id, r.status],
      ),
    );
    check(
      "only a request without a yes on a closed job is withdrawn",
      same(now, {
        ...now,
        "closed-started": "withdrawn",
        "open-started": "started",
        "closed-ordering": "ordering",
        "closed-ordered": "ordered",
        "open-stopped": "stopped",
      }),
      plain(now),
    );
    const [{ n }] =
      await db.$queryRaw`SELECT count(*)::int AS n FROM "ShopResult"`;
    check("no result is made for what ended before", n === 0);
  },

  "the-shop-systems-file": async (t, check) => {
    const store = await t.startStore();
    let system = await t.startShopSystem(store.address);
    const { stateFile } = system;
    const both = async () =>
      words((await system.show()) + (await system.jobs()));
    const says = async (what, word) => {
      const pages = [words(await system.show()), await screen(system)];
      check(
        what,
        pages.every((x) => x.includes(word) && x.includes("started empty")) &&
          system.seen.output.includes(word),
        system.seen.output + pages.join("\n"),
      );
    };
    await says(
      "no file at all: both pages and its output say so",
      "No saved file was found",
    );
    await system.press("send", { repairOrderNumber: "4127" });
    await endRequest(t);
    await wait(async () => (await results(t))[0].receivedAt);
    await system.stop();
    const good = fs.readFileSync(stateFile, "utf8");
    system = await t.startShopSystem(store.address, { stateFile });
    const again = await both();
    check(
      "a good file: its jobs and results are there after a restart",
      again.includes("4127") && again.includes("Ordered, #"),
      again,
    );
    check(
      "and it still says that the list once started empty",
      again.includes("started empty"),
    );
    await system.stop();

    // The app has a number that is an hour ahead of this computer's clock.
    const ahead = Date.now() + HOUR;
    const number = async () =>
      Number(
        (await t.db.job.findFirst({ where: { repairOrderNumber: "4127" } }))
          .changeNumber,
      );
    let last = ahead;
    await t.db.job.updateMany({
      where: { repairOrderNumber: "4127" },
      data: { changeNumber: ahead },
    });
    const parsed = JSON.parse(good);
    for (const [what, text] of [
      ["cut in half", good.slice(0, good.length / 2)],
      ["empty", ""],
      ["not JSON", "\0\0\0\0"],
      [
        "without its results",
        JSON.stringify({ ...parsed, results: undefined }),
      ],
      [
        "with results that are not results",
        JSON.stringify({
          ...parsed,
          results: { [CEDAR]: [{ outcome: "ordered" }] },
        }),
      ],
      [
        "with a number that is not a number",
        JSON.stringify({ ...parsed, changeNumber: "x" }),
      ],
      ["a list", "[]"],
    ]) {
      fs.writeFileSync(stateFile, text);
      system = await t.startShopSystem(store.address, { stateFile });
      await says(what + ": it says the file was damaged", "damaged");
      const kept = fs
        .readdirSync(path.dirname(stateFile))
        .filter((x) => x.startsWith(path.basename(stateFile) + ".damaged-"));
      check(
        what + ": the damaged file is kept",
        kept.some(
          (x) =>
            fs.readFileSync(path.join(path.dirname(stateFile), x), "utf8") ===
              text && system.seen.output.includes(x),
        ),
        kept.join(),
      );
      const { text: said } = await system.press("send", {
        repairOrderNumber: "4127",
        approved: "511.00",
      });
      const now = await number();
      check(
        what + ": the next message is newer than the app's last one",
        said.includes("The app changed the job") && now > last,
        words(said) + now,
      );
      last = now;
      await system.stop();
    }
    fs.rmSync(stateFile);
    store.broken = true;
    system = await t.startShopSystem(store.address, { stateFile });
    await says(
      "lost: it says that no file was found",
      "No saved file was found",
    );
    const { text: refused } = await system.press("send", {
      repairOrderNumber: "4127",
    });
    check(
      "lost, and the app is silent: nothing is sent with a guessed number",
      words(refused).includes("Not sent. This list started empty") &&
        (await number()) === last,
      words(refused),
    );
    store.broken = false;
    const { text: said } = await system.press("send", {
      repairOrderNumber: "4127",
    });
    check(
      "the app answers again: sent, with a higher number",
      said.includes("The app changed the job") && (await number()) > last,
      words(said),
    );
  },

  "the-file-of-slice-1": async (t, check) => {
    const store = await t.startStore();
    const stateFile = path.join(work, "slice-1-state.json");
    const changeNumber = Date.now() + HOUR;
    fs.writeFileSync(
      stateFile,
      JSON.stringify({
        changeNumber,
        last: { [CEDAR]: JSON.stringify(message({ changeNumber })) },
      }),
    );
    const system = await t.startShopSystem(store.address, { stateFile });
    const shown = await screen(system);
    check(
      "today's file is read, with its last job, and is not called damaged",
      shown.includes("4127") &&
        shown.includes("2019 Alder Crossing") &&
        !/damaged|started empty/.test(shown + system.seen.output),
      shown + system.seen.output,
    );
    await system.press("send");
    const [job] = await t.jobs();
    check(
      "and the change number goes on from it",
      Number(job.changeNumber) > changeNumber,
      plain(job),
    );
  },

  "clearing-jobs-with-results": async (t, check) => {
    const waiting = await endRequest(t);
    const stoppedWaiting = await endRequest(t, { status: "sold_out" });
    const stoppedReceived = await endRequest(t, { status: "sold_out" });
    const unclear = await endRequest(t, {
      status: "needs_person",
      holdsTurn: true,
    });
    await t.db.shopResult.updateMany({
      where: { partRequestId: stoppedReceived.request.id },
      data: { receivedAt: new Date() },
    });
    // No yes, so no result: only these two can go.
    for (const [number, status] of [
      ["8001", "started"],
      ["8002", "withdrawn"],
    ]) {
      await t.send(message({ repairOrderNumber: number }));
      const job = await t.db.job.findFirst({
        where: { repairOrderNumber: number },
      });
      const like = await t.db.partRequest.findUnique({
        where: { id: waiting.request.id },
      });
      await t.db.partRequest.create({
        data: { ...like, id: "request-" + number, jobId: job.id, status },
      });
    }
    const before = plain(await results(t));
    check(
      "start: six jobs, four results",
      (await t.jobs()).length === 6 && (await results(t)).length === 4,
    );
    const lines = [];
    const gone = await clearJobs(t.db, {
      remove: true,
      log: (x) => lines.push(x),
      ask: async () => "2",
    });
    const text = lines.join("\n");
    const left = (await t.jobs()).map((j) => j.repairOrderNumber).sort();
    check(
      "every job with a result is kept, also a stopped or a received one",
      gone === 2 &&
        same(
          left,
          [waiting, stoppedWaiting, stoppedReceived, unclear]
            .map((x) => x.number)
            .sort(),
        ) &&
        plain(await results(t)) === before,
      text + left,
    );
    check(
      "it says how many results still wait to be sent",
      text.includes("Kept: 4 job(s).") &&
        text.includes(
          "Results that the shop system does not have yet: 3. They are kept too.",
        ),
      text,
    );
    check(
      "the waiting results can still be sent",
      (await t.ask(CEDAR)).results.length === 3,
    );
  },

  // ---- the order rule: enough is left, whoever changed the stock ----

  ...Object.fromEntries(
    [
      // [what, start at Main, settings, ordered?, orders in Shopify]
      ["a-sale-with-3-left", 5, { saleAsReserved: "Millrace Main" }, true, 2],
      ["a-sale-with-2-left", 4, { saleAsReserved: "Millrace Main" }, true, 2],
      ["a-sale-with-1-left", 3, { saleAsReserved: "Millrace Main" }, false, 1],
      ["a-sale-with-0-left", 2, { saleAsReserved: "Millrace Main" }, false, 1],
      [
        "one-came-back-with-5-left",
        5,
        { whenReserved: { sku: PADS, main: 6 } },
        true,
        1,
      ],
      [
        "more-arrived-but-the-reservation-never-showed",
        5,
        { neverReserves: true, whenReserved: { sku: PADS, main: 9 } },
        false,
        0,
      ],
      // Our own reservation is clear, and nobody else changed anything.
      ["clear-and-the-last-part", 1, {}, true, 1],
      ["clear-with-1-left", 2, {}, true, 1],
    ].map(([what, main, config, isOrdered, inShopify]) => [
      "stock-" + what,
      async (t, check) => {
        const w = await openShop(t, { main, north: 0, ...config });
        const app = await w.app();
        const r = await requestPart(t, app);
        check(
          "start: " + main + " at Millrace Main",
          (await w.state()).stock[PADS][0] === main,
        );
        await r.yes();
        await w.settled();
        for (let i = 0; i < 200 && (await w.state()).reserved; i++)
          await sleep(25);
        const { status, orderRequest } = await r.now();
        const s = await w.state();
        check(
          isOrdered
            ? "it is ordered, once"
            : "a person must look, and nothing is ordered",
          status === (isOrdered ? "ordered" : "needs_person") &&
            s.made.length === inShopify &&
            (s.counts.CompleteDraft ?? 0) === (isOrdered ? 1 : 0),
          [
            status,
            orderRequest.message,
            plain(s.counts),
            w.lines.join("\n"),
          ].join("\n"),
        );
        check(
          "never sold twice, and nothing stays reserved",
          s.lowest >= 0 && s.reserved === 0,
          plain(s.stock),
        );
        const isUnclear = w.said("the change is not clear, but");
        check(
          "start: the change was " +
            (what.startsWith("clear") ? "" : "not ") +
            "clear",
          isUnclear === (isOrdered && !what.startsWith("clear") ? 1 : 0),
          w.lines.join("\n"),
        );
      },
    ]),
  ),

  "stock-that-keeps-changing-with-plenty-left": async (t, check) => {
    const w = await openShop(t, { main: 60, north: 0 });
    const app = await w.app();
    const r = await requestPart(t, app);
    await r.yes();
    let sold = 0;
    let isDone = false;
    const busy = (async () => {
      // A sale every 8 seconds, so the stock is never the same for 30.
      while (!isDone && sold < 40) {
        await sleep(real(8));
        if ((await w.fake("PAY", { sku: PADS })).paid) sold++;
      }
    })();
    await w.settled();
    isDone = true;
    await busy;
    const s = await w.state();
    check(
      "a busy store does not stop the order",
      (await r.now()).status === "ordered" &&
        s.made.length === sold + 1 &&
        s.lowest >= 0,
      (await r.now()).orderRequest.message + w.lines.join("\n"),
    );
    check(
      "start: the stock really kept changing",
      sold >= 5 && w.said("the stock kept changing") === 1,
      sold + w.lines.join("\n"),
    );
  },

  "stock-that-keeps-changing-with-few-left": async (t, check) => {
    // It never settles, and at the end it happens to look like only our own
    // reservation. That is not clear, and 1 is not enough.
    const w = await openShop(t, { main: 2, north: 0 });
    const wakeFile = path.join(work, "slice-4-few.wake");
    const app = await w.app("A", { freezeAt: "reserve:shown", wakeFile });
    const r = await requestPart(t, app);
    await r.yes();
    for (let i = 0; !app.seen.frozen && i < 60; i++) {
      if ((await w.state()).reserved)
        await w.set({ sku: PADS, main: i % 2 ? 1 : 0 });
      await sleep(real(8));
    }
    await w.set({ sku: PADS, main: 1 });
    check(
      "start: it kept changing, and 1 is left next to our own",
      app.seen.frozen &&
        w.said("the stock kept changing") === 1 &&
        (await w.state()).stock[PADS][0] === 1,
      w.lines.join("\n"),
    );
    fs.writeFileSync(wakeFile, "");
    await w.settled();
    check(
      "a person must look, and nothing is ordered",
      (await r.now()).status === "needs_person" &&
        !(await w.state()).counts.CompleteDraft,
      plain((await r.now()).orderRequest),
    );
  },

  "new-words-are-no-new-result": async (t, check) => {
    // The reservation can't be removed, so the words for the person change.
    const w = await openShop(t, {
      main: 3,
      north: 0,
      saleAsReserved: "Millrace Main",
      keepsReservation: true,
    });
    const app = await w.app();
    const r = await requestPart(t, app);
    await r.yes();
    check(
      "start: the words changed after it needed a person",
      await wait(async () =>
        (await r.now()).orderRequest.message?.includes("not seen to go"),
      ),
      w.lines.join("\n"),
    );
    check(
      "there is still one result",
      (await results(t)).length === 1 &&
        (await r.now()).status === "needs_person",
      plain(await results(t)),
    );
  },

  "by-hand-in-a-browser": async (t, check) => {
    const store = await t.startStore();
    const system = await t.startShopSystem(store.address);
    const browser = await openBrowser();
    t.cleanUps.push(browser.close);
    await browser.go(system.home);
    await browser.until(has("Shop system"));
    await browser.run(
      "[...document.querySelectorAll('a')].find((x) => x.textContent.includes('Jobs and results')).click()",
    );
    let text = await browser.until(has("No jobs yet"));
    check(
      "start: the jobs page is open and empty",
      has("No jobs yet")(text),
      text,
    );
    const { row } = await endRequest(t);
    text = await browser.until(has("Ordered, " + row.orderName));
    check(
      "a result appears by itself",
      has("Ordered, " + row.orderName)(text),
      text,
    );
    await browser.size(360, 740);
    await browser.go(system.home + "/jobs");
    await browser.until(has("Ordered, "));
    check(
      "it fits on a phone",
      await browser.run("document.documentElement.scrollWidth <= innerWidth"),
    );
  },
};

await runTests(tests);
