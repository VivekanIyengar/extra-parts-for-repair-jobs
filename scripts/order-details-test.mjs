// Throwaway test: do the repair order number and the vehicle reach the order?
// EVERY RUN PLACES A REAL TEST ORDER.   node scripts/order-details-test.mjs
//
// This script never adjusts stock.
import process from "node:process";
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
import { FULFILLMENT_ORDERS, moveOnce, safeMessage } from "./location-test.mjs";

const STORE_LOCATION = "Millrace Main";
const PO_NUMBER = "RO-4127"; // set on the draft by placeOrder
const DETAILS = [
  { key: "Repair order", value: "RO-4127" },
  { key: "Vehicle", value: "2019 Alder Crossing" },
];
const EXPECTED_PRICE = 35;
const ADMIN_ORDERS =
  "https://admin.shopify.com/store/millrace-auto-parts/orders";

const DRAFT_DETAILS = /* GraphQL */ `
  query DraftDetails($id: ID!) {
    draftOrder(id: $id) {
      poNumber
      customAttributes {
        key
        value
      }
    }
  }
`;

const ORDER_DETAILS = /* GraphQL */ `
  query OrderDetails($id: ID!) {
    order(id: $id) {
      name
      poNumber
      note
      tags
      sourceName
      customAttributes {
        key
        value
      }
      purchasingEntity {
        ... on PurchasingCompany {
          company {
            name
          }
          location {
            name
            shippingAddress {
              ...CompanyAddressParts
            }
            billingAddress {
              ...CompanyAddressParts
            }
          }
          contact {
            title
            customer {
              id
              firstName
              lastName
            }
          }
        }
      }
      customer {
        id
      }
      shippingAddress {
        ...OrderAddressParts
      }
      billingAddress {
        ...OrderAddressParts
      }
      paymentTerms {
        paymentTermsName
        paymentTermsType
        dueInDays
      }
      metafields(first: 50) {
        nodes {
          namespace
          key
          value
        }
        pageInfo {
          hasNextPage
        }
      }
      localizedFields(first: 10) {
        nodes {
          title
          value
        }
      }
      discountApplications(first: 10) {
        nodes {
          __typename
        }
      }
      shippingLines(first: 10) {
        nodes {
          title
          code
          originalPriceSet {
            ...Money
          }
        }
      }
      lineItems(first: 10) {
        nodes {
          title
          name
          variantTitle
          sku
          vendor
          quantity
          variant {
            id
          }
          customAttributes {
            key
            value
          }
          originalUnitPriceSet {
            ...Money
          }
          discountedUnitPriceSet {
            ...Money
          }
          discountedUnitPriceAfterAllDiscountsSet {
            ...Money
          }
        }
      }
      subtotalPriceSet {
        ...Money
      }
      totalTaxSet {
        ...Money
      }
      totalShippingPriceSet {
        ...Money
      }
      totalPriceSet {
        ...Money
      }
      events(first: 100) {
        nodes {
          __typename
          message
        }
        pageInfo {
          hasNextPage
        }
      }
    }
  }
  fragment Money on MoneyBag {
    shopMoney {
      amount
      currencyCode
    }
  }
  fragment OrderAddressParts on MailingAddress {
    address1
    address2
    city
    company
    countryCodeV2
    firstName
    lastName
    phone
    provinceCode
    zip
  }
  fragment CompanyAddressParts on CompanyAddress {
    address1
    address2
    city
    companyName
    countryCode
    firstName
    lastName
    phone
    recipient
    zoneCode
    zip
  }
`;

// ---------- check helpers ----------

const amount = (set) => (set ? Number(set.shopMoney.amount) : null);
const money = (set) =>
  set
    ? `${Number(set.shopMoney.amount).toFixed(2)} ${set.shopMoney.currencyCode}`
    : "none";
const show = (details) =>
  details.map((d) => `"${d.key}": "${d.value}"`).join(", ") || "none";
const isExpectedDetail = (d) =>
  DETAILS.some((e) => e.key === d.key && e.value === d.value);

