// What the order steps ask of Shopify, and how. Used by the app and by M0's
// scripts, so there is one copy.
//
// Never print a raw error object here: library errors can contain tokens.
import { randomBytes } from "node:crypto";

export const STOCK_NAMES = ["available", "on_hand", "committed"];

/** An expected stop, with a message that is safe to print. */
export class Stop extends Error {}

/** Shopify answered, but the stock is not a number that can be trusted. */
export class StockUnknown extends Stop {}

export const safeMessage = (error) =>
  error instanceof Stop
    ? error.message
    : `unexpected ${error?.name ?? "error"} in the script`;

// ---------- questions and changes ----------

export const PREFLIGHT = /* GraphQL */ `
  query Preflight($locationId: ID!, $contactId: ID!, $variantId: ID!) {
    companyLocation(id: $locationId) {
      id
      name
      company {
        id
        name
      }
      shippingAddress {
        ...AddressParts
      }
      billingAddress {
        ...AddressParts
      }
      buyerExperienceConfiguration {
        paymentTermsTemplate {
          id
          name
          paymentTermsType
          dueInDays
        }
      }
    }
    companyContact(id: $contactId) {
      id
      company {
        id
      }
      roleAssignments(first: 50) {
        nodes {
          companyLocation {
            id
          }
          role {
            name
          }
        }
      }
    }
    productVariant(id: $variantId) {
      id
      displayName
      price
      contextualPricing(context: { companyLocationId: $locationId }) {
        price {
          amount
          currencyCode
        }
      }
    }
  }
  fragment AddressParts on CompanyAddress {
    address1
    address2
    city
    companyName
    countryCode
    firstName
    lastName
    phone
    zoneCode
    zip
  }
`;

export const STOCK = /* GraphQL */ `
  query Stock($variantId: ID!, $names: [String!]!) {
    productVariant(id: $variantId) {
      inventoryItem {
        tracked
        inventoryLevels(first: 50) {
          nodes {
            location {
              id
              name
            }
            quantities(names: $names) {
              name
              quantity
            }
          }
          pageInfo {
            hasNextPage
          }
        }
      }
    }
  }
`;

export const DRAFT_CREATE = /* GraphQL */ `
  mutation CreateDraft($input: DraftOrderInput!) {
    draftOrderCreate(input: $input) {
      draftOrder {
        id
        name
      }
      userErrors {
        field
        message
      }
    }
  }
`;

export const DRAFT_UPDATE = /* GraphQL */ `
  mutation AddTerms($id: ID!, $input: DraftOrderInput!) {
    draftOrderUpdate(id: $id, input: $input) {
      draftOrder {
        id
      }
      userErrors {
        field
        message
      }
    }
  }
`;

// Holds the draft's part until that time. Shopify then lets go by itself.
export const RESERVE = /* GraphQL */ `
  mutation ReservePart($id: ID!, $until: DateTime!) {
    draftOrderUpdate(id: $id, input: { reserveInventoryUntil: $until }) {
      draftOrder {
        id
      }
      userErrors {
        field
        message
      }
    }
  }
`;

export const REMOVE_RESERVATION = /* GraphQL */ `
  mutation RemoveReservation($id: ID!) {
    draftOrderUpdate(id: $id, input: { reserveInventoryUntil: null }) {
      draftOrder {
        id
      }
      userErrors {
        field
        message
      }
    }
  }
`;

export const DRAFT_COMPLETE = /* GraphQL */ `
  mutation CompleteDraft($id: ID!) {
    draftOrderComplete(id: $id) {
      draftOrder {
        id
        order {
          id
        }
      }
      userErrors {
        field
        message
      }
    }
  }
`;

export const ORDER_SEARCH = /* GraphQL */ `
  query OrdersByTag($query: String!) {
    orders(first: 10, query: $query) {
      nodes {
        id
        name
        tags
      }
    }
  }
`;

