// M0 item 3, the last part: the app's order meets a website checkout.
// EVERY CASE PLACES REAL TEST ORDERS. A person plays the website customer.
//   node scripts/last-part-checkout.mjs                    shows the results
//   node scripts/last-part-checkout.mjs <case>             says what it does, then asks
//   node scripts/last-part-checkout.mjs clear <case>       allows a case again
//   node scripts/last-part-checkout.mjs release <request>  frees a held part
//
// It never changes stock, cancels orders or deletes drafts. A double sale is a
// result, not a failure: the question is whether it happens and is noticed.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import {
  SHOP,
  Stop,
  VARIANT_ID,
  isMain,
  realSleep,
} from "./b2b-order-test.mjs";
import { FULFILLMENT_ORDERS, safeMessage } from "./location-test.mjs";
import { OFFLINE, RUN_LIMITS, openConnection } from "./one-order-connect.mjs";
import { releaseRequest } from "./one-order-release.mjs";
import { listOpenDrafts, startProgram } from "./one-order-run.mjs";
import {
  DRAFT,
  FINISHED,
  readStock,
  saveRequest,
  totalOf,
} from "./one-order.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROGRESS = OFFLINE
  ? `${OFFLINE.progress}.last-part`
  : path.join(HERE, "..", "last-part-progress.json");
const COMMAND = "node scripts/last-part-checkout.mjs";
const PERSON_LIMIT = 60 * 60_000; // a program may stay frozen this long

// In this order. Each needs exactly 1 available at North and 0 elsewhere.
export const CASES = {
  trial: {
    orders: "1 (yours)",
    does: [
      "You buy the part on the website. The app does nothing.",
      "Checks that the checkout works, and that a test order lowers stock.",
      "If not, it stops here, and no other case can start.",
    ],
  },
  a: {
    orders: "1 or 2",
    does: [
      "You go to the payment page and wait there.",
      "The app orders the part, from start to finish.",
      "Then you pay.",
    ],
  },
  b1: {
    orders: "1 or 2",
    does: [
      "You go to the payment page and wait there.",
      "The app checks stock for the last time, and is frozen just before it sends its order.",
      "You pay. Then the app wakes up and sends its order.",
    ],
  },
  b3: {
    orders: "1 or 2",
    does: [
      "You go to the payment page and wait there.",
      "Shopify makes the app's order, and the app is frozen before it checks or moves the order's location.",
      "You try to pay. Then the app wakes up and finishes.",
    ],
  },
  c: {
    orders: "1 (yours)",
    does: [
      "You pay on the website.",
      "Then the app gets its yes for the same part.",
    ],
  },
  // Does reserving the part first close the gap that b1 showed?
  d1: {
    orders: "1 or 2",
    does: [
      "You go to the payment page and wait there.",
      "The app reserves the part for 5 minutes on its draft, and is frozen.",
      "You try to pay, within 3 minutes. Then the app wakes up, compares the stock and decides.",
    ],
  },
  d2: {
    orders: "1 or 2",
    does: [
      "You go to the payment page and wait there.",
      "The app checks stock, and is frozen before it reserves the part.",
      "You pay. Then the app wakes up, reserves the part, compares the stock and decides.",
    ],
  },
};

const LAST_PART_START = /* GraphQL */ `
  query LastPartStart($id: ID!) {
    productVariant(id: $id) {
      inventoryPolicy
      product {
        id
        status
      }
      inventoryItem {
        tracked
        inventoryLevels(first: 50) {
          nodes {
            location {
              id
              name
              fulfillsOnlineOrders
            }
          }
        }
      }
    }
  }
`;

// Product.onlineStoreUrl can't be used: it is always empty while the store has a
// password, and a development store always does.
const ONLINE_STORE_PRODUCT = /* GraphQL */ `
  query OnlineStoreProduct($query: String!) {
    products(first: 10, query: $query) {
      nodes {
        id
      }
    }
  }
`;

const NEW_ORDERS = /* GraphQL */ `
  query NewOrders($query: String!) {
    orders(first: 20, query: $query, sortKey: CREATED_AT, reverse: true) {
      nodes {
        id
        name
        createdAt
        cancelledAt
        sourceName
        test
        tags
        lineItems(first: 5) {
          nodes {
            quantity
            variant {
              id
            }
          }
        }
        fulfillmentOrders(first: 5) {
          nodes {
            assignedLocation {
              name
            }
          }
        }
      }
      pageInfo {
        hasNextPage
      }
    }
  }
`;

