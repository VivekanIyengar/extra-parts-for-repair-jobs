// Throwaway test: can the server place a B2B order with nobody signed in?
// EVERY RUN PLACES A REAL TEST ORDER.   node scripts/b2b-order-test.mjs
//
// Never print a raw error object here: library errors can contain tokens.
import { spawn } from "node:child_process";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import {
  DatabaseCheckError,
  getDevDatabaseUrls,
} from "../app/database-check.server.mjs";
import {
  LockedSessionStorage,
  SessionError,
} from "../app/locked-sessions.server.mjs";
import {
  DRAFT_COMPLETE,
  DRAFT_CREATE,
  DRAFT_UPDATE,
  ORDER_SEARCH,
  PREFLIGHT,
  STOCK,
  STOCK_NAMES,
  Stop,
  makeGql,
  makeRequestTag,
  toMailingAddress,
} from "../app/order-shopify.server.mjs";

export {
  DRAFT_COMPLETE,
  ORDER_SEARCH,
  STOCK,
  STOCK_NAMES,
  Stop,
  makeRequestTag,
};

export const SHOP = "millrace-auto-parts.myshopify.com";
// The four numbers below are made up. Use the ones from your own store.
export const COMPANY_ID = "gid://shopify/Company/10000000001";
export const LOCATION_ID = "gid://shopify/CompanyLocation/20000000002";
export const CONTACT_ID = "gid://shopify/CompanyContact/3000000003";
export const VARIANT_ID = "gid://shopify/ProductVariant/40000000000004";
const COMPANY_NAME = "Cedar Street Auto";
export const PO_NUMBER = "RO-4127";
export const EXPECTED_PRICE = 35;
const PROJECT_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

const DRAFT_READ = /* GraphQL */ `
  query ReadDraft($id: ID!) {
    draftOrder(id: $id) {
      id
      ready
      status
      poNumber
      tags
      order {
        id
      }
      purchasingEntity {
        ... on PurchasingCompany {
          company {
            id
          }
          location {
            id
          }
          contact {
            id
          }
        }
      }
      paymentTerms {
        paymentTermsName
        paymentTermsType
        dueInDays
      }
      lineItems(first: 5) {
        nodes {
          quantity
          variant {
            id
          }
          originalUnitPriceSet {
            shopMoney {
              amount
              currencyCode
            }
          }
          approximateDiscountedUnitPriceSet {
            shopMoney {
              amount
              currencyCode
            }
          }
        }
      }
    }
  }
`;

const ORDER_READ = /* GraphQL */ `
  query ReadOrder($id: ID!) {
    order(id: $id) {
      id
      name
      poNumber
      tags
      displayFinancialStatus
      fullyPaid
      purchasingEntity {
        ... on PurchasingCompany {
          company {
            id
            name
          }
          location {
            id
            name
          }
        }
      }
      paymentTerms {
        paymentTermsName
        paymentTermsType
        dueInDays
      }
      lineItems(first: 5) {
        nodes {
          quantity
          variant {
            id
          }
          originalUnitPriceSet {
            shopMoney {
              amount
              currencyCode
            }
          }
          discountedUnitPriceSet {
            shopMoney {
              amount
              currencyCode
            }
          }
          discountedUnitPriceAfterAllDiscountsSet {
            shopMoney {
              amount
              currencyCode
            }
          }
        }
      }
      totalPriceSet {
        shopMoney {
          amount
          currencyCode
        }
      }
      totalReceivedSet {
        shopMoney {
          amount
          currencyCode
        }
      }
      totalTaxSet {
        shopMoney {
          amount
          currencyCode
        }
      }
      totalShippingPriceSet {
        shopMoney {
          amount
          currencyCode
        }
      }
    }
  }
`;

const ASSIGNED_LOCATION = /* GraphQL */ `
  query AssignedLocation($id: ID!) {
    order(id: $id) {
      fulfillmentOrders(first: 10) {
        nodes {
          status
          assignedLocation {
            name
            location {
              id
            }
          }
        }
      }
    }
  }
`;

