// Clears the jobs of the two repair shops, so a test by hand can start again.
//   node scripts/m2-clear-jobs.mjs           lists them, deletes nothing
//   node scripts/m2-clear-jobs.mjs delete    lists them, then asks
//
// Neon `dev` only. It deletes jobs, and their requests that were never sent for
// ordering. A job with a yes, an order, or an order being made is KEPT, and
// listed as kept, because it says what was really ordered. So a job with an
// order's result for the shop system is always kept too, also a stopped one, and
// whether the shop system has the result or not.
//
// Without a yes, a job is also kept while the car owner can still answer a link,
// and while the shop system does not have the car owner's no yet. Otherwise it
// goes, together with its links that expired, were replaced, or got a no, and the
// photos of those links. It never
// touches the shop system's change number: starting that again could make new
// messages look old.
import process from "node:process";
import readline from "node:readline/promises";
import { Stop, isMain, openDatabase } from "./b2b-order-test.mjs";

// Written out here, so a shop added to the app later is not cleared by surprise.
const CLEARED = ["cedar-street-auto", "tin-lantern-garage"];

// The statuses of a request that was never sent for ordering. A job with any
// other one, also one that is added later, is kept. "stopped" is here for
// requests without an order row. With one, that row keeps the job.
const NEVER_SENT = [
  "started",
  "stopped",
  "withdrawn",
  "removed",
  "declined",
  "expired",
  "sent", // only if its link is over, see below
];

const OPEN_LINK = `EXISTS (SELECT 1 FROM "PartRequest" s WHERE s."offerId" = x."id"
  AND s."status" = 'sent' AND x."expiresAt" > clock_timestamp())`;
/** The rows about a job that do not keep it. In every other table, all do. */
const MAY_GO = {
  'public."Offer"': `x."answer" IS DISTINCT FROM 'yes' AND NOT ${OPEN_LINK}`,
  'public."ShopResult"': `x."outcome" = 'no' AND x."receivedAt" IS NOT NULL`,
};

/** Why a job without a yes is kept, for the list. */
async function whyKept(db) {
  const why = new Map();
  const add = (rows, text) => {
    for (const { jobId } of rows)
      why.set(jobId, [...(why.get(jobId) ?? []), text]);
  };
  add(
    await db.$queryRawUnsafe(
      `SELECT DISTINCT r."jobId" FROM "Offer" x JOIN "PartRequest" r ON r."id" = x."partRequestId" WHERE ${OPEN_LINK}`,
    ),
    "a link that can still be answered",
  );
  add(
    await db.$queryRaw`
      SELECT DISTINCT r."jobId" FROM "ShopResult" x JOIN "PartRequest" r ON r."id" = x."partRequestId"
      WHERE x."outcome" = 'no' AND x."receivedAt" IS NULL`,
    "an answer that the shop system does not have yet",
  );
  return why;
}

/**
 * The jobs that must be kept: anything except a request that was never sent
 * belongs to them. It asks the database which tables point at jobs or at
 * requests, by a foreign key or a "jobId" or "partRequestId" column, so it also
 * covers tables and columns that do not exist yet.
 */
async function jobsInUse(db) {
  const used = new Set();
  const links = await db.$queryRaw`
    SELECT format('%I.%I', n.nspname, c.relname) AS "table",
      quote_ident(a.attname) AS "column"
    FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped
      AND NOT (c.oid = '"PartRequest"'::regclass AND a.attname = 'jobId')
      AND ((n.nspname = 'public' AND a.attname IN ('jobId', 'partRequestId'))
        OR EXISTS (
          SELECT 1 FROM pg_constraint k
          WHERE k.contype = 'f' AND k.conrelid = c.oid
            AND k.confrelid IN ('"Job"'::regclass, '"PartRequest"'::regclass)
            AND a.attnum = ANY(k.conkey)))
    ORDER BY 1, 2`;
  for (const { table, column } of links) {
    // Both names come from the database, already quoted by it.
    const rows = await db.$queryRawUnsafe(
      `SELECT j."id" FROM "Job" j WHERE EXISTS (
         SELECT 1 FROM ${table} x WHERE (x.${column}::text = j."id"
           OR x.${column}::text IN (SELECT r."id" FROM "PartRequest" r WHERE r."jobId" = j."id"))
           AND NOT (${MAY_GO[table] ?? "false"}))`,
    );
    for (const { id } of rows) used.add(id);
  }
  const sent = await db.$queryRaw`
    SELECT DISTINCT "jobId" FROM "PartRequest" WHERE "status" <> ALL(${NEVER_SENT})`;
  for (const { jobId } of sent) used.add(jobId);
  return used;
}

