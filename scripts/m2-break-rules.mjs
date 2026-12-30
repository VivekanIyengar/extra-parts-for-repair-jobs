// Can the M2 tests fail? This breaks one rule at a time, in a copy, and
// runs the test that should notice. A test that still passes is a problem.
//   node scripts/m2-break-rules.mjs <folder with initdb and pg_ctl> [1 to 4, m3, m3-2, m3-3 or look]
// With a number, only the rules of that slice of M2. After that, "2/4" runs only the
// second of four parts.
//
// It never changes the project's own files. Local PostgreSQL only.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { startPostgres } from "./local-postgres.mjs";
import {
  BREAKS_LOOK,
  BREAKS_M3,
  BREAKS_M3_2,
  BREAKS_M3_3,
} from "./m3-breaks.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const [BIN, SLICE, PART = "1/1"] = process.argv.slice(2);
if (!BIN) {
  console.log("Give the folder that holds PostgreSQL's initdb and pg_ctl.");
  process.exit(1);
}
const AT_ONCE = Math.max(2, Math.min(8, Math.floor(os.cpus().length / 2)));

const MESSAGES = "app/job-messages.server.mjs";
const SIGNING = "app/shop-signing.mjs";
const PAGES = "app/store-pages.server.mjs";
const SHELL = "app/page-shell.server.mjs";
const PICK = "app/part-pages.server.mjs";
const PARTS = "app/shop-parts.server.mjs";
const CODE = "app/button-code.server.mjs";
const REQUESTS = "prisma/migrations/20261226180000_part_requests/migration.sql";
const YES_TABLES = "prisma/migrations/20261227120000_phone_yes/migration.sql";
const ORDER_TABLES =
  "prisma/migrations/20261225120000_create_order_request/migration.sql";
const OVER = ` WHERE "status" NOT IN ('stopped', 'withdrawn', 'removed', 'ordered', 'declined', 'expired')`;
const ONE_OPEN = `ON CONFLICT ("jobId", "variantId")${OVER}`;
const YES = "app/phone-yes.server.mjs";
const OFFERS = "app/offers.server.mjs";
// Since M3, the newest rules about requests and results are in these two.
const OFFER_TABLES =
  "prisma/migrations/20261230120000_car_owner_yes/migration.sql";
const DECIDE_TABLES =
  "prisma/migrations/20270101120000_shop_decides/migration.sql";
const ASKED = "app/request-pages.server.mjs";
const STEPS = "app/order-steps.server.mjs";
const RUNNER = "app/order-runner.server.mjs";
const SHOPIFY = "app/order-shopify.server.mjs";
const SYSTEM = "scripts/shop-system.mjs";
const OLD = "scripts/m2-old-jobs.mjs";
const CLEAR = "scripts/m2-clear-jobs.mjs";
const RESULTS = "app/shop-results.server.mjs";
const RESULT_TABLES =
  "prisma/migrations/20261229120000_shop_results/migration.sql";
const TABLES = "prisma/migrations/20261226120000_jobs_arrive/migration.sql";
const FIRST_TABLES =
  "prisma/migrations/20261225130000_create_job/migration.sql";

