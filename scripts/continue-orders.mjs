// The helper: asks the app every few seconds to go on with unfinished orders. It
// makes no orders itself. scripts/dev-server.mjs starts it with the app.
//   node scripts/continue-orders.mjs <the app's address on this computer>
//
// It signs with SHOPIFY_API_SECRET, which the Shopify CLI gives to the app. It
// never prints it.
import process from "node:process";
import { signedHeaders } from "../app/order-runner.server.mjs";
import { isMain } from "./b2b-order-test.mjs";

const EVERY_MS = 5000;

export async function askForever(address, { every = EVERY_MS } = {}) {
  const secret = process.env.SHOPIFY_API_SECRET;
  if (!secret) {
    console.log(
      "helper: SHOPIFY_API_SECRET is missing, so unfinished orders do not continue by themselves.",
    );
    return;
  }
  let lastText = "";
  for (;;) {
    let text;
    try {
      const response = await fetch(new URL("/continue-orders", address), {
        method: "POST",
        headers: signedHeaders(secret),
        signal: AbortSignal.timeout(30_000),
      });
      text = response.ok
        ? `${(await response.json()).unfinished} unfinished order(s)`
        : `the app answered ${response.status}`;
    } catch {
      text = "the app does not answer yet";
    }
    if (text !== lastText) console.log(`helper: ${text}`);
    lastText = text;
    await new Promise((resolve) => setTimeout(resolve, every));
  }
}

if (isMain(import.meta.url))
  await askForever(process.argv[2], {
    every: Number(process.env.CONTINUE_EVERY_MS) || EVERY_MS,
  });