const clock = () => new Date().toLocaleTimeString("en-US", { hour12: false });
const show = (levels) =>
  levels.map((l) => `${l.name} ${l.available}`).join(", ");
const placesOf = (order) =>
  order.fulfillmentOrders?.nodes
    .map((f) => f.assignedLocation.name)
    .join(" + ") || "no location yet";

// ---------- the verdict ----------

/**
 * Compares the real orders with the stock. Pure, so the tests can check it.
 * `answer` is what the person saw on the website: paid, refused or locked.
 */
export function judge({ website, app, fell, rose, status, answer }) {
  const orders = website + app;
  const problems = [];
  if (fell === null) problems.push("Stock could not be read.");
  else if (fell !== orders || rose !== orders)
    problems.push(
      `Stock does not agree: ${orders} order(s), but available fell by ${fell} and committed rose by ${rose}.`,
    );
  if ((answer === "paid") !== (website === 1))
    problems.push(
      `You answered "${answer ?? "nothing"}", but Shopify has ${website} website order(s).`,
    );
  if (app > 1) problems.push(`The app made ${app} orders for one request.`);
  let verdict = "NOT SOLD";
  if (orders > 1)
    verdict =
      status === "needs_person"
        ? "SOLD TWICE AND NOTICED"
        : "SOLD TWICE, NOT NOTICED";
  else if (fell === null || fell > orders) verdict = "CANNOT TELL";
  else if (orders === 1) verdict = "SOLD ONCE";
  if (verdict === "NOT SOLD") problems.push("Nobody got the part.");
  return { verdict, problems };
}

// ---------- typing ----------

/** Lines typed while no question is open are thrown away, never used later. */
function openInput() {
  const input = readline.createInterface({ input: process.stdin });
  let answerTo;
  let isClosed = false;
  const give = (text) => {
    const resolve = answerTo;
    answerTo = undefined;
    resolve?.(text);
  };
  input.on("line", (line) => give(line.trim()));
  input.on("close", () => {
    isClosed = true;
    give(null);
  });
  const ask = async (question) => {
    console.log(`\n>>> ${question}`);
    return isClosed ? null : new Promise((resolve) => (answerTo = resolve));
  };
  return {
    ask,
    async choose(question, answers) {
      for (;;) {
        const answer = await ask(
          `${question}\n>>> Type: ${answers.join(", ")}`,
        );
        if (answer === null) throw new Stop("The typing window was closed.");
        if (answers.includes(answer.toLowerCase())) return answer.toLowerCase();
      }
    },
    close: () => input.close(),
  };
}

// ---------- reading Shopify ----------

async function findOrders(gql, since) {
  const { nodes, pageInfo } = (
    await gql(NEW_ORDERS, { query: `created_at:>='${since}'` })
  ).orders;
  if (pageInfo.hasNextPage)
    throw new Stop(
      "There are more than 20 new orders, so they can't be told apart.",
    );
  return nodes.filter((order) =>
    order.lineItems.nodes.some((line) => line.variant?.id === VARIANT_ID),
  );
}

/** Reads stock all the time, and keeps every reading that differs. */
function watchStock(gql, limits) {
  const readings = [];
  let isOn = true;
  const done = (async () => {
    while (isOn) {
      try {
        const text = show(await readStock(gql));
        if (text !== readings.at(-1)?.text)
          readings.push({ at: clock(), text });
      } catch {
        // The counting at the end reports stock that can't be read.
      }
      await realSleep(limits.poll / 4);
    }
  })();
  return {
    readings,
    stop: () => {
      isOn = false;
      return done;
    },
  };
}

/** Keeps looking until nothing changes and the orders agree with the stock. */
async function countAll({ gql, db, limits, since, known, id, before, log }) {
  const orders = new Map();
  let last = null;
  let stableText;
  let stableSince = Date.now();
  const start = Date.now();
  const change = (name) => totalOf(last, name) - totalOf(before, name);
  for (;;) {
    try {
      for (const order of await findOrders(gql, since))
        if (!known.has(order.id))
          orders.set(order.id, { ...order, byApp: order.tags.includes(id) });
      const row = id
        ? await db.orderRequest.findUnique({ where: { id } })
        : null;
      // The app's order is also found without search, through its draft.
      const own = row?.draftId
        ? (await gql(DRAFT, { id: row.draftId })).draftOrder?.order
        : null;
      if (own && !orders.has(own.id))
        orders.set(own.id, { ...own, byApp: true });
      last = await readStock(gql);
      const text = JSON.stringify([[...orders], last]);
      if (text !== stableText) stableSince = Date.now();
      stableText = text;
      if (
        Date.now() - stableSince >= limits.settle &&
        orders.size === -change("available")
      )
        break;
    } catch (error) {
      stableSince = Date.now();
      log(`A reading failed: ${safeMessage(error)}`);
    }
    if (Date.now() - start > limits.settle + 2 * limits.search) break;
    await realSleep(limits.poll);
  }
  return {
    orders: [...orders.values()],
    last,
    fell: last ? -change("available") : null,
    rose: last ? change("committed") : null,
  };
}

