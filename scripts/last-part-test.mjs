// Throwaway test: can two requests at the same moment both buy the last part?
// EVERY RUN PLACES AT LEAST ONE REAL TEST ORDER, and may oversell.
//   node scripts/last-part-test.mjs none|reserve|queue
//
// This script never changes stock, cancels orders or deletes drafts.
import process from "node:process";
import {
  STOCK,
  STOCK_NAMES,
  Stop,
  VARIANT_ID,
  findOrdersByTag,
  isMain,
  makeRequestTag,
  placeOrder,
  realSleep,
  runScript,
} from "./b2b-order-test.mjs";
import { FULFILLMENT_ORDERS, moveOnce, safeMessage } from "./location-test.mjs";

const MODES = ["none", "reserve", "queue"];
const LABELS = ["A", "B"];
const RESERVE_MS = 60_000;

const POLICY = /* GraphQL */ `
  query SellingPolicy($id: ID!) {
    productVariant(id: $id) {
      inventoryPolicy
    }
  }
`;

const DRAFT_STATE = /* GraphQL */ `
  query DraftState($id: ID!) {
    draftOrder(id: $id) {
      id
      name
      status
      reserveInventoryUntil
      order {
        id
        name
      }
    }
  }
`;

const DRAFTS_BY_TAG = /* GraphQL */ `
  query DraftsByTag($query: String!) {
    draftOrders(first: 10, query: $query) {
      nodes {
        id
        tags
      }
    }
  }
`;

// A stop caused by our own stock check.
function soldOut(message) {
  const stop = new Stop(message);
  stop.stock = true;
  return stop;
}
// Our own check, or a refusal from Shopify that names stock.
const isStockStop = (error) =>
  error.stock === true ||
  (error.refused === true &&
    /stock|inventor|sold out|oversell/i.test(error.message));

// Each named gate opens once every request has reached it or has finished.
function createGates(size) {
  const gates = new Map();
  const finished = new Set();
  const gate = (name) => {
    if (!gates.has(name)) {
      let open;
      const opened = new Promise((resolve) => (open = resolve));
      gates.set(name, { arrived: new Set(), opened, open });
    }
    return gates.get(name);
  };
  const update = () => {
    for (const { arrived, open } of gates.values())
      if (new Set([...arrived, ...finished]).size >= size) open();
  };
  return {
    wait(name, who) {
      const g = gate(name);
      g.arrived.add(who);
      update();
      return g.opened;
    },
    finish(who) {
      finished.add(who);
      update();
    },
  };
}

// One turn at a time per key. Only works inside this one process.
// `block` stops every later turn, for when the last result is not certain.
function createQueue() {
  const lines = new Map();
  return async function takeTurn(key, work) {
    const line = lines.get(key) ?? { last: Promise.resolve(), blocked: null };
    lines.set(key, line);
    const myTurn = line.last;
    let done;
    line.last = new Promise((resolve) => (done = resolve));
    await myTurn;
    try {
      if (line.blocked) throw new Stop(`The queue is paused: ${line.blocked}`);
      return await work((reason) => (line.blocked = reason));
    } finally {
      done();
    }
  };
}