const amount = (set) => (set ? Number(set.shopMoney.amount) : null);
const money = (set) =>
  set
    ? `${Number(set.shopMoney.amount).toFixed(2)} ${set.shopMoney.currencyCode}`
    : "none";
export const isNet30 = (t) =>
  t?.paymentTermsType === "NET" && t?.dueInDays === 30;
const termsText = (t) =>
  t ? `${t.paymentTermsName ?? t.name} (${t.paymentTermsType})` : "none";
export const realSleep = (ms) =>
  new Promise((resolve) => setTimeout(resolve, ms));

function assertNoUserErrors(step, payload) {
  if (payload?.userErrors?.length) {
    const text = payload.userErrors
      .map((e) => `${e.field?.join(".") ?? "general"}: ${e.message}`)
      .join("; ");
    const stop = new Stop(`${step} was rejected by Shopify: ${text}`);
    stop.refused = true;
    throw stop;
  }
}

/**
 * Places the order once. Used by location-test.mjs too.
 * `beforeDraft` runs after the lookups and before anything is created.
 */
export async function placeOrder(
  gql,
  {
    log = console.log,
    sleep = realSleep,
    now = Date.now,
    requestTag = makeRequestTag(),
    beforeDraft,
    extraDraftInput, // returns extra fields for the new draft
    onDraft, // called with the draft ID as soon as it exists
    beforeComplete, // awaited just before the draft is completed
  } = {},
) {
  log(`Request number: ${requestTag}`);

  // ---- Read everything before creating anything
  const pre = await gql(PREFLIGHT, {
    locationId: LOCATION_ID,
    contactId: CONTACT_ID,
    variantId: VARIANT_ID,
  });
  const loc = pre.companyLocation;
  if (!loc) throw new Stop("Company location not found. Nothing was created.");
  if (loc.company.id !== COMPANY_ID)
    throw new Stop(
      "That location belongs to another company. Nothing was created.",
    );
  if (pre.companyContact?.company.id !== COMPANY_ID)
    throw new Stop("Contact not found on that company. Nothing was created.");
  if (!pre.productVariant)
    throw new Stop("Variant not found. Nothing was created.");
  if (!loc.shippingAddress || !loc.billingAddress)
    throw new Stop("The location is missing an address. Nothing was created.");
  const template = loc.buyerExperienceConfiguration?.paymentTermsTemplate;
  if (!isNet30(template))
    throw new Stop(
      `The location's terms are ${termsText(template)}, not Net 30. Nothing was created.`,
    );
  log(`Company: ${loc.company.name} / ${loc.name}`);
  log(
    `Part: ${pre.productVariant.displayName}, standard price ${pre.productVariant.price}`,
  );

  await beforeDraft?.();

  // ---- Create the draft, with no price and no payment terms
  const created = (
    await gql(DRAFT_CREATE, {
      input: {
        purchasingEntity: {
          purchasingCompany: {
            companyId: COMPANY_ID,
            companyLocationId: LOCATION_ID,
            companyContactId: CONTACT_ID,
          },
        },
        lineItems: [{ variantId: VARIANT_ID, quantity: 1 }],
        shippingAddress: toMailingAddress(loc.shippingAddress),
        billingAddress: toMailingAddress(loc.billingAddress),
        poNumber: PO_NUMBER,
        tags: [requestTag],
        ...extraDraftInput?.(),
      },
    })
  ).draftOrderCreate;
  assertNoUserErrors("Creating the draft", created);
  const draftId = created?.draftOrder?.id;
  if (!draftId) throw new Stop("Shopify returned no draft order.");
  onDraft?.(draftId);
  log(`\nDraft created: ${created.draftOrder.name} (${draftId})`);

  const readDraft = async () => {
    const draft = (await gql(DRAFT_READ, { id: draftId })).draftOrder;
    if (!draft) throw new Stop(`Draft ${draftId} could not be read back.`);
    return draft;
  };
  const waitUntilReady = async () => {
    for (let i = 0; i < 30; i++) {
      const draft = await readDraft();
      if (draft.ready) return draft;
      await sleep(2000);
    }
    throw new Stop(
      `Draft was not ready after 60 seconds. Not completed: ${draftId}`,
    );
  };
  const assertPrice = (draft) => {
    const lines = draft.lineItems.nodes;
    const line = lines[0];
    if (
      lines.length !== 1 ||
      line.variant?.id !== VARIANT_ID ||
      line.quantity !== 1
    )
      throw new Stop(
        `Draft does not hold exactly one of this part. Not completed: ${draftId}`,
      );
    const before = line.originalUnitPriceSet;
    const after = line.approximateDiscountedUnitPriceSet;
    log(`Draft part price: ${money(before)} (after discounts ${money(after)})`);
    if (amount(before) !== EXPECTED_PRICE || amount(after) !== EXPECTED_PRICE)
      throw new Stop(`Part price is not 35.00. Not completed: ${draftId}`);
  };

  let draft = await waitUntilReady();
  assertPrice(draft);

  // ---- Payment terms: did Shopify fill them in?
  if (isNet30(draft.paymentTerms)) {
    log("Net 30 filled in by Shopify: YES. The script did not add terms.");
  } else {
    log(
      `Net 30 filled in by Shopify: NO (draft terms: ${termsText(draft.paymentTerms)}).`,
    );
    const updated = (
      await gql(DRAFT_UPDATE, {
        id: draftId,
        input: {
          paymentTerms: {
            paymentTermsTemplateId: template.id,
            // Shopify requires an issue date for net terms.
            paymentSchedules: [{ issuedAt: new Date().toISOString() }],
          },
        },
      })
    ).draftOrderUpdate;
    assertNoUserErrors(`Adding terms to draft ${draftId}`, updated);
    draft = await waitUntilReady();
    if (!isNet30(draft.paymentTerms))
      throw new Stop(
        `Net 30 did not save on the draft. Not completed: ${draftId}`,
      );
    log(
      "The SCRIPT added Net 30 to the draft, copied from the company location.",
    );
    assertPrice(draft);
    // The update must not have dropped anything else.
    const pe = draft.purchasingEntity;
    if (
      pe?.company?.id !== COMPANY_ID ||
      pe?.location?.id !== LOCATION_ID ||
      pe?.contact?.id !== CONTACT_ID ||
      draft.poNumber !== PO_NUMBER ||
      !draft.tags.includes(requestTag)
    )
      throw new Stop(
        `Adding terms changed other draft details. Not completed: ${draftId}`,
      );
  }

  await beforeComplete?.();

  // ---- Complete once. Never send this twice.
  let orderId;
  let completedAt;
  try {
    const done = (await gql(DRAFT_COMPLETE, { id: draftId }))
      .draftOrderComplete;
    assertNoUserErrors(`Completing draft ${draftId}`, done);
    completedAt = now();
    orderId = done?.draftOrder?.order?.id;
  } catch (error) {
    if (error instanceof Stop && !error.requestFailed) throw error;
    log(
      `No clear answer when completing the draft. ${error instanceof Stop ? error.message : ""}`,
    );
    log("Checking whether an order was made anyway...");
  }
  for (let i = 0; !orderId && i < 15; i++) {
    await sleep(2000);
    try {
      orderId = (await readDraft()).order?.id;
      if (orderId) completedAt ??= now();
    } catch {
      // Keep looking: an order may exist.
    }
  }
  if (!orderId) {
    const stop = new Stop(
      `Could not confirm an order. One MAY exist: check draft ${draftId} and tag ${requestTag} before running again.`,
    );
    stop.unclear = true;
    throw stop;
  }
  log(`\nOrder created: ${orderId}`);
  return { orderId, requestTag, completedAt };
}