// ---------- the cases ----------

const REACH = `On the website, as the customer:
      1. Open a NEW private window. Enter the store password. Don't log in.
      2. Put 1 of the part in the cart and go to checkout.
      3. Use the invented name and address, and choose the shipping rate.
      4. Fill in the test card. Do NOT click Pay yet.`;

const STEPS = {
  async trial(t) {
    await t.reachPayment();
    await t.pay();
  },

  async a(t) {
    await t.reachPayment();
    await t.newRequest();
    await t.finish(await t.startApp());
    await t.pay();
  },

  async b1(t) {
    await t.reachPayment();
    await t.newRequest();
    const app = await t.startApp({ freezeAt: "sending:CompleteDraft" });
    if (await app.frozen) {
      // Since case D the part is reserved here, so "refused" is a good answer.
      await t.pay();
      await t.moment("just before the app sends its order");
      t.wake();
    } else t.unplanned("The app ended before it could be frozen.");
    if (!(await t.finish(app)))
      t.unplanned("The app's order may never have been sent to Shopify.");
  },

  async b3(t) {
    await t.reachPayment();
    await t.newRequest();
    const app = await t.startApp({ freezeAt: "saved:ordered" });
    if (await app.frozen) {
      await t.moment("right after Shopify made the app's order");
      await t.waitForLocation();
      await t.moment("just before you try to pay");
      await t.pay();
      await t.moment("after you tried to pay, with the app still frozen");
      t.wake();
    } else t.unplanned("The app ended before it could be frozen.");
    await t.finish(app);
  },

  async c(t) {
    await t.reachPayment();
    await t.newRequest();
    if (!(await t.pay()))
      return t.unplanned("You did not pay first, so the app was not started.");
    await t.finish(await t.startApp());
  },

  async d1(t) {
    await t.reachPayment();
    await t.newRequest();
    const app = await t.startApp({ freezeAt: "reserve:shown" });
    if (await app.frozen) {
      await t.moment("with the part reserved, before you try to pay");
      await t.pay();
      await t.moment("after you tried to pay, with the app still frozen");
      t.wake();
    } else t.unplanned("The app ended before it had reserved the part.");
    await t.finish(app);
  },

  async d2(t) {
    await t.reachPayment();
    await t.newRequest();
    const app = await t.startApp({ freezeAt: "reserve:checked" });
    if (await app.frozen) {
      await t.moment("after the app's stock check, before you pay");
      if (!(await t.pay()))
        t.unplanned("You did not pay first, so this was not case D2.");
      // Else the app could mistake your sale for its own reservation.
      else if (!(await t.saleShows()))
        t.unplanned("Your sale never showed in the stock.");
      await t.moment("just before the app reserves the part");
      t.wake();
    } else t.unplanned("The app ended before it could be frozen.");
    await t.finish(app);
  },
};

const LOCKED =
  "THE CHECKOUT IS LOCKED. Stop here. Don't run any other case until we know why.";