/** Each detail appears once, with exactly the right name and value. */
const hasBothDetails = (details) =>
  DETAILS.every(
    (e) =>
      details.filter((d) => d.key === e.key).length === 1 &&
      details.some((d) => d.key === e.key && d.value === e.value),
  );

const FORBIDDEN = [
  ["a possible VIN", /(?<![A-Z0-9])[A-HJ-NPR-Z0-9]{17}(?![A-Z0-9])/i],
  ['the word "VIN"', /\bVIN\b/i],
  ["49.00", /(?<!\d)49[.,]00(?!\d)/],
  ["40%", /(?<![\d.])40(?:[.,]0+)?\s*(?:%|percent)/i],
  ['"markup"', /mark[\s-]?up/i],
  [
    "a photo or image link",
    /\bphotos?\b|\.(?:jpe?g|png|gif|webp|heic|svg)\b|cdn\.shopify\.com/i,
  ],
];

/** Every value in the order, with where it was found. IDs are left out. */
function* walk(value, where = "") {
  if (value === null || value === undefined) return;
  if (typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      if (key === "id" || key === "__typename" || key === "pageInfo") continue;
      yield* walk(child, where ? `${where}.${key}` : key);
    }
    return;
  }
  yield [where, String(value)];
}

const clean = (text) =>
  String(text ?? "")
    .trim()
    .toLowerCase();
const digits = (text) =>
  String(text ?? "")
    .replace(/\D/g, "")
    .slice(-10);

/** Lists anything in an order address that the company did not already have. */
function addressSurprises(kind, address, companyAddress, entity) {
  if (!address) return [`${kind} address is missing`];
  if (!companyAddress) return [`the company's ${kind} address is missing`];
  const contact = entity?.contact?.customer;
  const allowed = {
    address1: [companyAddress.address1],
    address2: [companyAddress.address2],
    city: [companyAddress.city],
    company: [
      companyAddress.companyName,
      companyAddress.recipient,
      entity?.company?.name,
      entity?.location?.name,
    ],
    countryCodeV2: [companyAddress.countryCode],
    firstName: [companyAddress.firstName, contact?.firstName],
    lastName: [companyAddress.lastName, contact?.lastName],
    provinceCode: [companyAddress.zoneCode],
    zip: [companyAddress.zip],
  };
  const surprises = Object.entries(allowed)
    .filter(
      ([field, values]) =>
        clean(address[field]) &&
        !values.some((v) => clean(v) === clean(address[field])),
    )
    .map(([field]) => `${kind} address ${field} is not the company's`);
  if (
    digits(address.phone) &&
    digits(address.phone) !== digits(companyAddress.phone)
  )
    surprises.push(`${kind} address phone is not the company's`);
  return surprises;
}

/** Everything on the order that should not be there. Empty means clean. */
export function findUnwanted(order, requestTag) {
  const problems = [];

  // 1. Search every text and every amount.
  for (const [where, text] of walk(order)) {
    for (const [name, pattern] of FORBIDDEN)
      if (pattern.test(text)) problems.push(`${name} in ${where}`);
    if (where.endsWith("shopMoney.amount") && Number(text) === 49)
      problems.push(`49.00 in ${where}`);
  }

  // 2. Allow only what is expected. This is what catches an unknown name.
  for (const d of order.customAttributes)
    if (!isExpectedDetail(d)) problems.push(`extra detail ${show([d])}`);
  if (order.note) problems.push("a note");
  for (const tag of order.tags)
    if (tag !== requestTag) problems.push(`extra tag "${tag}"`);
  for (const m of order.metafields.nodes)
    problems.push(`custom field ${m.namespace}.${m.key}`);
  for (const f of order.localizedFields.nodes)
    problems.push(`extra field "${f.title}"`);
  if (order.discountApplications.nodes.length) problems.push("a discount");
  for (const line of order.lineItems.nodes)
    if (line.customAttributes.length)
      problems.push(`line details ${show(line.customAttributes)}`);
  if (order.events.nodes.some((e) => e.__typename === "CommentEvent"))
    problems.push("a timeline comment");
  const entity = order.purchasingEntity;
  if (order.customer && order.customer.id !== entity?.contact?.customer?.id)
    problems.push("a customer who is not the company's contact");
  problems.push(
    ...addressSurprises(
      "shipping",
      order.shippingAddress,
      entity?.location?.shippingAddress,
      entity,
    ),
    ...addressSurprises(
      "billing",
      order.billingAddress,
      entity?.location?.billingAddress,
      entity,
    ),
  );
  if (
    order.events.pageInfo.hasNextPage ||
    order.metafields.pageInfo.hasNextPage
  )
    problems.push("too many entries to check them all");
  return [...new Set(problems)];
}