/** Orders with this request number. New orders can take time to appear. */
export async function findOrdersByTag(gql, requestTag, sleep = realSleep) {
  const search = async () =>
    (await gql(ORDER_SEARCH, { query: `tag:'${requestTag}'` })).orders.nodes;
  let found = await search();
  for (let i = 0; !found.length && i < 12; i++) {
    await sleep(5000);
    found = await search();
  }
  // Look again so a late duplicate is not missed.
  await sleep(10000);
  return search();
}

/** The whole item 1 test. `gql(query, variables)` returns `data`. Returns true if all checks pass. */
export async function runTest(
  gql,
  { log = console.log, sleep = realSleep } = {},
) {
  const readStock = async () => {
    const item = (
      await gql(STOCK, { variantId: VARIANT_ID, names: STOCK_NAMES })
    ).productVariant.inventoryItem;
    const lines = item.inventoryLevels.nodes.map((level) => {
      const q = Object.fromEntries(
        level.quantities.map((x) => [x.name, x.quantity]),
      );
      return `  ${level.location.name}: ${STOCK_NAMES.map((n) => `${n} ${q[n] ?? "?"}`).join(", ")}`;
    });
    if (!lines.length) lines.push("  (not stocked at any location)");
    if (!item.tracked)
      lines.push("  (Shopify is not tracking stock for this part)");
    if (item.inventoryLevels.pageInfo.hasNextPage)
      lines.push("  (more than 50 locations; only the first 50 are shown)");
    return lines.join("\n");
  };
  let stockBefore;
  const { orderId, requestTag } = await placeOrder(gql, {
    log,
    sleep,
    beforeDraft: async () => {
      stockBefore = await readStock();
      log(`\nStock before:\n${stockBefore}`);
    },
  });

  // Anything that fails from here on must not hide that an order exists.
  try {
    const found = await findOrdersByTag(gql, requestTag, sleep);

    const order = (await gql(ORDER_READ, { id: orderId })).order;
    if (!order) throw new Stop("The order could not be read back.");

    log(`Order number: ${order.name}`);
    await printAssignedLocation(gql, orderId, log, sleep);

    // ---- Checks
    const lines = order.lineItems.nodes;
    const line = lines[0];
    const prices = line
      ? [
          line.originalUnitPriceSet,
          line.discountedUnitPriceSet,
          line.discountedUnitPriceAfterAllDiscountsSet,
        ]
      : [];
    const entity = order.purchasingEntity;
    const checks = [
      [
        "Belongs to Cedar Street Auto and that location",
        entity?.company?.id === COMPANY_ID &&
          entity?.company?.name === COMPANY_NAME &&
          entity?.location?.id === LOCATION_ID,
        `${entity?.company?.name ?? "no company"} / ${entity?.location?.name ?? "no location"}`,
      ],
      [
        "Sensor costs 35.00, not 45.00",
        lines.length === 1 &&
          line.variant?.id === VARIANT_ID &&
          line.quantity === 1 &&
          prices.every((p) => amount(p) === EXPECTED_PRICE),
        `${lines.length} line(s), quantity ${line?.quantity ?? 0}, unit price ${prices.map(money).join(" / ")}`,
      ],
      [
        "Terms are Net 30 and it is not marked as paid",
        isNet30(order.paymentTerms) &&
          order.displayFinancialStatus === "PENDING" &&
          order.fullyPaid === false &&
          amount(order.totalReceivedSet) === 0,
        `${termsText(order.paymentTerms)}, status ${order.displayFinancialStatus}, fully paid ${order.fullyPaid}, received ${money(order.totalReceivedSet)}`,
      ],
      [
        `PO number is ${PO_NUMBER}`,
        order.poNumber === PO_NUMBER,
        order.poNumber ?? "none",
      ],
      [
        "Exactly one order has this request number",
        found.length === 1 &&
          found[0].id === orderId &&
          found[0].tags.includes(requestTag),
        `found ${found.length}: ${found.map((o) => o.name).join(", ") || "none"}`,
      ],
    ];
    log("");
    checks.forEach(([name, ok, detail], i) =>
      log(`${ok ? "PASS" : "FAIL"}  ${i + 1}. ${name} [${detail}]`),
    );

    log(`\nTax added: ${money(order.totalTaxSet)}`);
    log(`Shipping added: ${money(order.totalShippingPriceSet)}`);
    log(`Order total: ${money(order.totalPriceSet)}`);

    // ---- Stock after. Give Shopify up to 30 seconds to update it.
    let stockAfter = await readStock();
    for (let i = 0; stockAfter === stockBefore && i < 6; i++) {
      await sleep(5000);
      stockAfter = await readStock();
    }
    log(`\nStock before:\n${stockBefore}\nStock after:\n${stockAfter}`);
    if (stockAfter === stockBefore) log("  (no change seen after 30 seconds)");

    const passed = checks.filter(([, ok]) => ok).length;
    log(`\nRESULT: ${passed} of ${checks.length} checks passed`);
    return passed === checks.length;
  } catch (error) {
    log(
      `\nAn order WAS created (${orderId}, tag ${requestTag}), but reading it back did not finish.`,
    );
    throw error;
  }
}