export async function executeCase(name, { gql, db, limits, input, log }) {
  // ---- the start must be exactly right
  const busy = await db.orderRequest.findFirst({
    where: {
      shop: SHOP,
      variantId: VARIANT_ID,
      OR: [
        { holdsTurn: true },
        { status: { in: ["claimed", "drafted", "completing", "ordered"] } },
      ],
    },
  });
  if (busy)
    throw new Stop(
      `Request ${busy.id} is "${busy.status}" and still wants or holds the part. Nothing was created. To release it: ${COMMAND} release ${busy.id}`,
    );
  const variant = (await gql(LAST_PART_START, { id: VARIANT_ID }))
    .productVariant;
  if (!variant) throw new Stop("The part could not be read.");
  const { product, inventoryItem: item, inventoryPolicy } = variant;
  const norths = item.inventoryLevels.nodes
    .map((l) => l.location)
    .filter((l) => l.name.toLowerCase().includes("north"));
  if (norths.length !== 1)
    throw new Stop('Expected one location named like "north".');
  const [north] = norths;
  const inOnlineStore = (
    await gql(ONLINE_STORE_PRODUCT, {
      query: `id:${product.id.split("/").at(-1)} published_status:online_store_channel`,
    })
  ).products.nodes.some(({ id }) => id === product.id);
  const settings = [
    [
      '"Continue selling when out of stock" is off',
      inventoryPolicy === "DENY",
      `inventory policy ${inventoryPolicy}`,
    ],
    ["Stock is tracked for the part", item.tracked === true, `${item.tracked}`],
    [
      `${north.name} fulfills online orders`,
      north.fulfillsOnlineOrders === true,
      `${north.fulfillsOnlineOrders}`,
    ],
    [
      "The product is active",
      product.status === "ACTIVE",
      `product status ${product.status}`,
    ],
    [
      "The product is in the Online Store channel",
      inOnlineStore,
      inOnlineStore ? "found by its ID" : "not found by its ID",
    ],
  ];
  log("Settings in Shopify:");
  for (const [what, ok, detail] of settings)
    log(`${ok ? "PASS" : "FAIL"}  ${what} [${detail}]`);
  if (settings.some(([, ok]) => !ok))
    throw new Stop("A setting is wrong, so this did not start. Fix it first.");

  const before = await readStock(gql);
  log(`Stock now: ${show(before)}`);
  if (
    before.some((l) => l.available !== (l.id === north.id ? 1 : 0)) ||
    !before.some((l) => l.id === north.id)
  )
    throw new Stop(
      "This needs exactly 1 available at North and 0 everywhere else. Nothing was created.",
    );
  // A few minutes early, in case this computer's clock is not exact. Orders
  // that already exist are left out by their ID.
  const since = new Date(Date.now() - 10 * 60_000).toISOString();
  const known = new Set((await findOrders(gql, since)).map((o) => o.id));

  // ---- the case
  const wakeFile = path.join(
    os.tmpdir(),
    `last-part-${process.pid}-${Date.now()}.wake`,
  );
  const programs = [];
  const unplanned = [];
  const moments = [];
  let request;
  let answer;
  let hasStarted = false;
  const newWebsiteOrder = async () =>
    (await findOrders(gql, since)).find(
      (o) => !known.has(o.id) && !o.tags.includes(request?.id),
    );
  const read = () => db.orderRequest.findUnique({ where: { id: request.id } });
  const start = async (options) => {
    const program = startProgram(
      { who: "APP", id: request.id, wakeFile, ...options },
      PERSON_LIMIT,
    );
    programs.push(program);
    await program.ready;
    program.go();
    return program;
  };
  const t = {
    unplanned: (text) => {
      log(`NOT AS PLANNED: ${text}`);
      unplanned.push(text);
    },
    async reachPayment() {
      const reply = await input.choose(
        `${REACH}\n    When you are on the payment page, say so. "locked" means that checkout does not work at all.`,
        ["ready", "locked", "stop"],
      );
      if (reply === "stop") throw new Stop("You stopped it. Nothing was sent.");
      hasStarted = true;
      saveProgress(name, { result: "started, not finished" });
      if (reply === "locked") {
        answer = reply;
        throw new Stop("The checkout does not work.");
      }
    },
    async newRequest() {
      request = await saveRequest(db, {
        locationId: north.id,
        locationName: north.name,
      });
      log(`Saved request ${request.id} for ${north.name}`);
    },
    startApp: (fault) => start({ action: "yes", ...fault }),
    wake: () => fs.writeFileSync(wakeFile, ""),
    /** Returns false if the first program did not get to the end by itself. */
    async finish(program) {
      const seen = await program.finished;
      // Like the real app: if the program died, another one finishes the job.
      const isDone = FINISHED.includes((await read()).status);
      if (!isDone) {
        log(`The program ended early (${seen.error ?? "unknown"}).`);
        await (
          await start({ action: "drive" })
        ).finished;
      }
      const row = await read();
      log(`The app's request is now "${row.status}".`);
      return isDone;
    },
    /** Waits until the stock is lower than at the start of the case. */
    async saleShows() {
      for (const from = Date.now(); Date.now() - from < limits.confirm;) {
        const now = totalOf(await readStock(gql), "available");
        if (now < totalOf(before, "available")) return true;
        await realSleep(limits.poll);
      }
      return false;
    },
    /** Returns true if the payment was accepted and Shopify shows it. */
    async pay() {
      const had = totalOf(await readStock(gql), "available");
      answer = await input.choose(
        `Click Pay NOW. Wait for the website's answer.
      paid    = you see the "thank you" or order page
      refused = it says the part is sold out, or won't take the payment
      locked  = it says this store can't take orders at all`,
        ["paid", "refused", "locked"],
      );
      log(`${clock()} You answered: ${answer}`);
      if (answer !== "paid") return false;
      for (const from = Date.now(); Date.now() - from < limits.search;) {
        const order = await newWebsiteOrder();
        if (order) {
          log(`Shopify shows your order: ${order.name}, ${order.createdAt}`);
          return true;
        }
        if (totalOf(await readStock(gql), "available") < had) {
          log("Shopify lowered the stock. Your order is not in search yet.");
          return true;
        }
        await realSleep(limits.poll);
      }
      log("Shopify does not show your order yet.");
      return false;
    },
    async moment(what) {
      const stock = show(await readStock(gql));
      moments.push({ what, at: clock(), stock });
      log(`${clock()} Stock ${what}: ${stock}`);
    },
    async waitForLocation() {
      const { orderId, orderName } = await read();
      for (const from = Date.now(); Date.now() - from < limits.confirm;) {
        const nodes =
          (await gql(FULFILLMENT_ORDERS, { id: orderId })).order
            ?.fulfillmentOrders.nodes ?? [];
        if (nodes.length) {
          const where = placesOf({ fulfillmentOrders: { nodes } });
          moments.push({
            what: "Shopify gave the app's order to",
            stock: where,
          });
          return log(`Shopify gave the app's order ${orderName} to: ${where}`);
        }
        await realSleep(limits.poll);
      }
      log("The app's order has no location yet.");
    },
  };

  const watch = watchStock(gql, limits);
  try {
    await STEPS[name](t);
  } catch (error) {
    if (!hasStarted) throw error;
    t.unplanned(safeMessage(error));
  } finally {
    // A program that is still frozen must never wake up later.
    for (const program of programs) program.kill();
    await Promise.all(programs.map((p) => p.finished));
    if (!hasStarted) await watch.stop();
  }

  // ---- what really happened
  log("\nCounting orders and stock. This can take a few minutes...");
  const id = request?.id;
  const count = await countAll({
    gql,
    db,
    limits,
    since,
    known,
    id,
    before,
    log,
  });
  await watch.stop();
  fs.rmSync(wakeFile, { force: true });
  const row = id ? await read() : null;
  const app = count.orders.filter((o) => o.byApp);
  const website = count.orders.filter((o) => !o.byApp);
  const { verdict, problems } = judge({
    website: website.length,
    app: app.length,
    fell: count.fell,
    rose: count.rose,
    status: row?.status,
    answer,
  });
  problems.push(...unplanned);
  if (row && !FINISHED.includes(row.status) && row.status !== "waiting")
    problems.push(`The app's request did not finish. It is "${row.status}".`);
  if (website.some((o) => o.test === false))
    problems.push("Your website order is NOT marked as a test order.");
  if (answer === "locked") problems.push(LOCKED);
  if (name === "trial" && website.length === 1 && count.fell === 0)
    problems.push(
      "TEST ORDERS DON'T LOWER STOCK. Stop here: the other cases would prove nothing.",
    );
  const isClear = problems.length === 0;

  const orders = count.orders.map((o) => ({
    name: o.name,
    by: o.byApp ? "the app" : "you, on the website",
    location: placesOf(o),
    ...(o.createdAt ? { createdAt: o.createdAt, source: o.sourceName } : {}),
    ...(o.cancelledAt ? { cancelledAt: o.cancelledAt } : {}),
  }));
  log(`\n==== RESULT: ${name.toUpperCase()} ====`);
  log(verdict);
  for (const problem of problems) log(`PROBLEM: ${problem}`);
  log(`Orders: ${orders.length || "none"}`);
  for (const o of orders)
    log(`  ${o.name} by ${o.by}, at ${o.location}, ${o.createdAt ?? ""}`);
  log(`Your payment: ${answer ?? "not tried"}`);
  log(
    row
      ? `The app's request ${id}: ${row.status}${row.message ? `. ${row.message}` : ""}${row.draftId ? "" : " (no draft was made)"}`
      : "The app's request: none in this case",
  );
  log(`Available before: ${show(before)}`);
  log(
    `Available after:  ${count.last ? show(count.last) : "could not be read"}`,
  );
  log("Stock as it changed:");
  for (const { at, text } of watch.readings) log(`  ${at}  ${text}`);
  if (id) await listOpenDrafts(gql, [id], log);
  saveProgress(name, {
    result: isClear ? "clear" : "stopped",
    verdict,
    problems,
    orders,
    payment: answer ?? null,
    request: row && { id, status: row.status, message: row.message },
    before: show(before),
    after: count.last && show(count.last),
    moments,
    readings: watch.readings,
  });
  log("\nKeep every order: they are the evidence.");
  if (row?.holdsTurn)
    log(
      `The app's request still holds the part. Before the next case: ${COMMAND} release ${id}`,
    );
  if (!isClear) log("This case is not clear, so no other case can start.");
  return isClear;
}

