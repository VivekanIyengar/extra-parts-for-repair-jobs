// Signs and checks the messages between shop software and the app. Each shop has
// its own secret, so one shop cannot send jobs as another.
// Never put a secret, or any part of one, in a message.
import { Buffer } from "node:buffer";
import { createHmac, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { parseEnv } from "node:util";
import { SHOPS } from "./shops.mjs";

/** An error whose message is safe to print. */
export class ShopSecretError extends Error {}

const SHORTEST = 32;

/** The signature covers the whole message, including its number. */
export const signMessage = (secret, body) =>
  createHmac("sha256", secret).update(body).digest("hex");

// A question for results, and its answer. Each is signed as what it is, so that
// neither can be used as the other, or as a job.
export const askText = (body) => `ask-results.${body}`;
export const answerText = (body) => `results.${body}`;
export const signAsk = (secret, body) => signMessage(secret, askText(body));
export const signAnswer = (secret, body) =>
  signMessage(secret, answerText(body));

export function isSigned(secret, body, signature) {
  if (!secret) return false;
  const expected = Buffer.from(signMessage(secret, body));
  const received = Buffer.from(String(signature ?? ""));
  return (
    received.length === expected.length && timingSafeEqual(received, expected)
  );
}

/** Keeps only the two shop secrets from .env, and nothing else in it. */
function fromFile(folder) {
  try {
    const all = parseEnv(
      fs.readFileSync(path.join(folder, ".env"), "utf8").replace(/^\uFEFF/, ""),
    );
    return Object.fromEntries(
      SHOPS.map(({ secretName }) => [secretName, all[secretName]]),
    );
  } catch {
    return {};
  }
}

/**
 * Returns the secret of each shop by its id, or throws if one is not good.
 * @returns {Record<string, string>}
 */
export function readShopSecrets({
  env = process.env,
  folder = process.cwd(),
} = {}) {
  /** @type {Record<string, string | undefined>} */
  const file = SHOPS.every(({ secretName }) => env[secretName])
    ? {}
    : fromFile(folder);
  /** @type {Record<string, string>} */
  const secrets = {};
  for (const { id, secretName } of SHOPS) {
    const secret = env[secretName] || file[secretName];
    if (!secret)
      throw new ShopSecretError(`${secretName} is missing. Add it to .env.`);
    if (secret.length < SHORTEST)
      throw new ShopSecretError(
        `${secretName} is too short. It needs at least ${SHORTEST} characters.`,
      );
    if (Object.values(secrets).includes(secret))
      throw new ShopSecretError("The two shops must have different secrets.");
    secrets[id] = secret;
  }
  return secrets;
}
