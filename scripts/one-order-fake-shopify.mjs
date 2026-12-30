// A fake Shopify for the order tests of M0 and M2. A separate program that
// listens only on this computer. It does NOT protect stock, so it shows every
// mistake. It uses the shop, part, contact and terms it is SENT, so a wrong one
// ends up on the order, where a test can see it.
//
// Its behaviour is a guess wherever Shopify's docs say nothing. Most important:
// it refuses to complete a draft twice, unless `allowDouble` is set.
import { Buffer } from "node:buffer";
import http from "node:http";
import process from "node:process";
import {
  COMPANY_ID,
  CONTACT_ID,
  LOCATION_ID,
  STOCK_NAMES,
  VARIANT_ID,
} from "./b2b-order-test.mjs";

const config = {
  north: 0,
  main: 0,
  searchLag: 0, // ms before a draft or order can be found by search
  completeDelays: [], // ms before each complete takes effect, in order
  dropReplies: {}, // e.g. { CreateDraft: 1 }: does it, then cuts the line
  allowDouble: false,
  // The website checkout (item 3). What Shopify really does here is not known.
  draftsNeedStock: false, // refuses to complete a draft when nothing is left
  draftsGoTo: null, // always give a draft's order this location
  websiteOversells: false, // takes a website payment with no stock
  testOrdersKeepStock: false, // website orders do not lower stock
  // Reservations (case D). Shopify's docs don't say which location they use.
  reservesAt: null, // always reserve at this location
  reserveLag: 0, // ms before a reservation shows in the stock
  neverReserves: false, // says yes, but reserves nothing
  keepsReservation: false, // removing it does nothing; it ends at its time
  saleAsReserved: null, // the website sells one here at the same moment
  whenReserved: null, // { sku, ...changes } to a part, right after reserving
  // The part's settings.
  inventoryPolicy: "DENY",
  tracked: true,
  northSellsOnline: true,
  productStatus: "ACTIVE",
  onOnlineStore: true,
  findsWrongProduct: false, // the product search returns another product
  denied: null, // a query that the app has no permission for
  // M2: more shops and parts, and what else can go wrong.
  shops: [], // { place, company, contact, days, street }
  parts: [], // { id, sku, title, normal, prices: { [place]: "35.0" }, main, north }
  contactRole: "Ordering only", // null: the contact has no role at the location
  draftPrice: null, // the price on a new draft, whatever the shop's price is
  whenDrafted: null, // { sku, ...changes } to a part, right after a new draft
  saleAtComplete: null, // the sku that a website customer buys at that moment
  refuseCompletes: [], // { message, orderAfter }: the order can still appear
  failDelete: null, // "refuse", or "completed": the store's staff was faster
  isDown: false,
  ...JSON.parse(process.argv[2]),
};
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const NORTH = { id: "gid://shopify/Location/1", name: "Millrace North" };
const MAIN = { id: "gid://shopify/Location/2", name: "Millrace Main" };
const level = (location, n) => ({
  location,
  available: n,
  on_hand: n,
  committed: 0,
});
const PRODUCT_ID = "gid://shopify/Product/77";
const makePart = ({ main, north, ...part }) => ({
  isTracked: true,
  ...part,
  levels: [level(MAIN, main), level(NORTH, north)],
});
const shops = [
  {
    place: LOCATION_ID,
    company: COMPANY_ID,
    contact: CONTACT_ID,
    days: 30,
    street: "1 Test St",
  },
  ...config.shops,
];
const parts = [
  {
    id: VARIANT_ID,
    sku: "M0-PART",
    title: "Sensor",
    normal: "45.00",
    prices: { [LOCATION_ID]: "35.0" },
    main: config.main,
    north: config.north,
  },
  ...config.parts,
].map(makePart);
const partOf = (id) => parts.find((p) => p.id === id);
const partBySku = (sku) => parts.find((p) => p.sku === sku);
const { levels } = parts[0]; // M0's part
const drafts = new Map();
const orders = new Map();
const counts = {};
const asked = []; // everything the app ever sent, word for word
let lowest = 0;
let number = 0;

