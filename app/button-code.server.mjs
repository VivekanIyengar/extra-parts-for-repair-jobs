// The signed code on a button. Only our server can make one, and it is only on a
// page that Shopify showed to the logged-in person. So it proves that a press
// comes from our page, from that person, for that job, part and price. It stops
// working after 30 minutes.
import { Buffer } from "node:buffer";
import { readBody } from "./read-body.server.mjs";
import { isSigned, signMessage } from "./shop-signing.mjs";

const LARGEST_FORM = 5000; // bytes
const LASTS_MS = 30 * 60_000;
// The same secret signs other things, so a code says which button it is for.
/**
 * @param {string} button
 * @param {string} body
 */
const signed = (button, body) => `${button}.${body}`;

/**
 * @param {string} secret
 * @param {string} button such as "part-button"
 * @param {Record<string, string | number>} press
 * @param {number} now
 */
export function makeCode(secret, button, press, now) {
  if (!secret) throw new Error("The app's secret is missing.");
  const body = Buffer.from(
    JSON.stringify({ ...press, until: now + LASTS_MS }),
  ).toString("base64url");
  return `${body}.${signMessage(secret, signed(button, body))}`;
}

/**
 * Null if we did not make this code for this button, person, job and part.
 * @param {string} secret
 * @param {string} button
 * @param {string} code
 * @param {Record<string, string>} expected what the code must say
 * @param {number} now
 * @returns {any}
 */
export function readCode(secret, button, code, expected, now) {
  const [body, signature] = code.split(".");
  if (!isSigned(secret, signed(button, body), signature)) return null;
  const press = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  if (Object.entries(expected).some(([name, value]) => press[name] !== value))
    return null;
  return { ...press, isTooOld: now >= press.until };
}

/**
 * What a press sent, or null if it is not from our own page, or too large.
 * @param {Request} request
 * @param {number} [largest] bytes
 */
export async function sentForm(request, largest = LARGEST_FORM) {
  // The browser fills this in itself, and another website cannot change it. If
  // Shopify leaves it out, the signed code alone still decides.
  const from = request.headers.get("Sec-Fetch-Site");
  if (from && from !== "same-origin") return null;
  try {
    const text = await readBody(request, largest);
    return text === null ? null : new URLSearchParams(text);
  } catch {
    return null;
  }
}
