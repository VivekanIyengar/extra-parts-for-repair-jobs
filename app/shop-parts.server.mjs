// Reads parts from Shopify: one shop's price, the stock and the picture. It only
// reads. A price is never worked out or rounded here: it is Shopify's text, or
// it is not shown as a price.
import { showMoney } from "./page-text.mjs";
import { STOCK_PLACE } from "./part-list.mjs";

/** Shopify gave no usable answer, so nothing is known about any part. */
export class PartsNotRead extends Error {}

const PARTS_FOR_SHOP = /* GraphQL */ `
  query PartsForShop($query: String!, $shop: ID!) {
    locations(first: 50) {
      nodes {
        id
        name
      }
    }
    productVariants(first: 30, query: $query) {
      nodes {
        id
        sku
        price
        product {
          title
          status
          featuredMedia {
            preview {
              image {
                url(transform: { maxWidth: 800 })
              }
            }
          }
        }
        contextualPricing(context: { companyLocationId: $shop }) {
          price {
            amount
            currencyCode
          }
        }
        inventoryItem {
          tracked
          inventoryLevels(first: 10) {
            nodes {
              location {
                id
              }
              quantities(names: ["available"]) {
                name
                quantity
              }
            }
          }
        }
      }
    }
  }
`;

/**
 * @typedef {object} Part
 * @property {string} variantId
 * @property {string} sku
 * @property {string} title
 * @property {string | null} pictureUrl
 * @property {string | null} priceText exactly what Shopify wrote
 * @property {number | null} priceCents only when it can be used as it is
 * @property {boolean} needsChecking there is a price, but it cannot be used
 * @property {number | null} stock null means unknown, never 0
 */

/** @param {Part} part */
export const priceWords = ({ priceCents, needsChecking }) =>
  priceCents !== null
    ? showMoney(priceCents)
    : needsChecking
      ? "Price needs checking"
      : "Price unknown";

/** Unknown is never shown as 0. @param {Part} part */
export const stockWords = ({ stock }) =>
  stock === null
    ? "Stock unknown"
    : stock <= 0
      ? "Sold out"
      : `${stock} available`;

/** "20.825" to 208250 hundredths of a cent, or null. @param {unknown} text */
export function exactPrice(text) {
  const match = String(text).match(/^(\d{1,7})(?:\.(\d{1,4})0*)?$/);
  return match ? Number(match[1] + (match[2] ?? "").padEnd(4, "0")) : null;
}

/** @param {any} variant */
function readPrice(variant) {
  const price = variant.contextualPricing?.price;
  const priceText = price?.amount ?? null;
  const exact = exactPrice(priceText);
  if (!exact || price.currencyCode !== "USD")
    return { priceText, priceCents: null, needsChecking: false };
  // Both shops get a discount on every part. A price that is not below the
  // normal one means that the part is not on this shop's list.
  const normal = exactPrice(variant.price);
  const isFine = exact % 100 === 0 && normal !== null && exact < normal;
  return {
    priceText,
    priceCents: isFine ? exact / 100 : null,
    needsChecking: !isFine,
  };
}

/**
 * @param {any} variant
 * @param {string} locationId
 */
function readStock({ inventoryItem }, locationId) {
  if (!inventoryItem?.tracked) return null;
  const level = inventoryItem.inventoryLevels.nodes.find(
    (/** @type {any} */ l) => l.location.id === locationId,
  );
  const quantity = level?.quantities.find(
    (/** @type {any} */ q) => q.name === "available",
  )?.quantity;
  return Number.isInteger(quantity) ? quantity : null;
}

/** @param {unknown} url */
const shopifyPicture = (url) =>
  String(url ?? "").startsWith("https://cdn.shopify.com/") ? String(url) : null;

/**
 * Asks Shopify once. Parts that are not in the store, or are there twice, are
 * left out. Throws PartsNotRead without a usable answer, or without any part.
 * @param {(query: string, variables: object) => Promise<any>} ask
 * @param {string} companyLocationId the shop, as Shopify knows it
 * @param {string[]} skus
 * @returns {Promise<{ readAt: Date, locationId: string, parts: Part[] }>}
 */
export async function readParts(ask, companyLocationId, skus) {
  let data;
  try {
    data = await ask(PARTS_FOR_SHOP, {
      query: skus.map((sku) => `sku:"${sku}"`).join(" OR "),
      shop: companyLocationId,
    });
  } catch {
    // No connection, too slow, no saved session, or refused.
    throw new PartsNotRead();
  }
  const readAt = new Date();
  const places = (data?.locations?.nodes ?? []).filter(
    (/** @type {any} */ l) => l.name === STOCK_PLACE,
  );
  if (places.length !== 1) throw new PartsNotRead();
  const locationId = places[0].id;

  const variants = data.productVariants?.nodes ?? [];
  const parts = skus.flatMap((sku) => {
    // The search can also find parts that only look alike.
    const found = variants.filter(
      (/** @type {any} */ v) => v.sku === sku && v.product.status === "ACTIVE",
    );
    if (found.length !== 1) return [];
    const [variant] = found;
    const { title, featuredMedia } = variant.product;
    return [
      {
        variantId: variant.id,
        sku,
        title,
        pictureUrl: shopifyPicture(featuredMedia?.preview?.image?.url),
        ...readPrice(variant),
        stock: readStock(variant, locationId),
      },
    ];
  });
  if (!parts.length && skus.length > 1) throw new PartsNotRead();
  return { readAt, locationId, parts };
}