const take = (place, n) => {
  place.available -= n;
  place.committed += n;
  lowest = Math.min(lowest, place.available, place.committed);
};
// The reservations: draft ID -> { place, timer }. `place` is set once it shows.
const holds = new Map();
let deletedWhileReserved = 0;
const unreserve = (draftId) => {
  const hold = holds.get(draftId);
  if (hold?.place) take(hold.place, -1);
  clearTimeout(hold?.timer);
  holds.delete(draftId);
};
const reserve = (draft, until) => {
  const hold = holds.get(draft.id) ?? { place: null };
  holds.set(draft.id, hold);
  clearTimeout(hold.timer);
  hold.timer = setTimeout(
    () => unreserve(draft.id),
    Math.max(0, Date.parse(until) - Date.now()),
  );
  if (config.neverReserves) return;
  setTimeout(() => {
    if (hold.place || holds.get(draft.id) !== hold) return;
    const part = partOf(draft.lineItems.nodes[0].variant.id);
    hold.place =
      part.levels.find((l) => l.location.name === config.reservesAt) ??
      findPlace(part);
    take(hold.place, 1);
  }, config.reserveLag);
};
const addressOf = ({ street }) => ({
  address1: street,
  city: "Test",
  countryCode: "US",
});
const termsOf = (days) =>
  days === null
    ? null
    : {
        id: `gid://shopify/PaymentTermsTemplate/${days}`,
        name: `Net ${days}`,
        paymentTermsType: "NET",
        dueInDays: days,
      };
const lineOf = (variantId, quantity, amount) => {
  const money = { shopMoney: { amount, currencyCode: "USD" } };
  return {
    quantity,
    variant: { id: variantId },
    originalUnitPriceSet: money,
    approximateDiscountedUnitPriceSet: money,
    discountedUnitPriceAfterAllDiscountsSet: money,
  };
};
const search = (map, query) => {
  const tag = query.match(/^tag:'(.+)'$/)[1];
  return [...map.values()].filter(
    (x) => x.tags.includes(tag) && Date.now() - x.madeAt >= config.searchLag,
  );
};

const findPlace = (part = parts[0]) =>
  part.levels.find((l) => l.available > 0) ?? part.levels[0];
const partAt = (n, { location }) => ({
  id: `gid://shopify/FulfillmentOrder/${n}`,
  status: "OPEN",
  assignedLocation: { name: location.name, location },
});

const placeOrder = (draft) => {
  const n = ++number;
  const order = {
    id: `gid://shopify/Order/${n}`,
    name: `#${n}`,
    note: draft.note2,
    poNumber: draft.poNumber,
    tags: draft.tags,
    customAttributes: draft.customAttributes,
    paymentTerms: draft.paymentTerms,
    purchasingEntity: draft.purchasingEntity,
    shippingAddress: draft.shippingAddress,
    billingAddress: draft.billingAddress,
    lineItems: draft.lineItems,
    fulfillmentOrders: { nodes: [] },
    test: false,
    sourceName: "shopify_draft_order",
    cancelledAt: null,
    createdAt: new Date().toISOString(),
    madeAt: Date.now(),
  };
  orders.set(order.id, order);
  draft.order = { id: order.id, name: order.name };
  draft.status = "COMPLETED";
  // Like Shopify, choose any location with stock. Main comes first.
  const part = partOf(draft.lineItems.nodes[0].variant.id);
  // A guess: a reserved part stays at the location that reserved it.
  const place =
    part.levels.find((l) => l.location.name === config.draftsGoTo) ??
    holds.get(draft.id)?.place ??
    findPlace(part);
  setTimeout(() => {
    unreserve(draft.id);
    take(place, 1);
    order.fulfillmentOrders.nodes = [partAt(n, place)];
  }, 100);
};