// ---------- the test ----------

function printChecklist(log, orderName, adminUrl) {
  log(`
---- Look at these by hand ----
Order ${orderName}: ${adminUrl}

On each, look for:
  PO number      ${PO_NUMBER}
  Repair order   ${DETAILS[0].value}
  Vehicle        ${DETAILS[1].value}

[ ] Order page: are all three easy to spot? The last two should be under
    "Additional details".
[ ] Packing slip: from the order page, choose to print it. Are all three there?
[ ] New order email: the one your staff receives. Did it arrive, and are all
    three there?`);
}

/** `gql(query, variables)` returns `data`. Returns true if all checks pass. */
export async function runDetailsTest(
  gql,
  { log = console.log, sleep = realSleep, now = Date.now } = {},
) {
  let main;
  let draftId;

  const { orderId, requestTag } = await placeOrder(gql, {
    log,
    sleep,
    now,
    beforeDraft: async () => {
      const item = (
        await gql(STOCK, { variantId: VARIANT_ID, names: STOCK_NAMES })
      ).productVariant?.inventoryItem;
      const levels = item?.inventoryLevels.nodes ?? [];
      const matches = levels.filter((l) => l.location.name === STORE_LOCATION);
      if (matches.length !== 1)
        throw new Stop(
          `Expected one location named "${STORE_LOCATION}", found ${matches.length}. Locations: ${levels.map((l) => l.location.name).join(", ") || "none"}. Nothing was created.`,
        );
      main = matches[0].location;
      const available = matches[0].quantities.find(
        (q) => q.name === "available",
      )?.quantity;
      log(`${main.name}: ${available ?? "unknown"} available`);
      if (!item.tracked)
        throw new Stop(
          "Shopify is not tracking stock for this part. Nothing was created.",
        );
      if (!(available >= 1))
        throw new Stop(
          `${main.name} has no available stock. Set it to 1 or more, then run again. Nothing was created.`,
        );
    },
    extraDraftInput: () => ({ customAttributes: DETAILS }),
    onDraft: (id) => {
      draftId = id;
    },
    // Tells "lost on the draft" apart from "lost between draft and order".
    beforeComplete: async () => {
      const draft = (await gql(DRAFT_DETAILS, { id: draftId })).draftOrder;
      const details = draft?.customAttributes ?? [];
      log(
        `Draft PO number: ${draft?.poNumber ?? "none"}; details: ${show(details)}`,
      );
      if (draft?.poNumber !== PO_NUMBER || !hasBothDetails(details))
        throw new Stop(
          `The details did not save on the draft. Not completed: ${draftId}`,
        );
    },
  });

  const adminUrl = `${ADMIN_ORDERS}/${orderId.split("/").pop()}`;
  let orderName = "(number not read)";
  log(`Admin address: ${adminUrl}`);

  // Anything that fails from here on must not hide that an order exists.
  try {
    // ---- Where did Shopify put it? Null means the read failed.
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
    const isAtMain = (nodes) =>
      nodes?.length === 1 && nodes[0].assignedLocation.location?.id === main.id;
    // Shopify assigns it in the background, so wait for 30 unchanged seconds.
    const settledAssignment = async () => {
      const startedAt = now();
      let last = await readAssignment();
      let since = now();
      while (now() - startedAt < 120_000) {
        if (last?.length && now() - since >= 30_000) return last;
        await sleep(5000);
        const next = await readAssignment();
        if (JSON.stringify(next) !== JSON.stringify(last)) since = now();
        last = next;
      }
      log("The assigned location did not settle within 2 minutes.");
      return last;
    };

    log("\nWaiting for Shopify to assign a location...");
    let assigned = await settledAssignment();
    log(`Location Shopify assigned: ${describe(assigned)}`);
    if (isAtMain(assigned)) {
      log("Move needed: NO.");
    } else if (
      assigned?.length !== 1 ||
      !assigned[0].assignedLocation.location?.id
    ) {
      log("Move needed: UNKNOWN, so nothing was moved.");
    } else {
      log(`Move needed: YES, to ${main.name}.`);
      if (await moveOnce(gql, assigned[0].id, main, log)) {
        for (let i = 0; i < 15; i++) {
          assigned = await readAssignment();
          if (isAtMain(assigned)) break;
          await sleep(2000);
        }
      }
    }

    let found = null;
    try {
      found = await findOrdersByTag(gql, requestTag, sleep);
    } catch (error) {
      log(`Searching for the request number failed: ${safeMessage(error)}`);
    }

    // ---- Read the finished order last, so late changes are included.
    const finalAssignment = await readAssignment();
    const order = (await gql(ORDER_DETAILS, { id: orderId })).order;
    if (!order) throw new Stop("The order could not be read back.");
    orderName = order.name;

    const lines = order.lineItems.nodes;
    const line = lines[0];
    const prices = line
      ? [
          line.originalUnitPriceSet,
          line.discountedUnitPriceSet,
          line.discountedUnitPriceAfterAllDiscountsSet,
        ]
      : [];
    const terms = order.paymentTerms;
    const unwanted = findUnwanted(order, requestTag);

    log("\nTimeline messages on the order:");
    for (const event of order.events.nodes)
      log(`  ${event.message.replace(/<[^>]*>/g, "")}`);
    if (!order.events.nodes.length) log("  none");

    const checks = [
      [
        `PO number is ${PO_NUMBER}`,
        order.poNumber === PO_NUMBER,
        order.poNumber ?? "none",
      ],
      [
        "Both details are on the order, exactly as written",
        hasBothDetails(order.customAttributes),
        show(order.customAttributes),
      ],
      [
        `At ${STORE_LOCATION}, one sensor at 35.00, on Net 30`,
        isAtMain(finalAssignment) &&
          lines.length === 1 &&
          line.variant?.id === VARIANT_ID &&
          line.quantity === 1 &&
          prices.every((p) => amount(p) === EXPECTED_PRICE) &&
          terms?.paymentTermsType === "NET" &&
          terms?.dueInDays === 30,
        `${describe(finalAssignment)}; ${lines.length} line(s), quantity ${line?.quantity ?? 0}, unit price ${prices.map(money).join(" / ") || "none"}; ${terms ? `${terms.paymentTermsName} (${terms.paymentTermsType})` : "no terms"}`,
      ],
      [
        "Nothing unwanted is on the order",
        unwanted.length === 0,
        unwanted.join("; ") || "nothing found",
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
    log(
      `\nTax ${money(order.totalTaxSet)}, shipping ${money(order.totalShippingPriceSet)}, total ${money(order.totalPriceSet)}`,
    );
    const passed = checks.filter(([, ok]) => ok).length;
    log(`RESULT: ${passed} of ${checks.length} checks passed`);
    printChecklist(log, orderName, adminUrl);
    return passed === checks.length;
  } catch (error) {
    log(
      `\nAn order WAS created (${orderId}, tag ${requestTag}), but the test did not finish.`,
    );
    printChecklist(log, orderName, adminUrl);
    throw error;
  }
}

if (isMain(import.meta.url)) {
  if (process.argv.length !== 2) {
    console.log("Usage: node scripts/order-details-test.mjs");
    process.exitCode = 1;
  } else {
    await runScript(runDetailsTest);
  }
}