// [rule, test, what that test must say, [file, from, to], ...]
const BREAKS = [
  [
    "One job per shop and repair order",
    "sent-twice-makes-one-job",
    "changes nothing",
    [
      FIRST_TABLES,
      `ON "Job"("shopId", "repairOrderNumber")`,
      `ON "Job"("shopId", "repairOrderNumber", "id")`,
    ],
    [
      TABLES,
      `ON "Job"("shopId", "messageNumber")`,
      `ON "Job"("shopId", "messageNumber", "id")`,
    ],
    [
      MESSAGES,
      `ON CONFLICT ("shopId", "repairOrderNumber") DO`,
      `ON CONFLICT ("shopId", "repairOrderNumber", "id") DO`,
    ],
  ],
  [
    "A repeat at the same moment gets a second look",
    "sent-twice-makes-one-job",
    "same moment",
    [MESSAGES, "if (attempt === 2)", "if (attempt === 1)"],
  ],
  [
    "Only a higher change number changes a job",
    "older-never-replaces-newer",
    "arrives late changes nothing",
    [
      MESSAGES,
      `WHERE "Job"."changeNumber" < EXCLUDED."changeNumber"`,
      `WHERE true`,
    ],
  ],
  [
    "The same change number needs the same contents",
    "older-never-replaces-newer",
    "other contents is refused",
    [MESSAGES, "return isSame\n", "return isSame || true\n"],
  ],
  [
    "Message numbers are unique per shop, not across shops",
    "same-message-number-from-both-shops",
    "both shops get their own job",
    [TABLES, `DROP INDEX "Job_messageNumber_key";`, ""],
  ],
  [
    "One shop cannot use a message number twice",
    "same-message-number-from-both-shops",
    "cannot use a number again",
    [
      TABLES,
      `ON "Job"("shopId", "messageNumber")`,
      `ON "Job"("shopId", "messageNumber", "id")`,
    ],
  ],
  [
    "The signature is checked",
    "only-the-right-signature",
    "refused: wrong secret",
    [
      MESSAGES,
      "if (!isSigned(secret, body, signature))",
      "if (!isSigned(secret, body, signature) && !secret)",
    ],
  ],
  [
    "Each shop has its own secret",
    "only-the-right-signature",
    "Tin Lantern's secret, sent as Cedar",
    [
      MESSAGES,
      "if (!isSigned(secret, body, signature))",
      "if (!Object.values(secrets).some((s) => isSigned(s, body, signature)))",
    ],
  ],
  [
    "The sender and the job's shop are the same",
    "only-the-right-signature",
    "but the job says Cedar",
    [MESSAGES, "message.shopId !== shopId", "false"],
  ],
  [
    "The two secrets differ",
    "only-the-right-signature",
    "the same for both shops",
    [SIGNING, "if (Object.values(secrets).includes(secret))", "if (false)"],
  ],
  [
    "Money is whole cents",
    "money-is-whole-cents",
    "462.5 is refused",
    [MESSAGES, "Number.isInteger(v) && v >= 0", "v >= 0"],
  ],
  [
    "The database refuses a negative price",
    "money-is-whole-cents",
    "the database refuses",
    [TABLES, `CHECK ("approvedCents" >= 0)`, `CHECK (true)`],
  ],
  [
    "Dollars are turned into cents without decimals",
    "money-is-whole-cents",
    "0.29 typed",
    [
      "app/page-text.mjs",
      `Number(match[1] + (match[2] ?? "00"))`,
      `Math.floor(parseFloat(match[0]) * 100)`,
    ],
  ],
  [
    "A message must be complete",
    "bad-messages-are-refused",
    "a VIN of 16",
    [MESSAGES, "{17}$/", "{1,17}$/"],
  ],
  [
    "The change number is kept between starts",
    "change-number-survives-a-restart",
    "saved number ahead of clock",
    [
      SYSTEM,
      "const nextChangeNumber = () => Math.max(state.changeNumber + 1, Date.now());",
      "let sent = 0;\nconst nextChangeNumber = () => (sent = Math.max(sent + 1, Date.now()));",
    ],
  ],
  [
    "The change number does not start again at 1",
    "change-number-survives-a-restart",
    "a change after the saved number was lost",
    [
      SYSTEM,
      "Math.max(state.changeNumber + 1, Date.now())",
      "state.changeNumber + 1",
    ],
    // Since slice 4 the app's last number protects this too.
    [
      SYSTEM,
      "next.changeNumber = Math.max(next.changeNumber, answer.lastChangeNumber);",
      "",
    ],
  ],
  [
    "The list shows only this shop's jobs",
    "other-shop-sees-nothing",
    "list has no 4127",
    [
      PAGES,
      "where: { shopId, isOpen: !isClosedList }",
      "where: { isOpen: !isClosedList }",
    ],
  ],
  [
    "One job opens only for its own shop",
    "other-shop-sees-nothing",
    "the exact address",
    [PAGES, "where: { id: jobId, shopId }", "where: { id: jobId }"],
  ],
  [
    "Shopify's signature is checked on store pages",
    "only-shop-people-see-jobs",
    "a wrong signature is refused",
    [PAGES, "context = await parts.checkProxy(request);", ""],
  ],
  [
    "Only people on a shop's list see jobs",
    "only-shop-people-see-jobs",
    "a stranger sees no jobs",
    [
      PAGES,
      `where: { customerId, shop: { store: query.get("shop") ?? "" } }`,
      `where: { shop: { store: query.get("shop") ?? "" } }`,
    ],
  ],
  [
    "A person belongs to a shop of this store",
    "only-shop-people-see-jobs",
    "another store's shop",
    [
      PAGES,
      `customerId, shop: { store: query.get("shop") ?? "" }`,
      "customerId",
    ],
  ],
  [
    "Nobody logged in is asked to log in",
    "only-shop-people-see-jobs",
    "asked to log in",
    [
      PAGES,
      `const customerId = query.get("logged_in_customer_id");`,
      `const customerId = query.get("logged_in_customer_id") || "1001";`,
    ],
  ],
  [
    "Every page has role and log-out link",
    "every-page-says-who-and-is-not-saved",
    "shop, role and log-out link",
    [
      PAGES,
      "page(`${who}${back}<h1>No such job",
      "page(`${back}<h1>No such job",
    ],
  ],
  [
    "Pages are not saved by the browser (no-store)",
    "every-page-says-who-and-is-not-saved",
    "no-store",
    [SHELL, `"Cache-Control": "private, no-store"`, `"X-Nothing": "1"`],
  ],
  [
    "Text from the shop system is plain text",
    "every-page-says-who-and-is-not-saved",
    "plain text",
    [
      "app/page-text.mjs",
      `String(value).replace(/[&<>"']/g, (char) => CODES[char])`,
      `String(value, CODES)`,
    ],
  ],
  [
    "Back after logging out shows no jobs",
    "back-after-logout-in-a-browser",
    "Back never shows",
    [
      SHELL,
      `"Cache-Control": "private, no-store"`,
      `"Cache-Control": "max-age=600"`,
    ],
    [
      SHELL,
      `addEventListener("pagehide", function () { run++; clear("Loading..."); });`,
      "",
    ],
  ],
  [
    "The refresh clears jobs when nobody is logged in",
    "open-list-in-a-browser",
    "after a logout elsewhere",
    [
      SHELL,
      ": next.innerHTML !== shown)",
      `: next.textContent.indexOf("Please log in") < 0)`,
    ],
  ],
  [
    "The refresh clears jobs for another person",
    "open-list-in-a-browser",
    "another person",
    [
      SHELL,
      ": next.innerHTML !== shown)",
      `: next.textContent.indexOf("Tin Lantern") < 0)`,
    ],
  ],
  [
    "The refresh clears jobs when the store does not answer",
    "open-job-in-a-browser",
    "no answer from the store",
    [SHELL, `else clear("The store did not answer. Trying again.");`, ""],
  ],
  [
    "The secret is never in the shop system's page",
    "shop-system-keeps-its-secret",
    "no secret is in any page",
    [
      SYSTEM,
      "<h1>Shop system (simulated)</h1>",
      `<h1>Shop system (simulated)</h1><!-- \${Object.values(secrets)[0]} -->`,
    ],
  ],
  [
    "The shop system has no database code",
    "shop-system-keeps-its-secret",
    "no database code",
    [
      SYSTEM,
      `import { SHOPS } from "../app/shops.mjs";`,
      `import { SHOPS } from "../app/shops.mjs";\nimport "@prisma/client";`,
    ],
  ],
  [
    "Another website cannot press the shop system's buttons",
    "shop-system-keeps-its-secret",
    "another website",
    [SYSTEM, "if (!ORIGINS.includes(request.headers.origin))", "if (false)"],
  ],
  [
    "Only a contact at that shop gets a role",
    "people-script",
    "a refusal changes nothing",
    [
      "scripts/m2-people.mjs",
      "if (!shop.contacts.has(customerId))",
      "if (false)",
    ],
  ],
  [
    "Old jobs are deleted only after the right answer",
    "old-jobs-need-an-ok",
    "another answer deletes nothing",
    [OLD, "!== wanted)", "=== null)"],
  ],
  [
    "Only test shops' jobs can be deleted",
    "old-jobs-need-an-ok",
    "any other shop's job stops it",
    [OLD, "if (others.length)", "if (false)"],
    [OLD, `AND starts_with("shopId", \${TEST_SHOP})`, ""],
  ],
  [
    "Old jobs stop the database update",
    "old-jobs-need-an-ok",
    "old jobs stop",
    [OLD, `LIMIT 1\`).length > 0;`, `LIMIT 1\`).length > 99;`],
  ],
  [
    "Jobs are cleared only after the right number",
    "clear-jobs",
    `the answer "yes" deletes nothing`,
    [CLEAR, "if (answer !== String(jobs.length))", "if (!answer)"],
  ],
  [
    "Only the two shops' jobs are listed and cleared",
    "clear-jobs",
    "listing shows both shops' jobs",
    [
      CLEAR,
      `FROM "Job" WHERE "shopId" = ANY(\${CLEARED})`,
      `FROM "Job" WHERE \${CLEARED}::text[] IS NOT NULL`,
    ],
  ],
  [
    "Jobs with requests or orders are never cleared",
    "clear-jobs",
    "with a link that deletes along keeps its job",
    [CLEAR, "for (const { id } of rows) used.add(id);", ""],
  ],
  [
    "Clearing looks again for requests after the answer",
    "clear-jobs",
    "made while it asks, stops it",
    [CLEAR, "if (ids.some((id) => usedNow.has(id)))", "if (false)"],
  ],
  [
    "A foreign key to jobs counts, whatever its name",
    "clear-jobs",
    "a foreign key with another name keeps the job",
    [CLEAR, "k.contype = 'f'", "k.contype = 'x'"],
  ],
  [
    "Clearing keeps a job added meanwhile",
    "clear-jobs",
    "not one added meanwhile",
    [
      CLEAR,
      `WHERE "id" = ANY(\${ids}) AND "shopId"`,
      `WHERE \${ids}::text[] IS NOT NULL AND "shopId"`,
    ],
  ],
  [
    "Jobs are cleared on Neon dev only",
    "clear-jobs-only-on-dev",
    "on another database is refused",
    [
      CLEAR,
      "db = await openDatabase();",
      `db = new (await import("@prisma/client")).PrismaClient();`,
    ],
  ],
];

