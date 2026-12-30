// Item 5, real runs. EVERY RUN PLACES REAL TEST ORDERS.
//   node scripts/one-order-run.mjs            shows the runs and their results
//   node scripts/one-order-run.mjs <run>      says what it will do, then asks
//   node scripts/one-order-run.mjs clear <run>   allows a run again
//
// It never changes stock, cancels orders or deletes drafts.
import { fork } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";
import {
  EXPECTED_PRICE,
  ORDER_SEARCH,
  PO_NUMBER,
  SHOP,
  STOCK_NAMES,
  Stop,
  VARIANT_ID,
  isMain,
  isNet30,
  realSleep,
} from "./b2b-order-test.mjs";
import { safeMessage } from "./location-test.mjs";
import { OFFLINE, RUN_LIMITS, openConnection } from "./one-order-connect.mjs";
import {
  DETAILS,
  DRAFT,
  NOTE,
  findDrafts,
  readStock,
  saveRequest,
  totalOf,
} from "./one-order.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROGRESS =
  OFFLINE?.progress ?? path.join(HERE, "..", "one-order-progress.json");
const WORKER_LIMIT = (15 * 60_000) / (OFFLINE?.speed ?? 1);

// In this order. Each one needs the stock the one before it leaves behind.
export const RUNS = {
  double: {
    orders: 1,
    north: 8,
    main: 1,
    does: [
      "Makes one draft, then stops just before completing it.",
      "Two programs complete that same draft at the same moment, then a third does it once more.",
      "Checks that Shopify made ONE order. If it made more, do not go on: the design depends on this.",
    ],
  },
  "two-yeses": {
    orders: 1,
    north: 7,
    main: 1,
    does: [
      "Two programs say yes to one request at the same moment.",
      "Checks that both get the same single order.",
    ],
  },
  killed: {
    orders: 3,
    north: 6,
    main: 1,
    does: [
      "Three requests, one after the other. The program is killed before the draft, after the draft, and after completing.",
      "Each time a new program waits for the takeover time, then finishes the request.",
      "Checks for one order after each request, and stops at the first problem.",
    ],
  },
  "lost-reply": {
    orders: 2,
    north: 3,
    main: 1,
    does: [
      "Two requests, one after the other. Shopify's reply to making the draft is thrown away, then its reply to completing.",
      "Checks for one order after each request, and stops at the first problem.",
      "A leftover draft is possible if Shopify's search is slower than the search time.",
    ],
  },
  "last-part": {
    orders: 2,
    north: 1,
    main: 1,
    does: [
      "Three requests at the same moment: one for North and two for Main.",
      "Checks that two orders are made, and that one Main request is told it is sold out.",
    ],
  },
};

const ORDER_CHECK = /* GraphQL */ `
  query OrderCheck($id: ID!) {
    order(id: $id) {
      id
      name
      note
      poNumber
      tags
      customAttributes {
        key
        value
      }
      paymentTerms {
        paymentTermsType
        dueInDays
      }
      lineItems(first: 5) {
        nodes {
          quantity
          variant {
            id
          }
          discountedUnitPriceAfterAllDiscountsSet {
            shopMoney {
              amount
            }
          }
        }
      }
      fulfillmentOrders(first: 10) {
        nodes {
          assignedLocation {
            location {
              id
            }
          }
        }
      }
    }
  }
`;

const OPEN_DRAFTS = /* GraphQL */ `
  query OpenDrafts {
    draftOrders(first: 100, query: "status:open", reverse: true) {
      nodes {
        id
        name
        status
        tags
        createdAt
      }
      pageInfo {
        hasNextPage
      }
    }
  }
`;

// ---------- separate programs ----------

const programs = new Set();

/** Starts a program. It connects, then waits for go(). */
export function startProgram(options, limit = WORKER_LIMIT) {
  const child = fork(
    path.join(HERE, "one-order-worker.mjs"),
    [JSON.stringify(options)],
    { stdio: ["ignore", "inherit", "inherit", "ipc"] },
  );
  programs.add(child);
  const seen = {};
  let isReady;
  const ready = new Promise((resolve) => (isReady = resolve));
  let isFrozen;
  const frozen = new Promise((resolve) => (isFrozen = resolve));
  child.on("message", (message) => {
    Object.assign(seen, message);
    if (message.ready || message.error) isReady();
    if (message.frozen) isFrozen(true);
  });
  const timer = setTimeout(() => {
    seen.error = "The program took too long and was stopped.";
    child.kill();
  }, limit);
  const finished = new Promise((resolve) =>
    child.on("close", () => {
      clearTimeout(timer);
      programs.delete(child);
      isReady();
      isFrozen(false);
      resolve(seen);
    }),
  );
  return {
    ready,
    frozen, // true once it is frozen, false if it ended without freezing
    finished,
    go: () => child.connected && child.send("go"),
    kill: () => child.kill(),
  };
}

