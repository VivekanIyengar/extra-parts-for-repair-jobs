// M1: shows each part's normal price, each shop's price, and the stock.
//   node scripts/m1-prices.mjs
//
// Read-only: it changes nothing in the store. A shop's price is always the one
// Shopify gives for that shop. Never work it out here: a discount can end in
// part of a cent, and only Shopify knows how it rounds.
import { Stop, isMain, runScript } from "./b2b-order-test.mjs";
import { MAIN, NORTH, PARTS, SENSOR, fitTag, priceText } from "./m1-parts.mjs";

// `percent` is only for noticing a wrong price. It never makes one.
// `sensor` is the exact price Shopify must give for the sensor.
export const SHOPS = [
  { name: "Cedar Street Auto", percent: 20, sensor: 3500 },
  { name: "Tin Lantern Garage", percent: 15, sensor: 3800 },
];

const SHOP_LIST = /* GraphQL */ `
  query ShopList {
    companies(first: 50) {
      nodes {
        name
        locations(first: 5) {
          nodes {
            id
            name
          }
          pageInfo {
            hasNextPage
          }
        }
      }
      pageInfo {
        hasNextPage
      }
    }
  }
`;

const PART_BY_SKU = /* GraphQL */ `
  query PartBySku($query: String!) {
    productVariants(first: 10, query: $query) {
      nodes {
        id
        sku
        price
        product {
          id
          status
          tags
        }
        inventoryItem {
          inventoryLevels(first: 20) {
            nodes {
              location {
                name
              }
              quantities(names: ["available"]) {
                quantity
              }
            }
          }
        }
      }
    }
  }
`;

const ON_ONLINE_STORE = /* GraphQL */ `
  query OnOnlineStore($query: String!) {
    products(first: 10, query: $query) {
      nodes {
        id
      }
    }
  }
`;

// Product.publishedInContext would say if a part is on the shop's list, but it
// needs read_publications, which this app does not have. Both shops get a
// discount on every part, so no discount means that it is not on the list.
const SHOP_PRICE = /* GraphQL */ `
  query ShopPrice($id: ID!, $shop: ID!) {
    productVariant(id: $id) {
      contextualPricing(context: { companyLocationId: $shop }) {
        price {
          amount
          currencyCode
        }
      }
    }
  }
`;

/** A price as whole hundredths of a cent, so nothing is lost: "20.825" is 208250. */
function exact(amount) {
  const match = String(amount).match(/^(\d+)(?:\.(\d{1,4})0*)?$/);
  if (!match) throw new Stop(`Shopify gave an unexpected price: ${amount}`);
  return Number(match[1] + (match[2] ?? "").padEnd(4, "0"));
}
const CENT = 100;

/** "35.0" to "$35.00". Never rounds: extra digits stay visible. */
export function showPrice(amount, currency = "USD") {
  const [whole, rest = ""] = String(amount).split(".");
  const cents = rest.replace(/0+$/, "").padEnd(2, "0");
  return `${currency === "USD" ? "$" : `${currency} `}${whole}.${cents}`;
}