export const DRAFT = /* GraphQL */ `
  query OneDraft($id: ID!) {
    draftOrder(id: $id) {
      id
      ready
      status
      poNumber
      note2
      tags
      customAttributes {
        key
        value
      }
      order {
        id
        name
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
            }
          }
          approximateDiscountedUnitPriceSet {
            shopMoney {
              amount
            }
          }
        }
      }
    }
  }
`;

export const DRAFTS_BY_TAG = /* GraphQL */ `
  query DraftsByRequest($query: String!) {
    draftOrders(first: 20, query: $query) {
      nodes {
        id
        name
        status
        tags
        createdAt
        order {
          id
          name
        }
      }
    }
  }
`;

export const DRAFT_DELETE = /* GraphQL */ `
  mutation DeleteDraft($id: ID!) {
    draftOrderDelete(input: { id: $id }) {
      deletedId
      userErrors {
        field
        message
      }
    }
  }
`;

export const FULFILLMENT_ORDERS = /* GraphQL */ `
  query FulfillmentOrders($id: ID!) {
    order(id: $id) {
      name
      fulfillmentOrders(first: 10) {
        nodes {
          id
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

const CAN_MOVE = /* GraphQL */ `
  query CanMove($id: ID!, $locationIds: [ID!]!) {
    fulfillmentOrder(id: $id) {
      locationsForMove(first: 5, locationIds: $locationIds) {
        nodes {
          movable
          message
          location {
            id
          }
        }
      }
    }
  }
`;

const MOVE = /* GraphQL */ `
  mutation MoveFulfillmentOrder($id: ID!, $newLocationId: ID!) {
    fulfillmentOrderMove(id: $id, newLocationId: $newLocationId) {
      movedFulfillmentOrder {
        id
      }
      userErrors {
        field
        message
        code
      }
    }
  }
