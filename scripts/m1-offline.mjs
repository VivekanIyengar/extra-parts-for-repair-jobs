// M1 offline tests. No store, no database and no .env.
//   node scripts/m1-offline.mjs [folder with the real exports]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import {
  CARS,
  MAIN,
  NORTH,
  PARTS,
  SENSOR,
  fitTag,
  handleOf,
  makeInventory,
  makeInventoryFrom,
  makeProducts,
  priceText,
  readCsv,
  run,
  writeCsv,
} from "./m1-parts.mjs";
import { SHOPS, checkPrices, showPrice } from "./m1-prices.mjs";

// The column names of the store's exports on 2026-12-25.
const PRODUCT_COLUMNS =
  "Handle,Title,Body (HTML),Vendor,Product Category,Type,Tags,Published,Option1 Name,Option1 Value,Option1 Linked To,Option2 Name,Option2 Value,Option2 Linked To,Option3 Name,Option3 Value,Option3 Linked To,Variant SKU,Variant Grams,Variant Inventory Tracker,Variant Inventory Policy,Variant Fulfillment Service,Variant Price,Variant Compare At Price,Variant Requires Shipping,Variant Taxable,Unit Price Total Measure,Unit Price Total Measure Unit,Unit Price Base Measure,Unit Price Base Measure Unit,Variant Barcodes,Image Src,Image Position,Image Alt Text,Gift Card,SEO Title,SEO Description,Variant Image,Variant Weight Unit,Variant Tax Code,Cost per item,Status,Variant Packed Length,Variant Packed Width,Variant Packed Height,Variant Packed Dimension Unit".split(
    ",",
  );
const STOCK_COLUMNS =
  "Handle,Title,Option1 Name,Option1 Value,Option2 Name,Option2 Value,Option3 Name,Option3 Value,SKU,HS Code,COO,Location,Bin name,Incoming (not editable),Unavailable (not editable),Committed (not editable),Available (not editable),On hand (current),On hand (new),Variant Packed Length,Variant Packed Width,Variant Packed Height,Variant Packed Dimension Unit".split(
    ",",
  );
const CURRENT = "On hand (current)";
const NEW = "On hand (new)";

const sensorRow = {
  Handle: "wheel-speed-sensor",
  Title: SENSOR.title,
  "Body (HTML)": '<p>Has a comma, a "quote" and\ntwo lines</p>',
  "Option1 Name": "Title",
  "Option1 Value": "Default Title",
  "Variant SKU": SENSOR.sku,
  "Variant Price": "45.00",
};
const products = (change = {}) =>
  writeCsv(PRODUCT_COLUMNS, [{ ...sensorRow, ...change }]);
const stockRow = (Handle, SKU, Location, now) => ({
  Handle,
  SKU,
  Location,
  "Option1 Name": "Title",
  "Option1 Value": "Default Title",
  "Committed (not editable)": "0",
  "Available (not editable)": now,
  [CURRENT]: now,
});
const sensorStock = [MAIN, NORTH].map((place) =>
  stockRow("wheel-speed-sensor", SENSOR.sku, place, "9"),
);
const stock = writeCsv(STOCK_COLUMNS, sensorStock);
/** An export after the product import. `now` gives each row's current number. */
const newStock = (now, columns = STOCK_COLUMNS) =>
  writeCsv(columns, [
    ...sensorStock,
    ...PARTS.flatMap((p) =>
      [MAIN, NORTH].map((l) => stockRow(handleOf(p), p.sku, l, now(p, l))),
    ),
  ]);