// Only the tests call these. They play the customer and the store's staff.
const testActions = {
  /** Everything the app ever sent, to prove what never gets here. */
  ASKED: () => asked,
  /** Changes how this Shopify behaves, or one part. */
  SET: ({ sku, main, north, ...changes }) => {
    if (!sku) Object.assign(config, changes);
    else {
      const part = partBySku(sku);
      Object.assign(part, changes);
      if (main !== undefined) part.levels[0].available = main;
      if (north !== undefined) part.levels[1].available = north;
    }
    return {};
  },
  PAY: ({ sku = "M0-PART", at } = {}) => {
    const part = partBySku(sku);
    if (!config.websiteOversells && part.levels.every((l) => l.available < 1))
      return { paid: false };
    const n = ++number;
    const place =
      part.levels.find((l) => l.location.name === at) ?? findPlace(part);
    if (!config.testOrdersKeepStock) take(place, 1);
    orders.set(`gid://shopify/Order/${n}`, {
      id: `gid://shopify/Order/${n}`,
      name: `#${n}`,
      tags: [],
      test: true,
      sourceName: "web",
      cancelledAt: null,
      createdAt: new Date().toISOString(),
      lineItems: { nodes: [lineOf(part.id, 1, part.normal)] },
      fulfillmentOrders: { nodes: [partAt(n, place)] },
      madeAt: Date.now(),
    });
    return { paid: true };
  },
  SET_STOCK: (stock) => {
    for (const l of levels)
      l.available = stock[l.location.name.split(" ")[1].toLowerCase()];
    return {};
  },
  DELETE_DRAFT: ({ id }) => ({ deleted: drafts.delete(id) }),
  CANCEL_ORDER: ({ id }) => {
    orders.get(id).cancelledAt = new Date().toISOString();
    return {};
  },
};

