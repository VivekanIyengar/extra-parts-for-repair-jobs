// A signed message from shop software adds a job or changes it. Sending it
// twice changes nothing, and an older message never replaces a newer one.
/* global BigInt */
import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";
import { stopWaitingOn } from "./offers.server.mjs";
import { isSigned } from "./shop-signing.mjs";

const LARGEST_MESSAGE = 10_000; // bytes
const HIGHEST_PRICE = 100_000_000; // cents
const MOST_YESES = 200;

/** @typedef {import("@prisma/client").PrismaClient} Db */

/** @param {unknown} v */
const isText = (v) =>
  typeof v === "string" && v.trim() !== "" && v.length <= 200;

/** @type {Record<string, (v: any) => boolean>} */
const CHECKS = {
  messageNumber: isText,
  repairOrderNumber: isText,
  vehicle: isText,
  // 17 letters and digits, never I, O or Q.
  vin: (v) => typeof v === "string" && /^[A-HJ-NPR-Z0-9]{17}$/.test(v),
  work: isText,
  // Whole cents only.
  approvedCents: (v) => Number.isInteger(v) && v >= 0 && v <= HIGHEST_PRICE,
  status: (v) => v === "open" || v === "closed",
  // Goes up with every change in the shop's software.
  changeNumber: (v) => Number.isSafeInteger(v) && v > 0,
  // The yeses that approvedCents already has in it. Every other yes is added.
  includedYeses: (v) =>
    v === undefined ||
    (Array.isArray(v) && v.length <= MOST_YESES && v.every(isText)),
};

/**
 * @param {number} status
 * @param {string} error
 */
const refuse = (status, error) => ({ status, reply: { error } });
/** @param {string} result */
const accept = (result) => ({ status: 200, reply: { result } });

/**
 * Adds the job, or changes it if this message is newer. If it closes the job, the
 * same transaction withdraws the requests without a yes, also those with an open
 * link. A yes that waits for an advisor stops. A yes holds the job's
 * row until it is saved, so of a yes and a closing message only one counts.
 * @param {Db} db
 * @param {string} shopId
 * @param {any} m
 * @returns {Promise<{ id: string, isNew: boolean }[]>}
 */
const save = (db, shopId, m) =>
  db.$transaction(async (tx) => {
    const rows = await saveJob(tx, shopId, m);
    if (rows[0] && m.status === "closed") {
      await tx.partRequest.updateMany({
        where: { jobId: rows[0].id, status: { in: ["started", "sent"] } },
        data: { status: "withdrawn" },
      });
      await stopWaitingOn(tx, rows[0].id);
    }
    return rows;
  });

/** One statement, so two messages at the same moment can't mix. */
const saveJob = (db, shopId, m) => db.$queryRaw`
  INSERT INTO "Job" ("id", "shopId", "messageNumber", "repairOrderNumber",
    "vehicle", "vin", "work", "approvedCents", "isOpen", "changeNumber",
    "includedYeses")
  VALUES (${randomUUID()}, ${shopId}, ${m.messageNumber}, ${m.repairOrderNumber},
    ${m.vehicle}, ${m.vin}, ${m.work}, ${m.approvedCents}, ${m.status === "open"},
    ${BigInt(m.changeNumber)}, ${m.includedYeses ?? []}::text[])
  ON CONFLICT ("shopId", "repairOrderNumber") DO UPDATE SET
    "messageNumber" = EXCLUDED."messageNumber",
    "vehicle" = EXCLUDED."vehicle",
    "vin" = EXCLUDED."vin",
    "work" = EXCLUDED."work",
    "approvedCents" = EXCLUDED."approvedCents",
    "isOpen" = EXCLUDED."isOpen",
    "changeNumber" = EXCLUDED."changeNumber",
    "includedYeses" = EXCLUDED."includedYeses",
    "receivedAt" = CURRENT_TIMESTAMP
  WHERE "Job"."changeNumber" < EXCLUDED."changeNumber"
  RETURNING "id", (xmax = 0) AS "isNew"`;

/**
 * `body` is the message exactly as it arrived, and `shopId` is who sent it.
 * `secrets` has the secret of each shop by its id.
 * @param {Db} db
 * @param {{ secrets: Record<string, string>, shopId: string, body: Buffer, signature: string | null }} message
 */
export async function receiveJobMessage(
  db,
  { secrets, shopId, body, signature },
) {
  // First of all, before the message is even read.
  const secret = Object.hasOwn(secrets, shopId) ? secrets[shopId] : "";
  if (!isSigned(secret, body, signature)) return refuse(401, "Wrong signature");

  let message;
  try {
    message = JSON.parse(body.toString("utf8"));
  } catch {
    message = null;
  }
  if (message && message.shopId !== shopId)
    return refuse(401, "Signed by another shop");
  const wrong = Object.keys(CHECKS).filter((f) => !CHECKS[f](message?.[f]));
  if (wrong.length)
    return refuse(400, `Missing or not clear: ${wrong.join(", ")}`);

  for (let attempt = 1; ; attempt++) {
    try {
      const [saved] = await save(db, shopId, message);
      if (saved) return accept(saved.isNew ? "created" : "updated");
      break;
    } catch (error) {
      const code = /** @type {any} */ (error)?.meta?.code;
      if (code === "23503") return refuse(409, "This shop is not set up yet");
      if (code !== "23505") throw error;
      // This message number is taken. If the same message arrived at the same
      // moment, its job is there now, and a second look finds it.
      if (attempt === 2)
        return refuse(409, "Message number already used for another job");
    }
  }

  // Nothing changed: this message is a repeat, or older than what we have.
  const job = await db.job.findUniqueOrThrow({
    where: {
      shopId_repairOrderNumber: {
        shopId,
        repairOrderNumber: message.repairOrderNumber,
      },
    },
  });
  if (job.changeNumber > BigInt(message.changeNumber)) return accept("older");
  const isSame =
    job.messageNumber === message.messageNumber &&
    job.vehicle === message.vehicle &&
    job.vin === message.vin &&
    job.work === message.work &&
    job.approvedCents === message.approvedCents &&
    JSON.stringify(job.includedYeses) ===
      JSON.stringify(message.includedYeses ?? []) &&
    job.isOpen === (message.status === "open");
  return isSame
    ? accept("repeat")
    : refuse(409, "Change number already used for other contents");
}

/**
 * The same, for a web request.
 * @param {{ db: Db, secrets: Record<string, string> }} parts
 * @param {Request} request
 */
export async function handleJobMessage({ db, secrets }, request) {
  /** @param {{ status: number, reply: object }} result */
  const answer = ({ status, reply }) =>
    Response.json(reply, { status, headers: { "Cache-Control": "no-store" } });
  if (Number(request.headers.get("Content-Length")) > LARGEST_MESSAGE)
    return answer(refuse(413, "Message too large"));
  const body = Buffer.from(await request.arrayBuffer());
  if (body.length > LARGEST_MESSAGE)
    return answer(refuse(413, "Message too large"));
  try {
    return answer(
      await receiveJobMessage(db, {
        secrets,
        shopId: request.headers.get("X-Shop") ?? "",
        body,
        signature: request.headers.get("X-Signature"),
      }),
    );
  } catch {
    // A raw error can contain database details.
    console.error("shop-messages: a job could not be saved.");
    return answer(refuse(500, "Not saved. Send it again."));
  }
}