/** Runs programs at the same moment. Returns what each one reported. */
export async function runTogether(...list) {
  const started = list.map((options) => startProgram(options));
  await Promise.all(started.map((p) => p.ready));
  started.forEach((p) => p.go());
  return Promise.all(started.map((p) => p.finished));
}

// ---------- counting ----------

/**
 * Counts the orders in three ways: search, the drafts, and stock. Keeps looking
 * until nothing has changed for a while, so a slow search cannot hide one.
 */
export async function countOrders({
  gql,
  db,
  ids,
  before,
  expected,
  limits,
  log = console.log,
  sleep = realSleep,
}) {
  const orders = new Map();
  const readings = [];
  let searched = new Set();
  let stableText;
  let stableSince = Date.now();
  let failedReadings = 0;
  const start = Date.now();
  for (;;) {
    try {
      const rows = await db.orderRequest.findMany({
        where: { id: { in: ids } },
      });
      searched = new Set();
      for (const { id, draftId, orderId } of rows) {
        const { nodes } = (await gql(ORDER_SEARCH, { query: `tag:'${id}'` }))
          .orders;
        for (const order of nodes.filter((o) => o.tags.includes(id))) {
          searched.add(order.id);
          orders.set(order.id, order.name);
        }
        const drafts = await findDrafts(gql, id);
        if (draftId)
          drafts.push((await gql(DRAFT, { id: draftId })).draftOrder);
        for (const draft of drafts)
          if (draft?.order) orders.set(draft.order.id, draft.order.name);
        if (orderId && !orders.has(orderId)) orders.set(orderId, "unknown");
      }
      const levels = await readStock(gql);
      readings.push(levels);
      const text = JSON.stringify([[...orders], [...searched], levels]);
      if (text !== stableText) stableSince = Date.now();
      stableText = text;
      const isStable = Date.now() - stableSince >= limits.settle;
      if (isStable && searched.size >= expected) break;
    } catch (error) {
      failedReadings++;
      stableSince = Date.now();
      log(`A reading failed: ${safeMessage(error)}`);
    }
    if (Date.now() - start > limits.settle + 2 * limits.search) break;
    await sleep(limits.poll);
  }
  const last = readings.at(-1);
  const names = [...orders.values()].join(", ") || "none";
  const fell = last
    ? totalOf(before, "available") - totalOf(last, "available")
    : null;
  const rose = last
    ? totalOf(last, "committed") - totalOf(before, "committed")
    : null;
  const below = (levels) =>
    levels.flatMap((l) =>
      STOCK_NAMES.filter((n) => l[n] < 0).map((n) => `${l.name} ${n} ${l[n]}`),
    );
  return {
    orders,
    last,
    checks: [
      [
        `Exactly ${expected} order(s) exist`,
        orders.size === expected && searched.size === expected,
        `known: ${names}; search shows ${searched.size}; ${failedReadings} failed readings`,
      ],
      [
        "Stock agrees with that number",
        fell === expected && rose === expected,
        `available fell by ${fell}, committed rose by ${rose}`,
      ],
      [
        "No location is below zero at the end",
        Boolean(last) && below(last).length === 0,
        last
          ? `${last.map((l) => `${l.name} ${l.available}`).join(", ")}; below zero while counting: ${[...new Set(readings.flatMap(below))].join(", ") || "never"}`
          : "stock could not be read",
      ],
    ],
  };
}

