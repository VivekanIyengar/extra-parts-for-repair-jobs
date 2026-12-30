// Item 8: are sign-in sessions saved in and renewed on PostgreSQL (Neon dev)?
//   node scripts/session-check.mjs where      checks .env, does not connect
//   node scripts/session-check.mjs status     shows the saved session
//   node scripts/session-check.mjs renew      renews after a REAL expiry
//   node scripts/session-check.mjs renew --simulate-expiry
//   node scripts/session-check.mjs race       two programs renew at once
//
// Places no orders. Never print a token, a connection string or a raw error.
import { fork } from "node:child_process";
import process from "node:process";
import { fileURLToPath } from "node:url";
import {
  LockedSessionStorage,
  SessionError,
} from "../app/locked-sessions.server.mjs";
import {
  SHOP,
  Stop,
  openDatabase,
  readAppCredentials,
} from "./b2b-order-test.mjs";

const SESSION_ID = `offline_${SHOP}`;
// An impossible date, so a simulated expiry is never mistaken for a real one.
const SIMULATED = new Date("2000-01-01T00:00:00Z");
const isSimulated = (row) => row.expires?.getTime() === SIMULATED.getTime();
const isPast = (date) => date.getTime() <= Date.now();

const read = (db) => db.session.findUnique({ where: { id: SESSION_ID } });

async function readSaved(db) {
  const row = await read(db);
  if (!row?.accessToken)
    throw new Stop("No usable saved session. Open the app in admin once.");
  if (!row.expires || !row.refreshToken)
    throw new Stop("The saved session is not the kind that expires.");
  return row;
}

async function withDatabase(work) {
  const db = await openDatabase();
  try {
    return await work(db);
  } finally {
    await db.$disconnect();
  }
}

/** A read-only request. True if Shopify accepts the token. */
async function shopifyAccepts(accessToken) {
  try {
    const response = await fetch(
      `https://${SHOP}/admin/api/2026-10/graphql.json`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Shopify-Access-Token": accessToken,
        },
        body: JSON.stringify({ query: "query { shop { myshopifyDomain } }" }),
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
      },
    );
    const body = await response.json();
    return body?.data?.shop?.myshopifyDomain === SHOP;
  } catch {
    return false;
  }
}

function report(checks) {
  for (const [name, ok] of checks)
    console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
  const passed = checks.filter(([, ok]) => ok).length;
  console.log(`\nRESULT: ${passed} of ${checks.length} checks passed`);
  return passed === checks.length;
}

/** Reads the session back on a NEW connection and compares it in memory. */
async function savedRenewalChecks(before, realExpiry) {
  const after = await withDatabase(readSaved);
  const accepted = await shopifyAccepts(after.accessToken);
  console.log(`Saved expiry now: ${after.expires.toISOString()}\n`);
  return [
    [
      "The saved access token is different",
      after.accessToken !== before.accessToken,
    ],
    [
      "The saved renewal token is different",
      after.refreshToken !== before.refreshToken,
    ],
    [
      "The saved expiry is later, and in the future",
      after.expires > realExpiry && !isPast(after.expires),
    ],
    ["Shopify accepts the saved access token", accepted],
  ];
}

/** Marks the saved session as expired. openDatabase() has already checked for dev. */
async function simulateExpiry(db, saved) {
  if (isSimulated(saved)) {
    console.log("Kind of expiry: SIMULATED, still marked from an earlier run.");
    return;
  }
  await db.session.update({
    where: { id: SESSION_ID },
    data: { expires: SIMULATED },
  });
  console.log(
    `Kind of expiry: SIMULATED. This script marked the saved session as expired on dev.\n  Its real expiry was ${saved.expires.toISOString()} (${isPast(saved.expires) ? "already past" : "not reached yet"}).`,
  );
}

async function status() {
  return withDatabase(async (db) => {
    const [{ version }] =
      await db.$queryRaw`SELECT current_setting('server_version') AS version`;
    const saved = await readSaved(db);
    const simulated = isSimulated(saved);
    console.log(`Database: PostgreSQL ${version}, Neon dev branch`);
    console.log(`Saved session: ${SESSION_ID}`);
    console.log(
      simulated
        ? "Expiry: marked as expired by this script (SIMULATED)"
        : `Expiry: ${saved.expires.toISOString()} (${isPast(saved.expires) ? "expired" : "still valid"})`,
    );
    if (simulated || isPast(saved.expires)) {
      console.log("Not asking Shopify, because the session is expired.");
      return true;
    }
    return report([
      [
        "Shopify accepts the saved access token",
        await shopifyAccepts(saved.accessToken),
      ],
    ]);
  });
}

async function renew(simulate) {
  const { before, info } = await withDatabase(async (db) => {
    const saved = await readSaved(db);
    if (simulate) {
      await simulateExpiry(db, saved);
    } else {
      if (isSimulated(saved))
        throw new Stop(
          "The session is marked as expired by this script, so this would not test a REAL expiry. Use --simulate-expiry, then wait for the new one to run out.",
        );
      if (!isPast(saved.expires))
        throw new Stop(
          `The access has not expired yet. Run this after ${saved.expires.toISOString()}. Nothing was changed.`,
        );
      console.log(
        `Kind of expiry: REAL. It ran out at ${saved.expires.toISOString()}.`,
      );
    }
    const storage = new LockedSessionStorage(db, {
      getCredentials: readAppCredentials,
    });
    return { before: saved, info: await storage.loadSessionInfo(SESSION_ID) };
  });
  if (!info.session)
    throw new Stop(
      "Shopify no longer accepts the saved renewal token. Open the app in admin once.",
    );
  const realExpiry = isSimulated(before) ? new Date() : before.expires;
  const checks = await savedRenewalChecks(before, realExpiry);
  return report([["This script did the renewal", info.renewed], ...checks]);
}