// The same, for m2-slice-2-offline.mjs.
const BREAKS_2 = [
  [
    "Each shop sees its own price",
    "own-price-and-stock",
    "each shop sees its own price",
    [
      PICK,
      "ask, person.shop.companyLocationId, PART_SKUS",
      'ask, "gid://shopify/CompanyLocation/cedar-street-auto", PART_SKUS',
    ],
  ],
  [
    "Only exactly this part number counts",
    "own-price-and-stock",
    "the list has all 13 parts",
    [PARTS, "v.sku === sku &&", "v.sku.startsWith(sku) &&"],
  ],
  [
    "A changed price saves nothing",
    "changed-price-saves-nothing",
    "a higher price: nothing is saved",
    [
      PICK,
      "if (part.priceCents !== pressed.priceCents)",
      "if (part.priceCents === null)",
    ],
  ],
  [
    "Unknown stock is not 0",
    "unknown-stock-is-not-zero",
    "no number: it says unknown",
    [PARTS, "Number.isInteger(quantity) ? quantity : null", "quantity ?? 0"],
  ],
  [
    "Stock that is not counted is unknown",
    "unknown-stock-is-not-zero",
    "stock is not counted: it says unknown",
    [PARTS, "if (!inventoryItem?.tracked) return null;", ""],
  ],
  [
    "Only Millrace Main's stock counts",
    "sold-out-cannot-be-requested",
    "0 at Millrace Main is sold out",
    [PARTS, "l.location.id === locationId", "l.location.id !== locationId"],
  ],
  [
    "No button when sold out",
    "sold-out-cannot-be-requested",
    "no button when sold out",
    [
      PICK,
      "else if (part.stock !== null && part.stock <= 0)",
      "else if (false)",
    ],
  ],
  [
    "Sold out is checked again at the button",
    "sold-out-cannot-be-requested",
    "0 left when the button is pressed",
    [PICK, "\n  if (part.stock !== null && part.stock <= 0)", "\n  if (false)"],
    [REQUESTS, 'CHECK ("stockSeen" > 0)', "CHECK (true)"],
  ],
  [
    "Part of a cent is never a price",
    "part-of-a-cent-needs-checking",
    "MW-1175F: ",
    [PARTS, "exact % 100 === 0 && ", ""],
  ],
  [
    "A price that is not below the normal one needs checking",
    "part-of-a-cent-needs-checking",
    "not below the normal price",
    [PARTS, " && exact < normal", ""],
  ],
  [
    "Another shop's job is refused",
    "refused-by-hand",
    "another shop: sees no part",
    [PAGES, "where: { id: jobId, shopId }", "where: { id: jobId }"],
  ],
  [
    "An unknown part is refused",
    "refused-by-hand",
    "unknown part MW-9999X is refused",
    [PICK, "sku !== undefined && !PART_SKUS.includes(sku)", "false"],
  ],
  [
    "A closed job is refused",
    "refused-by-hand",
    "a closed job is refused",
    [PICK, "if (!job.isOpen)", "if (false)"],
  ],
  [
    "A job closed meanwhile is refused",
    "refused-by-hand",
    "closed while the price is read",
    [PICK, 'AND "isOpen"\n', "\n"],
  ],
  [
    "Pressing twice makes one request",
    "pressing-twice-makes-one",
    "at the same moment: one request",
    [
      OFFER_TABLES,
      'CREATE UNIQUE INDEX "PartRequest_one',
      'CREATE INDEX "PartRequest_one',
    ],
    [PICK, ONE_OPEN, "ON CONFLICT"],
  ],
  [
    "The database lets only OPEN requests block",
    "only-an-open-request-blocks",
    "a stopped request does not block",
    [OFFER_TABLES, OVER, ""],
    [PICK, ONE_OPEN, "ON CONFLICT"],
  ],
  [
    "The app lets only OPEN requests block",
    "only-an-open-request-blocks",
    "test ran",
    [
      PICK,
      `  status: {
    notIn: [
      "stopped",
      "withdrawn",
      "removed",
      "ordered",
      "declined",
      "expired",
    ],
  },
`,
      "",
    ],
  ],
  [
    "A job with requests cannot be deleted",
    "only-an-open-request-blocks",
    "refuses to delete a job",
    [REQUESTS, "ON DELETE RESTRICT", "ON DELETE CASCADE"],
  ],
  [
    "The database refuses an unknown status",
    "only-an-open-request-blocks",
    "refuses an unknown status",
    [
      DECIDE_TABLES,
      `CHECK ("status" IN ('started', 'sent', 'declined', 'expired', 'waiting', 'ordering', 'ordered', 'needs_person', 'stopped', 'withdrawn', 'removed'))`,
      "CHECK (true)",
    ],
  ],
  [
    "The database refuses a price of 0",
    "only-an-open-request-blocks",
    "refuses a price of 0",
    [REQUESTS, 'CHECK ("priceCents" > 0)', "CHECK (true)"],
  ],
  [
    "The button's code is signed",
    "button-belongs-to-this-person",
    "a made-up code",
    [
      CODE,
      "if (!isSigned(secret, signed(button, body), signature)) return null;",
      "",
    ],
  ],
  [
    "The button belongs to one person",
    "button-belongs-to-this-person",
    "another person's code",
    [
      PICK,
      "{ who: person.customerId, jobId: job.id, sku }",
      "{ jobId: job.id, sku }",
    ],
  ],
  [
    "The button belongs to one job",
    "button-belongs-to-this-person",
    "another job's code",
    [
      PICK,
      "{ who: person.customerId, jobId: job.id, sku }",
      "{ who: person.customerId, sku }",
    ],
  ],
  [
    "The button belongs to one part",
    "button-belongs-to-this-person",
    "another part's code",
    [
      PICK,
      "{ who: person.customerId, jobId: job.id, sku }",
      "{ who: person.customerId, jobId: job.id }",
    ],
  ],
  [
    "Another website cannot press the button",
    "button-belongs-to-this-person",
    "a press from another website",
    [CODE, 'if (from && from !== "same-origin") return null;', ""],
  ],
  [
    "The button stops after 30 minutes",
    "button-stops-after-30-minutes",
    "with the same price: nothing is saved",
    [CODE, "now >= press.until", "false"],
  ],
  [
    "No answer from Shopify is never an empty list",
    "shopify-does-not-answer",
    "no parts at all is never an empty list",
    [
      PARTS,
      "if (!parts.length && skus.length > 1) throw new PartsNotRead();",
      "",
    ],
  ],
  [
    "No answer from Shopify is said",
    "shopify-does-not-answer",
    "no connection: the list says so",
    [PICK, "<h1>Shopify could not be read</h1>", "<h1>Pick a part</h1>"],
  ],
  [
    "A missing part is said",
    "shopify-does-not-answer",
    "a missing part is said",
    [PICK, "${missing ? `", "${false ? `"],
  ],
  [
    "Pictures come only from Shopify",
    "pictures-from-shopify",
    "pictures may only come from Shopify",
    [PARTS, 'startsWith("https://cdn.shopify.com/")', 'startsWith("https://")'],
  ],
  [
    "Large amounts have commas",
    "large-amounts-and-closed-jobs",
    "amounts have commas",
    ["app/page-text.mjs", '"$&,"', '"$&"'],
  ],
  [
    "Closed jobs are not in the list",
    "large-amounts-and-closed-jobs",
    "a closed job is not in the list",
    [PAGES, "where: { shopId, isOpen: !isClosedList }", "where: { shopId }"],
  ],
  [
    "The link counts only this shop's closed jobs",
    "large-amounts-and-closed-jobs",
    "a closed job is not in the list",
    [PAGES, "where: { shopId, isOpen: false }", "where: { isOpen: false }"],
  ],
  [
    "The shop system says that the address may be old",
    "shop-system-says-old-address",
    "without a clear answer",
    [SYSTEM, "Its public address may be old. ", ""],
  ],
  [
    "The refresh does not ask Shopify",
    "refresh-keeps-the-choice",
    "the refresh does not ask Shopify",
    [SHELL, "fetch(check || location.href", "fetch(location.href"],
  ],
  [
    "The refresh keeps the choice",
    "refresh-keeps-the-choice",
    "does not touch the choice",
    [SHELL, "next.dataset.same !== main().dataset.same", "true"],
  ],
  [
    "Without an answer the choice is hidden",
    "refresh-keeps-the-choice",
    "no answer from the store: hidden",
    [SHELL, "if (check) hide(true);", "if (check) hide(false);"],
  ],
  [
    "The choice goes away for another person",
    "refresh-keeps-the-choice",
    "another person of the same shop",
    [
      PICK,
      "[person.customerId, person.shopId, person.role, job.id]",
      "[job.id]",
    ],
  ],
  [
    "When Shopify is down, only a person asks again",
    "list-refresh-does-not-ask-shopify",
    "only a person asks again",
    [
      PICK,
      "Read again</a></p>`,\n    options,",
      "Read again</a></p>`,\n    {},",
    ],
  ],
  [
    "A tablet shows two columns",
    "phone-and-tablet",
    "tablet: the list has 2 column(s)",
    [SHELL, ".two { grid-template-columns: repeat(2, minmax(0, 1fr)); }", ""],
  ],
  [
    "Clearing keeps the job of a request being ordered",
    "clear-jobs-with-requests",
    'a request that is "ordering" keeps its job',
    [CLEAR, "for (const { jobId } of sent) used.add(jobId);", ""],
  ],
  [
    "Clearing finds an order by its foreign key",
    "clear-jobs-with-requests",
    "a foreign key: a request with an order",
    [CLEAR, `, '"PartRequest"'::regclass)`, ")"],
  ],
  [
    "Clearing finds an order by its partRequestId",
    "clear-jobs-with-requests",
    "a column with no foreign key: a request with an order",
    [CLEAR, "IN ('jobId', 'partRequestId')", "IN ('jobId')"],
  ],
  [
    "Clearing deletes only the requests it showed",
    "clear-jobs-with-requests",
    "a request added while it asks",
    [CLEAR, "if (gone !== requests)", "if (false)"],
  ],
];