/** Returns true if there are no problems. */
export async function checkPrices(gql, log = console.log) {
  const problems = [];
  const notes = [];

  const { nodes, pageInfo } = (await gql(SHOP_LIST, {})).companies;
  if (pageInfo.hasNextPage) throw new Stop("There are more than 50 companies.");
  const shops = SHOPS.flatMap(({ name, ...rules }) => {
    const found = nodes.filter((c) => c.name === name);
    if (found.length !== 1)
      throw new Stop(
        `Expected one company named "${name}", not ${found.length}.`,
      );
    const { nodes: places, pageInfo: more } = found[0].locations;
    if (!places.length || more.hasNextPage)
      throw new Stop(`"${name}" has no locations, or more than 5.`);
    return places.map((place) => ({
      ...rules,
      id: place.id,
      name: places.length === 1 ? name : `${name}, ${place.name}`,
    }));
  });

  const rows = [];
  for (const part of [SENSOR, ...PARTS]) {
    const row = [part.sku, part.title];
    rows.push(row);
    const problem = (text) =>
      problems.push(`${part.sku} ${part.title}: ${text}`);
    const note = (text) => notes.push(`${part.sku} ${part.title}: ${text}`);
    const found = (
      await gql(PART_BY_SKU, { query: `sku:${part.sku}` })
    ).productVariants.nodes.filter((v) => v.sku === part.sku);
    if (found.length !== 1) {
      row.push(
        found.length ? `${found.length} TIMES IN STORE` : "NOT IN STORE",
      );
      problem(
        found.length
          ? `in the store ${found.length} times`
          : "not in the store",
      );
      continue;
    }
    const [variant] = found;
    const { product } = variant;
    const [online, ...prices] = await Promise.all([
      gql(ON_ONLINE_STORE, {
        query: `id:${product.id.split("/").at(-1)} published_status:online_store_channel`,
      }),
      ...shops.map((shop) =>
        gql(SHOP_PRICE, { id: variant.id, shop: shop.id }),
      ),
    ]);

    const normal = showPrice(variant.price);
    row.push(normal);
    if (normal !== `$${priceText(part.cents)}`)
      problem(`the normal price is ${normal}, not $${priceText(part.cents)}`);
    if (product.status !== "ACTIVE") problem(`status is ${product.status}`);
    if (!online.products.nodes.some(({ id }) => id === product.id))
      problem("not on the Online Store");
    const fits = (tags) =>
      tags
        .filter((t) => t.startsWith("fits-"))
        .sort()
        .join();
    if (fits(product.tags) !== fits(part.cars.map(fitTag)))
      problem(`its car tags are "${fits(product.tags)}"`);

    prices.forEach(({ productVariant: seen }, i) => {
      const shop = shops[i];
      const { amount, currencyCode } = seen.contextualPricing.price;
      const price = showPrice(amount, currencyCode);
      row.push(price);
      if (currencyCode !== "USD")
        return problem(`${shop.name}'s price is not in US dollars: ${price}`);
      const paid = exact(amount);
      const full = exact(variant.price);
      if (paid >= full) {
        row[row.length - 1] = `${price} NOT ON LIST`;
        return problem(
          `NOT ON THIS SHOP'S LIST: ${shop.name} gets ${price}, and the normal price is ${normal}`,
        );
      }
      if (part === SENSOR) {
        if (paid !== shop.sensor * CENT)
          problem(
            `${shop.name}'s price is ${price}, not exactly $${priceText(shop.sensor)}`,
          );
        // Both sides times 100, so the percentage needs no decimals.
      } else if (
        Math.abs(paid * 100 - full * (100 - shop.percent)) >
        CENT * 100
      )
        problem(
          `${shop.name}'s price is ${price}, more than 1 cent away from ${shop.percent}% off ${normal}`,
        );
      if (/\.\d{3,}$/.test(price))
        note(`${shops[i].name}'s price has part of a cent: ${price}`);
    });

    for (const place of [MAIN, NORTH]) {
      const level = variant.inventoryItem.inventoryLevels.nodes.find(
        (l) => l.location.name === place,
      );
      const available = level?.quantities[0]?.quantity;
      row.push(available === undefined ? "NOT STOCKED" : String(available));
      if (available === undefined) problem(`not stocked at ${place}`);
      else if (part.stock && available !== part.stock[place])
        note(
          `${available} available at ${place}; the plan started with ${part.stock[place]}`,
        );
    }
  }

  const head = [
    "SKU",
    "Part",
    "Normal",
    ...shops.map((s) => s.name),
    "Main",
    "North",
  ];
  const widths = head.map((h, i) =>
    Math.max(...[head, ...rows].map((r) => (r[i] ?? "").length)),
  );
  const line = (r) =>
    r
      .map((c, i) => c.padEnd(widths[i]))
      .join("  ")
      .trimEnd();
  log(`\n${line(head)}\n${widths.map((w) => "-".repeat(w)).join("  ")}`);
  for (const row of rows) log(line(row));
  if (notes.length)
    log(`\nGood to know:\n${notes.map((n) => `  ${n}`).join("\n")}`);
  if (problems.length)
    log(`\nPROBLEMS:\n${problems.map((p) => `  ${p}`).join("\n")}`);
  log(
    `\nRESULT: ${problems.length ? `${problems.length} problem(s)` : `all ${rows.length} parts are right`}`,
  );
  return problems.length === 0;
}

if (isMain(import.meta.url)) await runScript((gql) => checkPrices(gql));
