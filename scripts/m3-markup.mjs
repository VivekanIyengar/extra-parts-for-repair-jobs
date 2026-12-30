// Each repair shop's markup on parts, in whole basis points: 4000 is 40%.
//   node scripts/m3-markup.mjs                       only shows
//   node scripts/m3-markup.mjs save <shop> <points>
//
// A link that was sent, or a yes, keeps its own price. Neon `dev` only. It never
// asks Shopify.
import process from "node:process";
import { centsToText } from "../app/page-text.mjs";
import { Stop, isMain, openDatabase } from "./b2b-order-test.mjs";

const HIGHEST = 100_000;

export async function markup(db, args, log = console.log) {
  const [action, shopId, points, ...rest] = args;
  if ((action !== undefined && action !== "save") || rest.length)
    throw new Stop('use "save <shop> <points>", or nothing to only show.');
  if (action) {
    if (!/^\d{1,6}$/.test(points ?? "") || Number(points) > HIGHEST)
      throw new Stop(
        `Give whole basis points from 0 to ${HIGHEST}, such as 4000 for 40%.`,
      );
    const { count } = await db.shop.updateMany({
      where: { id: shopId ?? "" },
      data: { markupBps: Number(points) },
    });
    if (!count) throw new Stop("There is no such shop. Nothing was saved.");
    log("Saved.");
  }
  for (const { id, markupBps } of await db.shop.findMany({
    orderBy: { id: "asc" },
  }))
    log(
      `${id}: ${markupBps === null ? "no markup yet, so nothing can be sent" : `${markupBps} basis points, ${centsToText(markupBps)}%`}`,
    );
}

if (isMain(import.meta.url)) {
  let db;
  try {
    db = await openDatabase();
    await markup(db, process.argv.slice(2));
  } catch (error) {
    // Never print a raw error: it can contain database details.
    console.log(
      `\nSTOPPED: ${error instanceof Stop ? error.message : "it could not finish. Details are hidden."}`,
    );
    process.exitCode = 1;
  } finally {
    await db?.$disconnect();
  }
}
