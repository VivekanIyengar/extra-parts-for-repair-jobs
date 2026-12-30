// Item 3: lets a person release a request that holds its part, for any part and
// any shop. Used by
//   node scripts/last-part-checkout.mjs release <request number>
//
// It never changes an order, a draft or stock. It only saves the result in the
// request's row, tells the job, and frees the part. It refuses while an order could still
// appear, because then the part could be sold again too early.
import {
  DRAFT,
  ORDER_SEARCH,
  Stop,
  findDrafts,
  readStock,
  safeMessage,
} from "../app/order-shopify.server.mjs";
import { tellPartRequest } from "../app/order-steps.server.mjs";
import { realSleep } from "./b2b-order-test.mjs";

const ORDER_STATE = /* GraphQL */ `
  query OrderState($id: ID!) {
    order(id: $id) {
      id
      name
      createdAt
      cancelledAt
    }
  }
`;

/** Reads everything about the request, and decides. Changes nothing. */
async function look({ gql, db, id, limits, searchFor }) {
  const row = await db.orderRequest.findUnique({ where: { id } });
  if (!row) throw new Stop(`There is no request ${id}.`);
  if (!row.holdsTurn)
    throw new Stop(
      `Request ${id} is "${row.status}" and is not holding the part. There is nothing to release.`,
    );
  if (row.status !== "needs_person") {
    const [{ quiet }] = await db.$queryRaw`
      SELECT "aliveAt" < clock_timestamp() - ${limits.takeover} * interval '1 millisecond' AS "quiet"
      FROM "OrderRequest" WHERE "id" = ${id}`;
    if (!quiet)
      throw new Stop(
        `Request ${id} is "${row.status}", and a program may still be working on it. Try again in a few minutes.`,
      );
  }

  const draft = row.draftId
    ? (await gql(DRAFT, { id: row.draftId })).draftOrder
    : null;
  // Checked first and always: a late complete could still use this draft.
  if (draft && !draft.order)
    return {
      row,
      draft,
      orders: [],
      refuse: `Draft ${row.draftId} is still open, so an order could still appear. Delete that draft in Shopify first, then try again.`,
    };

  // The draft is completed, deleted, or was never saved. Look for its orders.
  const ids = new Set([row.orderId, draft?.order?.id].filter(Boolean));
  for (const start = Date.now(); ;) {
    const { nodes } = (await gql(ORDER_SEARCH, { query: `tag:'${id}'` }))
      .orders;
    for (const order of nodes) if (order.tags.includes(id)) ids.add(order.id);
    for (const other of await findDrafts(gql, id))
      if (other.order) ids.add(other.order.id);
    // Only a deleted draft can have an order that is not in search yet.
    const isSure = ids.size > 0 || !row.draftId;
    if (isSure || Date.now() - start >= searchFor) break;
    await realSleep(limits.poll);
  }
  const orders = [];
  for (const orderId of ids) {
    const { order } = await gql(ORDER_STATE, { id: orderId });
    if (!order)
      return {
        row,
        draft,
        orders,
        refuse: `Order ${orderId} could not be read. Look for it in Shopify first.`,
      };
    orders.push(order);
  }
  const standing = orders.filter((order) => !order.cancelledAt);
  if (standing.length > 1)
    return {
      row,
      draft,
      orders,
      refuse: `The app made ${standing.length} orders for this one request. That must never happen, so find out why first.`,
    };
  const [order] = standing;
  return {
    row,
    draft,
    orders,
    status: order ? "done" : "failed",
    order,
  };
}

/** `ask(question)` returns what the person typed. Returns true if released. */
export async function releaseRequest({
  gql,
  db,
  id,
  limits,
  ask,
  log = console.log,
}) {
  const found = await look({ gql, db, id, limits, searchFor: limits.search });
  const { row, draft, orders } = found;
  log(`Request ${id}, for ${row.locationName}`);
  if (row.poNumber)
    log(`  Job: ${row.poNumber}, ${row.vehicle}. Part: ${row.variantId}`);
  log(`  Status: ${row.status}${row.message ? `. ${row.message}` : ""}`);
  log(
    `  Draft: ${row.draftId ? `${row.draftId}, ${draft ? draft.status : "deleted"}` : "none was saved"}`,
  );
  log(
    `  Its order: ${orders.map((o) => `${o.name}${o.cancelledAt ? " (cancelled)" : ""}`).join(", ") || "none found"}`,
  );
  // Only shown. Unknown stock must not keep a part from being released.
  const stock = await readStock(gql, row.variantId).then(
    (levels) => levels.map((l) => `${l.name} ${l.available}`).join(", "),
    (error) => safeMessage(error),
  );
  log(`  Available now: ${stock}`);
  if (found.refuse) throw new Stop(`Not released. ${found.refuse}`);

  log(
    found.status === "done"
      ? `\nIt will be marked "done", because order ${found.order.name} stands.`
      : '\nIt will be marked "failed", because it has no order that stands.',
  );
  log("The part is then free for the next request. No order or stock changes.");
  if ((await ask("Type the request number to release it.")) !== id)
    throw new Stop("Not released. That was not the request number.");

  // Look again: something may have changed while the person was reading.
  const again = await look({ gql, db, id, limits, searchFor: 0 });
  if (
    again.refuse ||
    again.status !== found.status ||
    again.order?.id !== found.order?.id ||
    again.row.attempt !== row.attempt
  )
    throw new Stop("Not released. Something just changed. Start again.");
  const end = {
    status: found.status,
    holdsTurn: false,
    reasonCode: found.order ? null : "checked",
    ...(found.order
      ? { orderId: found.order.id, orderName: found.order.name }
      : {}),
  };
  await db.$transaction(async (tx) => {
    const { count } = await tx.orderRequest.updateMany({
      where: { id, attempt: row.attempt, status: row.status, holdsTurn: true },
      data: {
        ...end,
        message: `${row.message ?? `Was "${row.status}".`} Released by a person.`,
        attempt: { increment: 1 }, // an old program can no longer save anything
      },
    });
    if (count !== 1)
      throw new Stop("Not released. Something just changed. Start again.");
    await tellPartRequest(tx, { ...row, ...end });
  });
  log(`\nRELEASED. Request ${id} is "${found.status}", and the part is free.`);
  return true;
}