const answers = {
  LastPartStart: () => ({
    productVariant: {
      inventoryPolicy: config.inventoryPolicy,
      product: {
        status: config.productStatus,
        id: PRODUCT_ID,
      },
      inventoryItem: {
        tracked: config.tracked,
        inventoryLevels: {
          nodes: levels.map((l) => ({
            location: {
              ...l.location,
              fulfillsOnlineOrders:
                l.location !== NORTH || config.northSellsOnline,
            },
          })),
        },
      },
    },
  }),
  // Only the exact search is answered, so a wrong filter finds nothing.
  OnlineStoreProduct: ({ query }) => ({
    products: {
      nodes: config.findsWrongProduct
        ? [{ id: "gid://shopify/Product/777" }]
        : config.onOnlineStore &&
            query === "id:77 published_status:online_store_channel"
          ? [{ id: PRODUCT_ID }]
          : [],
    },
  }),
  NewOrders: ({ query }) => {
    const since = Date.parse(query.match(/^created_at:>='(.+)'$/)[1]);
    return {
      orders: {
        nodes: [...orders.values()].filter(
          (o) => o.madeAt >= since && Date.now() - o.madeAt >= config.searchLag,
        ),
        pageInfo: { hasNextPage: false },
      },
    };
  },
  OrderState: ({ id }) => ({ order: orders.get(id) ?? null }),
  Preflight: ({ locationId, contactId, variantId }) => {
    const shop = shops.find((s) => s.place === locationId);
    const buyer = shops.find((s) => s.contact === contactId);
    const part = partOf(variantId);
    return {
      companyLocation: shop && {
        id: shop.place,
        name: "Test",
        company: { id: shop.company, name: "Test" },
        shippingAddress: addressOf(shop),
        billingAddress: addressOf(shop),
        buyerExperienceConfiguration: {
          paymentTermsTemplate: termsOf(shop.days),
        },
      },
      companyContact: buyer && {
        id: buyer.contact,
        company: { id: buyer.company },
        roleAssignments: {
          nodes: config.contactRole
            ? [
                {
                  companyLocation: { id: buyer.place },
                  role: { name: config.contactRole },
                },
              ]
            : [],
        },
      },
      productVariant: part && {
        id: part.id,
        displayName: part.title,
        price: part.normal,
        contextualPricing: {
          price: { amount: part.prices[locationId], currencyCode: "USD" },
        },
      },
    };
  },
  // What the shop's pages ask.
  PartsForShop: ({ query, shop }) => ({
    locations: { nodes: [NORTH, MAIN] },
    productVariants: {
      nodes: [...query.matchAll(/sku:"([^"]+)"/g)]
        .flatMap(([, sku]) => partBySku(sku) ?? [])
        .map((part) => ({
          id: part.id,
          sku: part.sku,
          price: part.normal,
          product: { title: part.title, status: "ACTIVE", featuredMedia: null },
          contextualPricing: {
            price: { amount: part.prices[shop], currencyCode: "USD" },
          },
          inventoryItem: {
            tracked: part.isTracked,
            inventoryLevels: {
              nodes: part.levels.map((l) => ({
                location: { id: l.location.id },
                quantities: [{ name: "available", quantity: l.available }],
              })),
            },
          },
        })),
    },
  }),
  Stock: ({ variantId }) => ({
    productVariant: {
      inventoryItem: {
        tracked: config.tracked && partOf(variantId).isTracked,
        inventoryLevels: {
          nodes: partOf(variantId).levels.map((l) => ({
            location: l.location,
            quantities: STOCK_NAMES.map((name) => ({
              name,
              quantity: l[name],
            })),
          })),
          pageInfo: { hasNextPage: false },
        },
      },
    },
  }),
  CreateDraft: ({ input }) => {
    const n = ++number;
    const buyer = input.purchasingEntity.purchasingCompany;
    const draft = {
      id: `gid://shopify/DraftOrder/${n}`,
      name: `#D${n}`,
      ready: false,
      status: "OPEN",
      order: null,
      poNumber: input.poNumber,
      note2: input.note,
      tags: input.tags,
      customAttributes: input.customAttributes,
      purchasingEntity: {
        company: { id: buyer.companyId },
        location: { id: buyer.companyLocationId },
        contact: { id: buyer.companyContactId },
      },
      shippingAddress: input.shippingAddress,
      billingAddress: input.billingAddress,
      paymentTerms: null,
      lineItems: {
        nodes: input.lineItems.map(({ variantId, quantity }) =>
          lineOf(
            variantId,
            quantity,
            config.draftPrice ??
              partOf(variantId).prices[buyer.companyLocationId],
          ),
        ),
      },
      createdAt: new Date().toISOString(),
      madeAt: Date.now(),
    };
    setTimeout(() => (draft.ready = true), 100);
    drafts.set(draft.id, draft);
    if (config.whenDrafted) testActions.SET(config.whenDrafted);
    return { draftOrderCreate: { draftOrder: draft, userErrors: [] } };
  },
  AddTerms: ({ id, input }) => {
    const { paymentTermsTemplateId, paymentSchedules } = input.paymentTerms;
    if (!paymentSchedules[0].issuedAt) throw new Error("No issue date (fake)");
    drafts.get(id).paymentTerms = termsOf(
      Number(paymentTermsTemplateId.split("/").at(-1)),
    );
    return { draftOrderUpdate: { draftOrder: { id }, userErrors: [] } };
  },
  ReservePart: ({ id, until }) => {
    const draft = drafts.get(id);
    if (!draft || draft.order)
      return {
        draftOrderUpdate: {
          userErrors: [{ field: null, message: "Not an open draft (fake)" }],
        },
      };
    const { sku } = partOf(draft.lineItems.nodes[0].variant.id);
    if (config.saleAsReserved)
      testActions.PAY({ sku, at: config.saleAsReserved });
    reserve(draft, until);
    if (config.whenReserved) testActions.SET(config.whenReserved);
    return { draftOrderUpdate: { draftOrder: { id }, userErrors: [] } };
  },
  RemoveReservation: ({ id }) => {
    const draft = drafts.get(id);
    if (!draft || draft.order)
      return {
        draftOrderUpdate: {
          userErrors: [{ field: null, message: "Not an open draft (fake)" }],
        },
      };
    if (!config.keepsReservation) unreserve(id);
    return { draftOrderUpdate: { draftOrder: { id }, userErrors: [] } };
  },
  OneDraft: ({ id }) => ({ draftOrder: drafts.get(id) ?? null }),
  DraftsByRequest: ({ query }) => ({
    draftOrders: { nodes: search(drafts, query) },
  }),
  OpenDrafts: () => ({
    draftOrders: {
      nodes: [...drafts.values()].filter((d) => d.status === "OPEN"),
      pageInfo: { hasNextPage: false },
    },
  }),
  DeleteDraft: ({ id }) => {
    const draft = drafts.get(id);
    if (config.failDelete === "completed" && !draft.order) placeOrder(draft);
    if (config.failDelete || !draft || draft.order)
      return {
        draftOrderDelete: {
          deletedId: null,
          userErrors: [{ field: null, message: "Not deleted (fake)" }],
        },
      };
    if (holds.has(id)) deletedWhileReserved++;
    drafts.delete(id);
    return { draftOrderDelete: { deletedId: id, userErrors: [] } };
  },
  CompleteDraft: async ({ id }) => {
    await wait(config.completeDelays.shift() ?? 0);
    const draft = drafts.get(id);
    const refuse = (message) => ({
      draftOrderComplete: {
        draftOrder: null,
        userErrors: [{ field: null, message }],
      },
    });
    if (!draft) return refuse("Draft does not exist (fake)");
    if (
      config.draftsNeedStock &&
      !holds.get(id)?.place &&
      partOf(draft.lineItems.nodes[0].variant.id).levels.every(
        (l) => l.available < 1,
      )
    )
      return refuse("Not enough inventory (fake)");
    if (draft.order && !config.allowDouble)
      return refuse("Already completed (fake)");
    const refusal = config.refuseCompletes.shift();
    if (refusal) {
      if (refusal.orderAfter !== undefined)
        setTimeout(() => placeOrder(draft), refusal.orderAfter);
      return refuse(refusal.message);
    }
    if (config.saleAtComplete) testActions.PAY({ sku: config.saleAtComplete });
    placeOrder(draft);
    return { draftOrderComplete: { draftOrder: draft, userErrors: [] } };
  },
  OrdersByTag: ({ query }) => ({ orders: { nodes: search(orders, query) } }),
  OrderCheck: ({ id }) => ({ order: orders.get(id) ?? null }),
  FulfillmentOrders: ({ id }) => ({ order: orders.get(id) ?? null }),
  CanMove: ({ locationIds }) => ({
    fulfillmentOrder: {
      locationsForMove: {
        nodes: levels // every part is at the same two locations
          .filter((l) => locationIds.includes(l.location.id))
          .map((l) => ({ movable: true, message: null, location: l.location })),
      },
    },
  }),
  MoveFulfillmentOrder: ({ id, newLocationId }) => {
    const order = [...orders.values()].find((o) =>
      o.fulfillmentOrders.nodes.some((f) => f.id === id),
    );
    const [part] = order.fulfillmentOrders.nodes;
    const own = partOf(order.lineItems.nodes[0].variant.id).levels;
    const from = own.find(
      (l) => l.location.id === part.assignedLocation.location.id,
    );
    const to = own.find((l) => l.location.id === newLocationId);
    take(from, -1);
    take(to, 1);
    part.assignedLocation = { name: to.location.name, location: to.location };
    return {
      fulfillmentOrderMove: { movedFulfillmentOrder: { id }, userErrors: [] },
    };
  },
};

