// Connects the order steps to the real database and Shopify.
import db from "./db.server";
import { makeGql } from "./order-shopify.server.mjs";
import { orderRunner } from "./order-runner.server.mjs";
import { LIMITS } from "./order-steps.server.mjs";
import { unauthenticated } from "./shopify.server";

export const orders = orderRunner({
  db,
  // The saved session is read, and renewed if needed, before every request.
  gqlFor: (shop: string) =>
    makeGql(async () => (await unauthenticated.admin(shop)).admin, {
      timeoutMs: LIMITS.request,
    }),
  log: (text: string) => console.log(`orders: ${text}`),
});
