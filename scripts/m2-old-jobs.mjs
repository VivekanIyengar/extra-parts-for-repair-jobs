// M0 left invented jobs on Neon `dev`. They have no VIN or price, so they must
// go before the tables can be updated.
//   node scripts/m2-old-jobs.mjs           lists them, deletes nothing
//   node scripts/m2-old-jobs.mjs delete    lists them, then asks
//
// Neon `dev` only. Uses plain SQL, because it runs before the update.
import process from "node:process";
import readline from "node:readline/promises";
import { Stop, isMain, openDatabase } from "./b2b-order-test.mjs";

const TEST_SHOP = "test-shop-";

/** True while old jobs would make the database update fail. */
export async function jobsBlockUpdate(db) {
  const columns = await db.$queryRaw`
    SELECT column_name::text AS "name" FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'Job'`;
  if (!columns.length || columns.some(({ name }) => name === "vin"))
    return false;
  return (await db.$queryRaw`SELECT 1 AS "one" FROM "Job" LIMIT 1`).length > 0;
}

/** Returns true if no old jobs are left. */
export async function oldJobs(db, { remove = false, ask, log = console.log }) {
  const jobs = await db.$queryRaw`
    SELECT "id", "shopId", "repairOrderNumber", "vehicle", "work", "receivedAt"
    FROM "Job" ORDER BY "receivedAt", "id"`;
  for (const job of jobs)
    log(
      `${job.receivedAt.toISOString().slice(0, 16)}  ${job.shopId}  ${job.repairOrderNumber}  ${job.vehicle}  ${job.work}`,
    );
  const others = jobs.filter(({ shopId }) => !shopId.startsWith(TEST_SHOP));
  log(
    `\n${jobs.length} job(s), ${jobs.length - others.length} from shops named "${TEST_SHOP}...".`,
  );
  if (!jobs.length) return true;
  if (others.length) {
    log(
      `STOPPED: ${others.length} job(s) belong to another shop. Nothing can be deleted here.`,
    );
    return false;
  }
  if (!remove) {
    log("Nothing was deleted.");
    return false;
  }
  const wanted = `delete ${jobs.length}`;
  if ((await ask(`Type "${wanted}" to delete exactly these: `)) !== wanted) {
    log("Nothing was deleted.");
    return false;
  }
  const ids = jobs.map(({ id }) => id);
  // All of them or none.
  await db.$transaction(async (tx) => {
    const count = await tx.$executeRaw`
      DELETE FROM "Job" WHERE "id" = ANY(${ids}) AND starts_with("shopId", ${TEST_SHOP})`;
    if (count !== ids.length)
      throw new Stop("The jobs changed meanwhile. Nothing was deleted.");
  });
  log(`Deleted ${ids.length} job(s).`);
  return true;
}

if (isMain(import.meta.url)) {
  const terminal = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  let db;
  try {
    const [action] = process.argv.slice(2);
    if (action !== undefined && action !== "delete")
      throw new Stop('Use "delete", or nothing to only list.');
    db = await openDatabase();
    await oldJobs(db, {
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