// The same, for m2-slice-3-offline.mjs.
// Leaves out the reservation, as before case D.
const NO_RESERVATION = [
  STEPS,
  "const hold = await holdPart();",
  "const hold = { before: (await stockAtChosen()).levels };",
];
const COMPLETING_SAVED_TOO_LATE = [
  STEPS,
  'await save({ status: "completing", stockBefore: hold.before });\n    const refused = await sendComplete();',
  'const refused = await sendComplete();\n    await save({ status: "completing", stockBefore: hold.before });',
];
const BREAKS_3 = [
  [
    "The yes is saved once, with one order",
    "two-yeses-make-one",
    "one saved yes and one order row",
    [
      OFFERS,
      'id: requestId, jobId, status: "started" }',
      "id: requestId, jobId }",
    ],
    [
      YES_TABLES,
      'PRIMARY KEY ("partRequestId")',
      'PRIMARY KEY ("partRequestId", "customerId", "saidAt")',
    ],
    [
      YES_TABLES,
      'CREATE UNIQUE INDEX "OrderRequest_part',
      'CREATE INDEX "OrderRequest_part',
    ],
    // Since M3 a yes is a result too, and only one of each kind is allowed.
    [
      RESULT_TABLES,
      'CREATE UNIQUE INDEX "ShopResult_partRequestId_outcome',
      'CREATE INDEX "ShopResult_partRequestId_outcome',
    ],
  ],
  [
    "A mechanic sees no yes button",
    "refused-by-hand",
    "only an advisor sees the yes button",
    [ASKED, "canChange && isAdvisor(person)", "canChange"],
  ],
  [
    "A mechanic is refused by hand",
    "refused-by-hand",
    "a mechanic who opens the yes page is refused",
    [ASKED, 'if (action === "yes" && !isAdvisor(person))', "if (false)"],
  ],
  [
    "Only a name on this shop's list",
    "refused-by-hand",
    "refused: another shop's name",
    [ASKED, "if (!isOnList) return notAllowed(draw);", ""],
  ],
  [
    "The yes belongs to one login",
    "refused-by-hand",
    "refused: another advisor's code",
    [
      ASKED,
      '    YES,\n    String(form?.get("code") ?? ""),\n    { who: person.customerId, ',
      '    YES,\n    String(form?.get("code") ?? ""),\n    { ',
    ],
  ],
  [
    "The yes belongs to one request",
    "refused-by-hand",
    "refused: the code of another request",
    [
      ASKED,
      '    YES,\n    String(form?.get("code") ?? ""),\n    { who: person.customerId, jobId: job.id, requestId: found.id }',
      '    YES,\n    String(form?.get("code") ?? ""),\n    { who: person.customerId }',
    ],
  ],
  [
    "A code is for one button only",
    "refused-by-hand",
    "refused: the code of the remove button",
    [CODE, "`${button}.${body}`", '`${button && "any"}.${body}`'],
  ],
  [
    "A request belongs to its own job",
    "refused-by-hand",
    "refused: at another job's address",
    [
      ASKED,
      "where: { id: requestId, jobId: job.id }",
      "where: { id: requestId }",
    ],
  ],
  [
    "The yes page says that it is not the car owner's price",
    "a-yes-makes-each-shops-own-order",
    "whose price it is",
    [
      ASKED,
      'priceRows([["Your shop\'s price", showMoney(found.priceCents), NOT_OWNERS]])',
      'priceRows([["Your shop\'s price", showMoney(found.priceCents)]])',
    ],
  ],
  [
    "No yes button after the price changed",
    "no-button-without-the-same-price",
    "higher: no button",
    [ASKED, "if (part.priceCents !== found.priceCents)", "if (false)"],
  ],
  [
    "A shop with no contact can't order",
    "no-button-without-the-same-price",
    "a shop with no contact can't order",
    [
      ASKED,
      " || !person.shop.companyContactId) return notAllowed",
      ") return notAllowed",
    ],
  ],
  [
    "The yes button stops after 30 minutes",
    "no-button-without-the-same-price",
    "after 30 minutes the yes button",
    [
      ASKED,
      "if (pressed.isTooOld)\n    return yesForm",
      "if (false)\n    return yesForm",
    ],
  ],
  [
    "The remove button stops after 30 minutes",
    "no-button-without-the-same-price",
    "after 30 minutes the remove button",
    [
      ASKED,
      "if (pressed.isTooOld)\n    return removeForm",
      "if (false)\n    return removeForm",
    ],
  ],
  [
    "Only the login that asked, or an advisor, can remove",
    "removing-a-part",
    "see Remove; others don't",
    [
      YES,
      "isAdvisor(person) || request.requestedBy === person.customerId",
      "Boolean(person && request)",
    ],
  ],
  [
    "Removing asks once",
    "removing-a-part",
    "it asks once",
    [
      ASKED,
      "return isPress ? pressRemove(draw) : removeForm(draw);",
      "return pressRemove(draw);",
    ],
  ],
  [
    "A removed row says who and when",
    "removing-a-part",
    "the row stays, with who and when",
    [
      YES,
      '        status: "removed",\n        removedBy: person.customerId,\n        removedAt: new Date(),',
      '        status: "withdrawn",',
    ],
  ],
  [
    "The database refuses a removed row without who",
    "removing-a-part",
    "the database refuses a removed row",
    [
      YES_TABLES,
      'CHECK (("status" = \'removed\') = ("removedBy" IS NOT NULL AND "removedAt" IS NOT NULL))',
      "CHECK (true)",
    ],
  ],
  [
    "After the yes it can't be removed, even by hand",
    "removing-a-part",
    "it can't be removed, even by hand",
    [ASKED, "if (!OPEN_FOR[action].includes(found.status))", "if (false)"],
    [YES, '        status: { in: ["started", "sent"] },\n', ""],
  ],
  [
    "A removal never wins over a yes",
    "yes-or-remove-at-the-same-moment",
    "only one of the two counts",
    [YES, '        status: { in: ["started", "sent"] },\n', ""],
  ],
  [
    "A yes never wins over a removal",
    "yes-or-remove-at-the-same-moment",
    "only one of the two counts",
    [
      OFFERS,
      'id: requestId, jobId, status: "started" }',
      "id: requestId, jobId }",
    ],
    [
      YES_TABLES,
      'CHECK (("status" = \'removed\') = ("removedBy" IS NOT NULL AND "removedAt" IS NOT NULL))',
      "CHECK (true)",
    ],
  ],
  [
    "A closed job has no buttons",
    "closed-jobs",
    "a request that is left on a closed job has no buttons",
    [ASKED, "job.isOpen && WAITING", "WAITING"],
  ],
  [
    "A job closed at the same moment takes no yes",
    "closed-jobs",
    "closed at the same moment: no yes",
    [OFFERS, ' AND "isOpen"\n', "\n"],
  ],
  [
    "Each shop has its own payment terms",
    "a-yes-makes-each-shops-own-order",
    "Shopify has exactly 2",
    [STEPS, "terms.dueInDays > 0", "terms.dueInDays === 30"],
  ],
  [
    "Each shop has its own address",
    "a-yes-makes-each-shops-own-order",
    "Tin Lantern Garage: its own location",
    [
      STEPS,
      "toMailingAddress(place.billingAddress)",
      '{ address1: "12 Cedar St" }',
    ],
  ],
  [
    "The order says which car",
    "a-yes-makes-each-shops-own-order",
    "the repair order and the car",
    [STEPS, "`${poNumber}, ${vehicle}`", '`${poNumber}${vehicle && ""}`'],
  ],
  [
    "The page answers before the order is made",
    "a-yes-makes-each-shops-own-order",
    "the page answers before",
    [ASKED, "draw.startOrder(order);", "await draw.startOrder(order);"],
    [
      RUNNER,
      "running.set(id, work);",
      "running.set(id, work);\n    return work;",
    ],
  ],
  [
    "The order starts right after the yes",
    "a-yes-makes-each-shops-own-order",
    "both orders finish",
    [ASKED, "draw.startOrder(order);", ""],
  ],
  [
    "The job is told how its order ended",
    "a-yes-makes-each-shops-own-order",
    "the job shows the order number",
    [STEPS, "await tellPartRequest(tx, { ...row, ...data });", ""],
  ],
  [
    "The helper continues an order after a restart",
    "killed-saved-drafted",
    "it finishes by itself",
    [RUNNER, "orders.forEach(start);", ""],
  ],
  [
    "The part is reserved before it is ordered",
    "the-website-cannot-sell-a-reserved-part",
    "it is reserved before the order is sent",
    NO_RESERVATION,
    [STEPS, "await decide(hold);", ""],
  ],
  [
    "The reservation is for 5 minutes",
    "the-website-cannot-sell-a-reserved-part",
    "for 5 minutes",
    [STEPS, "hold: 5 * 60 * SECOND", "hold: 60 * 60 * SECOND"],
  ],
  [
    "Where the reservation landed decides",
    "sold-just-before-the-reservation-lands-at-north",
    "Millrace North has the reservation: nothing is ordered",
    [STEPS, "reservedAt.id === chosen.id ? left >= 0 : left >= 1", "left >= 0"],
  ],
  [
    "The chosen location must really still have the part",
    "sold-just-before-the-reservation-lands-at-main",
    "Millrace Main has the reservation: nothing is ordered",
    [STEPS, "if (!isOurs)", "if (false)"],
  ],
  [
    "It never claims that nothing was ordered after a complete",
    "never-says-nothing-was-ordered-after-a-complete",
    "it does not claim that nothing was ordered",
    [STEPS, "mayBeOrdered(row) ? why :", "false ? why :"],
  ],
  [
    "Any other change needs a person",
    "a-sale-at-the-moment-of-reserving",
    "whose change it was is not clear",
    [
      STEPS,
      "const reservedAt = isSettled && whereReserved(before, levels);",
      "const reservedAt = chosen;",
    ],
  ],
  [
    "A reservation is free again when a person must look",
    "a-sale-at-the-moment-of-reserving",
    "the part is free again",
    [STEPS, "if (row.reservedUntil && !mayBeOrdered(row)) {", "if (false) {"],
  ],
  [
    "A dead server's reservation is not someone else's sale",
    "a-reservation-of-a-stopped-server",
    "our own reservation was not taken for a sale",
    [
      STEPS,
      "if (row.reservedUntil) await clearReservation();\n    if ((await stock",
      "if ((await stock",
    ],
  ],
  [
    "It waits until the reservation ends by itself",
    "a-reservation-of-a-stopped-server",
    "our own reservation was not taken for a sale",
    [STEPS, "if (!isGone && mayWait) {", "if (false) {"],
  ],
  [
    "The reservation is saved before it is asked for",
    "a-reservation-of-a-stopped-server",
    "our own reservation was not taken for a sale",
    [STEPS, "await save({ reservedUntil, stockFree: before });", ""],
    [
      STEPS,
      "return { before, reservedUntil, isSettled",
      "await save({ reservedUntil, stockFree: before });\n    return { before, reservedUntil, isSettled",
    ],
  ],
  [
    "A stop removes the reservation before the draft",
    "stopping-lets-go-of-the-part-first-when-the-price-changes",
    "first the reservation goes, then the draft",
    [
      STEPS,
      "if (row.reservedUntil) await clearReservation();\n        const drafts",
      "const drafts",
    ],
  ],
  [
    "A kept draft's reservation is removed too",
    "a-stopped-request-and-its-draft",
    "and its reservation is removed",
    [
      STEPS,
      "if (row.reservedUntil) await clearReservation();\n      } catch",
      "} catch",
    ],
  ],
  [
    "The price is checked again after reserving",
    "stopping-lets-go-of-the-part-first-when-the-price-changes",
    "it stops with the reason",
    [STEPS, "checkDraft(draft, await readBuyer());", ""],
  ],
  [
    "Completing is saved before it is sent: killed after the answer",
    "killed-after-completedraft",
    "ordered: ",
    COMPLETING_SAVED_TOO_LATE,
  ],
  [
    "Completing is saved before it is sent: killed before the answer",
    "killed-while-shopify-works-ordered-after-the-next-program-looks",
    "the job says ordered",
    COMPLETING_SAVED_TOO_LATE,
  ],
  [
    "The start and the helper never both work on an order",
    "start-and-helper-never-do-a-step-twice",
    "one program took the turn",
    [
      STEPS,
      "      AND \"aliveAt\" < clock_timestamp() - ${limits.takeover} * interval '1 millisecond'\n",
      "",
    ],
  ],
  [
    "Only signed questions continue orders",
    "only-the-helper-may-continue-orders",
    "refused: no signature",
    [RUNNER, "if (!isOurs)", "if (false)"],
  ],
  [
    "An old question of the helper is refused",
    "only-the-helper-may-continue-orders",
    "refused: two minutes old",
    [RUNNER, "Math.abs(now() - Number(time)) < LASTS_MS", "now() > 0"],
  ],
  [
    "The app leaves M0's old rows alone",
    "only-the-helper-may-continue-orders",
    "M0's old row is not touched",
    [STEPS, '            AND "companyLocationId" IS NOT NULL\n', ""],
  ],
  [
    "One turn per part, for all shops",
    "last-part-for-two-shops",
    // Not who gets it: the reservation can make that right by luck.
    "meanwhile nothing is sent to Shopify for the second shop",
    [
      ORDER_TABLES,
      'CREATE UNIQUE INDEX "OrderRequest_one_turn',
      'CREATE INDEX "OrderRequest_one_turn',
    ],
    [
      STEPS,
      '        AND NOT EXISTS (\n          SELECT 1 FROM "OrderRequest"\n          WHERE "shop" = ${shop} AND "variantId" = ${variantId} AND "holdsTurn")\n',
      "",
    ],
    [
      STEPS,
      "holdsTurn: true },\n    });\n    if (holder &&",
      "holdsTurn: true, id },\n    });\n    if (holder &&",
    ],
  ],
  [
    "Another price stops the order",
    "the-price-and-stock-are-checked-before-ordering",
    "a higher price: it stops",
    [STEPS, "if (now === row.priceCents * 100) return;", "if (now) return;"],
  ],
  [
    "Unknown stock stops the order",
    "the-price-and-stock-are-checked-before-ordering",
    "unknown stock: it stops",
    [SHOPIFY, "if (!item.tracked)", "if (false)"],
  ],
  [
    "The contact must be allowed to order",
    "the-price-and-stock-are-checked-before-ordering",
    "a contact with no role",
    [
      STEPS,
      " ||\n      !mayOrderAt(contact.roleAssignments?.nodes, place.id)",
      "",
    ],
  ],
  [
    "Setting up refuses a contact who may not order",
    "names-and-contacts-script",
    "refused: a contact who may not order",
    ["scripts/m2-people.mjs", "if (!contact.mayOrder)", "if (false)"],
  ],
  [
    "The price is checked on the draft too",
    "a-stopped-request-and-its-draft",
    "the draft has another price",
    [STEPS, "checkPrice(line.originalUnitPriceSet?.shopMoney.amount);", ""],
    [
      STEPS,
      "checkPrice(line.approximateDiscountedUnitPriceSet?.shopMoney.amount);",
      "",
    ],
  ],
  [
    "A stopped request's draft is deleted",
    "a-stopped-request-and-its-draft",
    "stopped before any complete",
    [STEPS, "for (const draftId of drafts) {", "for (const draftId of []) {"],
  ],
  [
    "Another program deletes the draft after a crash",
    "a-stopped-request-and-its-draft",
    "killed before the delete",
    [
      RUNNER,
      '{ status: { in: ["sold_out", "failed"] }, holdsTurn: true },',
      "",
    ],
  ],
  [
    "The draft is kept once a complete was sent",
    "a-stopped-request-and-its-draft",
    "a complete was sent: the draft is kept",
    [STEPS, "if (mayBeOrdered(row)) {\n      note", "if (false) {\n      note"],
  ],
  [
    "A failed delete is said",
    "a-stopped-request-and-its-draft",
    "the delete fails",
    [STEPS, "if (left)\n            note", "if (false)\n            note"],
  ],
  [
    "A draft that someone completed needs a person",
    "a-stopped-request-and-its-draft",
    "someone else completed it",
    [STEPS, "if (left?.order) {", "if (false) {"],
  ],
  [
    '"Processing" is not a refusal',
    "another-staff-member-is-processing",
    "it waited, and found the order",
    [
      STEPS,
      'if (/another staff member|process/i.test(refused ?? "")) {',
      "if (false) {",
    ],
  ],
  [
    "A website sale next to it is no fault",
    "a-website-sale-at-the-same-moment",
    "a website sale next to it is no problem",
    [
      STEPS,
      "now?.available <= before.available - 1",
      "now?.available === before.available - 1",
    ],
    [
      STEPS,
      "now?.committed >= before.committed + 1",
      "now?.committed === before.committed + 1",
    ],
    [
      STEPS,
      "      isShown,\n",
      "      (levels) => isShown(levels) && at(levels).available > at(row.stockBefore).available - 2,\n",
    ],
  ],
  [
    "Stock below zero needs a person",
    "sold-twice-needs-a-person",
    "the last part was sold twice",
    [STEPS, "if (at(levels).available < 0)", "if (false)"],
  ],
  [
    "Waiting for a person is said",
    "sold-twice-needs-a-person",
    "the next order of this part waits",
    [ASKED, "(await isHeldUp(db, order))", "false"],
  ],
  [
    "The release script tells the job",
    "sold-twice-needs-a-person",
    "released: the job shows its order",
    [
      "scripts/one-order-release.mjs",
      "    await tellPartRequest(tx, { ...row, ...end });\n",
      "",
    ],
  ],
  [
    "The release script reads the right part's stock",
    "sold-twice-needs-a-person",
    "released: the job shows its order",
    [
      "scripts/one-order-release.mjs",
      "readStock(gql, row.variantId)",
      'readStock(gql, "gid://shopify/ProductVariant/102")',
    ],
  ],
  [
    "After ten tries it ends",
    "shopify-can-not-be-reached",
    "both end",
    [STEPS, "const MOST_ATTEMPTS = 10;", "const MOST_ATTEMPTS = 1e6;"],
  ],
  [
    "After a complete, no answer needs a person",
    "shopify-can-not-be-reached",
    "a complete may have been sent",
    [
      STEPS,
      '        : mayBeOrdered(row)\n          ? new Finish(\n              "needs_person",\n              `It is not known',
      '        : false\n          ? new Finish(\n              "needs_person",\n              `It is not known',
    ],
  ],
  [
    "A second customer or shop in the address is refused",
    "a-name-twice-in-the-address-is-refused",
    "refused: a second customer after",
    [
      "scripts/m2-offline-kit.mjs",
      "      ...(await checkProxy(request)),\n",
      "",
    ],
  ],
  [
    "The refresh keeps the chosen name",
    "by-hand-in-a-browser",
    "the name is still chosen",
    [
      ASKED,
      "const options = { check: `${place}?check=1`, same };",
      "const options = {};",
    ],
  ],
];