// Information only: a failure here never affects the checks.
async function printAssignedLocation(gql, orderId, log, sleep) {
  try {
    let nodes = [];
    for (let i = 0; i < 6; i++) {
      nodes =
        (await gql(ASSIGNED_LOCATION, { id: orderId })).order?.fulfillmentOrders
          .nodes ?? [];
      if (nodes.length) break;
      await sleep(5000);
    }
    const names = nodes.map(
      (n) =>
        `${n.assignedLocation.name} (${n.assignedLocation.location?.id ?? "no location ID"}, ${n.status})`,
    );
    log(
      `Assigned store location: ${names.join("; ") || "none assigned after 30 seconds"}`,
    );
  } catch (error) {
    log(
      `Assigned store location: could not be read. ${error instanceof Stop ? error.message : ""}`,
    );
  }
}

// Reads the app key and secret into memory. The command's output must never be
// printed or put in an error, so every failure here has a fixed message.
export function readAppCredentials() {
  const failed = (why) =>
    new Stop(
      `Could not get the app credentials from the Shopify CLI (${why}). Its output is hidden on purpose. Check that you are logged in to the Shopify CLI.`,
    );
  return new Promise((resolve, reject) => {
    const child = spawn("shopify app env show", {
      cwd: PROJECT_ROOT,
      shell: true,
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
      env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" },
    });
    let output = "";
    const timer = setTimeout(() => {
      if (process.platform === "win32")
        spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
          stdio: "ignore",
        });
      else child.kill();
      reject(failed("no answer after 90 seconds"));
    }, 90_000);
    child.stdout.on("data", (chunk) => (output += chunk));
    child.on("error", () => {
      clearTimeout(timer);
      reject(failed("it did not start"));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      // eslint-disable-next-line no-control-regex
      const text = output.replace(/\u001b\[[0-9;]*m/g, "");
      output = "";
      const value = (name) =>
        text.match(new RegExp(`^\\s*${name}=[ \\t]*(\\S+)`, "m"))?.[1];
      const apiKey = value("SHOPIFY_API_KEY");
      const apiSecretKey = value("SHOPIFY_API_SECRET");
      if (code !== 0) reject(failed(`exit code ${Number(code)}`));
      else if (!apiKey || !apiSecretKey)
        reject(failed("key or secret missing"));
      else resolve({ apiKey, apiSecretKey });
    });
  });
}

