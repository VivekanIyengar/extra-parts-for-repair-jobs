// Throwaway test: can an order take its stock from the location we choose?
// EVERY RUN PLACES A REAL TEST ORDER.
//   node scripts/location-test.mjs main
//   node scripts/location-test.mjs north
//
// This script never adjusts stock.
import process from "node:process";
import {
  FULFILLMENT_ORDERS,
  moveOnce,
  safeMessage,
} from "../app/order-shopify.server.mjs";
import {
  STOCK,
  STOCK_NAMES,
  Stop,
  VARIANT_ID,
  findOrdersByTag,
  isMain,
  placeOrder,
  realSleep,
  runScript,
} from "./b2b-order-test.mjs";

export { FULFILLMENT_ORDERS, moveOnce, safeMessage };

const CHOICES = ["main", "north"];

/** `gql(query, variables)` returns `data`. Returns true if all checks pass. */
export async function runLocationTest(
  gql,
  choice,
  { log = console.log, sleep = realSleep, now = Date.now } = {},
) {
  const readings = []; // every stock reading, for check 4
  let missedReadings = 0;
  let chosen;
  let other;
  let before;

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
  // After the order exists, a failed reading is counted, not fatal.
  const tryReadStock = async () => {
    try {
      return await readStock();
    } catch (error) {
      missedReadings++;
      log(`A stock reading failed: ${safeMessage(error)}`);
      return null;
    }
  };
  const available = (reading, location) =>
    reading?.levels.find((l) => l.id === location.id)?.stock.available;
  const printStock = (title, reading) => {
    log(`\n${title}:`);
    if (!reading) return log("  could not be read");
    for (const location of [chosen, other]) {
      const level = reading.levels.find((l) => l.id === location.id);
      log(
        `  ${location.name}${location === chosen ? " (chosen)" : ""}: ${
          level
            ? STOCK_NAMES.map((n) => `${n} ${level.stock[n]}`).join(", ")
            : "no longer stocks this part"
        }`,
      );
    }
  };

  // Settled = no change for 30 seconds. Gives up after 2 minutes.
  const settle = async () => {
    const startedAt = now();
    let last = await tryReadStock();
    let stableSince = now();
    while (now() - startedAt < 120_000) {
      await sleep(5000);
      const next = await tryReadStock();
      if (
        !last ||
        !next ||
        JSON.stringify(next.levels) !== JSON.stringify(last.levels)
      )
        stableSince = now();
      last = next;
      if (last && now() - stableSince >= 30_000)
        return { reading: last, settled: true };
    }
    log("Stock did not settle within 2 minutes.");
    return { reading: last, settled: false };
  };

  const { orderId, requestTag, completedAt } = await placeOrder(gql, {
    log,
    sleep,
    now,
    beforeDraft: async () => {
      before = await readStock();
      const find = (word) => {
        const matches = before.levels.filter((l) =>
          l.name.toLowerCase().includes(word),
        );
        if (matches.length !== 1)
          throw new Stop(
            `Expected one location named like "${word}", found ${matches.length}. Locations: ${before.levels.map((l) => l.name).join(", ") || "none"}. Nothing was created.`,
          );
        return matches[0];
      };
      chosen = find(choice);
      other = find(CHOICES.find((c) => c !== choice));
      if (chosen.id === other.id)
        throw new Stop(
          `"${chosen.name}" matches both main and north. Nothing was created.`,
        );
      log(`Chosen location: ${chosen.name} (${chosen.id})`);
      log(`Other location: ${other.name} (${other.id})`);
      printStock("Stock before the order", before);
      if (!before.tracked)
        throw new Stop(
          "Shopify is not tracking stock for this part. Nothing was created.",
        );
      if (available(before, chosen) < 1)
        throw new Stop(
          `${chosen.name} has no available stock. Nothing was created.`,
        );
    },
  });

  // Anything that fails from here on must not hide that an order exists.
  try {
    const immediate = await tryReadStock();
    printStock("Stock immediately after completing the order", immediate);

    let orderName = "unknown";
    // Returns null if the read failed.
    const readAssignment = async () => {
      try {
        const order = (await gql(FULFILLMENT_ORDERS, { id: orderId })).order;
        if (!order) return null;
        orderName = order.name;
        return order.fulfillmentOrders.nodes;
      } catch (error) {
        log(`Reading the assigned location failed: ${safeMessage(error)}`);
        return null;
      }
    };
    const describe = (nodes) =>
      nodes === null
        ? "could not be read"
        : nodes
            .map((n) => `${n.assignedLocation.name} (${n.status})`)
            .join("; ") || "none";
    const isAtChosen = (nodes) =>
      nodes?.length === 1 &&
      nodes[0].assignedLocation.location?.id === chosen.id;
    const waitForAssignment = async (done, seconds, step) => {
      const startedAt = now();
      let nodes = await readAssignment();
      while (!done(nodes) && now() - startedAt < seconds * 1000) {
        await sleep(step);
        nodes = await readAssignment();
      }
      return nodes;
    };

    // ---- What did Shopify do by itself?
    await waitForAssignment((nodes) => nodes?.length > 0, 60, 5000);
    log("\nWaiting for stock to settle...");
    const settleStartedAt = now();
    const first = await settle();
    const settleSeconds = (now() - settleStartedAt) / 1000;
    // Read again: Shopify could have changed it while stock was settling.
    const assigned = await waitForAssignment(
      (nodes) => nodes !== null,
      15,
      5000,
    );
    log(`\nOrder number: ${orderName}`);
    log(`Location Shopify assigned: ${describe(assigned)}`);
    printStock("Stock with Shopify's assignment", first.reading);

    // ---- Move only if needed
    log("");
    if (isAtChosen(assigned)) {
      log(
        `MOVE NEEDED: NO. Shopify picked ${chosen.name} itself, so this run did not test the move.`,
      );
    } else if (
      assigned?.length !== 1 ||
      !assigned[0].assignedLocation.location?.id
    ) {
      log(
        "MOVE NEEDED: UNKNOWN. There is not exactly one fulfillment order with a known location, so nothing was moved.",
      );
    } else {
      log(
        `MOVE NEEDED: YES. Shopify picked ${assigned[0].assignedLocation.name}, not ${chosen.name}.`,
      );
      const sent = await moveOnce(gql, assigned[0].id, chosen, log);
      if (sent) {
        const nodes = await waitForAssignment(isAtChosen, 30, 2000);
        if (isAtChosen(nodes)) {
          const seconds = (now() - completedAt) / 1000;
          log(
            `Move confirmed ${seconds.toFixed(1)} seconds after the order was completed. ${settleSeconds.toFixed(1)} of those were this script waiting for stock to settle.`,
          );
        } else {
          log(
            `Move NOT confirmed after 30 seconds. Location now: ${describe(nodes)}`,
          );
        }
      }
    }

    log("\nWaiting for stock to settle...");
    const final = await settle();
    const finalAssignment = await waitForAssignment(
      (nodes) => nodes !== null,
      15,
      5000,
    );
    log(`\nFinal location: ${describe(finalAssignment)}`);
    printStock("Final stock", final.reading);

    let found = null;
    try {
      found = await findOrdersByTag(gql, requestTag, sleep);
    } catch (error) {
      log(`Searching for the request number failed: ${safeMessage(error)}`);
    }

    // ---- Checks
    const wasChosen = available(before, chosen);
    const isChosen = available(final.reading, chosen);
    const wasOther = available(before, other);
    const isOther = available(final.reading, other);
    const unsettled = final.settled ? "" : ", NOT SETTLED";
    const negatives = [
      ...new Set(
        readings.flatMap((r) =>
          r.levels.flatMap((l) =>
            STOCK_NAMES.filter((n) => l.stock[n] < 0).map(
              (n) => `${l.name} ${n} ${l.stock[n]}`,
            ),
          ),
        ),
      ),
    ];
    const checks = [
      [
        `Order ends up assigned to ${chosen.name}`,
        isAtChosen(finalAssignment),
        describe(finalAssignment),
      ],
      [
        `Available at ${chosen.name} fell by exactly 1`,
        final.settled && isChosen === wasChosen - 1,
        `${wasChosen} before, ${isChosen ?? "unknown"} after${unsettled}`,
      ],
      [
        `Available at ${other.name} is the same as before`,
        final.settled && isOther === wasOther,
        `${wasOther} before, ${isOther ?? "unknown"} after${unsettled}`,
      ],
      [
        "No location was below zero at any reading",
        immediate !== null && negatives.length === 0,
        `${readings.length} readings, ${missedReadings} failed${immediate ? "" : ", including the immediate one"}; below zero: ${negatives.join(", ") || "none"}`,
      ],
      [
        "Exactly one order has this request number",
        found?.length === 1 &&
          found[0].id === orderId &&
          found[0].tags.includes(requestTag),
        found
          ? `found ${found.length}: ${found.map((o) => o.name).join(", ") || "none"}`
          : "search failed",
      ],
    ];
    log("");
    checks.forEach(([name, ok, detail], i) =>
      log(`${ok ? "PASS" : "FAIL"}  ${i + 1}. ${name} [${detail}]`),
    );
    const passed = checks.filter(([, ok]) => ok).length;
    log(`\nRESULT: ${passed} of ${checks.length} checks passed`);
    return passed === checks.length;
  } catch (error) {
    log(
      `\nAn order WAS created (${orderId}, tag ${requestTag}), but the test did not finish.`,
    );
    throw error;
  }
}

if (isMain(import.meta.url)) {
  const choice = process.argv[2]?.toLowerCase();
  if (process.argv.length !== 3 || !CHOICES.includes(choice)) {
    console.log("Usage: node scripts/location-test.mjs main|north");
    process.exitCode = 1;
  } else {
    await runScript((gql) => runLocationTest(gql, choice));
  }
}