/** Note, details, price, terms and location of one finished request's order. */
export async function checkOrder(gql, row) {
  const order = row.orderId
    ? (await gql(ORDER_CHECK, { id: row.orderId })).order
    : null;
  const wrong = [];
  if (!order) wrong.push("order missing");
  else {
    const [line] = order.lineItems.nodes;
    const places = order.fulfillmentOrders.nodes;
    if (order.note !== NOTE) wrong.push(`note is "${order.note ?? ""}"`);
    if (order.poNumber !== PO_NUMBER) wrong.push("PO number");
    if (!order.tags.includes(row.id)) wrong.push("request number");
    if (
      !DETAILS.every((d) =>
        order.customAttributes.some(
          (a) => a.key === d.key && a.value === d.value,
        ),
      )
    )
      wrong.push("details");
    if (!isNet30(order.paymentTerms)) wrong.push("terms");
    if (
      order.lineItems.nodes.length !== 1 ||
      line.variant?.id !== VARIANT_ID ||
      line.quantity !== 1 ||
      Number(line.discountedUnitPriceAfterAllDiscountsSet.shopMoney.amount) !==
        EXPECTED_PRICE
    )
      wrong.push("part, quantity or price");
    if (
      places.length !== 1 ||
      places[0].assignedLocation.location?.id !== row.locationId
    )
      wrong.push("location");
  }
  return [
    `${order?.name ?? "Order"}: note, details, price, terms and ${row.locationName}`,
    wrong.length === 0,
    wrong.length ? `WRONG: ${wrong.join(", ")}` : `note "${order.note}"`,
  ];
}

/** Lists drafts that are still open. Never deletes anything. */
export async function listOpenDrafts(gql, ids, log = console.log) {
  log("\n---- Open drafts (nothing was deleted) ----");
  try {
    const { nodes, pageInfo } = (await gql(OPEN_DRAFTS, {})).draftOrders;
    const open = new Map(nodes.map((d) => [d.id, d]));
    for (const id of ids)
      for (const draft of await findDrafts(gql, id)) open.set(draft.id, draft);
    const numberOf = (draft) =>
      draft.tags.find((t) => /^req-\d{14}-[0-9a-f]{8}$/.test(t));
    const list = [...open.values()].filter(
      (d) => d.status !== "COMPLETED" && numberOf(d),
    );
    const print = (title, drafts) => {
      log(`${title}: ${drafts.length || "none"}`);
      for (const d of drafts)
        log(`  request ${numberOf(d)}: draft ${d.name}, made ${d.createdAt}`);
    };
    const isMine = (d) => ids.includes(numberOf(d));
    print("From this run", list.filter(isMine));
    print(
      "From earlier runs",
      list.filter((d) => !isMine(d)),
    );
    if (pageInfo.hasNextPage)
      log("  There are more than 100 open drafts; older ones are not listed.");
    return list.filter(isMine);
  } catch (error) {
    log(`Could not be listed: ${safeMessage(error)}`);
    return null;
  }
}

// ---------- the runs ----------

class RunFailed extends Error {}

function printChecks(log, checks) {
  for (const [name, ok, detail] of checks)
    log(`${ok ? "PASS" : "FAIL"}  ${name} [${detail}]`);
  if (checks.some(([, ok]) => !ok)) throw new RunFailed("A check failed.");
}