/** The same library setup as the app. */
export async function loadAppBuilder(sessionStorage) {
  await import("@shopify/shopify-app-react-router/adapters/node");
  const { ApiVersion, AppDistribution, shopifyApp } =
    await import("@shopify/shopify-app-react-router/server");
  return (credentials) =>
    shopifyApp({
      ...credentials,
      apiVersion: ApiVersion.October26,
      appUrl: "https://example.com",
      authPathPrefix: "/auth",
      sessionStorage,
      distribution: AppDistribution.AppStore,
      future: { expiringOfflineAccessTokens: true },
      logger: { log: () => {} }, // library logs could contain request details
    });
}

/**
 * Returns gql(query, variables). The saved session is checked before EVERY
 * request, and renewed if needed, so a token cannot run out during a long run.
 * `sessionStorage` is the app's own LockedSessionStorage: it does the renewing.
 */
export async function createGql({
  sessionStorage,
  buildApp,
  log = console.log,
  timeoutMs, // give up on one Shopify request after this long
}) {
  // Without real credentials, the library cannot renew a token outside the lock.
  const app = buildApp({ apiKey: "not-needed", apiSecretKey: "not-needed" });
  let lastToken;
  const secrets = new Set();
  const remember = (...values) =>
    values.filter(Boolean).forEach((value) => secrets.add(value));
  const redact = (text) =>
    [...secrets].reduce(
      (out, secret) => out.split(secret).join("[hidden]"),
      String(text),
    );

  const loadAdmin = async () => {
    try {
      const {
        session: saved,
        renewed,
        waited,
      } = await sessionStorage.loadSessionInfo(`offline_${SHOP}`);
      if (!saved?.accessToken || saved.isOnline)
        throw new Stop(
          `No usable saved session for ${SHOP}. Open the app in the store once.`,
        );
      remember(saved.accessToken, saved.refreshToken);
      const { admin, session } = await app.unauthenticated.admin(SHOP);
      remember(session.accessToken, session.refreshToken);
      if (lastToken === undefined)
        log(
          renewed || waited
            ? "Access token: had expired or was about to, and was renewed."
            : "Access token: still valid, not renewed.",
        );
      else if (session.accessToken !== lastToken)
        log("Access token: renewed during the run.");
      lastToken = session.accessToken;
      return admin;
    } catch (error) {
      if (error instanceof Stop) throw error;
      if (error instanceof SessionError) throw new Stop(error.message);
      // Database and token errors can include token values, so give no details.
      throw new Stop(
        "Could not load or renew the saved session. Details are hidden because they may contain tokens. If this repeats, open the app in the store once to save a new session.",
      );
    }
  };

  // Requests made at the same moment share one check, so they never both try to
  // renew the same token.
  let pending;
  const getAdmin = () =>
    (pending ??= loadAdmin().finally(() => {
      pending = undefined;
    }));

  await getAdmin(); // fail early, before anything is created

  return makeGql(getAdmin, { timeoutMs, redact });
}