const BREAKS_4 = [
  [
    "The result is saved in the step that ends the request",
    "killed-after-saving-ordered",
    "its result is saved, or neither",
    [
      STEPS,
      "if (count === 1) return saveResult(tx, row, status);",
      "if (count === 1) return;",
    ],
    [
      STEPS,
      'if (ends) await step("ended");',
      'if (ends) await step("ended");\n    if (ends && row.partRequestId) await saveResult(db, row, "ordered");',
    ],
  ],
  [
    "New words for the person are no new result",
    "new-words-are-no-new-result",
    "there is still one result",
    [STEPS, ", not: status }", " }"],
    [
      RESULT_TABLES,
      'CREATE UNIQUE INDEX "ShopResult_partRequestId_outcome_key"',
      'CREATE INDEX "ShopResult_partRequestId_outcome_key"',
    ],
  ],
  [
    "A shop gets only its own results",
    "only-the-right-shop-may-ask",
    "gets the shop's own result",
    [RESULTS, ": { shopId, receivedAt: null },", ": { receivedAt: null },"],
  ],
  [
    "A shop confirms only its own results",
    "only-the-right-shop-may-ask",
    "one shop can't confirm another shop's result",
    [
      RESULTS,
      "where: { id: { in: ask.got }, shopId, receivedAt: null },",
      "where: { id: { in: ask.got }, receivedAt: null },",
    ],
  ],
  [
    "A question needs the right signature",
    "only-the-right-shop-may-ask",
    "refused: wrong secret",
    [
      RESULTS,
      'if (!isSigned(secret, askText(text), request.headers.get("X-Signature")))',
      "if (false)",
    ],
  ],
  [
    "A question names the shop that signed it",
    "only-the-right-shop-may-ask",
    "refused: asked as Tin Lantern, but it says Cedar",
    [RESULTS, "if (ask && ask.shopId !== shopId)", "if (false)"],
  ],
  [
    "An old question is refused",
    "only-the-right-shop-may-ask",
    "refused: ten minutes old",
    [RESULTS, "if (Math.abs(now() - ask.time) > LASTS_MS)", "if (false)"],
  ],
  [
    "A signature for a job is no signature for a question",
    "only-the-right-shop-may-ask",
    "refused: signed like a job",
    [SIGNING, "(body) => `ask-results.${body}`", "(body) => body"],
  ],
  [
    "The shop system checks the signature of an answer",
    "only-the-apps-own-answer-counts",
    "thrown away: no signature",
    [
      SYSTEM,
      'answerText(text),\n      response.headers.get("X-Signature"),\n    )\n  )',
      'answerText(text),\n      response.headers.get("X-Signature"),\n    ) &&\n    false\n  )',
    ],
  ],
  [
    "An old answer can't be played again",
    "only-the-apps-own-answer-counts",
    "thrown away: an old answer, played again",
    [SYSTEM, "answer?.askNumber !== askNumber || ", ""],
  ],
  [
    "An answer is for the shop that asked",
    "only-the-apps-own-answer-counts",
    "thrown away: for the other shop",
    [
      SYSTEM,
      "answer?.askNumber !== askNumber || answer.shopId !== shopId",
      "answer?.askNumber !== askNumber",
    ],
  ],
  [
    "A result that is not clear is thrown away",
    "only-the-apps-own-answer-counts",
    "thrown away: a result with an unknown outcome",
    [SYSTEM, "!answer.results.every(isResult)", "false"],
  ],
  [
    "A result is sent until it is confirmed",
    "off-lost-and-twice",
    "sent again with the same number",
    [
      RESULTS,
      "const { _max } =",
      "await db.shopResult.updateMany({ where: { id: { in: waiting.map((r) => r.id) } }, data: { receivedAt: new Date() } });\n    const { _max } =",
    ],
  ],
  [
    "A result is in the file before it is confirmed",
    "saved-there-before-it-is-confirmed",
    "is not confirmed",
    [
      SYSTEM,
      "  writeState(next);\n  state = next;",
      "  state = next;\n  writeState(next);",
    ],
  ],
  [
    "Receiving a result twice changes nothing",
    "off-lost-and-twice",
    "received twice",
    [SYSTEM, "!known.has(r.resultNumber)", "known"],
  ],
  [
    "The job says that a result was not sent yet",
    "each-result-reaches-its-own-shop",
    "the job says it was not sent",
    [ASKED, '? "Not sent to your shop system yet."', '? ""'],
  ],
  [
    "Requests from before say nothing about sending",
    "requests-from-before-say-nothing",
    "nothing about sending",
    [
      ASKED,
      "request.results.some((r) => !r.receivedAt)",
      "!request.results.some((r) => r.receivedAt)",
    ],
  ],
  [
    "Shopify's own words are never sent",
    "reasons-are-from-a-fixed-list",
    "The parts store did not accept the order.",
    [
      RESULTS,
      ': Object.hasOwn(REASONS, row.reasonCode ?? "")',
      ': row.message ? row.message : Object.hasOwn(REASONS, row.reasonCode ?? "")',
    ],
  ],
  [
    "A message has nothing from the parts store",
    "each-result-reaches-its-own-shop",
    "nothing from the parts store",
    [
      RESULTS,
      "    quantity: 1,\n    ...(",
      "    quantity: 1,\n    location: row.locationName,\n    ...(",
    ],
  ],
  [
    "A request that needs a person gets no order number",
    "each-result-reaches-its-own-shop",
    "has these fields and no others",
    [RESULTS, '...(outcome === "ordered"', '...(outcome !== "stopped"'],
  ],
  [
    "Closing a job withdraws what has no yes",
    "closing-a-job-withdraws",
    "without a yes: withdrawn",
    [MESSAGES, 'if (rows[0] && m.status === "closed")', "if (false)"],
  ],
  [
    "Closing a job never touches a yes",
    "closing-and-a-yes-at-the-same-moment",
    "a yes that was first stays",
    [
      MESSAGES,
      'where: { jobId: rows[0].id, status: { in: ["started", "sent"] } },',
      "where: { jobId: rows[0].id },",
    ],
  ],
  [
    "An older message withdraws nothing",
    "closing-a-job-withdraws",
    "an older message that closes the job withdraws nothing",
    [
      MESSAGES,
      'if (rows[0] && m.status === "closed")',
      'if (m.status === "closed")',
    ],
    [
      MESSAGES,
      'where: { jobId: rows[0].id, status: { in: ["started", "sent"] } },',
      'where: { job: { shopId, repairOrderNumber: m.repairOrderNumber }, status: "started" },',
    ],
  ],
  [
    "Jobs that are closed already are treated the same",
    "the-tables-of-today",
    "only a request without a yes on a closed job is withdrawn",
    [
      RESULT_TABLES,
      "WHERE \"status\" = 'started'\n  AND",
      "WHERE false\n  AND",
    ],
  ],
  [
    "A release sends the order number",
    "a-person-releases-it",
    "released with an order",
    [
      "scripts/one-order-release.mjs",
      "{ ...row, ...end }",
      "{ ...row, ...end, orderName: null }",
    ],
  ],
  [
    "The newest result of a request counts",
    "a-person-releases-it",
    "released with an order",
    [SYSTEM, "else part.end = r;", "else part.end ??= r;"],
  ],
  [
    "A lost or damaged file is said",
    "the-shop-systems-file",
    "it says the file was damaged",
    [SYSTEM, "startedEmpty: { at, why },", "startedEmpty: null,"],
  ],
  [
    "A damaged file is kept",
    "the-shop-systems-file",
    "the damaged file is kept",
    [SYSTEM, "fs.renameSync(STATE_FILE, kept);", ""],
  ],
  [
    "After a loss, the app's last change number counts",
    "the-shop-systems-file",
    "the next message is newer than the app's last one",
    [
      SYSTEM,
      "next.changeNumber = Math.max(next.changeNumber, answer.lastChangeNumber);",
      "",
    ],
  ],
  [
    "After a loss, no number is guessed",
    "the-shop-systems-file",
    "nothing is sent with a guessed number",
    [SYSTEM, "mustAsk: SHOPS.map(({ id }) => id),", "mustAsk: [],"],
  ],
  [
    "The file from before slice 4 is still read",
    "the-file-of-slice-1",
    "today's file is read",
    [SYSTEM, "if (old) return old;", ""],
  ],
  [
    "Clearing keeps every job with a result",
    "clearing-jobs-with-results",
    "every job with a result is kept",
    [CLEAR, "for (const { id } of rows) used.add(id);", "void rows;"],
  ],
  [
    "Clearing says what still waits",
    "clearing-jobs-with-results",
    "how many results still wait",
    [CLEAR, "    if (waiting)\n", "    if (false)\n"],
  ],
  [
    "No secret is shown",
    "no-secret-anywhere",
    "no secret is in a page",
    [
      SYSTEM,
      "nJobs and results: ",
      "nJobs and results: ${JSON.stringify(secrets)} ",
    ],
  ],
  [
    "New results appear by themselves",
    "by-hand-in-a-browser",
    "a result appears by itself",
    [SYSTEM, 'http-equiv="refresh"', 'name="refresh"'],
  ],
  [
    "Enough left: the order goes on",
    "stock-a-sale-with-2-left",
    "it is ordered, once",
    [STEPS, "const ENOUGH_IF_UNCLEAR = 2;", "const ENOUGH_IF_UNCLEAR = 3;"],
  ],
  [
    "Not clear, and 1 left: a person must look",
    "stock-a-sale-with-1-left",
    "a person must look",
    [STEPS, "const ENOUGH_IF_UNCLEAR = 2;", "const ENOUGH_IF_UNCLEAR = 1;"],
  ],
  [
    "Clear: the last part can still be ordered",
    "stock-clear-and-the-last-part",
    "it is ordered, once",
    [
      STEPS,
      "? left >= 0 : left >= 1",
      "? left >= ENOUGH_IF_UNCLEAR : left >= 1",
    ],
  ],
  [
    "The reservation must be in the numbers",
    "stock-more-arrived-but-the-reservation-never-showed",
    "a person must look",
    [STEPS, "if (!isShown)", "if (false)"],
  ],
  [
    "A busy store does not stop an order",
    "stock-that-keeps-changing-with-plenty-left",
    "a busy store does not stop the order",
    [
      STEPS,
      "if (!isSettled) log(",
      'if (!isSettled) throw unsure("It kept changing.");\n    if (false) log(',
    ],
  ],
  [
    "Stock that keeps changing is never clear",
    "stock-that-keeps-changing-with-few-left",
    "a person must look",
    [
      STEPS,
      "isSettled && whereReserved(before, levels)",
      "whereReserved(before, levels)",
    ],
  ],
];

