// Only for the offline tests of slice 3: the app as its own program, so that a
// test can kill or freeze it. The pages, the orders and the helper's address are
// the app's own code. The database and Shopify are on this computer, or it stops.
import { Buffer } from "node:buffer";
import http from "node:http";
import process from "node:process";
import { PrismaClient } from "@prisma/client";
import { makeGql } from "../app/order-shopify.server.mjs";
import { handleContinue, orderRunner } from "../app/order-runner.server.mjs";
import { LIMITS } from "../app/order-steps.server.mjs";
import { handleOwnerPage } from "../app/owner-page.server.mjs";
import { storePage } from "../app/store-pages.server.mjs";
import { loadAppBuilder } from "./b2b-order-test.mjs";
import { fakeAdmin } from "./m2-fake-admin.mjs";
import { testFaults } from "./test-faults.mjs";

const o = JSON.parse(process.argv[2]);
// See no-sharp.mjs. The test checks that sharp really can't be loaded here.
const noSharp =
  o.noSharp &&
  (await import("sharp").then(
    () => false,
    () => true,
  ));
for (const address of [o.shopify, o.database])
  if (new URL(address).hostname !== "127.0.0.1")
    throw new Error("Offline tests may only use this computer.");
const log = (text) => console.log(`${o.name}: ${text}`);
const tell = (message) =>
  new Promise((resolve) => process.send(message, resolve));
const { step, withFaults } = testFaults(o, { log, tell });

const db = new PrismaClient({
  datasourceUrl: `${o.database}?connection_limit=5`,
});
const admin = fakeAdmin(o.shopify);
const limits = Object.fromEntries(
  Object.entries(LIMITS).map(([name, ms]) => [name, ms / o.speed]),
);
const orders = orderRunner({
  db,
  log,
  settings: { limits, step },
  gqlFor: () =>
    withFaults(makeGql(async () => admin, { timeoutMs: limits.request })),
});
const buildApp = await loadAppBuilder({
  isReady: async () => true,
  loadSession: async () => undefined,
  storeSession: async () => true,
  deleteSession: async () => true,
});
const checkProxy = buildApp({ apiKey: "test", apiSecretKey: o.secret })
  .authenticate.public.appProxy;

async function answer(request) {
  const url = new URL(request.url);
  if (url.pathname === "/continue-orders")
    return handleContinue(
      { secret: o.secret, continueAll: orders.continueAll },
      request,
    );
  const startOrder = o.isIdle ? () => {} : orders.start;
  const appUrl = "https://example.com";
  if (url.pathname === "/approve")
    return handleOwnerPage({ db, startOrder, appUrl }, request);
  const [, , , jobId, page, last, action] = url.pathname
    .split("/")
    .map(decodeURIComponent);
  return storePage(
    {
      db,
      checkProxy: async (r) => ({ ...(await checkProxy(r)), admin }),
      buttonSecret: o.secret,
      startOrder,
      appUrl,
    },
    request,
    ["settings", "waiting"].includes(jobId) && !page
      ? { list: jobId }
      : page === "requests"
        ? { jobId, requestId: last ?? "", action }
        : { jobId, isPicking: page === "parts", sku: last },
  );
}

const server = http.createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  let reply;
  try {
    reply = await answer(
      new Request(`https://example.com${request.url}`, {
        method: request.method,
        headers: Object.fromEntries(
          Object.entries(request.headers).filter(
            ([name]) => !["host", "connection"].includes(name),
          ),
        ),
        ...(request.method === "POST" ? { body: Buffer.concat(chunks) } : {}),
      }),
    );
  } catch (error) {
    reply = new Response(`Test server error: ${error.message}`, {
      status: 500,
    });
  }
  response.writeHead(reply.status, Object.fromEntries(reply.headers));
  response.end(Buffer.from(await reply.arrayBuffer()));
});
process.on("disconnect", () => process.exit(1)); // the test is gone
await db.$queryRaw`SELECT 1`;
server.listen(0, "127.0.0.1", () =>
  tell({ noSharp, url: `http://127.0.0.1:${server.address().port}` }),
);