function startRacer() {
  const child = fork(fileURLToPath(import.meta.url), ["racer"], {
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  const timer = setTimeout(() => child.kill(), 90_000);
  const waiting = {};
  const received = {};
  let ended = false;
  child.on("message", (message) => {
    received[message.type] = message;
    waiting[message.type]?.(message);
  });
  const end = () => {
    ended = true;
    clearTimeout(timer);
    for (const resolve of Object.values(waiting)) resolve(undefined);
  };
  child.on("exit", end);
  child.on("error", end);
  return {
    child,
    next: (type) =>
      new Promise((resolve) => {
        if (received[type] || ended) resolve(received[type]);
        else waiting[type] = resolve;
      }),
  };
}

async function race() {
  await withDatabase(readSaved); // stop early if this is not dev, or not ready
  // Read once and passed on in memory, so both programs start together.
  const credentials = await readAppCredentials();
  const racers = [startRacer(), startRacer()];
  try {
    const ready = await Promise.all(racers.map((r) => r.next("ready")));
    if (!ready.every((message) => message?.ok))
      throw new Stop("The two programs could not both connect to dev.");
    const before = await withDatabase(async (db) => {
      const saved = await readSaved(db);
      await simulateExpiry(db, saved);
      return saved;
    });
    for (const { child } of racers) child.send({ credentials });
    const results = await Promise.all(racers.map((r) => r.next("result")));

    results.forEach((r, i) =>
      console.log(
        `Program ${i + 1}: ${r?.error ?? (!r ? "stopped without an answer" : r.renewed ? "renewed the token" : r.waited ? "waited, then used the new token" : "did not need to wait")}`,
      ),
    );
    const count = (key) => results.filter((r) => r?.[key]).length;
    const realExpiry = isSimulated(before) ? new Date() : before.expires;
    const checks = await savedRenewalChecks(before, realExpiry);
    const passed = report([
      ["Exactly one program renewed", count("renewed") === 1],
      ["The other one waited for it", count("waited") === 1],
      ["Shopify answered both programs", count("accepted") === 2],
      ["Both ended up with the saved token", count("sameAsSaved") === 2],
      ...checks,
    ]);
    if (count("renewed") === 1 && !count("waited") && count("accepted") === 2)
      console.log("They did not overlap, so this did not test the lock.");
    if (!count("renewed") && !count("error"))
      console.log("Neither renewed it. Is shopify app dev still running?");
    return passed;
  } finally {
    for (const { child } of racers) if (child.connected) child.disconnect();
  }
}

/** One of the two programs in `race`. Sends yes/no answers only. */
async function racer() {
  process.once("disconnect", () => process.exit()); // the main program stopped
  const go = new Promise((resolve) => process.once("message", resolve));
  const send = (message) =>
    new Promise((resolve) => process.send(message, resolve));
  let db;
  try {
    db = await openDatabase();
    await db.$queryRaw`SELECT 1`;
    await send({ type: "ready", ok: true });
    const { credentials } = await go;
    const storage = new LockedSessionStorage(db, {
      getCredentials: async () => credentials,
    });
    const { session, renewed, waited } =
      await storage.loadSessionInfo(SESSION_ID);
    if (!session) throw new SessionError("found no usable session");
    const saved = await read(db);
    await send({
      type: "result",
      renewed,
      waited,
      accepted: await shopifyAccepts(session.accessToken),
      sameAsSaved: saved?.accessToken === session.accessToken,
    });
  } catch (error) {
    const safe = error instanceof SessionError || error instanceof Stop;
    const text = safe ? error.message : "failed (details hidden)";
    await send({ type: "ready", ok: false });
    await send({ type: "result", error: text });
  } finally {
    await db?.$disconnect();
    if (process.connected) process.disconnect();
  }
}

async function where() {
  const db = await openDatabase(); // checks both strings, does not connect
  await db.$disconnect();
  console.log(
    "DATABASE_URL: dev, pooled\nDIRECT_URL: dev, direct\nSame database: yes",
  );
  return true;
}

const [command, ...options] = process.argv.slice(2);
const simulate = options.length === 1 && options[0] === "--simulate-expiry";
const commands = {
  where: options.length ? undefined : where,
  status: options.length ? undefined : status,
  renew: options.length && !simulate ? undefined : () => renew(simulate),
  race: options.length ? undefined : race,
};

if (command === "racer" && process.send) {
  await racer();
} else if (!Object.hasOwn(commands, command ?? "") || !commands[command]) {
  console.log("Use: where | status | renew [--simulate-expiry] | race");
  process.exitCode = 1;
} else {
  try {
    process.exitCode = (await commands[command]()) ? 0 : 1;
  } catch (error) {
    const safe = error instanceof Stop || error instanceof SessionError;
    console.log(
      `\nSTOPPED: ${safe ? error.message : "the database could not be used. Details are hidden."}`,
    );
    process.exitCode = 1;
  }
}
