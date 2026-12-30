// M0's one order: the part, the shop and the job of the first tests. The steps
// themselves are the app's, in app/order-steps.server.mjs.
import {
  DRAFT,
  findDrafts,
  readStock as readStockOf,
} from "../app/order-shopify.server.mjs";
import {
  FINISHED,
  LIMITS,
  detailsOf,
  driveRequest,
  noteOf,
  sayYes,
} from "../app/order-steps.server.mjs";
import {
  CONTACT_ID,
  EXPECTED_PRICE,
  LOCATION_ID,
  PO_NUMBER,
  SHOP,
  VARIANT_ID,
  makeRequestTag,
} from "./b2b-order-test.mjs";

export { DRAFT, FINISHED, LIMITS, driveRequest, findDrafts, sayYes };

const JOB = { poNumber: PO_NUMBER, vehicle: "2019 Alder Crossing" };
export const NOTE = noteOf(JOB);
export const DETAILS = detailsOf(JOB);

/** The stock of M0's part. */
export const readStock = (gql) => readStockOf(gql, VARIANT_ID);

export const totalOf = (levels, name) =>
  levels.reduce((sum, level) => sum + level[name], 0);

export async function saveRequest(db, { locationId, locationName }) {
  return db.orderRequest.create({
    data: {
      id: makeRequestTag(),
      shop: SHOP,
      variantId: VARIANT_ID,
      locationId,
      locationName,
      companyLocationId: LOCATION_ID,
      companyContactId: CONTACT_ID,
      priceCents: EXPECTED_PRICE * 100,
      ...JOB,
    },
  });
}