// ---------- progress ----------

const readProgress = () => {
  try {
    return JSON.parse(fs.readFileSync(PROGRESS, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw new Stop("last-part-progress.json could not be read.");
  }
};
function saveProgress(name, entry) {
  const progress = readProgress();
  if (entry) progress[name] = { ...entry, at: new Date().toISOString() };
  else delete progress[name];
  fs.writeFileSync(PROGRESS, `${JSON.stringify(progress, null, 2)}\n`);
}

function assertAllowed(name) {
  const progress = readProgress();
  for (const [other, { result }] of Object.entries(progress))
    if (result !== "clear")
      throw new Stop(
        `Case "${other}" was not clear (${result}). Find out why first. To allow it again: ${COMMAND} clear ${other}`,
      );
  if (progress[name])
    throw new Stop(
      `Case "${name}" is already done. To repeat it: ${COMMAND} clear ${name}`,
    );
  for (const other of Object.keys(CASES)) {
    if (other === name) return;
    if (!progress[other]) throw new Stop(`Case "${other}" must come first.`);
  }
}

// ---------- start ----------

async function start() {
  const [command, extra, ...more] = process.argv.slice(2);
  if (!command) {
    const progress = readProgress();
    for (const [name, { orders }] of Object.entries(CASES))
      console.log(
        `${name.padEnd(6)} ${`${orders} order(s)`.padEnd(20)} ${progress[name] ? `${progress[name].verdict ?? ""} (${progress[name].result})`.trim() : "not run"}`,
      );
    return true;
  }
  const isCase = (name) => Object.hasOwn(CASES, name ?? "");
  const isValid =
    !more.length &&
    (command === "release"
      ? /^req-\d{14}-[0-9a-f]{8}$/.test(extra ?? "")
      : command === "clear"
        ? isCase(extra)
        : isCase(command) && !extra);
  if (!isValid)
    throw new Stop(
      `Choose one of: ${Object.keys(CASES).join(", ")}, clear <case>, release <request number>`,
    );
  if (command === "clear") {
    saveProgress(extra, null);
    console.log(`"${extra}" can run again.`);
    return true;
  }

  const input = openInput();
  let connection;
  try {
    if (command === "release") {
      connection = await openConnection();
      return await releaseRequest({
        ...connection,
        id: extra,
        limits: RUN_LIMITS,
        ask: input.ask,
      });
    }
    assertAllowed(command);
    console.log(`CASE: ${command.toUpperCase()}\n\nWhat happens:`);
    CASES[command].does.forEach((text, i) =>
      console.log(`  ${i + 1}. ${text}`),
    );
    console.log(`\nReal test orders: ${CASES[command].orders}`);
    console.log("Stock it needs, exactly: North 1, everywhere else 0");
    const go = await input.ask(
      'Type "go" and press Enter to start. Anything else stops.',
    );
    if (go?.toLowerCase() !== "go")
      throw new Stop("Not started. Nothing was created.");
    connection = await openConnection();
    return await executeCase(command, {
      ...connection,
      limits: RUN_LIMITS,
      input,
      log: console.log,
    });
  } finally {
    input.close();
    await connection?.close();
  }
}

if (isMain(import.meta.url)) {
  try {
    process.exitCode = (await start()) ? 0 : 1;
  } catch (error) {
    console.log(`\nSTOPPED: ${safeMessage(error)}`);
    process.exitCode = 1;
  }
}
