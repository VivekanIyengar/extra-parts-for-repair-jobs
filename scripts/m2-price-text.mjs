// Shows the exact price text Shopify returns for Tin Lantern Garage, for the
// four parts where 15% off can end in part of a cent.
//   node scripts/m2-price-text.mjs
//
// Read-only: it changes nothing in the store and saves no prices or requests.
// It asks the same question as the app and uses the app's own rules.
import process from "node:process";
import { showMoney } from "../app/page-text.mjs";
import { PartsNotRead, readParts } from "../app/shop-parts.server.mjs";
import { Stop, connect, isMain } from "./b2b-order-test.mjs";

const SHOP_ID = "tin-lantern-garage";
const SKUS = ["MW-1175F", "MW-1186K", "MW-1197P", "MW-1962F"];

export async function showPriceText(gql, db, log = console.log) {
  const shop = await db.shop.findUnique({ where: { id: SHOP_ID } });
  if (!shop) throw new Stop(`${SHOP_ID} is not set up yet.`);
  const { parts } = await readParts(gql, shop.companyLocationId, SKUS);
  log(`${shop.name}: the exact text from Shopify, and what the app shows`);
  for (const sku of SKUS) {
    const part = parts.find((p) => p.sku === sku);
    if (!part) {
      log(`${sku}  not found once in the store`);
      continue;
    }
    const { priceText, priceCents, needsChecking } = part;
    log(
      `${sku}  ${JSON.stringify(priceText)}  ${priceCents !== null ? showMoney(priceCents) : needsChecking ? "Price needs checking" : "Price unknown"}  ${part.title}`,
    );
  }
}

if (isMain(import.meta.url)) {
  let connection;
  try {
    connection = await connect();
    await showPriceText(connection.gql, connection.db);
  } catch (error) {
    // Never print a raw error: it can contain database details.
    console.log(
      `\nSTOPPED: ${error instanceof Stop ? error.message : error instanceof PartsNotRead ? "Shopify gave no usable answer." : "it could not finish. Details are hidden."}`,
    );
    process.exitCode = 1;
  } finally {
    await connection?.close();
  }
}
