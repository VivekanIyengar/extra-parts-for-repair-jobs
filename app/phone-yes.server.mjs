// Who may do what with a requested part, and removing it. A removal changes the
// request only before there is an answer, in one database step. So of a yes and a
// removal at the same moment, the database lets one through. The answers
// themselves are in offers.server.mjs.
import { lockOpenJob } from "./offers.server.mjs";

/** @typedef {import("@prisma/client").PrismaClient} Db */
/** @typedef {import("@prisma/client").ShopPerson & { shop: import("@prisma/client").Shop }} Person */

/** Only this one may see or change the shop's settings. @param {Person} person */
export const isShopOwner = (person) => person.role === "shop-owner";

/** The shop owner may do everything that an advisor does. @param {Person} person */
export const isAdvisor = (person) =>
  person.role === "advisor" || isShopOwner(person);

/**
 * Before the yes: the login that asked for it, or any advisor.
 * @param {Person} person
 * @param {{ requestedBy: string }} request
 */
export const mayRemove = (person, request) =>
  isAdvisor(person) || request.requestedBy === person.customerId;

/**
 * Keeps the row, with who and when. False if it was too late.
 * @param {Db} db
 * @param {{ person: Person, jobId: string, requestId: string }} removal
 */
export const removeRequest = (db, { person, jobId, requestId }) =>
  db.$transaction(async (tx) => {
    if (!(await lockOpenJob(tx, { jobId, shopId: person.shopId })))
      return false;
    const { count } = await tx.partRequest.updateMany({
      where: {
        id: requestId,
        jobId,
        status: { in: ["started", "sent"] },
        ...(isAdvisor(person) ? {} : { requestedBy: person.customerId }),
      },
      data: {
        status: "removed",
        removedBy: person.customerId,
        removedAt: new Date(),
      },
    });
    return count === 1;
  });