`;

// ---------- helpers ----------

export function makeRequestTag() {
  const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
  return `req-${stamp}-${randomBytes(4).toString("hex")}`;
}

// Copy only fields that have a value.
export function toMailingAddress(a) {
  const all = {
    address1: a.address1,
    address2: a.address2,
    city: a.city,
    company: a.companyName,
    countryCode: a.countryCode,
    firstName: a.firstName,
    lastName: a.lastName,
    phone: a.phone,
    provinceCode: a.zoneCode,
    zip: a.zip,
  };
  return Object.fromEntries(Object.entries(all).filter(([, v]) => v));
}

// Shopify's two roles for a company's people. Both may order.
const MAY_ORDER = ["Ordering only", "Location admin"];

/** `roles` are the contact's role assignments. */
export const mayOrderAt = (roles, companyLocationId) =>
  (roles ?? []).some(
    ({ companyLocation, role }) =>
      companyLocation?.id === companyLocationId &&
      MAY_ORDER.includes(role?.name),
  );

export async function readStock(gql, variantId) {
  const item = (await gql(STOCK, { variantId, names: STOCK_NAMES }))
    .productVariant?.inventoryItem;
  if (!item) throw new StockUnknown("The part's stock could not be read.");
  if (!item.tracked)
    throw new StockUnknown("Shopify is not tracking this part.");
  if (item.inventoryLevels.pageInfo.hasNextPage)
    throw new StockUnknown("More than 50 locations stock this part.");
  return item.inventoryLevels.nodes.map(({ location, quantities }) => {
    const level = { id: location.id, name: location.name };
    for (const name of STOCK_NAMES) {
      level[name] = quantities.find((q) => q.name === name)?.quantity;
      if (!Number.isInteger(level[name]))
        throw new StockUnknown(
          `A stock number is missing at ${location.name}.`,
        );
    }
    return level;
  });
}

/** Compares the numbers. As text it fails: the database reorders saved JSON. */
export const sameStock = (a, b) =>
  a.length === b.length &&
  a.every((one) => {
    const other = b.find((l) => l.id === one.id);
    return other && STOCK_NAMES.every((name) => one[name] === other[name]);
  });

/**
 * The location that one reservation of one part took it from. Null if anything
 * else changed too, such as a sale at the same moment, or if nothing changed.
 */
export function whereReserved(before, now) {
  if (before.length !== now.length) return null;
  const changed = [];
  for (const old of before) {
    const level = now.find((l) => l.id === old.id);
    if (!level) return null;
    const fell = old.available - level.available;
    const rose = level.committed - old.committed;
    const moved = level.on_hand - old.on_hand;
    if (fell || rose || moved) changed.push({ level, fell, rose, moved });
  }
  const [only] = changed;
  return changed.length === 1 &&
    only.fell === 1 &&
    only.rose === 1 &&
    only.moved === 0
    ? only.level
    : null;
}

export async function findDrafts(gql, id) {
  const { nodes } = (await gql(DRAFTS_BY_TAG, { query: `tag:'${id}'` }))
    .draftOrders;
  return nodes.filter((draft) => draft.tags.includes(id));
}

// Sends the move at most once. Returns true if it may have taken effect, so the
// caller reads the location back instead of sending it again.
export async function moveOnce(gql, fulfillmentOrderId, chosen, log) {
  try {
    const options = (
      await gql(CAN_MOVE, {
        id: fulfillmentOrderId,
        locationIds: [chosen.id],
      })
    ).fulfillmentOrder?.locationsForMove.nodes;
    const option = options?.find((o) => o.location.id === chosen.id);
    if (!option?.movable) {
      log(
        `Shopify does not allow this move, so it was not sent. Reason: ${option?.message ?? "location not offered"}`,
      );
      return false;
    }
  } catch (error) {
    log(
      `Could not check whether the move is allowed, so it was not sent. ${safeMessage(error)}`,
    );
    return false;
  }
  try {
    const result = (
      await gql(MOVE, { id: fulfillmentOrderId, newLocationId: chosen.id })
    ).fulfillmentOrderMove;
    if (result?.userErrors.length) {
      log(
        `Shopify refused the move: ${result.userErrors.map((e) => `${e.message} (${e.code ?? "no code"})`).join("; ")}`,
      );
      return false;
    }
    return true;
  } catch (error) {
    if (!error.requestFailed) {
      log(safeMessage(error));
      return false;
    }
    log(
      `No clear answer to the move. ${safeMessage(error)} Reading the location back; the move is not sent again.`,
    );
    return true;
  }
}

/**
 * Returns gql(query, variables), which gives `data` or throws a Stop. When the
 * question was sent and there was no usable answer, the Stop has requestFailed:
 * a change may have happened.
 *
 * `getAdmin` runs before EVERY request, so that a token cannot run out. It
 * must throw a Stop with a safe message. `redact` hides secrets in a text.
 * @param {() => Promise<any>} getAdmin
 * @param {{ timeoutMs?: number, redact?: (text: string) => string }} [options]
 */
export function makeGql(getAdmin, { timeoutMs, redact = String } = {}) {
  const gql = async (query, variables) => {
    const operation = query.match(/(?:query|mutation)\s+(\w+)/)[1];
    let admin;
    try {
      admin = await getAdmin();
    } catch (error) {
      throw new Stop(`${operation} was not sent. ${safeMessage(error)}`);
    }
    try {
      const body = await (
        await admin.graphql(query, {
          variables,
          ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
        })
      ).json();
      if (!body.data) throw new Error("no data");
      return body.data;
    } catch (error) {
      const details = error?.body?.errors?.graphQLErrors
        ?.map((e) => e.message)
        .join("; ");
      const status =
        error?.response?.code ?? error?.body?.errors?.networkStatusCode;
      const stop = new Stop(
        redact(
          `Shopify request ${operation} failed: ${details || (status ? `HTTP ${status}` : "no usable response")}`,
        ),
      );
      stop.requestFailed = true;
      throw stop;
    }
  };
  // Renews the token if needed, without sending anything else.
  gql.prepare = getAdmin;
  return gql;
}