/** Returns how many jobs were deleted. */
export async function clearJobs(
  db,
  { remove = false, ask, log = console.log },
) {
  const all = await db.$queryRaw`
    SELECT "id", "shopId", "repairOrderNumber", "vehicle", "work", "isOpen", "receivedAt"
    FROM "Job" WHERE "shopId" = ANY(${CLEARED})
    ORDER BY "shopId", "receivedAt", "id"`;
  const used = await jobsInUse(db);
  const jobs = all.filter(({ id }) => !used.has(id));
  const kept = all.filter(({ id }) => used.has(id));
  const why = await whyKept(db);
  const list = (some) => {
    for (const job of some)
      log(
        `${job.receivedAt.toISOString().slice(0, 16)}  ${job.shopId}  ${job.repairOrderNumber}  ${job.isOpen ? "open" : "closed"}  ${job.vehicle}  ${job.work}${why.has(job.id) ? `  (${why.get(job.id).join(", ")})` : ""}`,
      );
  };
  if (kept.length) {
    log(
      "KEPT, because of an order or a request sent for ordering, or as it says:",
    );
    list(kept);
    log(`Kept: ${kept.length} job(s).`);
    const waiting = await db.shopResult.count({
      where: { shopId: { in: CLEARED }, receivedAt: null },
    });
    if (waiting)
      log(
        `Results that the shop system does not have yet: ${waiting}. They are kept too.`,
      );
    log("");
    log("Can be cleared:");
  }
  list(jobs);
  log("");
  for (const shop of CLEARED)
    log(`${shop}: ${jobs.filter(({ shopId }) => shopId === shop).length}`);
  log(`Together: ${jobs.length} job(s).`);
  if (!jobs.length) return 0;

  const ids = jobs.map(({ id }) => id);
  const requests = await db.partRequest.count({
    where: { jobId: { in: ids } },
  });
  log(`Requests never sent for ordering: ${requests}`);
  const links = await db.offer.count({
    where: { partRequest: { jobId: { in: ids } } },
  });
  if (links) log(`Links without a yes: ${links}. They go too.`);
  const itsPhotos = { offer: { partRequest: { jobId: { in: ids } } } };
  const photos = await db.offerPhoto.count({ where: itsPhotos });
  if (photos) log(`Photos of these links: ${photos}. They go too.`);
  if (!remove) {
    log("Nothing was deleted.");
    return 0;
  }
  const answer = await ask(
    `This deletes ${jobs.length} job(s) and ${requests} request(s). Type the number ${jobs.length} to delete them: `,
  );
  if (answer !== String(jobs.length)) {
    log("Nothing was deleted.");
    return 0;
  }

  // All of them or none.
  await db.$transaction(async (tx) => {
    // Nothing can be linked to a job or a request between the second look and
    // the delete.
    await tx.$executeRaw`LOCK TABLE "Job", "PartRequest", "Offer", "OfferPhoto", "ShopResult" IN EXCLUSIVE MODE`;
    const usedNow = await jobsInUse(tx);
    if (ids.some((id) => usedNow.has(id)))
      throw new Stop(
        "one of these jobs was just sent for ordering. Nothing was deleted.",
      );
    const mine = { partRequest: { jobId: { in: ids } } };
    await tx.partRequest.updateMany({
      where: { jobId: { in: ids }, status: "sent" },
      data: { status: "expired" },
    });
    await tx.partRequest.updateMany({
      where: { jobId: { in: ids } },
      data: { offerId: null },
    });
    await tx.shopResult.deleteMany({ where: { ...mine, outcome: "no" } });
    await tx.offerPhoto.deleteMany({ where: itsPhotos });
    const { count: gone_ } = await tx.offer.deleteMany({
      where: { ...mine, OR: [{ answer: null }, { answer: "no" }] },
    });
    if (gone_ !== links)
      throw new Stop("the links changed meanwhile. Nothing was deleted.");
    const gone = await tx.$executeRaw`
      DELETE FROM "PartRequest" WHERE "jobId" = ANY(${ids}) AND "status" = ANY(${NEVER_SENT})`;
    if (gone !== requests)
      throw new Stop("the requests changed meanwhile. Nothing was deleted.");
    const count = await tx.$executeRaw`
      DELETE FROM "Job" WHERE "id" = ANY(${ids}) AND "shopId" = ANY(${CLEARED})`;
    if (count !== ids.length)
      throw new Stop("the jobs changed meanwhile. Nothing was deleted.");
  });
  log(`Deleted ${ids.length} job(s) and ${requests} request(s).`);
  return ids.length;
}

if (isMain(import.meta.url)) {
  const terminal = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  let db;
  try {
    const [action, ...rest] = process.argv.slice(2);
    if ((action !== undefined && action !== "delete") || rest.length)
      throw new Stop('use "delete", or nothing to only list.');
    db = await openDatabase();
    await clearJobs(db, {
      remove: action === "delete",
      ask: async (question) => (await terminal.question(question)).trim(),
    });
  } catch (error) {
    // Never print a raw error: it can contain database details.
    console.log(
      `\nSTOPPED: ${error instanceof Stop ? error.message : "it could not finish. Details are hidden."}`,
    );
    process.exitCode = 1;
  } finally {
    terminal.close();
    await db?.$disconnect();
  }
}
