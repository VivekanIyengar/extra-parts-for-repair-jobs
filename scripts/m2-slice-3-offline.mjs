// M2 slice 3, offline tests: a phone yes makes one order.
//   node scripts/m2-slice-3-offline.mjs <folder with initdb and pg_ctl> [test names]
//
// The app runs as its own program (m2-app-server.mjs), so a test can kill it.
// Shopify is the invented one of M0's tests, also its own program. Every order
// is counted there, not in what the app says.
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { setImmediate } from "node:timers";
import { signedHeaders } from "../app/order-runner.server.mjs";
import { SHOP } from "./b2b-order-test.mjs";
import { clearJobs } from "./m2-clear-jobs.mjs";
import { MAIN } from "./m2-fake-shopify.mjs";
import {
  ADVISOR,
  APP_SECRET,
  CEDAR,
  HERE,
  MECHANIC,
  NAMES,
  STRANGER,
  TIN,
  TIN_ADVISOR,
  contactOf,
  has,
  message,
  plain,
  repeatedQuery,
  runTests,
  secret,
  shopifyQuery,
  sleep,
  work,
} from "./m2-offline-kit.mjs";
import {
  cardSays,
  ADVISOR_2,
  MECHANIC_2,
  PADS,
  SENSOR,
  SPEED,
  codeIn,
  companyOf,
  expectOrders,
  openShop,
  placeOf,
  real,
  requestPart,
  words,
} from "./m2-order-kit.mjs";
import { people } from "./m2-people.mjs";

const MINUTE = 60_000;
const PAST_THE_YES = "The car owner said yes: order it";

/** The steps of an order where a program can be killed. The same as in M0. */
const KILL_POINTS = [
  "before:Preflight",
  "before:CreateDraft",
  "after:CreateDraft",
  "saved:drafted",
  "after:AddTerms",
  "before:ReservePart",
  "after:ReservePart",
  "reserve:shown",
  "before-completing",
  "saved:completing",
  "after:CompleteDraft",
  "saved:ordered",
  "before:MoveFulfillmentOrder",
  "after:MoveFulfillmentOrder",
];

