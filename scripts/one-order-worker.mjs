// One separate program for item 5. Started by one-order-run.mjs, never by hand.
// For the tests, it can kill itself, freeze, or throw away a Shopify reply.
import process from "node:process";
import { DRAFT_COMPLETE } from "./b2b-order-test.mjs";
import { safeMessage } from "./location-test.mjs";
import { RUN_LIMITS, openConnection } from "./one-order-connect.mjs";
import { driveRequest, sayYes } from "./one-order.mjs";
import { testFaults } from "./test-faults.mjs";

const o = JSON.parse(process.argv[2]);
const startedAt = Date.now();
const log = (text) =>
  console.log(
    `[${((Date.now() - startedAt) / 1000).toFixed(1).padStart(5)}s] ${o.who}: ${text}`,
  );
const tell = (message) =>
  new Promise((resolve) => process.send(message, resolve));

const { step, withFaults } = testFaults(o, { log, tell });

let connection;
process.on("disconnect", () => process.exit(1)); // the main program is gone
try {
  connection = await openConnection();
  const { db, gql } = connection;
  await db.$queryRaw`SELECT 1`;
  const go = new Promise((resolve) => process.once("message", resolve));
  await tell({ ready: true });
  await go;
  if (o.action === "complete") {
    // Only for testing Shopify itself: complete a draft with no protection.
    log("sending the complete");
    const done = (await gql(DRAFT_COMPLETE, { id: o.draftId }))
      .draftOrderComplete;
    const refused = done?.userErrors?.map((e) => e.message).join("; ");
    const order = done?.draftOrder?.order?.id ?? null;
    log(refused ? `Shopify refused: ${refused}` : `Shopify answered: ${order}`);
    await tell({ result: { refused: refused || null, order } });
  } else {
    if (o.action === "yes")
      log(
        (await sayYes(db, o.id))
          ? "said yes FIRST and claimed the request"
          : "said yes, but the request was already claimed",
      );
    const row = await driveRequest({
      db,
      gql: withFaults(gql),
      id: o.id,
      limits: RUN_LIMITS,
      log,
      step,
      resend: o.resend ?? true,
    });
    log(
      `RESULT ${row.status}${row.orderName ? ` ${row.orderName}` : ""}${row.message ? `: ${row.message}` : ""}`,
    );
    await tell({
      result: {
        status: row.status,
        orderId: row.orderId,
        message: row.message,
      },
    });
  }
} catch (error) {
  // Never print a raw error: it can contain secrets.
  log(`STOPPED: ${safeMessage(error)}`);
  await tell({ error: safeMessage(error) });
  process.exitCode = 1;
} finally {
  await connection?.close();
  process.removeAllListeners("disconnect");
  if (process.connected) process.disconnect();
}