const server = http.createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const sent = Buffer.concat(chunks).toString();
  const { name, variables } = JSON.parse(sent);
  if (name === "STATE")
    return response.end(
      JSON.stringify({
        data: {
          counts,
          lowest,
          orders: [...orders.values()].map(
            (o) => o.tags[0] ?? `website ${o.name}`,
          ),
          open: [...drafts.values()]
            .filter((d) => d.status === "OPEN")
            .map((d) => d.tags[0]),
          levels: levels.map((l) => [l.location.name, l.available]),
          stock: Object.fromEntries(
            parts.map((p) => [p.sku, p.levels.map((l) => l.available)]),
          ),
          reserved: [...holds.values()].filter((h) => h.place).length,
          deletedWhileReserved,
          made: [...orders.values()],
          drafts: [...drafts.values()],
        },
      }),
    );
  if (testActions[name])
    return response.end(JSON.stringify({ data: testActions[name](variables) }));
  if (config.denied === name)
    return response.end(JSON.stringify({ error: "Access denied (fake)" }));
  asked.push(sent);
  counts[name] = (counts[name] ?? 0) + 1;
  if (config.isDown) return request.socket.destroy();
  await wait(20 + Math.random() * 30);
  const data = await answers[name](variables);
  if (config.dropReplies[name] > 0) {
    config.dropReplies[name]--;
    return request.socket.destroy();
  }
  response.end(JSON.stringify({ data }));
});
server.listen(0, "127.0.0.1", () =>
  process.send({ url: `http://127.0.0.1:${server.address().port}` }),
);
process.on("disconnect", () => process.exit());
