// Small helpers for pages written as plain HTML.
/** @type {Record<string, string>} */
const CODES = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** @param {unknown} value */
export const escapeHtml = (value) =>
  String(value).replace(/[&<>"']/g, (char) => CODES[char]);

/**
 * 46200 to "462.00". Works on the digits, so nothing is ever rounded.
 * @param {number} cents
 */
export function centsToText(cents) {
  const digits = String(cents).padStart(3, "0");
  return `${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

/**
 * 480000 to "$4,800.00", for people to read.
 * @param {number} cents
 */
export const showMoney = (cents) =>
  `$${centsToText(cents).replace(/\d(?=(\d{3})+\.)/g, "$&,")}`;

/** "shop-owner" to "shop owner". @param {string} role */
export const roleWords = (role) => role.replace("-", " ");

/**
 * How long ago, in words: "5 minutes", "3 hours", "2 days".
 * @param {number} ms
 */
export function howLong(ms) {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "less than a minute";
  const [count, unit] =
    minutes < 60
      ? [minutes, "minute"]
      : minutes < 48 * 60
        ? [Math.floor(minutes / 60), "hour"]
        : [Math.floor(minutes / (24 * 60)), "day"];
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
}

/**
 * "462.00" or "462" to 46200, or null if it is not a clear price.
 * @param {unknown} text
 */
export function textToCents(text) {
  const match = String(text)
    .trim()
    .match(/^(\d{1,7})(?:\.(\d{2}))?$/);
  return match ? Number(match[1] + (match[2] ?? "00")) : null;
}