const RUN_STEPS = {
  async double(t) {
    const request = await t.newRequest(t.north);
    const [killed] = await runTogether({
      who: "A",
      action: "yes",
      id: request.id,
      killAt: "before:CompleteDraft",
    });
    const row = await t.read(request);
    if (!killed.killed || row.status !== "completing" || !row.draftId)
      throw new RunFailed("The draft was not ready, so nothing was completed.");
    const complete = (who) => ({
      who,
      action: "complete",
      draftId: row.draftId,
    });
    const replies = [
      ...(await runTogether(complete("B"), complete("C"))),
      ...(await runTogether(complete("D"))),
    ];
    // This program may not complete anything. It finds the order by itself.
    const [last] = await runTogether({
      who: "E",
      action: "drive",
      id: request.id,
      resend: false,
    });
    const answers = replies.map(
      (r) => r.result?.refused ?? r.result?.order ?? r.error ?? "no answer",
    );
    await t.check([request], 1, [
      [
        "The request finished",
        last.result?.status === "done",
        `${last.result?.status ?? last.error}; the three answers: ${answers.join(" | ")}`,
      ],
    ]);
  },

  async "two-yeses"(t) {
    const request = await t.newRequest(t.north);
    const both = await runTogether(
      { who: "A", action: "yes", id: request.id },
      { who: "B", action: "yes", id: request.id },
    );
    const [a, b] = both.map((x) => x.result);
    await t.check([request], 1, [
      [
        "Both got the same order",
        a?.status === "done" &&
          b?.status === "done" &&
          Boolean(a.orderId) &&
          a.orderId === b.orderId,
        both.map((x) => x.result?.status ?? x.error).join(" / "),
      ],
    ]);
  },

  async killed(t) {
    for (const [when, killAt] of [
      ["before the draft", "before:CreateDraft"],
      ["after the draft", "saved:drafted"],
      ["after completing", "after:CompleteDraft"],
    ]) {
      t.log(`\n== Killed ${when}`);
      await t.interrupted({ killAt }, (x) => x.killed === killAt);
    }
  },

  async "lost-reply"(t) {
    for (const [what, loseReplyTo] of [
      ["making the draft", "CreateDraft"],
      ["completing", "CompleteDraft"],
    ]) {
      t.log(`\n== Lost reply to ${what}`);
      const request = await t.newRequest(t.north);
      const [first] = await runTogether({
        who: "A",
        action: "yes",
        id: request.id,
        loseReplyTo,
      });
      const [next] = await runTogether({
        who: "B",
        action: "yes",
        id: request.id,
      });
      await t.check([request], 1, [
        [
          "The next program gets the same order",
          first.result?.status === "done" &&
            next.result?.orderId === first.result.orderId,
          `${first.result?.status ?? first.error} / ${next.result?.status ?? next.error}`,
        ],
      ]);
    }
  },

  async "last-part"(t) {
    const places = [t.north, t.main, t.main];
    const requests = [];
    for (const place of places) requests.push(await t.newRequest(place));
    const all = await runTogether(
      ...requests.map(({ id, locationName }, i) => ({
        who: `${"ABC"[i]} (${locationName})`,
        action: "yes",
        id,
      })),
    );
    const [a, ...forMain] = all.map((x) => x.result?.status ?? x.error);
    await t.check(requests, 2, [
      [
        "North and one Main request ordered; the other Main one is sold out",
        a === "done" && forMain.sort().join() === "done,sold_out",
        all
          .map((x) => x.result?.message ?? x.result?.status ?? x.error)
          .join(" / "),
      ],
    ]);
  },
};

// ---------- progress ----------

