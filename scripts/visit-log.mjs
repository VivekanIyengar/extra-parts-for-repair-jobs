// Throwaway test, item 4: compares what the app saw with what was true.
// Reads visit-log.jsonl only. It never contacts Shopify.
//
//   node scripts/visit-log.mjs --mechanic=ID --advisor=ID
import { readFileSync } from "node:fs";
import process from "node:process";

const LABELS = {
  "logged in as mechanic": "mechanic",
  "switched to mechanic": "mechanic",
  "logged in as advisor": "advisor",
  "switched to advisor": "advisor",
  "logged out": "nobody",
};

function fail(message) {
  console.error(message);
  process.exit(1);
}

const ids = {};
for (const arg of process.argv.slice(2)) {
  const match = arg.match(
    /^--(mechanic|advisor)=(?:gid:\/\/shopify\/Customer\/)?(\d+)$/,
  );
  if (!match) {
    fail("Usage: node scripts/visit-log.mjs --mechanic=ID --advisor=ID");
  }
  ids[match[1]] = match[2];
}
if (ids.mechanic && ids.mechanic === ids.advisor) {
  fail("The mechanic and the advisor must be different customers.");
}

let text;
try {
  text = readFileSync("visit-log.jsonl", "utf8");
} catch {
  fail("No visit-log.jsonl here. Run this from the project folder after a visit.");
}

const visits = new Map();
let unreadable = 0;
for (const line of text.split("\n").filter((l) => l.trim())) {
  let entry;
  try {
    entry = JSON.parse(line);
  } catch {
    unreadable += 1;
    continue;
  }
  if (entry.type === "visit") {
    visits.set(entry.visit, entry);
    continue;
  }
  const visit = visits.get(entry.visit);
  if (!visit) {
    unreadable += 1;
    continue;
  }
  if (entry.device) visit.device = entry.device;
  if (entry.label) {
    if (visit.label && visit.label !== entry.label) visit.relabelled = true;
    visit.label = entry.label;
    visit.idAtTap = entry.customerIdAtTap;
  }
}

function judge(visit) {
  if (!visit.label) return "no label";
  const who = LABELS[visit.label];
  if (!who) return "unknown label";
  const expected = who === "nobody" ? "" : ids[who];
  if (expected === undefined) return `need --${who}=ID`;
  return visit.customerId === expected ? "MATCH" : "MISMATCH";
}

const rows = [...visits.values()].map((visit) => {
  const notes = [];
  if (visit.relabelled) notes.push("label changed, last one used");
  if (visit.label && visit.idAtTap !== visit.customerId) {
    notes.push(`ID was ${visit.idAtTap || "NOBODY"} at the tap`);
  }
  if (visit.idFieldMissing) notes.push("Shopify left the ID field out");
  return {
    time: new Date(visit.time).toLocaleString(),
    visit: visit.visit,
    page: visit.page,
    device: visit.device ?? "-",
    "ID the app saw": visit.customerId || "NOBODY",
    "what was true": visit.label ?? "-",
    result: judge(visit),
    notes: notes.join("; "),
  };
});

const columns = Object.keys(rows[0] ?? {});
const widths = columns.map((c) =>
  Math.max(c.length, ...rows.map((row) => row[c].length)),
);
const print = (cells) =>
  console.log(cells.map((cell, i) => cell.padEnd(widths[i])).join("  ").trimEnd());
if (rows.length) {
  print(columns);
  print(widths.map((width) => "-".repeat(width)));
  rows.forEach((row) => print(columns.map((c) => row[c])));
}

const count = (test) => rows.filter(test).length;
const summary = (name, test) => {
  const matches = count((r) => test(r) && r.result === "MATCH");
  const mismatches = count((r) => test(r) && r.result === "MISMATCH");
  const total = count(test);
  console.log(
    `${name}: ${total} visits, ${matches} MATCH, ${mismatches} MISMATCH, ${total - matches - mismatches} not judged`,
  );
};
console.log("");
summary("All", () => true);
for (const device of ["computer", "phone", "-"]) {
  if (rows.some((r) => r.device === device)) {
    summary(device === "-" ? "device not chosen" : device, (r) => r.device === device);
  }
}
if (unreadable) console.log(`${unreadable} log lines could not be used.`);
if (rows.some((r) => r.result === "MISMATCH")) process.exitCode = 1;
