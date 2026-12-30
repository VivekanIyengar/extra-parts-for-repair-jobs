// M1: writes the CSV files that add 12 invented parts to the store. It only
// reads and writes files on this computer. A person imports them by hand.
//   node scripts/m1-parts.mjs                 writes both files
//   node scripts/m1-parts.mjs stock <export>  writes the inventory file again,
//                                             from a new export of these parts
//
// Reads m1-exports/, writes m1-imports/. Neither folder is in Git. The column
// names come from the store's own exports, because Shopify's help pages, its
// templates and its exports don't use the same ones.
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

export const CARS = {
  alder: "2019 Alder Crossing",
  birch: "2017 Birch Vale",
  cinder: "2021 Cinder Pass",
};
const { alder, birch, cinder } = CARS;
export const MAIN = "Millrace Main";
export const NORTH = "Millrace North";

// This one is already in the store. It must never be in a file made here.
export const SENSOR = {
  sku: "MW-0962R",
  title: "Wheel Speed Sensor",
  cents: 4500,
  cars: [alder],
};

const part = (sku, title, type, cents, cars, main, north) => ({
  sku,
  title,
  type,
  cents, // the normal price. A shop's price only ever comes from Shopify.
  cars,
  stock: { [MAIN]: main, [NORTH]: north },
});
export const PARTS = [
  part("MW-1140F", "Front Brake Pad Set", "Brakes", 5800, [alder, birch], 8, 4),
  part("MW-1141R", "Rear Brake Pad Set", "Brakes", 5200, [alder], 6, 3),
  part("MW-1152F", "Front Brake Rotor", "Brakes", 7400, [alder, birch], 6, 2),
  part("MW-1153R", "Rear Brake Rotor", "Brakes", 6800, [alder], 4, 2),
  part("MW-1164L", "Front Brake Caliper, Left", "Brakes", 12900, [alder], 2, 1),
  part(
    "MW-1175F",
    "Front Brake Hose",
    "Brakes",
    2450,
    [alder, birch, cinder],
    5,
    5,
  ),
  part(
    "MW-1186K",
    "Brake Pad Hardware Kit",
    "Brakes",
    1475,
    [alder, birch],
    10,
    6,
  ),
  part(
    "MW-0983S",
    "Wheel Stud and Nut Set",
    "Wheels",
    1800,
    [alder, birch, cinder],
    12,
    8,
  ),
  part("MW-0971F", "Front Wheel Hub Bearing", "Wheels", 11200, [alder], 0, 2), // only at North
  part("MW-1197P", "Parking Brake Shoe Set", "Brakes", 4625, [alder], 0, 0), // sold out
  part("MW-1962F", "Front Wheel Speed Sensor", "Wheels", 4750, [birch], 3, 1),
  part(
    "MW-2140F",
    "Front Brake Pad Set, Cinder Pass",
    "Brakes",
    6400,
    [cinder],
    4,
    2,
  ),
];

export class Refused extends Error {}

const slug = (text) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
/** Shopify matches products by this. It never changes, so nothing doubles. */
export const handleOf = ({ title, sku }) => slug(`${title} ${sku}`);
export const fitTag = (car) => `fits-${slug(car)}`;