let passed = 0;
let failed = 0;
const check = (name, ok, detail = "") => {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : ` [${detail}]`}`);
};
const refuses = (name, act, word) => {
  let message = "it did not refuse";
  try {
    act();
  } catch (error) {
    message = error.message;
  }
  check(name, message.includes(word), message);
};

// ---------- the product file ----------

const productText = makeProducts(products());
const made = readCsv(productText);
const bySku = (sku) => made.rows.find((r) => r["Variant SKU"] === sku);
check(
  "12 parts, each with its own handle and SKU",
  made.rows.length === 12 &&
    new Set(made.rows.map((r) => r.Handle)).size === 12 &&
    new Set(made.rows.map((r) => r["Variant SKU"])).size === 12,
);
check(
  "All are active and on the Online Store",
  made.rows.every((r) => r.Status === "active" && r.Published === "true"),
);
check(
  "Stock is tracked, and selling stops when it is out",
  made.rows.every(
    (r) =>
      r["Variant Inventory Tracker"] === "shopify" &&
      r["Variant Inventory Policy"] === "deny",
  ),
);
check(
  "The option columns are filled in",
  made.rows.every(
    (r) =>
      r["Option1 Name"] === "Title" && r["Option1 Value"] === "Default Title",
  ),
);
check(
  "No blank cell, which would erase a value",
  made.rows.every((r) => Object.values(r).every((v) => v !== "")),
);
check(
  "Prices are right to the cent",
  bySku("MW-1175F")["Variant Price"] === "24.50" &&
    bySku("MW-1164L")["Variant Price"] === "129.00" &&
    bySku("MW-1186K")["Variant Price"] === "14.75" &&
    priceText(5) === "0.05",
);
refuses(
  "A price that is not whole cents is refused",
  () => priceText(24.5),
  "whole cents",
);
check(
  "Car tags use only letters, numbers and hyphens",
  bySku("MW-1140F").Tags === "fits-2019-alder-crossing, fits-2017-birch-vale" &&
    Object.values(CARS).every((c) => /^[a-z0-9-]+$/.test(fitTag(c))),
);
check(
  "Ten parts fit the 2019 Alder Crossing",
  made.rows.filter((r) => r.Tags.includes(fitTag(CARS.alder))).length === 10,
);
check(
  "Columns use the export's names and order",
  made.columns.join() ===
    PRODUCT_COLUMNS.filter((c) => made.columns.includes(c)).join(),
);
check("The sensor is not in the file", !productText.includes(SENSOR.sku));
refuses(
  "Refuses if the sensor would be in the file",
  () => makeProducts(products(), [...PARTS, { ...PARTS[0], sku: SENSOR.sku }]),
  "would be changed",
);
refuses(
  "Refuses if a part has the sensor's handle",
  () => makeProducts(products({ Handle: handleOf(PARTS[0]) })),
  "would be changed",
);
refuses(
  "Refuses if the sensor's price is not 45.00",
  () => makeProducts(products({ "Variant Price": "44.00" })),
  "costs 44.00",
);
refuses(
  "Refuses if the sensor is not in the export",
  () => makeProducts(products({ "Variant SKU": "other" })),
  "once",
);
refuses(
  "Refuses two parts with one SKU",
  () => makeProducts(products(), [...PARTS, { ...PARTS[0], title: "Other" }]),
  "same SKU",
);
refuses(
  "Refuses an export with other column names",
  () => makeProducts(products().replace("Variant Price", "Price")),
  "no column Variant Price",
);

// ---------- the inventory file ----------

const inventory = readCsv(makeInventory(stock));
const numberAt = (text, sku, place) =>
  readCsv(text).rows.find((r) => r.SKU === sku && r.Location === place)?.[NEW];
check(
  "One row per part and location, with the export's columns",
  inventory.rows.length === 24 &&
    inventory.columns.join() === STOCK_COLUMNS.join(),
);
check(
  "Handles match the product file",
  inventory.rows.every((r) =>
    made.rows.some((p) => p.Handle === r.Handle && p["Variant SKU"] === r.SKU),
  ),
);
check(
  "One is only at North, and one is sold out",
  numberAt(makeInventory(stock), "MW-0971F", MAIN) === "0" &&
    numberAt(makeInventory(stock), "MW-0971F", NORTH) === "2" &&
    numberAt(makeInventory(stock), "MW-1197P", MAIN) === "0" &&
    numberAt(makeInventory(stock), "MW-1197P", NORTH) === "0",
);
check(
  "Every row has a current number, so Shopify checks it",
  inventory.rows.every((r) => r[CURRENT] === "0"),
);
refuses(
  "Refuses if North is not in the export",
  () => makeInventory(stock.replaceAll(NORTH, "Elsewhere")),
  "no location",
);

for (const start of ["0", "Not stocked"]) {
  const text = makeInventoryFrom(newStock(() => start));
  const { rows } = readCsv(text);
  check(
    `From a new export that says "${start}"`,
    rows.length === 24 &&
      rows.every((r) => r[CURRENT] === start) &&
      PARTS.every((p) =>
        [MAIN, NORTH].every(
          (l) => numberAt(text, p.sku, l) === String(p.stock[l]),
        ),
      ) &&
      !text.includes(SENSOR.sku),
  );
}
check(
  "Stock already set: nothing to do",
  makeInventoryFrom(newStock((p, l) => String(p.stock[l]))) === null,
);
refuses(
  "Stock changed by a sale: refuses, so it is not undone",
  () =>
    makeInventoryFrom(newStock((p, l) => String(Math.max(0, p.stock[l] - 1)))),
  "already have stock",
);
refuses(
  "Only one part has stock: refuses",
  () =>
    makeInventoryFrom(
      newStock((p, l) => (p === PARTS[3] && l === MAIN ? "1" : "0")),
    ),
  "already have stock",
);
refuses(
  "A part is missing from the export: refuses",
  () => makeInventoryFrom(newStock(() => "0").replaceAll("MW-1141R", "gone")),
  "MW-1141R",
);

// ---------- twice, with files ----------

const work = fs.mkdtempSync(path.join(os.tmpdir(), "m1-parts-"));
const [from, to] = [path.join(work, "in"), path.join(work, "out")];
try {
  fs.mkdirSync(from);
  fs.writeFileSync(path.join(from, "products_export.csv"), products());
  fs.writeFileSync(path.join(from, "inventory_export.csv"), stock);
  const go = () => {
    run([], { from, to, log: () => {} });
    return fs
      .readdirSync(to)
      .map((f) => [f, fs.readFileSync(path.join(to, f), "utf8")]);
  };
  const [first, second] = [go(), go()];
  check(
    "Running it twice writes the same two files",
    first.length === 2 && JSON.stringify(first) === JSON.stringify(second),
  );
  check(
    "UTF-8 without a BOM, LF line ends",
    first.every(
      ([, text]) => !text.includes("\r") && !text.startsWith("\uFEFF"),
    ),
  );
  fs.rmSync(to, { recursive: true });
  fs.writeFileSync(path.join(from, "inventory_export.csv"), "Handle\nx\n");
  refuses("One bad export: neither file is written", go, "no column");
  check("Nothing was written", !fs.existsSync(to));
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
const tricky = [{ a: 'x, "y"\nz', b: "" }];
check(
  "Commas, quotes and line breaks survive",
  JSON.stringify(readCsv(writeCsv(["a", "b"], tricky)).rows) ===
    JSON.stringify(tricky),
);

if (process.argv[2]) {
  const real = (f) => fs.readFileSync(path.join(process.argv[2], f), "utf8");
  const text = makeProducts(real("products_export.csv"));
  check(
    "The real exports work, and give the same products",
    text === productText &&
      readCsv(makeInventory(real("inventory_export.csv"))).rows.length === 24,
  );
  check(
    "The real column names are the ones tested here",
    readCsv(real("products_export.csv")).columns.join() ===
      PRODUCT_COLUMNS.join() &&
      readCsv(real("inventory_export.csv")).columns.join() ===
        STOCK_COLUMNS.join(),
  );
}

// ---------- the price check ----------

// Shopify's answers in the fake store, typed by hand: Cedar 20% off, Tin 15%.
const PAYS = {
  "MW-0962R": ["35.0", "38.0"],
  "MW-1140F": ["46.4", "49.3"],
  "MW-1141R": ["41.6", "44.2"],
  "MW-1152F": ["59.2", "62.9"],
  "MW-1153R": ["54.4", "57.8"],
  "MW-1164L": ["103.2", "109.65"],
  // 20% off 24.50 is exactly 19.60. This says 19.61, within the 1 cent allowed,
  // so a price worked out by our own code can't pass.
  "MW-1175F": ["19.61", "20.82"],
  "MW-1186K": ["11.8", "12.54"],
  "MW-0983S": ["14.4", "15.3"],
  "MW-0971F": ["89.6", "95.2"],
  "MW-1197P": ["37.0", "39.31"],
  "MW-1962F": ["38.0", "40.38"],
  "MW-2140F": ["51.2", "54.4"],
};
async function look(change = () => {}) {
  const store = {
    companies: SHOPS.map(({ name }, i) => ({
      name,
      locations: {
        nodes: [{ id: `shop${i}`, name: `${name} place` }],
        pageInfo: { hasNextPage: false },
      },
    })),
    variants: [SENSOR, ...PARTS].map((p, i) => ({
      id: `v${i}`,
      sku: p.sku,
      price: priceText(p.cents),
      product: {
        id: `gid://shopify/Product/${i + 1}`,
        status: "ACTIVE",
        tags: p.cars.map(fitTag),
      },
      online: true,
      levels: { [MAIN]: p.stock?.[MAIN] ?? 0, [NORTH]: p.stock?.[NORTH] ?? 0 },
      shops: {
        shop0: { amount: PAYS[p.sku][0], currencyCode: "USD" },
        shop1: { amount: PAYS[p.sku][1], currencyCode: "USD" },
      },
    })),
  };
  change(store, (sku) => store.variants.find((v) => v.sku === sku));
  const names = [];
  const gql = async (query, variables) => {
    const [, kind, name] = query.match(/(query|mutation)\s+(\w+)/);
    names.push(kind);
    if (name === "ShopList")
      return {
        companies: { nodes: store.companies, pageInfo: { hasNextPage: false } },
      };
    if (name === "PartBySku")
      return {
        productVariants: {
          // Like a real search, it also returns a near match.
          nodes: store.variants
            .filter((v) => variables.query === `sku:${v.sku}`)
            .flatMap((v) => [
              {
                ...v,
                inventoryItem: {
                  inventoryLevels: {
                    nodes: Object.entries(v.levels).map(([l, quantity]) => ({
                      location: { name: l },
                      quantities: [{ quantity }],
                    })),
                  },
                },
              },
              { ...v, sku: `${v.sku}-X` },
            ]),
        },
      };
    if (name === "OnOnlineStore")
      return {
        products: {
          nodes: store.variants
            .filter(
              (v) =>
                v.online &&
                variables.query ===
                  `id:${v.product.id.split("/").at(-1)} published_status:online_store_channel`,
            )
            .map((v) => v.product),
        },
      };
    // Like the real store: this field needs a permission the app doesn't have.
    if (query.includes("publishedInContext")) throw new Error("Access denied");
    const price = store.variants.find((v) => v.id === variables.id).shops[
      variables.shop
    ];
    return { productVariant: { contextualPricing: { price } } };
  };
  const lines = [];
  try {
    const ok = await checkPrices(gql, (text) => lines.push(text));
    return { ok, text: lines.join("\n"), names };
  } catch (error) {
    return { ok: false, text: `${lines.join("\n")}\n${error.message}`, names };
  }
}
const rowOf = (text, sku) =>
  text.split("\n").find((l) => l.startsWith(sku)) ?? "";