// Rules of the shared order steps that M0's tests check, with case D.
const BREAKS_M0 = [
  [
    "A reservation that ran out orders nothing",
    "checkout-d1-reservation-ran-out",
    "says so",
    [
      STEPS,
      "if (Date.now() > reservedUntil.getTime() - limits.settle)",
      "if (false)",
    ],
  ],
  [
    "The stock must stay the same for a while",
    "reserve-sale-same-moment-sale-shows-first",
    "needs a person",
    [
      STEPS,
      "now !== free && Date.now() - sameSince >= limits.settle",
      "now !== free",
    ],
  ],
  [
    "A reservation that never shows is said",
    "checkout-d2-reservation-never-shows",
    "says so",
    [STEPS, "if (last === free)", "if (false)"],
  ],
  [
    "The app waits for a slow reservation",
    "reserve-shows-late",
    "it waited, and ordered",
    [STEPS, "now !== free && Date.now()", "Date.now()"],
  ],
  [
    "A late order is found before a second complete",
    "complete-takes-effect-late",
    "no second complete",
    [STEPS, "if (late) return saveOrder(late);", ""],
  ],
  [
    "A frozen helper ends when its parent is gone",
    "checkout-killed-while-frozen",
    "the frozen app ended",
    [
      "scripts/test-faults.mjs",
      "if (process.ppid !== parent) process.exit(1);",
      "",
    ],
  ],
];