/** Opens the database, but only if both connection strings are for dev. */
export async function openDatabase() {
  let databaseUrl;
  try {
    ({ databaseUrl } = getDevDatabaseUrls({ folder: PROJECT_ROOT }));
  } catch (error) {
    throw new Stop(
      `Stopped before connecting: ${error instanceof DatabaseCheckError ? error.message : "the database check failed."}`,
    );
  }
  const { PrismaClient } = await import("@prisma/client");
  return new PrismaClient({ datasourceUrl: databaseUrl });
}

export async function connect({ timeoutMs } = {}) {
  const prisma = await openDatabase();
  try {
    const sessionStorage = new LockedSessionStorage(prisma, {
      getCredentials: readAppCredentials,
    });
    const buildApp = await loadAppBuilder(sessionStorage);
    const gql = await createGql({ sessionStorage, buildApp, timeoutMs });
    return { gql, db: prisma, close: () => prisma.$disconnect() };
  } catch (error) {
    await prisma.$disconnect();
    throw new Stop(
      `${error instanceof Stop ? error.message : "Could not open the saved session."} Nothing was created.`,
    );
  }
}

/** Connects, runs `test(gql)` and sets the exit code. Prints safe messages only. */
export async function runScript(test) {
  let connection;
  try {
    connection = await connect();
    process.exitCode = (await test(connection.gql)) ? 0 : 1;
  } catch (error) {
    console.log(
      `\nSTOPPED: ${error instanceof Stop ? error.message : `unexpected ${error?.name ?? "error"} in the script`}`,
    );
    process.exitCode = 1;
  } finally {
    await connection?.close();
  }
}

/** True when this file was started from the terminal, not imported. */
export const isMain = (url) =>
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]).toLowerCase() ===
    fileURLToPath(url).toLowerCase();

if (isMain(import.meta.url)) await runScript(runTest);
