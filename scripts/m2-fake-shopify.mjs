// An invented Shopify for the offline tests. It knows the 13 parts, a price for
// each shop and the stock, and it only answers the app's own question about
// parts. Anything that would change the store is an error.
import { PARTS, SENSOR } from "./m1-parts.mjs";

const NORTH = "gid://shopify/Location/1";
export const MAIN = "gid://shopify/Location/2";
export const PICTURE = "https://cdn.shopify.com/s/files/1/0001/files/";

/** 208250 hundredths of a cent to "20.825", the way Shopify writes amounts. */
const amountText = (exact) => {
  const digits = String(exact).padStart(5, "0");
  const rest = digits.slice(-4).replace(/0+$/, "") || "0";
  return `${digits.slice(0, -4)}.${rest}`;
};

/** `shops` gives the shop for each company location. */
export function fakeShopify(shops) {
  const parts = {};
  [SENSOR, ...PARTS].forEach((part, i) => {
    parts[part.sku] = {
      id: `gid://shopify/ProductVariant/${100 + i}`,
      sku: part.sku,
      title: part.title,
      status: "ACTIVE",
      normal: amountText(part.cents * 100),
      currency: "USD",
      prices: {
        "cedar-street-auto":
          part === SENSOR ? "35.0" : amountText(part.cents * 80),
        "tin-lantern-garage":
          part === SENSOR ? "38.0" : amountText(part.cents * 85),
      },
      isTracked: true,
      main: part.stock ? part.stock["Millrace Main"] : 4,
      north: part.stock ? part.stock["Millrace North"] : 9,
      picture: `${PICTURE}${part.sku}.jpg`,
    };
  });

  const variant = (part, shop) => ({
    id: part.id,
    sku: part.sku,
    price: part.normal,
    product: {
      title: part.title,
      status: part.status,
      featuredMedia: part.picture && {
        preview: { image: { url: part.picture } },
      },
    },
    contextualPricing: {
      price: { amount: part.prices[shop], currencyCode: part.currency },
    },
    inventoryItem: {
      tracked: part.isTracked,
      inventoryLevels: {
        nodes: [
          [NORTH, part.north],
          [MAIN, part.main],
        ]
          .filter(([, quantity]) => quantity !== undefined)
          .map(([id, quantity]) => ({
            location: { id },
            quantities: [{ name: "available", quantity }],
          })),
      },
    },
  });

  const shopify = {
    parts,
    calls: 0,
    isDown: false,
    /** Runs while Shopify is "thinking", to change something meanwhile. */
    meanwhile: async () => {},
    locations: [
      { id: NORTH, name: "Millrace North" },
      { id: MAIN, name: "Millrace Main" },
    ],
    admin: {
      async graphql(query, { variables }) {
        shopify.calls++;
        if (!/^\s*query PartsForShop\(/.test(query))
          throw new Error("Only the question about parts is allowed.");
        const shop = shops[variables.shop];
        if (!shop) throw new Error("Unknown company location.");
        const asked = [...variables.query.matchAll(/sku:"([^"]+)"/g)];
        const nodes = asked
          .flatMap(([, sku]) => parts[sku] ?? [])
          .map((part) => variant(part, shop));
        // Shopify's search can also give parts that only look alike.
        nodes.unshift(
          ...nodes.map((node) => ({
            ...node,
            id: `${node.id}9`,
            sku: `${node.sku}-OLD`,
          })),
        );
        await shopify.meanwhile();
        if (shopify.isDown) throw new Error("getaddrinfo ENOTFOUND");
        return Response.json({
          data: {
            locations: { nodes: shopify.locations },
            productVariants: { nodes },
          },
        });
      },
    },
  };
  return shopify;
}