const readProgress = () => {
  try {
    return JSON.parse(fs.readFileSync(PROGRESS, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw new Stop("one-order-progress.json could not be read.");
  }
};
const saveProgress = (name, result) => {
  const progress = readProgress();
  if (result) progress[name] = { result, at: new Date().toISOString() };
  else delete progress[name];
  fs.writeFileSync(PROGRESS, `${JSON.stringify(progress, null, 2)}\n`);
};

function assertAllowed(name) {
  const progress = readProgress();
  for (const [other, { result }] of Object.entries(progress))
    if (result !== "passed")
      throw new Stop(
        `Run "${other}" did not pass (${result}). Find out why first. To allow it again: node scripts/one-order-run.mjs clear ${other}`,
      );
  if (progress[name])
    throw new Stop(
      `Run "${name}" already passed. To repeat it: node scripts/one-order-run.mjs clear ${name}`,
    );
  for (const other of Object.keys(RUNS)) {
    if (other === name) return;
    if (!progress[other]) throw new Stop(`Run "${other}" must pass first.`);
  }
}

// ---------- start ----------

function printPlan(name, log) {
  const run = RUNS[name];
  log(`RUN: ${name}\n`);
  log("What it will do:");
  run.does.forEach((text, i) => log(`  ${i + 1}. ${text}`));
  log(`\nReal orders it will place: ${run.orders}`);
  log("Available stock it needs, exactly:");
  log(`  North ${run.north}, Main ${run.main}, any other location 0`);
  log("Available stock it should leave:");
  log(
    name === "last-part"
      ? "  North 0, Main 0"
      : `  North ${run.north - run.orders}, Main ${run.main}`,
  );
  log("It stops by itself at the first failure.");
}

export async function executeRun(name, { gql, db, limits, log = console.log }) {
  const ids = [];
  const stuck = await db.orderRequest.findFirst({
    where: { shop: SHOP, variantId: VARIANT_ID, holdsTurn: true },
  });
  if (stuck)
    throw new Stop(
      `Request ${stuck.id} still has the turn for this part (${stuck.status}). Nothing was created.`,
    );
  const start = await readStock(gql);
  const find = (word) => {
    const found = start.filter((l) => l.name.toLowerCase().includes(word));
    if (found.length !== 1)
      throw new Stop(`Expected one location named like "${word}".`);
    return found[0];
  };
  const [north, main] = [find("north"), find("main")];
  const run = RUNS[name];
  log(`Stock now: ${start.map((l) => `${l.name} ${l.available}`).join(", ")}`);
  if (
    north.id === main.id ||
    north.available !== run.north ||
    main.available !== run.main ||
    start.some((l) => l !== north && l !== main && l.available !== 0)
  )
    throw new Stop(
      `This run needs exactly North ${run.north}, Main ${run.main} and 0 elsewhere. Nothing was created.`,
    );

  saveProgress(name, "started, not finished");
  let before = start;
  const t = {
    log,
    north,
    main,
    async newRequest(place) {
      const row = await saveRequest(db, {
        locationId: place.id,
        locationName: place.name,
      });
      ids.push(row.id);
      log(`Saved request ${row.id} for ${place.name}`);
      return row;
    },
    read: ({ id }) => db.orderRequest.findUnique({ where: { id } }),
    async interrupted(fault, wasInterrupted) {
      const request = await t.newRequest(north);
      const [first] = await runTogether({
        who: "A",
        action: "yes",
        id: request.id,
        ...fault,
      });
      const [next] = await runTogether({
        who: "B",
        action: "yes",
        id: request.id,
      });
      await t.check([request], 1, [
        [
          "The first program was killed, and the next one finished",
          wasInterrupted(first) && next.result?.status === "done",
          `${first.killed ?? "NOT KILLED"} / ${next.result?.status ?? next.error}`,
        ],
      ]);
    },
    async check(requests, expected, checks) {
      log("Counting orders; this waits for Shopify's search...");
      const count = await countOrders({
        gql,
        db,
        ids: requests.map((r) => r.id),
        before,
        expected,
        limits,
        log,
      });
      const all = [...checks, ...count.checks];
      for (const request of requests) {
        const row = await t.read(request);
        if (row.status === "done") all.push(await checkOrder(gql, row));
      }
      before = count.last ?? before;
      printChecks(log, all);
    },
  };
  let passed = false;
  try {
    await RUN_STEPS[name](t);
    passed = true;
  } catch (error) {
    log(
      `\nSTOPPED: ${error instanceof RunFailed ? error.message : safeMessage(error)} Nothing more will be sent.`,
    );
  }
  for (const child of programs) child.kill();
  saveProgress(name, passed ? "passed" : "failed");
  try {
    log("\n---- Requests in this run ----");
    const rows = await db.orderRequest.findMany({
      where: { id: { in: ids } },
      orderBy: { createdAt: "asc" },
    });
    for (const r of rows)
      log(
        `  ${r.id}: ${r.status}, ${r.orderName ?? "no order saved"}, ${r.locationName}, attempts ${r.attempt}${r.message ? `, ${r.message}` : ""}`,
      );
  } catch (error) {
    log(`Could not be read: ${safeMessage(error)}`);
  }
  await listOpenDrafts(gql, ids, log);
  log(`\nRESULT (${name}): ${passed ? "PASSED" : "FAILED"}`);
  return passed;
}

async function start() {
  const [command, extra, ...more] = process.argv.slice(2);
  if (!command) {
    const progress = readProgress();
    for (const [name, run] of Object.entries(RUNS))
      console.log(
        `${name.padEnd(10)} ${run.orders} order(s), needs North ${run.north}, Main ${run.main}: ${progress[name]?.result ?? "not run"}`,
      );
    return true;
  }
  const name = command === "clear" ? extra : command;
  if (
    !Object.hasOwn(RUNS, name ?? "") ||
    more.length ||
    (command !== "clear" && extra)
  )
    throw new Stop(`Choose one of: ${Object.keys(RUNS).join(", ")}`);
  if (command === "clear") {
    saveProgress(name, null);
    console.log(`"${name}" can run again.`);
    return true;
  }
  assertAllowed(name);
  printPlan(name, console.log);
  const input = readline.createInterface({ input: process.stdin });
  console.log('\nType "go" and press Enter to start. Anything else stops.');
  const answer = await new Promise((resolve) => {
    input.once("line", resolve);
    input.once("close", () => resolve(""));
  });
  input.close();
  if (answer.trim().toLowerCase() !== "go")
    throw new Stop("Not started. Nothing was created.");
  const connection = await openConnection();
  try {
    return await executeRun(name, { ...connection, limits: RUN_LIMITS });
  } finally {
    await connection.close();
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