const ALL = [
  ...BREAKS.map((item) => ["1", ...item]),
  ...BREAKS_2.map((item) => ["2", ...item]),
  ...BREAKS_3.map((item) => ["3", ...item]),
  ...BREAKS_4.map((item) => ["4", ...item]),
]
  .filter(([slice]) => !SLICE || slice === SLICE)
  .map(([slice, ...item]) => [`scripts/m2-slice-${slice}-offline.mjs`, ...item])
  .concat(
    !SLICE || SLICE === "3"
      ? BREAKS_M0.map((item) => ["scripts/one-order-offline.mjs", ...item])
      : [],
  )
  .concat(
    !SLICE || SLICE === "m3"
      ? BREAKS_M3.map((item) => ["scripts/m3-slice-1-offline.mjs", ...item])
      : [],
  )
  .concat(
    !SLICE || SLICE === "m3-2"
      ? BREAKS_M3_2.map((item) => ["scripts/m3-slice-2-offline.mjs", ...item])
      : [],
  )
  .concat(
    !SLICE || SLICE === "m3-3"
      ? BREAKS_M3_3.map((item) => ["scripts/m3-slice-3-offline.mjs", ...item])
      : [],
  )
  .concat(
    !SLICE || SLICE === "look"
      ? BREAKS_LOOK.map((item) => ["scripts/new-look-offline.mjs", ...item])
      : [],
  );