/** Whole cents to "24.50", without decimals on the way. */
export function priceText(cents) {
  if (!Number.isInteger(cents) || cents <= 0)
    throw new Refused(`A price must be whole cents, not ${cents}.`);
  const digits = String(cents).padStart(3, "0");
  return `${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

// ---------- CSV ----------

/** Returns { columns, rows }, where each row is an object by column name. */
export function readCsv(text) {
  const lines = [[""]];
  let isQuoted = false;
  const source = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    const line = lines.at(-1);
    if (isQuoted) {
      if (c !== '"') line[line.length - 1] += c;
      else if (source[i + 1] === '"') line[line.length - 1] += source[i++];
      else isQuoted = false;
    } else if (c === '"') isQuoted = true;
    else if (c === ",") line.push("");
    else if (c === "\n") lines.push([""]);
    else if (c !== "\r") line[line.length - 1] += c;
  }
  if (isQuoted) throw new Refused("The export is cut off or damaged.");
  const [columns, ...rest] = lines.filter((l) => l.length > 1 || l[0] !== "");
  if (!columns) throw new Refused("The export is empty.");
  if (rest.some((l) => l.length !== columns.length))
    throw new Refused("A row in the export has the wrong number of columns.");
  return {
    columns,
    rows: rest.map((l) => Object.fromEntries(columns.map((c, i) => [c, l[i]]))),
  };
}

/** UTF-8 with LF line ends, as Shopify asks. */
export function writeCsv(columns, rows) {
  const cell = (value) =>
    /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
  return [columns, ...rows.map((row) => columns.map((c) => row[c] ?? ""))]
    .map((line) => `${line.map(cell).join(",")}\n`)
    .join("");
}

const needColumns = (columns, wanted, file) => {
  const missing = wanted.filter((c) => !columns.includes(c));
  if (missing.length)
    throw new Refused(`${file} has no column ${missing.join(", ")}.`);
};

// ---------- the two files ----------

/** The sensor must be in the export, unchanged, and must stay out of ours. */
function checkSensor(rows, parts) {
  const sensors = rows.filter((r) => r["Variant SKU"] === SENSOR.sku);
  if (sensors.length !== 1)
    throw new Refused(`The products export must have ${SENSOR.sku} once.`);
  const [sensor] = sensors;
  if (sensor["Variant Price"] !== priceText(SENSOR.cents))
    throw new Refused(`${SENSOR.sku} costs ${sensor["Variant Price"]} now.`);
  if (parts.some((p) => p.sku === SENSOR.sku || handleOf(p) === sensor.Handle))
    throw new Refused(`${SENSOR.sku} would be changed. Nothing was written.`);
}

function checkParts(parts) {
  for (const [what, of] of [
    ["SKU", (p) => p.sku],
    ["handle", handleOf],
  ])
    if (new Set(parts.map(of)).size !== parts.length)
      throw new Refused(`Two parts have the same ${what}.`);
}

export function makeProducts(exportText, parts = PARTS) {
  const { columns, rows } = readCsv(exportText);
  checkParts(parts);
  const made = parts.map((p) => ({
    Handle: handleOf(p),
    Title: p.title,
    "Body (HTML)": `<p>Fits: ${p.cars.join(", ")}. Invented part for testing.</p>`,
    Vendor: "Millrace Auto Parts",
    Type: p.type,
    Tags: p.cars.map(fitTag).join(", "),
    Published: "true", // on the Online Store
    "Option1 Name": "Title",
    "Option1 Value": "Default Title",
    "Variant SKU": p.sku,
    "Variant Grams": "0.0",
    "Variant Inventory Tracker": "shopify",
    "Variant Inventory Policy": "deny",
    "Variant Fulfillment Service": "manual",
    "Variant Price": priceText(p.cents),
    "Variant Requires Shipping": "true",
    "Variant Taxable": "true",
    "Variant Weight Unit": "lb",
    Status: "active",
  }));
  const mine = Object.keys(made[0]);
  needColumns(columns, mine, "The products export");
  checkSensor(rows, parts);
  return writeCsv(
    columns.filter((c) => mine.includes(c)),
    made,
  );
}

const CURRENT = "On hand (current)";
const NEW = "On hand (new)";
const INVENTORY = [
  "Handle",
  "Title",
  "Option1 Name",
  "Option1 Value",
  "SKU",
  "Location",
  CURRENT,
  NEW,
];

/** `exportText` gives the column names. New parts are expected to be at 0. */
export function makeInventory(exportText, parts = PARTS) {
  const { columns, rows } = readCsv(exportText);
  needColumns(columns, INVENTORY, "The inventory export");
  checkParts(parts);
  for (const place of [MAIN, NORTH])
    if (!rows.some((r) => r.Location === place))
      throw new Refused(`The inventory export has no location "${place}".`);
  if (parts.some((p) => p.sku === SENSOR.sku))
    throw new Refused(`${SENSOR.sku} would be changed. Nothing was written.`);
  return writeCsv(
    columns,
    parts.flatMap((p) =>
      [MAIN, NORTH].map((place) => ({
        Handle: handleOf(p),
        Title: p.title,
        "Option1 Name": "Title",
        "Option1 Value": "Default Title",
        SKU: p.sku,
        Location: place,
        // Shopify refuses the row if this is no longer true.
        [CURRENT]: "0",
        [NEW]: String(p.stock[place]),
      })),
    ),
  );
}

/**
 * Uses a new export of the imported parts, so "current" is what Shopify says.
 * Returns null if the stock is already set. Refuses if any part has moved on,
 * because then the starting stock would undo real changes.
 */
export function makeInventoryFrom(exportText, parts = PARTS) {
  const { columns, rows } = readCsv(exportText);
  needColumns(columns, INVENTORY, "The inventory export");
  const mine = parts.flatMap((p) =>
    [MAIN, NORTH].map((place) => {
      const found = rows.filter(
        (r) => r.Handle === handleOf(p) && r.Location === place,
      );
      if (found.length !== 1 || found[0].SKU !== p.sku)
        throw new Refused(
          `The export must have ${p.sku} at ${place} once. Export all 12 parts with "All states".`,
        );
      return { row: found[0], target: String(p.stock[place]) };
    }),
  );
  const isUnused = ({ row }) =>
    Object.entries(row).every(
      ([column, value]) =>
        !/^(Incoming|Unavailable|Committed|Available|On hand)/.test(column) ||
        ["", "0", "not stocked"].includes(value.trim().toLowerCase()),
    );
  if (mine.every(isUnused))
    return writeCsv(
      columns,
      mine.map(({ row, target }) => ({ ...row, [NEW]: target })),
    );
  if (mine.every(({ row, target }) => row[CURRENT] === target)) return null;
  throw new Refused(
    "Some of these parts already have stock, so the starting stock would overwrite it. Nothing was written.",
  );
}

// ---------- start ----------

export function run(args, { from, to, log = console.log }) {
  const read = (file) => {
    try {
      return fs.readFileSync(file, "utf8");
    } catch {
      throw new Refused(`${file} could not be read.`);
    }
  };
  const write = (name, text) => {
    fs.mkdirSync(to, { recursive: true });
    fs.writeFileSync(path.join(to, name), text);
    log(`Wrote ${path.join(to, name)} (${readCsv(text).rows.length} rows)`);
  };
  if (args.length === 0) {
    // Make both before writing either.
    const products = makeProducts(read(path.join(from, "products_export.csv")));
    const inventory = makeInventory(
      read(path.join(from, "inventory_export.csv")),
    );
    write("1-products.csv", products);
    write("2-inventory.csv", inventory);
    log(
      "Import 1-products.csv first. Then export the new parts' inventory, and",
    );
    log("run: node scripts/m1-parts.mjs stock <that export>");
  } else if (args.length === 2 && args[0] === "stock") {
    const inventory = makeInventoryFrom(read(path.resolve(args[1])));
    if (inventory === null)
      return log("The stock is already set. Nothing was written.");
    write("2-inventory.csv", inventory);
    log("Checked against Shopify's own numbers. You can import it now.");
  } else throw new Refused("Use no words, or: stock <inventory export>");
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    run(process.argv.slice(2), {
      from: path.join(ROOT, "m1-exports"),
      to: path.join(ROOT, "m1-imports"),
    });
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    console.log(`STOPPED: ${error.message}`);
    process.exitCode = 1;
  }
}