const tests = {
  "a-yes-makes-each-shops-own-order": async (t, check) => {
    // Slow on purpose, so that the page can be seen to answer first.
    const w = await openShop(t, { completeDelays: [real(10), 0] });
    const app = await w.app();
    const cedar = await requestPart(t, app, { repairOrderNumber: "4127" });
    const tin = await requestPart(t, app, {
      who: TIN_ADVISOR,
      shopId: TIN,
      repairOrderNumber: "RO-88",
      vehicle: "2017 Birch Vale",
    });
    const start = await w.state();
    check(
      "start: two requests, no yes, no draft, no order",
      (await t.db.phoneYes.count()) === 0 &&
        (await t.db.orderRequest.count()) === 0 &&
        !start.counts.CreateDraft &&
        start.made.length === 0,
    );
    const form = (await app.visit(ADVISOR, cedar.place("yes"))).text;
    check(
      "the yes page: whose price it is, and whose it is not",
      words(form).includes("Your shop's price $46.40") &&
        words(form).includes("This is not the car owner's price.") &&
        !/price to confirm/i.test(form),
      words(form),
    );
    check(
      "the yes page: price and stock now, this shop's names, none chosen",
      /Now \$46\.40, 8 available/.test(words(form)) &&
        form.includes('value="Dana"') &&
        form.includes('value="Lee"') &&
        !form.includes("Robin") &&
        !/\bchecked\b/.test(form) &&
        form.includes(PAST_THE_YES),
      form,
    );
    const from = Date.now();
    const answer = await cedar.yes(ADVISOR, "Dana");
    const saved = await cedar.now();
    check(
      "the page answers before the order is made",
      words(answer.text).includes("Saved") &&
        (await w.state()).made.length === 0,
      `${Date.now() - from} ms ${words(answer.text)}`,
    );
    check(
      "the yes is saved with the name, the login, the time and the price",
      saved.phoneYes?.name === "Dana" &&
        saved.phoneYes.customerId === ADVISOR &&
        saved.phoneYes.priceCents === 4640 &&
        Math.abs(saved.phoneYes.saidAt - from) < 5000,
      plain(saved.phoneYes),
    );
    const during = await cedar.page(MECHANIC);
    check(
      "the job says it is being ordered",
      cardSays(during, "Being ordered", "This can take a few minutes") &&
        !during.includes("Record phone yes") &&
        !/ Remove /.test(during),
      during,
    );
    await tin.yes(TIN_ADVISOR, "Robin");
    check("both orders finish", await w.settled(), w.lines.join("\n"));
    const made = await expectOrders(t, w, check, [cedar, tin]);
    for (const [r, shop, price, days, street, po, vehicle] of [
      [
        cedar,
        CEDAR,
        "46.4",
        30,
        "12 Cedar St",
        "RO-4127",
        "2019 Alder Crossing",
      ],
      [tin, TIN, "49.3", 15, "9 Lantern Rd", "RO-88", "2017 Birch Vale"],
    ]) {
      const row = await r.now();
      const order = made.find((o) => o.id === row.orderRequest.orderId);
      const name = NAMES[shop];
      check(
        `${name}: its own location, contact and addresses`,
        order?.purchasingEntity.company.id === companyOf(shop) &&
          order.purchasingEntity.location.id === placeOf(shop) &&
          order.purchasingEntity.contact.id === contactOf(shop) &&
          order.shippingAddress.address1 === street &&
          order.billingAddress.address1 === street,
        plain(order),
      );
      const [line, ...others] = order.lineItems.nodes;
      check(
        `${name}: one of the part, at its own price and terms`,
        !others.length &&
          line.quantity === 1 &&
          line.variant.id === row.variantId &&
          line.originalUnitPriceSet.shopMoney.amount === price &&
          order.paymentTerms.dueInDays === days,
        plain(order),
      );
      check(
        `${name}: the repair order and the car, as details and as the note`,
        order.note === `${po}, ${vehicle}` &&
          order.poNumber === po &&
          plain(order.customAttributes) ===
            plain([
              { key: "Repair order", value: po },
              { key: "Vehicle", value: vehicle },
            ]),
        plain(order),
      );
      check(
        `${name}: from Millrace Main`,
        order.fulfillmentOrders.nodes[0].assignedLocation.location.id === MAIN,
      );
    }
    const done = await cedar.page(MECHANIC);
    const { orderRequest } = await cedar.now();
    check(
      "the job shows the order number, and who recorded the yes",
      cardSays(done, "Ordered", `Order ${orderRequest.orderName}.`) &&
        done.includes("Yes by phone, recorded by Dana"),
      done,
    );
    const part = words(
      (await app.visit(MECHANIC, `/${cedar.job.id}/parts/${PADS}`)).text,
    );
    check(
      "the part says it was ordered, and can be requested again",
      part.includes(`Already ordered on this job, ${orderRequest.orderName}`) &&
        part.includes("Request this part"),
      part,
    );
    await cedar.ask();
    check(
      "a second request on the same job is a new row",
      (await t.db.partRequest.count({ where: { jobId: cedar.job.id } })) === 2,
    );
  },

  "two-yeses-make-one": async (t, check) => {
    const w = await openShop(t, { main: 30 });
    const [a, b] = [await w.app("A"), await w.app("B")];
    const requests = [];
    let right = 0;
    let wrong = "";
    for (let i = 0; i < 12; i++) {
      const r = await requestPart(t, a);
      requests.push(r);
      const mine = await r.code(ADVISOR, "yes");
      const theirs = await r.code(ADVISOR_2, "yes");
      if ((await t.db.phoneYes.count()) !== i) wrong ||= "a yes too early";
      // The same button twice, on two programs, and a second advisor.
      const answers = await Promise.all([
        r.press(ADVISOR, "yes", { code: mine, name: "Dana" }, a),
        r.press(ADVISOR, "yes", { code: mine, name: "Dana" }, b),
        r.press(ADVISOR_2, "yes", { code: theirs, name: "Lee" }, b),
      ]);
      const texts = answers.map((x) => words(x.text));
      const { phoneYes, orderRequest } = await r.now();
      if (
        phoneYes &&
        orderRequest &&
        texts.filter((x) => x.includes("Saved")).length === 1 &&
        texts.filter((x) => x.includes("already recorded")).length === 2 &&
        texts.every((x) => x.includes("Saved") || x.includes(phoneYes.name))
      )
        right++;
      else wrong ||= texts.join("\n");
    }
    check(
      "at the same moment: one yes, and everyone is told whose",
      right === 12,
      `${right} of 12. ${wrong}`,
    );
    check(
      "one saved yes and one order row for each",
      (await t.db.phoneYes.count()) === 12 &&
        (await t.db.orderRequest.count()) === 12,
    );
    check("all finish", await w.settled(1500), w.lines.join("\n"));
    await expectOrders(t, w, check, requests);
    const [first] = requests;
    const again = await first.press(ADVISOR, "yes", { code: "", name: "Dana" });
    check(
      "a press much later changes nothing",
      words(again.text).includes("already recorded") &&
        (await w.state()).made.length === 12,
      words(again.text),
    );
  },

  "refused-by-hand": async (t, check) => {
    const w = await openShop(t);
    const app = await w.app();
    const r = await requestPart(t, app);
    const other = await requestPart(t, app);
    const mechanicsPage = await r.page(MECHANIC);
    const advisorsPage = await r.page(ADVISOR);
    check(
      "only an advisor sees the yes button",
      advisorsPage.includes("Record phone yes") &&
        !mechanicsPage.includes("Record phone yes") &&
        mechanicsPage.includes("Front Brake Pad Set"),
      mechanicsPage,
    );
    const code = await r.code(ADVISOR, "yes");
    const removeCode = await r.code(ADVISOR, "remove");
    const partCode = codeIn(
      (await app.visit(ADVISOR, `/${r.job.id}/parts/${SENSOR}`)).text,
    );
    const looked = await app.visit(MECHANIC, r.place("yes"));
    check(
      "a mechanic who opens the yes page is refused",
      looked.status === 403 && !codeIn(looked.text),
      words(looked.text),
    );
    const name = "Dana";
    for (const [what, who, form, options] of [
      ["a mechanic, with an advisor's code", MECHANIC, { code, name }],
      ["a mechanic, with no code", MECHANIC, { name }],
      ["another shop's advisor", TIN_ADVISOR, { code, name }],
      ["a stranger", STRANGER, { code, name }],
      ["nobody", "", { code, name }],
      ["another shop's name", ADVISOR, { code, name: "Robin" }],
      ["a name on no list", ADVISOR, { code, name: "Sam" }],
      ["no name", ADVISOR, { code }],
      ["no code", ADVISOR, { name }],
      ["another advisor's code", ADVISOR_2, { code, name }],
      ["the code of the remove button", ADVISOR, { code: removeCode, name }],
      ["the code of a part's button", ADVISOR, { code: partCode, name }],
      [
        "the code of another request",
        ADVISOR,
        { code: await other.code(ADVISOR, "yes"), name },
      ],
      ["a changed code", ADVISOR, { code: `${code.slice(0, -1)}x`, name }],
      ["not signed by Shopify", ADVISOR, { code, name }, { key: secret() }],
    ]) {
      const answer = await app.visit(who, r.place("yes"), form, options);
      const now = await r.now();
      check(
        `refused: ${what}`,
        now.status === "started" &&
          !now.phoneYes &&
          !now.orderRequest &&
          answer.status < 500 &&
          !words(answer.text).includes("Saved"),
        words(answer.text),
      );
    }
    const wrongJob = await app.visit(
      ADVISOR,
      `/${other.job.id}/requests/${r.request.id}/yes`,
      { code, name },
    );
    check(
      "refused: at another job's address",
      wrongJob.status === 404 && (await r.now()).status === "started",
    );
    const website = await app.show(r.place("yes"), shopifyQuery(ADVISOR), {
      method: "POST",
      headers: { "Sec-Fetch-Site": "cross-site" },
      body: new URLSearchParams({ code, name }),
    });
    check(
      "refused: a press from another website",
      website.status === 403 && (await r.now()).status === "started",
    );
    check("nothing was sent to Shopify", !(await w.state()).counts.Preflight);
    const good = await r.press(ADVISOR, "yes", { code, name });
    check(
      "the same code, pressed by its advisor with a good name, is saved",
      words(good.text).includes("Saved") &&
        (await r.now()).phoneYes?.name === name,
      words(good.text),
    );
    await w.settled();
  },

  "no-button-without-the-same-price": async (t, check) => {
    const w = await openShop(t);
    const app = await w.app();
    const r = await requestPart(t, app);
    const prices = (cedar) => ({
      prices: { [placeOf(CEDAR)]: cedar, [placeOf(TIN)]: "49.3" },
    });
    const good = { main: 8, isTracked: true, ...prices("46.4") };
    const look = async () => {
      const { text } = await app.visit(ADVISOR, r.place("yes"));
      return { text: words(text), hasButton: text.includes(PAST_THE_YES) };
    };
    check("start: there is a button", (await look()).hasButton);
    for (const [what, changes, said] of [
      ["higher", prices("47.2"), "changed from $46.40 to $47.20"],
      ["lower", prices("40.0"), "changed from $46.40 to $40.00"],
      ["not clear", prices("46.401"), "is not clear now"],
      ["sold out", { main: 0 }, "Sold out at Millrace Main"],
    ]) {
      await w.set({ sku: PADS, ...good, ...changes });
      const { text, hasButton } = await look();
      check(
        `${what}: no button, and it says what to do`,
        !hasButton &&
          text.includes(said) &&
          text.includes("Remove it and request it again"),
        text,
      );
    }
    await w.set({ sku: PADS, ...good, isTracked: false });
    check("unknown stock: the button stays", (await look()).hasButton);
    await w.set({ sku: PADS, ...good });
    await w.set({ isDown: true });
    const down = await look();
    check(
      "Shopify can't be read: the button stays, and it says so",
      down.hasButton && down.text.includes("Shopify could not be read"),
      down.text,
    );
    await w.set({ isDown: false });
    const code = await r.code(ADVISOR, "yes");
    await t.db.shop.update({
      where: { id: CEDAR },
      data: { companyContactId: null },
    });
    const answer = await r.press(ADVISOR, "yes", { code, name: "Dana" });
    check(
      "a shop with no contact can't order, also by hand",
      !(await look()).hasButton &&
        answer.status === 403 &&
        (await r.now()).status === "started",
      words(answer.text),
    );
    // The clock of the kit's own copy of the pages can be moved.
    await t.db.shop.update({
      where: { id: CEDAR },
      data: { companyContactId: contactOf(CEDAR) },
    });
    for (const action of ["yes", "remove"]) {
      t.clock.ahead = 0;
      const old = codeIn((await t.visit(ADVISOR, r.place(action))).text);
      t.clock.ahead = 30 * MINUTE;
      const late = await t.visit(ADVISOR, r.place(action), {
        form: { code: old, name: "Dana" },
      });
      check(
        `after 30 minutes the ${action} button saves nothing`,
        Boolean(old) &&
          words(late.text).includes("more than 30 minutes") &&
          (await r.now()).status === "started",
        words(late.text),
      );
    }
  },

  "removing-a-part": async (t, check) => {
    const w = await openShop(t);
    const app = await w.app();
    const mine = await requestPart(t, app, { who: MECHANIC });
    const advisors = await requestPart(t, app, { who: ADVISOR });
    check(
      "the login that asked, and any advisor, see Remove; others don't",
      / Remove /.test(await mine.page(MECHANIC)) &&
        / Remove /.test(await mine.page(ADVISOR_2)) &&
        !/ Remove /.test(await mine.page(MECHANIC_2)) &&
        !/ Remove /.test(await advisors.page(MECHANIC)),
    );
    const ask = await app.visit(MECHANIC, mine.place("remove"));
    check(
      "it asks once, and opening the page removes nothing",
      words(ask.text).includes("Remove this part?") &&
        ask.text.includes("Remove it</button>") &&
        ask.text.includes("Keep it</a>") &&
        (await mine.now()).status === "started",
      words(ask.text),
    );
    const code = await mine.code(MECHANIC, "remove");
    const advisorsCode = await advisors.code(ADVISOR, "remove");
    for (const [what, r, who, sent] of [
      ["a mechanic, for an advisor's part", advisors, MECHANIC, advisorsCode],
      ["another mechanic", mine, MECHANIC_2, code],
      ["another shop's advisor", mine, TIN_ADVISOR, code],
      ["no code", mine, MECHANIC, ""],
      [
        "the code of the yes button",
        mine,
        ADVISOR,
        await mine.code(ADVISOR, "yes"),
      ],
    ]) {
      const answer = await r.press(who, "remove", { code: sent });
      check(
        `refused: ${what}`,
        (await r.now()).status === "started" &&
          [403, 404, 200].includes(answer.status) &&
          !words(answer.text).includes("Removed"),
        words(answer.text),
      );
    }
    const before = Date.now();
    const done = await mine.press(MECHANIC, "remove", { code });
    const row = await mine.now();
    check(
      "the row stays, with who and when",
      words(done.text).includes("Removed") &&
        row.status === "removed" &&
        row.removedBy === MECHANIC &&
        Math.abs(row.removedAt - before) < 5000,
      plain(row),
    );
    check(
      "it is not on the job any more",
      !(await mine.page(ADVISOR)).includes("Front Brake Pad Set"),
    );
    const late = await mine.press(ADVISOR, "yes", { code: "", name: "Dana" });
    check(
      "a removed part takes no yes",
      words(late.text).includes("was removed") &&
        (await t.db.phoneYes.count()) === 0,
      words(late.text),
    );
    const again = await mine.ask();
    check(
      "the part can be requested again, as a new row",
      again.id !== mine.request.id &&
        (await t.db.partRequest.count({ where: { jobId: mine.job.id } })) === 2,
    );
    await advisors.press(ADVISOR_2, "remove", {
      code: await advisors.code(ADVISOR_2, "remove"),
    });
    check(
      "another advisor can remove it",
      (await advisors.now()).removedBy === ADVISOR_2,
    );
    check(
      "the database refuses a removed row without who and when",
      (await t.db.partRequest
        .update({ where: { id: again.id }, data: { status: "removed" } })
        .then(
          () => "saved",
          () => "refused",
        )) === "refused",
    );

    // After the yes, with a code that was good before it.
    const ordered = await requestPart(t, app);
    const old = await ordered.code(MECHANIC, "remove");
    const olds = await ordered.code(ADVISOR, "remove");
    await ordered.yes();
    for (const [when, wait] of [
      ["while it is ordered", async () => {}],
      ["when it is ordered", () => w.settled()],
    ]) {
      await wait();
      const answers = [
        await ordered.press(MECHANIC, "remove", { code: old }),
        await ordered.press(ADVISOR, "remove", { code: olds }),
      ];
      check(
        `${when}: it can't be removed, even by hand`,
        ["ordering", "ordered"].includes((await ordered.now()).status) &&
          answers.every((x) => words(x.text).includes("already recorded")) &&
          !/ Remove /.test(await ordered.page(ADVISOR)),
        answers.map((x) => words(x.text)).join("\n"),
      );
    }
    await expectOrders(t, w, check, [ordered]);
  },

  "yes-or-remove-at-the-same-moment": async (t, check) => {
    const w = await openShop(t, { main: 60 });
    // Two programs. They make no orders until all rounds are over, so that a
    // wrong order cannot hide behind a slow one.
    const [a, b] = [
      await w.app("A", { isIdle: true }),
      await w.app("B", { isIdle: true }),
    ];
    const ROUNDS = 40;
    // A timer on Windows can be 15 ms late. This is not.
    const exactly = async (ms) => {
      for (const end = performance.now() + ms; performance.now() < end;)
        await new Promise((resolve) => setImmediate(resolve));
    };
    let lead = 0; // milliseconds that the yes waits
    const requests = [];
    let wrong = "";
    for (let i = 0; i < ROUNDS; i++) {
      const r = await requestPart(t, a);
      requests.push(r);
      const [yes, remove] = [
        await r.code(ADVISOR, "yes"),
        await r.code(MECHANIC, "remove"),
      ];
      if ((await r.now()).status !== "started") wrong ||= "not started";
      const [yesFrom, removeFrom] = i % 2 ? [a, b] : [b, a];
      const [said, removed] = await Promise.all([
        exactly(Math.max(0, lead)).then(() =>
          r.press(ADVISOR, "yes", { code: yes, name: "Dana" }, yesFrom),
        ),
        exactly(Math.max(0, -lead)).then(() =>
          r.press(MECHANIC, "remove", { code: remove }, removeFrom),
        ),
      ]);
      const now = await r.now();
      const isYes = now.status === "ordering";
      // Whoever won starts a little later next time. So the rounds stay close to
      // the moment where the two really meet.
      lead += isYes ? 1 : -1;
      const isRight =
        (isYes || now.status === "removed") &&
        Boolean(now.phoneYes) === isYes &&
        Boolean(now.orderRequest) === isYes &&
        Boolean(now.removedBy) === !isYes &&
        words(said.text).includes("Saved") === isYes &&
        / Removed /.test(words(removed.text)) === !isYes &&
        // The other person is told what really happened.
        words(isYes ? removed.text : said.text).includes(
          isYes ? "already recorded" : "was removed",
        );
      if (!isRight)
        wrong ||= `round ${i}: ${plain(now)}\n${words(said.text)}\n${words(removed.text)}`;
    }
    const rows = await Promise.all(requests.map((r) => r.now()));
    const ordering = requests.filter((_, i) => rows[i].status === "ordering");
    check("only one of the two counts, in every round", !wrong, wrong);
    check(
      "start: both really won some rounds",
      ordering.length >= 5 && ROUNDS - ordering.length >= 5,
      `${ordering.length} yes, ${ROUNDS - ordering.length} removed`,
    );
    check("start: nothing was ordered yet", !(await w.state()).made.length);
    await a.stop();
    await b.stop();
    const app = await w.app("C");
    await app.continue();
    check("all orders finish", await w.settled(3000), w.lines.join("\n"));
    await expectOrders(t, w, check, ordering);
  },

  "closed-jobs": async (t, check) => {
    const w = await openShop(t, { completeDelays: [real(8)] });
    const app = await w.app();
    const r = await requestPart(t, app);
    const code = await r.code(ADVISOR, "yes");
    const remove = await r.code(ADVISOR, "remove");
    await r.close();
    const page = await r.page(ADVISOR);
    const answers = [
      await r.press(ADVISOR, "yes", { code, name: "Dana" }),
      await r.press(ADVISOR, "remove", { code: remove }),
    ];
    check(
      "a closed job takes no yes and no removal, also by hand",
      page.includes("Closed") &&
        !page.includes("Record phone yes") &&
        !/ Remove /.test(page) &&
        answers.every((x) => words(x.text).includes("closed")) &&
        (await r.now()).status === "withdrawn" &&
        (await t.db.phoneYes.count()) === 0,
      answers.map((x) => words(x.text)).join("\n"),
    );
    const late = await requestPart(t, app);
    await late.yes();
    await late.close();
    check(
      "start: closed after the yes, before the order",
      (await t.db.job.findUnique({ where: { id: late.job.id } })).isOpen ===
        false && (await w.state()).made.length === 0,
    );
    check("it finishes", await w.settled(), w.lines.join("\n"));
    await expectOrders(t, w, check, [late]);
    const done = await late.page(MECHANIC);
    check(
      "the closed job shows its order",
      cardSays(done, "Ordered", "Order #"),
      done,
    );

    // Closed at about the same moment: a yes and its order, or neither.
    await w.set({ sku: SENSOR, main: 30 }); // enough for every round
    let bad = "";
    for (let i = 0; i < 12; i++) {
      const one = await requestPart(t, app, { sku: SENSOR });
      const mine = await one.code(ADVISOR, "yes");
      const [said] = await Promise.all([
        one.press(ADVISOR, "yes", { code: mine, name: "Lee" }),
        sleep(i % 6).then(one.close),
      ]);
      const now = await one.now();
      const isYes = words(said.text).includes("Saved");
      if (
        Boolean(now.phoneYes) !== isYes ||
        Boolean(now.orderRequest) !== isYes
      )
        bad ||= `${words(said.text)} ${plain(now)}`;
    }
    check(
      "closed at about the same moment: a yes and its order, or neither",
      !bad,
      bad,
    );
    await w.settled(1500);

    // The message that closes the job is being saved while the yes is pressed.
    for (const action of ["yes", "remove"]) {
      const one = await requestPart(t, app, { sku: SENSOR });
      const mine = await one.code(ADVISOR, action);
      let isAnswered = false;
      let pressing;
      await t.db.$transaction(async (tx) => {
        await tx.job.update({
          where: { id: one.job.id },
          data: { isOpen: false },
        });
        pressing = one
          .press(ADVISOR, action, { code: mine, name: "Lee" })
          .finally(() => (isAnswered = true));
        await sleep(600);
        check(`start: the ${action} waits for the message`, !isAnswered);
      });
      const said = words((await pressing).text);
      const now = await one.now();
      check(
        `closed at the same moment: no ${action}`,
        said.includes("closed") &&
          now.status === "started" &&
          !now.phoneYes &&
          !now.orderRequest,
        `${said} ${plain(now)}`,
      );
      // Closing withdraws such a request. If one is ever left, the page itself
      // must not offer it either.
      const left = await one.page(ADVISOR);
      check(
        "a request that is left on a closed job has no buttons",
        left.includes("Wheel Speed Sensor") &&
          left.includes("Not ordered.") &&
          !left.includes("Record phone yes") &&
          !/ Remove /.test(left),
        left,
      );
    }
  },

  // The program is killed at every point where something could be lost. Another
  // one starts, and only the helper asks it to go on. Nobody presses.
  ...Object.fromEntries(
    KILL_POINTS.map((killAt) => [
      `killed-${killAt.replace(":", "-").toLowerCase()}`,
      async (t, check) => {
        const w = await openShop(t, { draftsGoTo: "Millrace North" });
        const a = await w.app("A", { killAt });
        const r = await requestPart(t, a);
        await r.yes();
        await Promise.race([a.ended, sleep(15_000)]);
        check(
          `the first program was killed at ${killAt}`,
          a.seen.killed === killAt,
        );
        const before = await r.now();
        check(
          "start: the yes is saved, and the order is not finished",
          before.status === "ordering" && Boolean(before.phoneYes),
          plain(before),
        );
        const b = await w.app("B");
        w.helper(b);
        check("it finishes by itself", await w.settled(), w.lines.join("\n"));
        const now = await r.now();
        check("ordered", now.status === "ordered", plain(now));
        await expectOrders(t, w, check, [r]);
        const { stock, counts } = await w.state();
        check(
          "the part came from Millrace Main, once",
          plain(stock[PADS]) === plain([7, 4]),
          plain(stock[PADS]),
        );
        check("one complete was sent", counts.CompleteDraft === 1);
      },
    ]),
  ),

  // Shopify has the request to complete the draft, and the server is killed
  // before any answer. Nothing more is saved. This Shopify would also accept a
  // second complete, so only the app can prevent a second order.
  ...Object.fromEntries(
    [
      ["before-the-next-program-looks", 4],
      // After the takeover at 60 s, so the next program finds no order at first.
      ["after-the-next-program-looks", 90],
    ].map(([when, seconds]) => [
      `killed-while-shopify-works-ordered-${when}`,
      async (t, check) => {
        const w = await openShop(t, {
          completeDelays: [real(seconds)],
          allowDouble: true,
        });
        const a = await w.app("A");
        const r = await requestPart(t, a);
        await r.yes();
        const got = async () => (await w.state()).counts.CompleteDraft ?? 0;
        for (let i = 0; i < 1000 && !(await got()); i++) await sleep(5);
        const gotAt = Date.now();
        await a.stop();
        const atKill = await w.state();
        const { orderRequest: saved } = await r.now();
        check(
          "start: Shopify got one complete, and the server was killed before an order",
          atKill.counts.CompleteDraft === 1 && atKill.made.length === 0,
          plain(atKill.counts),
        );
        const b = await w.app("B");
        w.helper(b);
        for (let i = 0; i < 1500 && !w.said("TOOK OVER"); i++) await sleep(10);
        const isThere = (await w.state()).made.length === 1;
        check(
          "start: the next program took over at the intended moment",
          w.said("TOOK OVER") === 1 && isThere === seconds < 60,
          w.lines.join("\n"),
        );
        check("it finishes by itself", await w.settled(), w.lines.join("\n"));
        // Also wait for what the first complete still does.
        await sleep(Math.max(0, gotAt + real(seconds) + 1000 - Date.now()));
        await expectOrders(t, w, check, [r]);
        check("one complete was sent", (await got()) === 1, w.lines.join("\n"));
        const now = await r.now();
        check("the job says ordered", now.status === "ordered", plain(now));
        check(
          "completing, the draft and the stock were saved before it was sent",
          saved.status === "completing" &&
            saved.draftId !== null &&
            saved.stockBefore !== null,
          plain(saved),
        );
      },
    ]),
  ),

  "lost-replies": async (t, check) => {
    const w = await openShop(t, { draftsGoTo: "Millrace North" });
    const requests = [];
    for (const loseReplyTo of [
      "CreateDraft",
      "AddTerms",
      "CompleteDraft",
      "MoveFulfillmentOrder",
    ]) {
      const app = await w.app(loseReplyTo, { loseReplyTo });
      const r = await requestPart(t, app);
      requests.push(r);
      await r.yes();
      check(`${loseReplyTo}: finishes`, await w.settled(), w.lines.join("\n"));
      check(
        `${loseReplyTo}: the reply was really lost, and it is ordered`,
        w.said(`THREW AWAY Shopify's reply to ${loseReplyTo}`) === 1 &&
          (await r.now()).status === "ordered",
        w.lines.join("\n"),
      );
    }
    await expectOrders(t, w, check, requests);
    const { counts } = await w.state();
    check(
      "nothing was sent twice",
      counts.CreateDraft === 4 && counts.CompleteDraft === 4,
      plain(counts),
    );
  },

  "last-part-for-two-shops": async (t, check) => {
    // Slow, so that the second shop always comes while the first one is being
    // ordered.
    const w = await openShop(t, {
      main: 1,
      north: 5,
      completeDelays: [real(10), real(10)],
    });
    const [a, b] = [await w.app("A"), await w.app("B")];
    const cedar = await requestPart(t, a);
    const tin = await requestPart(t, b, { who: TIN_ADVISOR, shopId: TIN });
    const codes = [
      await cedar.code(ADVISOR, "yes"),
      await tin.code(TIN_ADVISOR, "yes"),
    ];
    check(
      "start: one part at Millrace Main",
      (await w.state()).stock[PADS][0] === 1,
    );
    await Promise.all([
      cedar.press(ADVISOR, "yes", { code: codes[0], name: "Lee" }),
      tin.press(TIN_ADVISOR, "yes", { code: codes[1], name: "Robin" }),
    ]);
    check("start: both shops have a yes", (await t.db.phoneYes.count()) === 2);
    // Like the helper does. A program can be busy with the other shop's order,
    // so without this, one order could wait for the other only by accident.
    await Promise.all([a.continue(), b.continue()]);
    let during = await w.state();
    for (let i = 0; i < 1000 && !during.counts.CompleteDraft; i++) {
      await sleep(5);
      during = await w.state();
    }
    await sleep(real(6)); // long enough for the second one to make a draft too
    during = await w.state();
    check(
      "start: the first is being ordered, and there is no order yet",
      during.counts.CompleteDraft >= 1 && during.made.length === 0,
      plain(during.counts),
    );
    check(
      "meanwhile nothing is sent to Shopify for the second shop",
      during.counts.CreateDraft === 1 && during.counts.CompleteDraft === 1,
      plain(during.counts),
    );
    check("both finish", await w.settled(), w.lines.join("\n"));
    const all = [
      [cedar, ADVISOR],
      [tin, TIN_ADVISOR],
    ];
    const rows = await Promise.all(all.map(([r]) => r.now()));
    const won = all.filter((_, i) => rows[i].status === "ordered");
    const lost = all.filter((_, i) => rows[i].status === "stopped");
    check(
      "one shop gets it, and the other is told",
      won.length === 1 && lost.length === 1,
      plain(rows),
    );
    const page = await lost[0]?.[0].page(lost[0][1]);
    check(
      "the job says that nothing was ordered, and why",
      cardSays(page, "Stopped", "Nothing ordered. Sold out at Millrace Main."),
      page,
    );
    await expectOrders(t, w, check, [won[0][0]]);
  },

  "start-and-helper-never-do-a-step-twice": async (t, check) => {
    const w = await openShop(t, {
      draftsGoTo: "Millrace North",
      completeDelays: [real(8)],
    });
    const [a, b] = [await w.app("A"), await w.app("B")];
    const r = await requestPart(t, a);
    w.helper(a, 20);
    w.helper(b, 20);
    await sleep(300);
    await r.yes();
    check("it finishes", await w.settled(), w.lines.join("\n"));
    await expectOrders(t, w, check, [r]);
    const { counts } = await w.state();
    check(
      "every change was sent to Shopify once",
      counts.CreateDraft === 1 &&
        counts.AddTerms === 1 &&
        counts.CompleteDraft === 1 &&
        counts.MoveFulfillmentOrder === 1,
      plain(counts),
    );
    check(
      "one program took the turn, once, and nobody took over",
      w.said("took the turn for") === 1 && w.said("TOOK OVER") === 0,
      w.lines.join("\n"),
    );
    check(
      "start: the helpers really asked while it was ordered",
      w.said("1 unfinished order(s)") >= 1,
      w.lines.join("\n"),
    );
  },

  "a-frozen-program-orders-nothing-more": async (t, check) => {
    const w = await openShop(t);
    const wakeFile = path.join(work, "slice-3-frozen.wake");
    const a = await w.app("OLD", {
      freezeAt: "sending:CompleteDraft",
      wakeFile,
    });
    const r = await requestPart(t, a);
    await r.yes();
    for (let i = 0; i < 400 && !a.seen.frozen; i++) await sleep(25);
    check("start: the old program froze before sending", a.seen.frozen);
    const b = await w.app("NEW");
    w.helper(b);
    check("another one finishes", await w.settled(), w.lines.join("\n"));
    writeFileSync(wakeFile, "");
    await sleep(500);
    check("the old one woke up", w.said("AWAKE again") === 1);
    check(
      "two completes reached Shopify, for the same draft",
      (await w.state()).counts.CompleteDraft === 2,
    );
    await expectOrders(t, w, check, [r]);
  },

  "the-price-and-stock-are-checked-before-ordering": async (t, check) => {
    const w = await openShop(t);
    const idle = await w.app("IDLE", { isIdle: true });
    const app = await w.app();
    const good = {
      sku: PADS,
      main: 8,
      isTracked: true,
      prices: { [placeOf(CEDAR)]: "46.4", [placeOf(TIN)]: "49.3" },
    };
    const price = (text) => ({
      ...good,
      prices: { ...good.prices, [placeOf(CEDAR)]: text },
    });
    let stopped;
    for (const [what, part, shop, said] of [
      ["a higher price", price("47.2"), {}, "from $46.40 to $47.20."],
      ["a lower price", price("40.0"), {}, "from $46.40 to $40.00."],
      ["part of a cent", price("46.404"), {}, "is not clear now."],
      ["sold out", { ...good, main: 0 }, {}, "Sold out at Millrace Main."],
      [
        "unknown stock",
        { ...good, isTracked: false },
        {},
        "The stock could not be read.",
      ],
      [
        "a contact with no role at the location",
        good,
        { contactRole: null },
        "The shop's contact may not order for it.",
      ],
    ]) {
      await w.set(good);
      const r = await requestPart(t, idle);
      await r.yes();
      check(
        `start, ${what}: the yes is saved`,
        (await r.now()).status === "ordering",
      );
      await w.set(part);
      await w.set({ contactRole: "Ordering only", ...shop });
      await app.continue();
      await w.settled();
      const page = await r.page(ADVISOR);
      const now = await r.now();
      check(
        `${what}: it stops with the reason, and nothing is made in Shopify`,
        now.status === "stopped" &&
          cardSays(page, "Stopped", "Nothing ordered.") &&
          page.includes(said) &&
          !(await w.state()).counts.CreateDraft,
        `${page} ${plain(now)}`,
      );
      stopped = r;
    }
    await w.set({ contactRole: "Ordering only" });
    await w.set(good);
    const again = await stopped.ask();
    const page = await stopped.page(ADVISOR);
    check(
      "after a stop the part can be requested again, and the old one is hidden",
      again.status === "started" && !page.includes("Stopped"),
      page,
    );
  },

  "a-stopped-request-and-its-draft": async (t, check) => {
    const up = {
      sku: PADS,
      prices: { [placeOf(CEDAR)]: "47.2", [placeOf(TIN)]: "49.3" },
    };
    const down = {
      sku: PADS,
      prices: { [placeOf(CEDAR)]: "46.4", [placeOf(TIN)]: "49.3" },
    };
    const w = await openShop(t);
    const drafts = async () => (await w.state()).drafts;
    const run = async (settings, faults) => {
      await w.set(down);
      await w.set({
        whenDrafted: null,
        draftPrice: null,
        refuseCompletes: [],
        failDelete: null,
        ...settings,
      });
      const app = await w.app("A", faults);
      const r = await requestPart(t, app);
      await r.yes();
      let alive = app;
      if (faults) {
        await Promise.race([app.ended, sleep(15_000)]);
        check("start: the program was killed", app.seen.killed);
        alive = await w.app("B");
        w.helper(alive);
      }
      await w.settled();
      return { r, now: await r.now(), page: await r.page(ADVISOR, alive) };
    };

    // 1. No complete was ever sent: the draft is deleted.
    const gone = await run({ whenDrafted: up });
    check(
      "stopped before any complete: a draft was made, and it is deleted",
      gone.now.status === "stopped" &&
        Boolean(gone.now.orderRequest.draftId) &&
        gone.page.includes("The price changed from $46.40 to $47.20.") &&
        (await drafts()).length === 0,
      `${gone.page} ${plain(await drafts())}`,
    );
    check("no complete was sent", !(await w.state()).counts.CompleteDraft);

    // The shop's price is the same, but the draft has another one.
    const wrong = await run({ draftPrice: "47.2" });
    check(
      "the draft has another price: it stops, and the draft is deleted",
      wrong.now.status === "stopped" &&
        wrong.page.includes("The price changed from $46.40 to $47.20.") &&
        (await drafts()).length === 0 &&
        !(await w.state()).counts.CompleteDraft,
      wrong.page,
    );

    // The same, when the program is killed before it deletes the draft.
    const killed = await run({ whenDrafted: up }, { killAt: "saved:failed" });
    check(
      "killed before the delete: another program deletes it",
      killed.now.status === "stopped" &&
        killed.page.includes("The price changed from $46.40 to $47.20.") &&
        (await drafts()).length === 0,
      `${killed.page} ${plain(await drafts())}`,
    );

    // 2. The delete fails: it says so, and does not call it an order.
    const failed = await run({ whenDrafted: up, failDelete: "refuse" });
    check(
      "the delete fails: the request says so, and that it is not an order",
      failed.now.status === "stopped" &&
        cardSays(failed.page, "Stopped", "Nothing ordered.") &&
        failed.page.includes("could not be deleted") &&
        failed.page.includes("It is not an order.") &&
        (await drafts()).length === 1 &&
        !failed.now.orderRequest.orderId,
      failed.page,
    );
    await w.fake("DELETE_DRAFT", { id: failed.now.orderRequest.draftId });

    // 3. A complete was sent, and refused: the draft is kept as evidence.
    const deletes = (await w.state()).counts.DeleteDraft;
    const kept = await run({
      refuseCompletes: [{ message: "Not enough inventory (fake)" }],
    });
    const state = await w.state();
    check(
      "a complete was sent: the draft is kept, and no delete is sent",
      kept.now.status === "stopped" &&
        kept.page.includes("Its draft is kept in Shopify.") &&
        state.counts.CompleteDraft === 1 &&
        state.counts.DeleteDraft === deletes &&
        state.drafts.length === 1 &&
        state.drafts[0].id === kept.now.orderRequest.draftId,
      `${kept.page} ${plain(state.counts)}`,
    );
    check(
      "and its reservation is removed",
      state.reserved === 0 && state.stock[PADS][0] === 8,
      plain(state.stock),
    );
    check("in all of these, no order exists", state.made.length === 0);
    await w.fake("DELETE_DRAFT", { id: kept.now.orderRequest.draftId });

    // The store's staff completed the draft just before the delete.
    const staff = await run({ whenDrafted: up, failDelete: "completed" });
    check(
      "someone else completed it meanwhile: it needs a person",
      staff.now.status === "needs_person" &&
        cardSays(staff.page, "Needs a person", "Don't order it again.") &&
        !/nothing ordered/i.test(staff.page),
      staff.page,
    );
  },

  "another-staff-member-is-processing": async (t, check) => {
    const w = await openShop(t, {
      refuseCompletes: [
        {
          message: "Another staff member is processing this order.",
          orderAfter: real(12),
        },
      ],
    });
    const app = await w.app();
    const r = await requestPart(t, app);
    await r.yes();
    check("it finishes", await w.settled(), w.lines.join("\n"));
    check(
      "it waited, and found the order",
      (await r.now()).status === "ordered",
    );
    await expectOrders(t, w, check, [r]);
    check(
      "one complete was sent",
      (await w.state()).counts.CompleteDraft === 1,
    );
  },

  "a-website-sale-at-the-same-moment": async (t, check) => {
    const w = await openShop(t, { main: 3, north: 0, saleAtComplete: PADS });
    const app = await w.app();
    const r = await requestPart(t, app);
    await r.yes();
    check("it finishes", await w.settled(), w.lines.join("\n"));
    const state = await w.state();
    check(
      "a website sale next to it is no problem",
      (await r.now()).status === "ordered" &&
        state.made.length === 2 &&
        state.stock[PADS][0] === 1,
      `${plain(state.stock)} ${await r.page(ADVISOR)}`,
    );
  },

  "the-website-cannot-sell-a-reserved-part": async (t, check) => {
    // A customer pays at the worst moment: just as the app's order is made.
    const w = await openShop(t, { main: 1, north: 0, saleAtComplete: PADS });
    const app = await w.app("A", {
      freezeAt: "reserve:shown",
      wakeFile: path.join(work, "slice-3-reserved.wake"),
    });
    const r = await requestPart(t, app);
    check("start: one part", (await w.state()).stock[PADS][0] === 1);
    await r.yes();
    for (let i = 0; i < 800 && !app.seen.frozen; i++) await sleep(25);
    const held = await w.state();
    check(
      "it is reserved before the order is sent, for 5 minutes",
      held.reserved === 1 &&
        held.stock[PADS][0] === 0 &&
        !held.counts.CompleteDraft &&
        Math.abs(
          (await r.now()).orderRequest.reservedUntil - Date.now() - real(300),
        ) < real(60),
      plain(held.counts),
    );
    check(
      "a customer who pays now is refused",
      (await w.fake("PAY", { sku: PADS })).paid === false,
    );
    writeFileSync(path.join(work, "slice-3-reserved.wake"), "");
    check("it finishes", await w.settled(), w.lines.join("\n"));
    check("the shop has it", (await r.now()).status === "ordered");
    await expectOrders(t, w, check, [r]);
    check("nothing is reserved any more", (await w.state()).reserved === 0);
  },

  // The reservation lands on the empty Main, like in the real case D2, or on
  // North. Neither may make the app think that Main still has the part.
  ...Object.fromEntries(
    ["Main", "North"].map((place) => [
      `sold-just-before-the-reservation-lands-at-${place.toLowerCase()}`,
      async (t, check) => {
        const w = await openShop(t, {
          main: 1,
          north: 0,
          reservesAt: `Millrace ${place}`,
        });
        const wakeFile = path.join(work, `slice-3-just-before-${place}.wake`);
        const app = await w.app("A", { freezeAt: "reserve:checked", wakeFile });
        const r = await requestPart(t, app);
        await r.yes();
        for (let n = 0; n < 800 && !app.seen.frozen; n++) await sleep(25);
        check(
          "start: the app saw the part, and then a customer bought it",
          app.seen.frozen && (await w.fake("PAY", { sku: PADS })).paid,
        );
        writeFileSync(wakeFile, "");
        check("it finishes", await w.settled(), w.lines.join("\n"));
        const s = await w.state();
        const page = await r.page(ADVISOR);
        check(
          `Millrace ${place} has the reservation: nothing is ordered`,
          (await r.now()).status === "stopped" &&
            page.includes("Sold out at Millrace Main. Someone else took") &&
            s.counts.ReservePart === 1 &&
            !s.counts.CompleteDraft &&
            s.made.length === 1,
          `${page} ${plain(s.counts)}`,
        );
        check(
          "its reservation and its draft are gone",
          s.reserved === 0 && s.drafts.length === 0,
          plain(s.drafts),
        );
      },
    ]),
  ),

  "a-sale-at-the-moment-of-reserving": async (t, check) => {
    // Fewer than 2 are left. Slice 4's tests have the same with more.
    const w = await openShop(t, {
      main: 3,
      north: 0,
      saleAsReserved: "Millrace Main",
    });
    const app = await w.app();
    const r = await requestPart(t, app);
    await r.yes();
    await w.settled();
    for (let i = 0; i < 200 && (await w.state()).reserved; i++) await sleep(25);
    const s = await w.state();
    const page = await r.page(ADVISOR);
    check(
      "whose change it was is not clear: a person must look, nothing is ordered",
      (await r.now()).status === "needs_person" &&
        cardSays(page, "Needs a person", "Don't order it again.") &&
        page.includes("one reservation can't explain") &&
        !s.counts.CompleteDraft &&
        s.made.length === 1,
      `${page} ${plain(s.counts)}`,
    );
    check(
      "the part is free again, and the draft is kept for the person",
      s.reserved === 0 && s.stock[PADS][0] === 2 && s.drafts.length === 1,
      plain(s.stock),
    );
  },

  "never-says-nothing-was-ordered-after-a-complete": async (t, check) => {
    // The server stops as it sends the complete, so nobody knows if it arrived.
    // Then a customer buys one while the next program holds the part.
    const w = await openShop(t, { main: 3, north: 0 });
    const a = await w.app("A", { killAt: "before:CompleteDraft" });
    const r = await requestPart(t, a);
    await r.yes();
    await Promise.race([a.ended, sleep(15_000)]);
    check(
      "start: killed when a complete may have been sent",
      a.seen.killed && (await r.now()).orderRequest.stockBefore !== null,
    );
    const wakeFile = path.join(work, "slice-3-never-says.wake");
    const b = await w.app("B", { freezeAt: "after:ReservePart", wakeFile });
    w.helper(b);
    for (let i = 0; i < 1200 && !b.seen.frozen; i++) await sleep(25);
    check(
      "start: a customer bought one after the second reservation",
      b.seen.frozen && (await w.fake("PAY", { sku: PADS })).paid,
    );
    writeFileSync(wakeFile, "");
    await w.settled(900);
    const page = await r.page(ADVISOR, b);
    const { status, orderRequest } = await r.now();
    check(
      "a person must look, and nothing is sent again",
      status === "needs_person" &&
        orderRequest.message.includes("one reservation can't explain") &&
        !(await w.state()).counts.CompleteDraft,
      orderRequest.message,
    );
    check(
      "it does not claim that nothing was ordered",
      page.includes("It is not known yet if there is an order.") &&
        !/nothing was ordered/i.test(page + orderRequest.message),
      page + orderRequest.message,
    );
  },

  "a-reservation-of-a-stopped-server": async (t, check) => {
    // The last part, reserved by a server that is gone. Removing the reservation
    // does nothing here, so only its own end frees the part.
    const w = await openShop(t, { main: 1, north: 0, keepsReservation: true });
    const a = await w.app("A", { killAt: "reserve:shown" });
    const r = await requestPart(t, a);
    await r.yes();
    await Promise.race([a.ended, sleep(15_000)]);
    const s = await w.state();
    check(
      "start: killed with the last part reserved, so nothing is available",
      a.seen.killed && s.reserved === 1 && s.stock[PADS][0] === 0,
    );
    const from = Date.now();
    w.helper(await w.app("B"));
    check("it finishes by itself", await w.settled(900), w.lines.join("\n"));
    check(
      "our own reservation was not taken for a sale",
      (await r.now()).status === "ordered",
      `${await r.now().then((x) => x.orderRequest.message)}`,
    );
    check(
      "start: it really had to wait for the end",
      w.said("waiting until it ends by itself") === 1 &&
        Date.now() - from > real(200),
    );
    await expectOrders(t, w, check, [r]);
  },

  ...Object.fromEntries(
    [
      ["when-the-price-changes", {}],
      ["when-the-server-stops-too", {}, { killAt: "saved:failed" }],
      ["when-it-can-not-be-removed", { keepsReservation: true }],
    ].map(([what, config, faults]) => [
      `stopping-lets-go-of-the-part-first-${what}`,
      async (t, check) => {
        const w = await openShop(t, {
          whenReserved: {
            sku: PADS,
            prices: { [placeOf(CEDAR)]: "47.2", [placeOf(TIN)]: "49.3" },
          },
          ...config,
        });
        const app = await w.app("A", faults);
        const r = await requestPart(t, app);
        await r.yes();
        let alive = app;
        if (faults) {
          await Promise.race([app.ended, sleep(15_000)]);
          const s = await w.state();
          check(
            "start: killed with a reservation and a draft",
            app.seen.killed && s.reserved === 1 && s.drafts.length === 1,
          );
          alive = await w.app("B");
          w.helper(alive);
        }
        await w.settled(900);
        const s = await w.state();
        const page = await r.page(ADVISOR, alive);
        check(
          `it stops with the reason`,
          (await r.now()).status === "stopped" &&
            page.includes("changed from $46.40 to $47.20.") &&
            s.counts.ReservePart === 1 &&
            !s.counts.CompleteDraft,
          `${page} ${plain(s.counts)}`,
        );
        check(
          `first the reservation goes, then the draft`,
          s.counts.RemoveReservation >= 1 &&
            s.deletedWhileReserved === 0 &&
            s.reserved === 0 &&
            s.drafts.length === 0 &&
            s.stock[PADS][0] === 8,
          plain([s.counts, s.stock, s.deletedWhileReserved]),
        );
      },
    ]),
  ),

  "sold-twice-needs-a-person": async (t, check) => {
    // This website sells the part although it is reserved.
    const w = await openShop(t, {
      main: 1,
      north: 0,
      saleAtComplete: PADS,
      websiteOversells: true,
    });
    const app = await w.app();
    const first = await requestPart(t, app);
    const next = await requestPart(t, app, {
      who: TIN_ADVISOR,
      shopId: TIN,
    });
    await first.yes();
    await w.settled();
    const page = await first.page(ADVISOR);
    const row = (await first.now()).orderRequest;
    check(
      "the last part was sold twice: it says so, with the order number",
      row.status === "needs_person" &&
        (await first.now()).status === "needs_person" &&
        cardSays(page, "Needs a person", "Don't order it again.") &&
        page.includes(`Order ${row.orderName} exists`) &&
        page.includes(row.id),
      page,
    );
    const part = await app.visit(ADVISOR, `/${first.job.id}/parts/${PADS}`);
    check(
      "it can't be requested again on that job",
      !part.text.includes("Request this part"),
      words(part.text),
    );
    await w.set({ sku: PADS, main: 5 });
    await w.set({ saleAtComplete: null });
    await next.yes(TIN_ADVISOR, "Robin");
    await sleep(300);
    await app.continue();
    const waiting = await next.page(TIN_ADVISOR);
    check(
      "the next order of this part waits for the person",
      waiting.includes(
        "Waiting for an earlier order of this part that needs a person.",
      ) && (await next.now()).status === "ordering",
      waiting,
    );

    // The release script, for a part and a shop that M0 did not have.
    const release = async (answer) => {
      const child = spawn(
        process.execPath,
        [path.join(HERE, "last-part-checkout.mjs"), "release", row.id],
        {
          windowsHide: true,
          env: {
            SystemRoot: process.env.SystemRoot,
            ORDER_TEST_OFFLINE: JSON.stringify({
              shopify: w.shopify,
              database: t.databaseUrl,
              speed: SPEED,
              progress: path.join(work, "slice-3-release.json"),
            }),
          },
        },
      );
      let output = "";
      child.stdout.on("data", (x) => {
        output += x;
        if (output.includes("Type the request number"))
          child.stdin.end(`${answer}\n`);
      });
      child.stderr.on("data", (x) => (output += x));
      child.stdin.on("error", () => {});
      await new Promise((resolve) => child.once("close", resolve));
      return output;
    };
    const no = await release("yes");
    check(
      "only the request number releases it",
      no.includes("Not released") &&
        (await first.now()).status === "needs_person",
      no,
    );
    const output = await release(row.id);
    const after = await first.now();
    check(
      "released: the job shows its order, and the stock of this part was read",
      output.includes("RELEASED") &&
        output.includes("Millrace Main 5") &&
        after.status === "ordered" &&
        cardSays(
          await first.page(ADVISOR),
          "Ordered",
          `Order ${row.orderName}.`,
        ),
      output,
    );
    w.helper(app);
    check("the next one goes on", await w.settled(), w.lines.join("\n"));
    check("and is ordered", (await next.now()).status === "ordered");
  },

  "shopify-can-not-be-reached": async (t, check) => {
    const w = await openShop(t);
    const idle = await w.app("IDLE", { isIdle: true });
    const early = await requestPart(t, idle);
    await early.yes();
    const a = await w.app("A", { killAt: "saved:completing" });
    const late = await requestPart(t, a, { sku: SENSOR });
    await late.yes();
    await Promise.race([a.ended, sleep(15_000)]);
    check("start: killed after saving completing", a.seen.killed);
    await w.set({ isDown: true });
    const { id } = (await early.now()).orderRequest;
    const b = await w.app("B");
    await b.continue();
    for (let i = 0; i < 300 && !w.said(`${id}: stopped for now`); i++)
      await sleep(50);
    check(
      "without Shopify, the request stays in line",
      (await early.now()).status === "ordering" &&
        w.said(`${id}: stopped for now`) === 1,
      w.lines.join("\n"),
    );
    // Nine tries later.
    await t.db.orderRequest.updateMany({ data: { attempt: 10 } });
    w.helper(b);
    check("both end", await w.settled(), w.lines.join("\n"));
    const [one, two] = [await early.now(), await late.now()];
    check(
      "no complete was sent: stopped, and it says why",
      one.status === "stopped" &&
        (await early.page(ADVISOR)).includes("could not be reached"),
      plain(one),
    );
    check(
      "a complete may have been sent: it needs a person",
      two.status === "needs_person" &&
        (await late.page(ADVISOR, b)).includes(
          "It is not known yet if there is an order.",
        ),
      plain(two),
    );
  },

  "only-the-helper-may-continue-orders": async (t, check) => {
    const w = await openShop(t);
    const idle = await w.app("IDLE", { isIdle: true });
    const r = await requestPart(t, idle);
    await r.yes();
    const app = await w.app();
    const old = signedHeaders(APP_SECRET, Date.now() - 2 * MINUTE);
    for (const [what, headers] of [
      ["no signature", {}],
      ["another secret", signedHeaders(secret())],
      ["two minutes old", old],
      ["an old one with a new time", { ...old, "X-Time": String(Date.now()) }],
    ])
      check(
        `refused: ${what}`,
        (await app.continue(headers)).status === 401 &&
          (await r.now()).orderRequest.status === "claimed",
      );
    // M0's old rows don't say what to order. The app leaves them alone.
    await t.db.orderRequest.create({
      data: {
        id: "m0-old-row",
        shop: SHOP,
        variantId: r.request.variantId,
        locationId: MAIN,
        locationName: "Millrace Main",
        status: "claimed",
        claimedAt: new Date(0),
      },
    });
    const good = await app.continue();
    check(
      "signed by us: it goes on",
      good.status === 200 && (await good.json()).unfinished === 1,
    );
    for (let i = 0; i < 400 && (await r.now()).status === "ordering"; i++)
      await sleep(50);
    const m0 = await t.db.orderRequest.findUnique({
      where: { id: "m0-old-row" },
    });
    check(
      "the job's part is ordered, and M0's old row is not touched",
      (await r.now()).status === "ordered" &&
        m0.status === "claimed" &&
        m0.attempt === 0,
      plain(m0),
    );
    await expectOrders(t, w, check, [r]);
  },

  "a-name-twice-in-the-address-is-refused": async (t, check) => {
    await t.send(message());
    const ask = async (...pairs) => t.askedWith(repeatedQuery(pairs));
    const me = ["logged_in_customer_id", ADVISOR];
    const shop = ["shop", SHOP];
    const good = await ask(me, shop);
    check(
      "start: signed the same way with each name once, the jobs are shown",
      good.status === 200 && good.text.includes("4127"),
      words(good.text),
    );
    for (const [what, ...pairs] of [
      [
        "a second customer after",
        me,
        ["logged_in_customer_id", STRANGER],
        shop,
      ],
      [
        "a second customer before",
        ["logged_in_customer_id", STRANGER],
        me,
        shop,
      ],
      ["a second shop after", me, shop, ["shop", "other.myshopify.com"]],
      ["a second shop before", me, ["shop", "other.myshopify.com"], shop],
    ]) {
      const { status, text } = await ask(...pairs);
      check(
        `refused: ${what}`,
        status === 400 && !text.includes("4127"),
        `${status} ${words(text)}`,
      );
    }
  },

  "names-and-contacts-script": async (t, check) => {
    const { db } = t;
    await db.shopName.deleteMany();
    await db.shop.updateMany({ data: { companyContactId: null } });
    const role = (name) => (name ? { name } : null);
    const contact = (id, displayName, roleName) => ({
      role: role(roleName),
      companyContact: {
        id: `gid://shopify/CompanyContact/${id}`,
        customer: { id: `gid://shopify/Customer/${id}`, displayName },
      },
    });
    const contacts = {
      [placeOf(CEDAR)]: [
        contact(ADVISOR, "Test Advisor", "Ordering only"),
        contact(MECHANIC, "Test Mechanic", "Something else"),
      ],
      [placeOf(TIN)]: [contact(TIN_ADVISOR, "Test Tin", "Location admin")],
    };
    const gql = async (query, variables) =>
      query.includes("ShopPlaces")
        ? {
            companies: {
              nodes: [CEDAR, TIN].map((id) => ({
                name: NAMES[id],
                locations: {
                  nodes: [{ id: placeOf(id) }],
                  pageInfo: { hasNextPage: false },
                },
              })),
              pageInfo: { hasNextPage: false },
            },
          }
        : {
            companyLocation: {
              roleAssignments: {
                nodes: contacts[variables.id],
                pageInfo: { hasNextPage: false },
              },
            },
          };
    let lines = [];
    const go = async (...args) => {
      lines = [];
      return people(gql, db, args, (x) => lines.push(x)).then(
        () => "done",
        (error) => error.message,
      );
    };
    const buyer = async (id) =>
      (await db.shop.findUnique({ where: { id } })).companyContactId;
    for (const [what, ...args] of [
      ["a contact who may not order", "contact", CEDAR, MECHANIC],
      ["another shop's contact", "contact", CEDAR, TIN_ADVISOR],
      ["a stranger", "contact", CEDAR, STRANGER],
    ])
      check(
        `refused: ${what}`,
        (await go(...args)) !== "done" && (await buyer(CEDAR)) === null,
      );
    await go("contact", CEDAR, ADVISOR);
    await go("contact", TIN, TIN_ADVISOR);
    check(
      "the advisor's contact is saved for each shop",
      (await buyer(CEDAR)) === contactOf(ADVISOR) &&
        (await buyer(TIN)) === contactOf(TIN_ADVISOR),
    );
    await go("name", CEDAR, "Dana");
    await go("name", CEDAR, "Dana");
    await go("name", CEDAR, "Lee");
    await go("name", TIN, "Robin");
    check(
      "refused: a name for no shop, and no name",
      (await go("name", "nobody", "Dana")) !== "done" &&
        (await go("name", CEDAR)) !== "done",
    );
    await go();
    const text = lines.join("\n");
    check(
      "it lists who orders are for, and the names",
      text.includes("Orders are in the name of: Test Advisor") &&
        text.includes("Can take a phone call: Dana, Lee"),
      text,
    );
    await go("remove-name", CEDAR, "Lee");
    check(
      "a removed name is gone, only at that shop",
      plain(
        (await db.shopName.findMany({ orderBy: { name: "asc" } })).map(
          (n) => n.name,
        ),
      ) === plain(["Dana", "Robin"]),
    );
  },

  "clearing-keeps-ordered-jobs": async (t, check) => {
    const w = await openShop(t);
    const app = await w.app();
    const ordered = await requestPart(t, app);
    await ordered.yes();
    await w.settled();
    const removed = await requestPart(t, app);
    await removed.press(MECHANIC, "remove", {
      code: await removed.code(MECHANIC, "remove"),
    });
    await requestPart(t, app, { who: TIN_ADVISOR, shopId: TIN });
    const lines = [];
    const gone = await clearJobs(t.db, {
      remove: true,
      log: (x) => lines.push(x),
      ask: async () => "2",
    });
    const text = lines.join("\n");
    check(
      "the ordered job is listed as kept, and the other two are cleared",
      gone === 2 &&
        text.indexOf("KEPT") < text.indexOf(ordered.job.repairOrderNumber) &&
        text.indexOf(ordered.job.repairOrderNumber) <
          text.indexOf("Can be cleared:") &&
        text.includes("Kept: 1 job(s)."),
      text,
    );
    const now = await ordered.now();
    check(
      "its request, its yes and its order are all still there",
      (await t.db.job.count()) === 1 &&
        now.status === "ordered" &&
        Boolean(now.phoneYes) &&
        Boolean(now.orderRequest),
    );
  },

  "by-hand-in-a-browser": async (t, check) => {
    const w = await openShop(t);
    const app = await w.app();
    const { store, list, browser } = await t.openStoreInBrowser();
    t.usePages((place, query, init) => app.show(place, query, init));
    const r = await requestPart(t, app);
    store.loggedIn = ADVISOR;
    const tap = (text) =>
      browser.run(
        `[...document.querySelectorAll("main a, main button, main label")].find((x) => x.textContent.includes(${JSON.stringify(text)})).click()`,
      );
    const look = () =>
      browser.run(`(() => {
        const taps = [...document.querySelectorAll("main .button, main .choice")];
        return {
          fits: document.documentElement.scrollWidth <= innerWidth,
          smallest: Math.min(...taps.map((x) => x.getBoundingClientRect().height)),
        };
      })()`);
    for (const [what, width, height] of [
      ["tablet", 820, 1180],
      ["phone", 360, 740],
    ]) {
      await browser.size(width, height);
      for (const [place, text] of [
        ["", "Record phone yes"],
        [`/requests/${r.request.id}/remove`, "Remove it"],
        [`/requests/${r.request.id}/yes`, "Who took the call?"],
      ]) {
        await browser.go(`${list}/${r.job.id}${place}`);
        await browser.until(has(text));
        const seen = await look();
        check(
          `${what}: "${text}" fits, and is easy to tap`,
          seen.fits && seen.smallest >= 44,
          plain(seen),
        );
      }
    }
    // The yes page is open. A refresh must not lose the chosen name.
    await tap("Lee");
    const chosen = () =>
      browser.run(`document.querySelector("main input:checked")?.value`);
    check("start: a name is chosen", (await chosen()) === "Lee");
    store.seen.length = 0;
    await sleep(11_500);
    check(
      "two refreshes later, the name is still chosen",
      store.seen.length >= 2 && (await chosen()) === "Lee",
      store.seen.join("\n"),
    );
    await browser.run(
      `(() => { const b = document.querySelector("main form[method=post] button"); b.click(); b.click(); })()`,
    );
    let text = await browser.until(has("Requested parts"));
    check(
      "a double tap: back on the job, one yes",
      has("Requested parts")(text) && (await t.db.phoneYes.count()) === 1,
      text,
    );
    await w.settled();
    text = await browser.until(has("Order #"));
    check(
      "the open page shows the order number by itself",
      has("Order #")(text) && has("recorded by Lee")(text),
      text,
    );
    await expectOrders(t, w, check, [r]);

    // Someone else records the yes while this page is open.
    const other = await requestPart(t, app, { sku: SENSOR });
    await browser.go(
      `${list}/${other.job.id}${`/requests/${other.request.id}/yes`}`,
    );
    await browser.until(has("Who took the call?"));
    await other.yes(ADVISOR_2, "Dana");
    text = await browser.until(has("already recorded"));
    check(
      "a yes by someone else: the button goes away by itself",
      has("already recorded")(text) && !text.includes(PAST_THE_YES),
      text,
    );
    await w.settled();
  },
};

await runTests(tests);