// Every rule must still be in the code, exactly once, before anything runs.
for (const [, rule, , , ...changes] of ALL)
  for (const [file, from] of changes)
    if (
      fs
        .readFileSync(path.join(ROOT, file), "utf8")
        .replace(/\r\n/g, "\n")
        .split(from).length !== 2
    ) {
      console.log(`"${rule}": this is not exactly once in ${file}: ${from}`);
      process.exitCode = 1;
    }
if (process.exitCode) process.exit();

function copyWithBreak(changes) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "m2-break-"));
  for (const name of [
    "app",
    "scripts",
    "prisma",
    "package.json",
    "pnpm-lock.yaml",
    "shopify.app.toml",
  ])
    fs.cpSync(path.join(ROOT, name), path.join(folder, name), {
      recursive: true,
    });
  fs.symlinkSync(
    path.join(ROOT, "node_modules"),
    path.join(folder, "node_modules"),
    "junction",
  );
  for (const [file, from, to] of changes) {
    const place = path.join(folder, file);
    const code = fs.readFileSync(place, "utf8").replace(/\r\n/g, "\n");
    if (code.split(from).length !== 2)
      throw new Error(`"${from}" is not exactly once in ${file}`);
    fs.writeFileSync(
      place,
      code.replace(from, () => to),
    );
  }
  return folder;
}

function removeCopy(folder) {
  // The link first, so that the real packages are never touched.
  fs.unlinkSync(path.join(folder, "node_modules"));
  fs.rmSync(folder, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 200,
  });
}

const runTest = (folder, file, test, base) =>
  new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [path.join(folder, file), BIN, test],
      {
        cwd: folder,
        env: { ...process.env, M2_TEST_PG: base },
        windowsHide: true,
      },
    );
    let output = "";
    child.stdout.on("data", (x) => (output += x));
    child.stderr.on("data", (x) => (output += x));
    child.on("close", () => resolve(output));
  });

const startedAt = Date.now();
const [part, parts] = PART.split("/").map(Number);
const chosen = ALL.filter((_, i) => i % parts === part - 1);
if (!chosen.length) {
  console.log("There is no such slice or part, so nothing was checked.");
  process.exit(1);
}
const waiting = [...chosen];
let noticed = 0;
let postgres;
try {
  postgres = await startPostgres(BIN);
  const next = async () => {
    for (let item; (item = waiting.shift());) {
      const [file, rule, test, words, ...changes] = item;
      let folder;
      try {
        folder = copyWithBreak(changes);
        const output = await runTest(folder, file, test, postgres.base);
        // It must fail at the check about this rule, not for another reason.
        const failed = output
          .split("\n")
          .filter((line) => /^ {6}\S/.test(line));
        const good =
          output.includes(`FAIL  ${test}`) &&
          failed.some((line) => line.includes(words));
        if (good) noticed++;
        console.log(
          `${good ? "NOTICED    " : "NOT NOTICED"}  ${rule} [${test}]`,
        );
        if (!good) console.log(output.replace(/^/gm, "      | "));
      } catch (error) {
        console.log(`COULD NOT RUN  ${rule}: ${error.message}`);
      } finally {
        if (folder) removeCopy(folder);
      }
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, next));
} finally {
  postgres?.stop();
}
console.log(
  `\nRESULT: ${noticed} of ${chosen.length} broken rules noticed in ${((Date.now() - startedAt) / 1000).toFixed(0)} s`,
);
process.exitCode = noticed === chosen.length ? 0 : 1;