/** `gql(query, variables)` returns `data`. Returns true if all checks pass. */
export async function runLastPartTest(
  gql,
  mode,
  { log = console.log, sleep = realSleep, now = Date.now } = {},
) {
  const startedAt = now();
  const say = (who, text) => {
    const seconds = ((now() - startedAt) / 1000).toFixed(1).padStart(6);
    for (const line of String(text).split("\n"))
      if (line.trim()) log(`[${seconds}s] ${who.padEnd(5)} ${line.trim()}`);
  };

  // ---- Stock
  const readings = []; // every reading, for check 3
  let missedReadings = 0;
  let north;
  let main;
  const readStock = async () => {
    const item = (
      await gql(STOCK, { variantId: VARIANT_ID, names: STOCK_NAMES })
    ).productVariant?.inventoryItem;
    if (!item) throw new Stop("The part's stock could not be read.");
    if (item.inventoryLevels.pageInfo.hasNextPage)
      throw new Stop("More than 50 locations stock this part.");
    const levels = item.inventoryLevels.nodes.map((level) => {
      const stock = Object.fromEntries(
        level.quantities.map((q) => [q.name, q.quantity]),
      );
      if (!STOCK_NAMES.every((name) => Number.isInteger(stock[name])))
        throw new Stop(`A stock number is missing at ${level.location.name}.`);
      return { id: level.location.id, name: level.location.name, stock };
    });
    const reading = { tracked: item.tracked, levels };
    readings.push(reading);
    return reading;
  };
  const tryReadStock = async () => {
    try {
      return await readStock();
    } catch (error) {
      missedReadings++;
      say("STOCK", `a reading failed: ${safeMessage(error)}`);
      return null;
    }
  };
  const at = (reading, location) =>
    reading?.levels.find((l) => l.id === location.id)?.stock;
  const committed = (reading) =>
    reading.levels.reduce((sum, l) => sum + l.stock.committed, 0);
  const stockText = (reading) =>
    [north, main]
      .map((location) => {
        const stock = at(reading, location);
        return `${location.name}: ${stock ? STOCK_NAMES.map((n) => `${n} ${stock[n]}`).join(", ") : "not stocked"}`;
      })
      .join("  |  ");

  // ---- What each request did
  const requests = LABELS.map((label) => ({
    label,
    tag: makeRequestTag(),
    draftId: null,
    orderId: null,
    error: null,
  }));
  const orders = new Map(); // id -> name, from every source
  let drafts = null; // null = could not be read
  let before = null;
  let final = null;

  const readDrafts = async () => {
    try {
      const ids = new Set(requests.map((r) => r.draftId).filter(Boolean));
      // Also search, in case a "draft created" reply was lost.
      for (const { tag } of requests) {
        const { nodes } = (await gql(DRAFTS_BY_TAG, { query: `tag:'${tag}'` }))
          .draftOrders;
        nodes.filter((d) => d.tags.includes(tag)).forEach((d) => ids.add(d.id));
      }
      const all = [];
      for (const id of ids) {
        const draft = (await gql(DRAFT_STATE, { id })).draftOrder;
        if (!draft) throw new Stop(`Draft ${id} could not be read.`);
        if (draft.order) orders.set(draft.order.id, draft.order.name);
        all.push(draft);
      }
      return all;
    } catch (error) {
      say("TEST", `reading the drafts failed: ${safeMessage(error)}`);
      return null;
    }
  };
  const isOpen = (draft) => draft.status !== "COMPLETED" && !draft.order;
  const isReserving = (draft) =>
    isOpen(draft) &&
    draft.reserveInventoryUntil &&
    Date.parse(draft.reserveInventoryUntil) > now();

  const printSummary = () => {
    log("\n---- For your next run ----");
    const names = [...orders].map(([id, name]) => `${name} (${id})`);
    log(`Orders made: ${names.join(", ") || "none"}`);
    for (const r of requests.filter((x) => x.error?.unclear))
      log(
        `  UNCLEAR: request ${r.label} may have made an order. ${r.error.message}`,
      );
    if (drafts === null) log("Drafts still open: could not be read");
    else {
      const open = drafts.filter(isOpen);
      log(`Drafts still open: ${open.length ? "" : "none"}`);
      for (const d of open)
        log(
          `  ${d.name} (${d.id}), ${isReserving(d) ? `HOLDING STOCK until ${d.reserveInventoryUntil}` : "no active reservation"}`,
        );
    }
    log("Stock to set (available): North 1, Main 0");
    const latest = final ?? readings.at(-1);
    if (!latest || !north || !main) return;
    for (const [location, target] of [
      [north, 1],
      [main, 0],
    ]) {
      const stock = at(latest, location);
      if (!stock) log(`  ${location.name}: no longer stocks this part`);
      else if (stock.available === target)
        log(`  ${location.name}: available is already ${target}`);
      else
        log(
          `  ${location.name}: change available from ${stock.available} to ${target} (on_hand from ${stock.on_hand} to ${stock.on_hand + target - stock.available} if you leave the orders as they are)`,
        );
    }
    for (const l of latest.levels)
      if (![north.id, main.id].includes(l.id) && l.stock.available > 0)
        log(`  ${l.name}: change available from ${l.stock.available} to 0`);
    if (orders.size)
      log(
        "  If you cancel or restock an order first, do that before setting these numbers.",
      );
  };

  try {
    // ---- Only start from exactly 1 at North and 0 at Main
    before = await readStock();
    const find = (word) => {
      const matches = before.levels.filter((l) =>
        l.name.toLowerCase().includes(word),
      );
      if (matches.length !== 1)
        throw new Stop(
          `Expected one location named like "${word}", found ${matches.length}. Nothing was created.`,
        );
      return matches[0];
    };
    const [n, m] = [find("north"), find("main")];
    if (n.id === m.id)
      throw new Stop(`"${n.name}" matches both names. Nothing was created.`);
    [north, main] = [n, m];
    const policy = (await gql(POLICY, { id: VARIANT_ID })).productVariant
      ?.inventoryPolicy;
    log(`Mode: ${mode}`);
    log(
      `Sells when out of stock: ${policy === "CONTINUE" ? "YES" : policy === "DENY" ? "NO" : "unknown"} (${policy})`,
    );
    for (const r of requests) log(`Request ${r.label}: ${r.tag}`);
    log(`\nStock before: ${stockText(before)}`);
    if (!before.tracked)
      throw new Stop("Shopify is not tracking this part. Nothing was created.");
    if (at(before, north).available !== 1 || at(before, main).available !== 0)
      throw new Stop(
        "This test needs exactly 1 available at North and 0 at Main. Nothing was created.",
      );
    const extra = before.levels.filter(
      (l) => ![north.id, main.id].includes(l.id) && l.stock.available > 0,
    );
    if (extra.length)
      throw new Stop(
        `${extra.map((l) => l.name).join(", ")} also has stock. Nothing was created.`,
      );
    log("\nTimeline:");

    // ---- Background readings, about every 2 seconds
    let requestsDone = false;
    let stopReading = false;
    let lastText = "";
    const reader = (async () => {
      while (!stopReading) {
        const reading = await tryReadStock();
        const text = reading && stockText(reading);
        // Once both requests are finished, print changes only.
        if (text && (!requestsDone || text !== lastText)) say("STOCK", text);
        lastText = text ?? lastText;
        await sleep(2000);
      }
    })();

    // ---- The two requests
    const gates = createGates(requests.length);
    const takeTurn = createQueue();
    let bothDraftsReading;

    const checkStock = async (r, when) => {
      const available = at(await readStock(), north)?.available ?? 0;
      say(r.label, `stock check (${when}): ${available} available at North`);
      if (available < 1)
        throw soldOut(`Sold out: ${available} available at ${north.name}.`);
      return available;
    };
    const order = async (r, hooks) => {
      const result = await placeOrder(gql, {
        log: (text) => say(r.label, text),
        sleep,
        now,
        requestTag: r.tag,
        onDraft: (id) => (r.draftId = id),
        ...hooks,
      });
      r.orderId = result.orderId;
      if (!orders.has(r.orderId)) orders.set(r.orderId, "number unknown");
    };
    const readAssignment = async (r) => {
      try {
        const found = (await gql(FULFILLMENT_ORDERS, { id: r.orderId })).order;
        if (found) orders.set(r.orderId, found.name);
        return found?.fulfillmentOrders.nodes ?? [];
      } catch (error) {
        say(
          r.label,
          `reading the assigned location failed: ${safeMessage(error)}`,
        );
        return [];
      }
    };
    const waitFor = async (read, done, ms) => {
      const from = now();
      let value = await read();
      while (!done(value) && now() - from < ms) {
        await sleep(2000);
        value = await read();
      }
      return value;
    };
    const describe = (nodes) =>
      nodes.map((x) => `${x.assignedLocation.name} (${x.status})`).join("; ") ||
      "none yet";
    const isAtNorth = (nodes) =>
      nodes.length === 1 && nodes[0].assignedLocation.location?.id === north.id;
    const printAssignment = async (r) => {
      const nodes = await waitFor(
        () => readAssignment(r),
        (x) => x.length > 0,
        30_000,
      );
      say(r.label, `Shopify assigned the order to: ${describe(nodes)}`);
      return nodes;
    };

    const raceRequest = async (r) => {
      let reservedUntil;
      await order(r, {
        beforeDraft: async () => {
          await checkStock(r, "before ordering");
          // Neither draft is created until both checks are finished.
          await gates.wait("checked", r.label);
        },
        extraDraftInput: () => {
          if (mode !== "reserve") return {};
          const until = new Date(now() + RESERVE_MS).toISOString();
          say(r.label, `reserving stock until ${until}`);
          return { reserveInventoryUntil: until };
        },
        beforeComplete: async () => {
          if (mode === "reserve") {
            const saved = (await gql(DRAFT_STATE, { id: r.draftId })).draftOrder
              ?.reserveInventoryUntil;
            say(
              r.label,
              `Shopify shows the reservation until: ${saved ?? "none"}`,
            );
            reservedUntil = saved ? Date.parse(saved) : 0;
          }
          await gates.wait("ready", r.label);
          if (mode === "reserve") {
            // Information only: this reading never stops a request.
            bothDraftsReading ??= (async () => {
              const count = requests.filter((x) => x.draftId).length;
              const reading = await tryReadStock();
              say(
                "INFO",
                `STOCK WITH ${count === 2 ? "BOTH DRAFTS" : `${count} DRAFT`} RESERVED, BEFORE EITHER COMPLETES: ${reading ? stockText(reading) : "could not be read"}`,
              );
            })();
            await bothDraftsReading;
            if (reservedUntil <= now())
              throw new Stop(
                `The reservation was not active any more. Not completed: ${r.draftId}`,
              );
          }
          say(r.label, "completing now");
        },
      });
      await printAssignment(r);
    };

    const queueRequest = async (r) => {
      await checkStock(r, "on arrival");
      await gates.wait("checked", r.label);
      say(r.label, "waiting for its turn");
      await takeTurn(`${VARIANT_ID}@${north.id}`, async (block) => {
        say(r.label, "its turn");
        let available;
        try {
          await order(r, {
            beforeDraft: async () => {
              available = await checkStock(r, "on its turn");
            },
            beforeComplete: async () => say(r.label, "completing now"),
          });
        } catch (error) {
          if (!(error instanceof Stop) || error.unclear)
            block("the result of the request before is not certain.");
          throw error;
        }
        // Block first: only a confirmed result lets the next request start.
        block(
          "the last order was not confirmed at North with its stock taken.",
        );
        let nodes = await printAssignment(r);
        if (nodes.length === 1 && !isAtNorth(nodes)) {
          const sent = await moveOnce(gql, nodes[0].id, north, (text) =>
            say(r.label, text),
          );
          if (sent)
            nodes = await waitFor(() => readAssignment(r), isAtNorth, 30_000);
          say(r.label, `location after the move: ${describe(nodes)}`);
        }
        const taken = (reading) =>
          reading !== null && at(reading, north)?.available < available;
        const reading = await waitFor(tryReadStock, taken, 60_000);
        if (isAtNorth(nodes) && taken(reading)) {
          block(null);
          say(r.label, "order is at North and its stock is taken; turn over");
        } else say(r.label, "could not confirm the order in the stock numbers");
      });
    };

    await Promise.all(
      requests.map(async (r) => {
        say(r.label, "started");
        try {
          await (mode === "queue" ? queueRequest(r) : raceRequest(r));
          say(r.label, "finished: ORDERED");
        } catch (error) {
          r.error = error;
          say(
            r.label,
            `STOPPED${r.orderId ? " after ordering" : ""}: ${safeMessage(error)}`,
          );
        } finally {
          gates.finish(r.label);
        }
      }),
    );
    requestsDone = true;
    say(
      "TEST",
      "both requests finished; waiting for stock and drafts to settle",
    );

    // ---- Search and settle at the same time
    const search = async (r) => {
      try {
        return await findOrdersByTag(gql, r.tag, sleep);
      } catch (error) {
        say(
          "TEST",
          `searching for request ${r.label} failed: ${safeMessage(error)}`,
        );
        return null;
      }
    };
    const settle = async () => {
      // Allow the reservations to run out, then 60 seconds for Shopify to react.
      const deadline = now() + (mode === "reserve" ? RESERVE_MS : 0) + 60_000;
      let last = null;
      let stableSince = now();
      for (;;) {
        const reading = await tryReadStock();
        drafts = await readDrafts();
        if (
          !reading ||
          !last ||
          JSON.stringify(reading.levels) !== JSON.stringify(last.levels)
        )
          stableSince = now();
        last = reading;
        const stable = now() - stableSince >= 30_000;
        const released =
          drafts !== null &&
          !drafts.some(isReserving) &&
          reading !== null &&
          committed(reading) === committed(before) + orders.size;
        if ((stable && released) || now() >= deadline) return reading;
        await sleep(3000);
      }
    };
    const [settled, ...found] = await Promise.all([
      settle(),
      ...requests.map(search),
    ]);
    final = settled;
    stopReading = true;
    await reader;
    found.forEach((list, i) =>
      list
        ?.filter((o) => o.tags.includes(requests[i].tag))
        .forEach((o) => orders.set(o.id, o.name)),
    );

    log(`\nStock before: ${stockText(before)}`);
    log(`Stock after:  ${final ? stockText(final) : "could not be read"}`);

    // ---- Checks
    const ordered = requests.filter((r) => r.orderId);
    const stopped = requests.filter((r) => !r.orderId);
    const searchTotal = found.every(Boolean)
      ? new Set(found.flat().map((o) => o.id)).size
      : null;
    const negatives = [
      ...new Set(
        readings.flatMap((reading) =>
          reading.levels.flatMap((l) =>
            STOCK_NAMES.filter((name) => l.stock[name] < 0).map(
              (name) => `${l.name} ${name} ${l.stock[name]}`,
            ),
          ),
        ),
      ),
    ];
    const holding = drafts?.filter(isReserving) ?? [];
    const rise = final ? committed(final) - committed(before) : null;
    const checks = [
      [
        "Exactly one order exists across both request numbers",
        searchTotal === 1 && orders.size === 1,
        `search found ${searchTotal ?? "unknown"}; known orders: ${[...orders.values()].join(", ") || "none"}`,
      ],
      [
        "The other request stopped with a clear reason",
        ordered.length === 1 &&
          stopped.length === 1 &&
          isStockStop(stopped[0].error),
        stopped.length
          ? stopped
              .map((r) => `${r.label}: ${safeMessage(r.error)}`)
              .join(" / ")
          : "neither request stopped",
      ],
      [
        "No location was below zero at any reading",
        final !== null && negatives.length === 0,
        `${readings.length} readings, ${missedReadings} failed; below zero: ${negatives.join(", ") || "none"}`,
      ],
      [
        "No unfinished draft is left holding stock",
        drafts !== null && holding.length === 0 && rise === orders.size,
        `${drafts === null ? "drafts could not be read" : `${holding.length} active reservations`}; committed rose by ${rise ?? "unknown"} for ${orders.size} order(s)`,
      ],
    ];
    log("");
    checks.forEach(([name, ok, detail], i) =>
      log(`${ok ? "PASS" : "FAIL"}  ${i + 1}. ${name} [${detail}]`),
    );
    const passed = checks.filter(([, ok]) => ok).length;
    log(`\nRESULT (${mode}): ${passed} of ${checks.length} checks passed`);
    if (orders.size > 1)
      log("OVERSOLD: two orders for one part. Everything was left in place.");
    return passed === checks.length;
  } finally {
    // Nothing was created if no request has a draft or an error.
    if (!requests.some((r) => r.draftId || r.error)) drafts ??= [];
    printSummary();
  }
}

if (isMain(import.meta.url)) {
  const mode = process.argv[2]?.toLowerCase();
  if (process.argv.length !== 3 || !MODES.includes(mode)) {
    console.log("Usage: node scripts/last-part-test.mjs none|reserve|queue");
    process.exitCode = 1;
  } else {
    await runScript((gql) => runLastPartTest(gql, mode));
  }
}