const good = await look();
check(
  "All right: 13 parts and no problems",
  good.ok && good.text.includes("all 13 parts are right"),
  good.text,
);
check(
  "Only reads: no change is ever sent",
  good.names.every((k) => k === "query"),
);
check(
  "Shows Shopify's own price, even an odd one",
  rowOf(good.text, "MW-1175F").split(/ {2,}/)[3] === "$19.61",
  rowOf(good.text, "MW-1175F"),
);
check(
  "Shows the stock at both locations",
  rowOf(good.text, "MW-0971F").split(/ {2,}/).slice(-2).join() === "0,2",
);
check(
  "Extra digits stay visible",
  showPrice("20.825") === "$20.825" &&
    showPrice("35.0") === "$35.00" &&
    showPrice("7") === "$7.00",
);

for (const [name, change, sku, words] of [
  [
    "A shop gets the normal price",
    (_, v) => (v("MW-1152F").shops.shop1.amount = "74.0"),
    "MW-1152F",
    ["$74.00 NOT ON LIST", "NOT ON THIS SHOP'S LIST: Tin Lantern Garage"],
  ],
  [
    "A shop gets a higher price",
    (_, v) => (v("MW-1152F").shops.shop0.amount = "80.0"),
    "MW-1152F",
    ["$80.00 NOT ON LIST", "NOT ON THIS SHOP'S LIST: Cedar Street Auto"],
  ],
  [
    "The sensor at the normal price",
    (_, v) => (v(SENSOR.sku).shops.shop0.amount = "45.0"),
    SENSOR.sku,
    ["$45.00 NOT ON LIST", "NOT ON THIS SHOP'S LIST: Cedar Street Auto"],
  ],
  [
    "The sensor 1 cent off for Cedar Street Auto",
    (_, v) => (v(SENSOR.sku).shops.shop0.amount = "35.01"),
    SENSOR.sku,
    ["$35.01", "$35.01, not exactly $35.00"],
  ],
  [
    "The sensor at a plain 15% off for Tin Lantern Garage",
    (_, v) => (v(SENSOR.sku).shops.shop1.amount = "38.25"),
    SENSOR.sku,
    ["$38.25", "$38.25, not exactly $38.00"],
  ],
  [
    "The shops' percentages are swapped",
    (_, v) => (v("MW-1140F").shops.shop0.amount = "49.3"),
    "MW-1140F",
    ["$49.30", "Cedar Street Auto's price is $49.30, more than 1 cent away"],
  ],
  [
    "A price 2 cents too low",
    (_, v) => (v("MW-1140F").shops.shop1.amount = "49.28"),
    "MW-1140F",
    ["$49.28", "Tin Lantern Garage's price is $49.28, more than 1 cent away"],
  ],
  [
    "Another currency",
    (_, v) => (v("MW-1140F").shops.shop1.currencyCode = "CAD"),
    "MW-1140F",
    ["CAD 49.30", "not in US dollars"],
  ],
  [
    "A part that is not in the store",
    (s) => (s.variants = s.variants.filter((v) => v.sku !== "MW-1141R")),
    "MW-1141R",
    ["NOT IN STORE", "not in the store"],
  ],
  [
    "A part that is in the store twice",
    (s, v) => s.variants.push({ ...v("MW-1141R"), id: "again" }),
    "MW-1141R",
    ["2 TIMES IN STORE", "2 times"],
  ],
  [
    "A wrong normal price",
    (_, v) => (v("MW-1140F").price = "85.00"),
    "MW-1140F",
    ["$85.00", "not $58.00"],
  ],
  [
    "A draft product",
    (_, v) => (v("MW-1140F").product.status = "DRAFT"),
    "MW-1140F",
    ["", "status is DRAFT"],
  ],
  [
    "A part that is not on the Online Store",
    (_, v) => (v("MW-1140F").online = false),
    "MW-1140F",
    ["", "not on the Online Store"],
  ],
  [
    "Wrong car tags",
    (_, v) => (v("MW-1141R").product.tags = ["fits-2021-cinder-pass"]),
    "MW-1141R",
    ["", "car tags"],
  ],
  [
    "A part not stocked at North",
    (_, v) => delete v("MW-1141R").levels[NORTH],
    "MW-1141R",
    ["NOT STOCKED", "not stocked at Millrace North"],
  ],
  [
    "A shop that does not exist",
    (s) => s.companies.pop(),
    "",
    ["", 'one company named "Tin Lantern Garage"'],
  ],
]) {
  const { ok, text } = await look(change);
  check(
    `Problem: ${name}`,
    !ok &&
      rowOf(text, sku || "no row").includes(words[0]) &&
      text.includes(words[1]),
    text,
  );
}
const note = await look((_, v) => {
  v("MW-1175F").shops.shop1.amount = "20.825";
  v("MW-1140F").shops.shop0.amount = "46.41"; // exactly 1 cent away
  v("MW-1140F").shops.shop1.amount = "49.29";
  v("MW-1140F").levels[MAIN] = 7;
});
check(
  "No problem: part of a cent, exactly 1 cent away, or stock that was sold",
  note.ok &&
    note.text.includes("part of a cent: $20.825") &&
    note.text.includes("7 available at Millrace Main; the plan started with 8"),
  note.text,
);

console.log(`\nRESULT: ${passed} of ${passed + failed} checks passed`);
process.exitCode = failed ? 1 : 0;
