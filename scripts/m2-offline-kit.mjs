// Shared by the M2 offline tests: a local PostgreSQL, the real store pages, a
// store with a login, an invented Shopify and a real browser.
// Never connects to Neon or the store, and never reads .env. Every person,
// shop and secret here is invented.
import { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";
import { handleJobMessage } from "../app/job-messages.server.mjs";
import { fontFile } from "../app/fonts.server.mjs";
import { handleOwnerPage } from "../app/owner-page.server.mjs";
import { handleResultsAsk } from "../app/shop-results.server.mjs";
import { signAsk, signMessage } from "../app/shop-signing.mjs";
import { storePage } from "../app/store-pages.server.mjs";
import { SHOP, loadAppBuilder } from "./b2b-order-test.mjs";
import { freePort, migrate, startPostgres } from "./local-postgres.mjs";
import { fakeShopify } from "./m2-fake-shopify.mjs";
import { openBrowser } from "./small-browser.mjs";

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.join(HERE, "..");
const [BIN, ...ONLY] = process.argv.slice(2);
if (!BIN) {
  console.log("Give the folder that holds PostgreSQL's initdb and pg_ctl.");
  process.exit(1);
}
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const secret = () => randomBytes(32).toString("hex");

export const CEDAR = "cedar-street-auto";
export const TIN = "tin-lantern-garage";
export const ADVISOR = "1001"; // Cedar Street Auto
export const MECHANIC = "1002"; // Cedar Street Auto
export const TIN_ADVISOR = "2001";
export const STRANGER = "9999"; // logged in, but on nobody's list
export const NAMES = {
  [CEDAR]: "Cedar Street Auto",
  [TIN]: "Tin Lantern Garage",
};
export const APP_SECRET = secret(); // stands in for the app's Shopify secret
export const PREFIX = "/apps/repair-jobs";
export const ROUNDS = 20;

export const work = fs.mkdtempSync(path.join(os.tmpdir(), "m2-tests-"));
export let base; // the address of the local PostgreSQL
// Not the process number: Windows gives an old one to a new program.
export const run = `r${randomBytes(6).toString("hex")}`;

const buildApp = await loadAppBuilder({
  isReady: async () => true,
  loadSession: async () => undefined,
  storeSession: async () => true,
  deleteSession: async () => true,
});
const checkProxy = buildApp({ apiKey: "test", apiSecretKey: APP_SECRET })
  .authenticate.public.appProxy;

/** The query Shopify adds to a store page request, with its signature. */
export function shopifyQuery(
  customerId,
  { key = APP_SECRET, age = 0, extra = {} } = {},
) {
  const params = {
    ...extra, // what the page's own address has after the "?"
    logged_in_customer_id: customerId,
    path_prefix: PREFIX,
    shop: SHOP,
    timestamp: String(Math.floor(Date.now() / 1000) - age),
  };
  // Shopify joins the values of a name that is there more than once.
  const signature = createHmac("sha256", key)
    .update(
      Object.entries(params)
        .map(([k, v]) => `${k}=${v}`)
        .sort()
        .join(""),
    )
    .digest("hex");
  return new URLSearchParams({ ...params, signature });
}

/** The same, for an address with a name more than once: [[name, value], ...]. */
export function repeatedQuery(pairs) {
  const all = [
    ...pairs,
    ["path_prefix", PREFIX],
    ["timestamp", String(Math.floor(Date.now() / 1000))],
  ];
  const joined = new Map();
  for (const [k, v] of all) joined.set(k, [...(joined.get(k) ?? []), v]);
  const signature = createHmac("sha256", APP_SECRET)
    .update(
      [...joined]
        .map(([k, v]) => `${k}=${v.join(",")}`)
        .sort()
        .join(""),
    )
    .digest("hex");
  return new URLSearchParams([...all, ["signature", signature]]);
}

// ---------- one test's own database, app and store ----------

/** The names that can take a phone call. Invented. */
export const PHONE_NAMES = { [CEDAR]: ["Dana", "Lee"], [TIN]: ["Robin"] };
/** Each shop's markup in basis points, as in the real shops. */
export const MARKUP = { [CEDAR]: 4000, [TIN]: 3500 };
export const contactOf = (id) => `gid://shopify/CompanyContact/${id}`;

async function setUp(name) {
  const database = `${run}_${name.replaceAll("-", "_")}`;
  await admin.$executeRawUnsafe(
    `CREATE DATABASE ${database} TEMPLATE ${run}_base`,
  );
  const db = new PrismaClient({
    datasourceUrl: `${base}/${database}?connection_limit=6`,
  });
  for (const id of [CEDAR, TIN])
    await db.shop.create({
      data: {
        id,
        name: NAMES[id],
        store: SHOP,
        companyLocationId: `gid://shopify/CompanyLocation/${id}`,
        companyContactId: contactOf(id),
        markupBps: MARKUP[id],
        checksFirst: false, // most tests are about an order right after the yes
        names: { create: PHONE_NAMES[id].map((n) => ({ name: n })) },
      },
    });
  await db.shopPerson.createMany({
    data: [
      { customerId: ADVISOR, shopId: CEDAR, role: "advisor" },
      { customerId: MECHANIC, shopId: CEDAR, role: "mechanic" },
      { customerId: TIN_ADVISOR, shopId: TIN, role: "advisor" },
    ],
  });
  const secrets = { [CEDAR]: secret(), [TIN]: secret() };
  const cleanUps = [];

  const shopify = fakeShopify({
    [`gid://shopify/CompanyLocation/${CEDAR}`]: CEDAR,
    [`gid://shopify/CompanyLocation/${TIN}`]: TIN,
  });
  const clock = { ahead: 0 }; // milliseconds
  const parts = {
    db,
    checkProxy: async (request) => ({
      ...(await checkProxy(request)),
      admin: shopify.admin,
    }),
    buttonSecret: APP_SECRET,
    startOrder: () => {}, // slice 3's tests use the app as its own program
    appUrl: "https://example.com",
    now: () => Date.now() + clock.ahead,
  };
  let pages;
  /** `place` is what comes after /apps/repair-jobs, as the app's routes read it. */
  const showPage = (place, query, init) => {
    if (pages) return pages(place, query, init);
    const [, jobId, page, last, action] = place
      .split("/")
      .map(decodeURIComponent);
    return storePage(
      parts,
      new Request(`https://example.com/storefront/jobs${place}?${query}`, init),
      ["settings", "waiting"].includes(jobId) && !page
        ? { list: jobId }
        : page === "requests"
          ? { jobId, requestId: last ?? "", action }
          : { jobId, isPicking: page === "parts", sku: last },
    );
  };

  const t = {
    db,
    databaseUrl: `${base}/${database}`,
    secrets,
    cleanUps,
    shopify,
    clock,
    requests: () => db.partRequest.findMany({ orderBy: { createdAt: "asc" } }),
    jobs: () => db.job.findMany({ orderBy: { id: "asc" } }),
    /** A store page, as Shopify would ask for it. */
    page: (customerId, jobId, options) =>
      t.visit(customerId, jobId ? `/${jobId}` : "", options),
    /** Any store page. With `form`, it is a button press. */
    async visit(customerId, place, { form, headers, ...options } = {}) {
      const response = await showPage(
        place,
        shopifyQuery(customerId, options),
        form && { method: "POST", headers, body: new URLSearchParams(form) },
      );
      return {
        policy: response.headers.get("Content-Security-Policy") ?? "",
        status: response.status,
        noStore: /\bno-store\b/.test(
          response.headers.get("Cache-Control") ?? "",
        ),
        text: await response.text(),
      };
    },
    /** A press with any body, also one that never ends. */
    visitRaw: (customerId, place, body) =>
      showPage(place, shopifyQuery(customerId), {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body,
        duplex: "half",
      }),
    /** The same, but with the finished query changed on the way. */
    async changedPage(customerId, change) {
      const query = shopifyQuery(customerId);
      change(query);
      const response = await showPage("", query);
      return { status: response.status, text: await response.text() };
    },
    /** A store page with a finished query of the test's own. */
    async askedWith(query, place = "") {
      const response = await showPage(place, query);
      return { status: response.status, text: await response.text() };
    },
    /** The car owner's phone: opens a link, or answers it. */
    link: async (code, answer) =>
      readReply(
        await handleOwnerPage(parts, phoneRequest(parts.appUrl, code, answer)),
      ),
    /** Uses other pages, such as those of the app as its own program. */
    usePages: (show) => (pages = show),
    /** Sends a message the way shop software would. */
    async send(message, { shop = message.shopId, key, signature, body } = {}) {
      const sent = body ?? JSON.stringify(message);
      const response = await handleJobMessage(
        { db, secrets },
        new Request("https://example.com/shop-messages", {
          method: "POST",
          headers: {
            "X-Shop": shop,
            "X-Signature": signature ?? signMessage(key ?? secrets[shop], sent),
          },
          body: sent,
        }),
      );
      return { status: response.status, ...(await response.json()) };
    },
    /** Asks for a shop's results the way shop software would. */
    async ask(
      shop,
      { got = [], key, signature, now = Date.now(), changes = {}, body } = {},
    ) {
      const sent =
        body ??
        JSON.stringify({
          askNumber: `ask-${secret()}`,
          shopId: shop,
          time: now,
          got,
          ...changes,
        });
      const response = await handleResultsAsk(
        { db, secrets },
        new Request("https://example.com/shop-results", {
          method: "POST",
          headers: {
            "X-Shop": shop,
            "X-Signature": signature ?? signAsk(key ?? secrets[shop], sent),
          },
          body: sent,
        }),
      );
      const text = await response.text();
      return {
        status: response.status,
        signature: response.headers.get("X-Signature"),
        text,
        ...JSON.parse(text),
      };
    },
    /** One web server that plays the app AND the store, with a login. */
    async startStore() {
      const store = {
        loggedIn: "",
        broken: false,
        slow: 0,
        /** A test can put the app's real routes here. */
        font: (_place, name) => fontFile(name),
        seen: [],
        loseAnswers: 0, // so many answers with results never arrive
        lost: 0,
        loseReplies: 0, // so many button presses arrive, but not their replies
        sizes: [], // of every button press, in bytes
        messages: [], // every ask and every answer, as sent
      };
      const busy = new Set();
      const server = http.createServer(async (request, response) => {
        let done;
        const work_ = new Promise((resolve) => (done = resolve));
        busy.add(work_);
        try {
          await serve(request, response);
        } finally {
          busy.delete(work_);
          done();
        }
      });
      const serve = async (request, response) => {
        let answer;
        try {
          const url = new URL(request.url, "http://127.0.0.1");
          const match = url.pathname.match(
            /^\/apps\/repair-jobs((?:\/[^/]+(?:\/parts(?:\/[^/]+)?|\/requests\/[^/]+\/[^/]+)?)?)$/,
          );
          await sleep(store.slow);
          const font = url.pathname.match(
            /^(?:\/apps\/repair-jobs)?\/fonts\/([^/]+)$/,
          );
          if (store.broken) answer = new Response("Broken", { status: 502 });
          else if (font) {
            store.seen.push(`${request.method} ${request.url}`);
            answer = await store.font(url.pathname, font[1]);
          } else if (url.pathname === "/shop-messages") {
            const chunks = [];
            for await (const chunk of request) chunks.push(chunk);
            answer = await handleJobMessage(
              { db, secrets },
              new Request("https://example.com/shop-messages", {
                method: request.method,
                headers: {
                  "X-Shop": request.headers["x-shop"] ?? "",
                  "X-Signature": request.headers["x-signature"] ?? "",
                },
                body: Buffer.concat(chunks),
              }),
            );
          } else if (url.pathname === "/shop-results") {
            const chunks = [];
            for await (const chunk of request) chunks.push(chunk);
            const body = Buffer.concat(chunks);
            answer = await handleResultsAsk(
              { db, secrets },
              new Request("https://example.com/shop-results", {
                method: request.method,
                headers: {
                  "X-Shop": request.headers["x-shop"] ?? "",
                  "X-Signature": request.headers["x-signature"] ?? "",
                },
                body,
              }),
            );
            const text = await answer.clone().text();
            store.messages.push(String(body), text);
            if (store.loseAnswers && text.includes("resultNumber")) {
              store.loseAnswers--;
              store.lost++;
              return request.socket.destroy();
            }
          } else if (url.pathname === "/approve") {
            const chunks = [];
            for await (const chunk of request) chunks.push(chunk);
            store.seen.push(`${request.method} ${request.url}`);
            answer = await handleOwnerPage(
              parts,
              new Request(`${store.address}${request.url}`, {
                method: request.method,
                headers: { Origin: request.headers.origin ?? "" },
                ...(request.method === "POST"
                  ? { body: Buffer.concat(chunks) }
                  : {}),
              }),
            );
          } else if (match) {
            const chunks = [];
            for await (const chunk of request) chunks.push(chunk);
            const extra = Object.fromEntries(url.searchParams);
            store.seen.push(`${request.method} ${request.url}`);
            if (request.method === "POST")
              store.sizes.push(Buffer.concat(chunks).length);
            answer = await showPage(
              match[1],
              shopifyQuery(store.loggedIn, { extra }),
              request.method === "POST"
                ? {
                    method: "POST",
                    headers: {
                      "Content-Type": request.headers["content-type"] ?? "",
                      "Sec-Fetch-Site": request.headers["sec-fetch-site"] ?? "",
                    },
                    body: Buffer.concat(chunks),
                  }
                : undefined,
            );
            if (request.method === "POST" && store.loseReplies) {
              // As a proxy does it. After a cut line, browsers ask again themselves.
              store.loseReplies--;
              answer = new Response("Broken", { status: 502 });
            }
          } else if (url.pathname === "/account/logout") {
            store.loggedIn = "";
            answer = new Response("<body>You are logged out", {
              headers: { "Content-Type": "text/html" },
            });
          } else answer = new Response("Not here", { status: 404 });
        } catch {
          answer = new Response("Test server error", { status: 500 });
        }
        response.writeHead(answer.status, Object.fromEntries(answer.headers));
        response.end(Buffer.from(await answer.arrayBuffer()));
      };
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      cleanUps.push(async () => {
        server.closeAllConnections();
        server.close();
        // Whatever it still answers, before the test's database is closed.
        await Promise.all(busy);
      });
      store.address = `http://127.0.0.1:${server.address().port}`;
      parts.appUrl = store.address; // the links go here too
      return store;
    },
    async openStoreInBrowser() {
      const store = await t.startStore();
      const browser = await openBrowser();
      cleanUps.push(browser.close);
      return { store, browser, list: `${store.address}${PREFIX}` };
    },
    /** The real shop system program, started the way a person starts it. */
    async startShopSystem(
      address,
      { stateFile = path.join(work, `${secret()}.json`), env = {} } = {},
    ) {
      const port = await freePort();
      const child = spawn(
        process.execPath,
        [path.join(HERE, "shop-system.mjs"), address, String(port)],
        {
          windowsHide: true,
          env: {
            SystemRoot: process.env.SystemRoot,
            SHOP_SYSTEM_STATE: stateFile,
            SHOP_SYSTEM_EVERY_MS: "100",
            SHOP_SYSTEM_SECRET_CEDAR_STREET_AUTO: secrets[CEDAR],
            SHOP_SYSTEM_SECRET_TIN_LANTERN_GARAGE: secrets[TIN],
            ...env,
          },
        },
      );
      const seen = { output: "" };
      child.stdout.on("data", (x) => (seen.output += x));
      child.stderr.on("data", (x) => (seen.output += x));
      const over = new Promise((resolve) => child.once("exit", resolve));
      const stop = async () => {
        child.kill();
        await over;
      };
      cleanUps.push(stop);
      const home = `http://127.0.0.1:${port}`;
      for (let i = 0; i < 200 && !seen.output.includes(home); i++) {
        if (child.exitCode !== null) break;
        await sleep(50);
      }
      if (!seen.output.includes(home))
        throw new Error(`the shop system did not start: ${seen.output}`);
      const form = {
        formCode: (await (await fetch(home)).text()).match(
          /name="formCode" value="([^"]+)"/,
        )?.[1],
        shopId: CEDAR,
        repairOrderNumber: "4127",
        vehicle: "2019 Alder Crossing",
        vin: VIN,
        work: "Front brakes",
        approved: "462.00",
        status: "open",
      };
      return {
        stop,
        seen,
        home,
        port,
        form,
        stateFile,
        show: async () => (await fetch(home)).text(),
        jobs: async () => (await fetch(`${home}/jobs`)).text(),
        press: async (action, changes = {}, headers = { Origin: home }) => {
          const response = await fetch(`${home}/send`, {
            method: "POST",
            headers,
            body: new URLSearchParams({ ...form, ...changes, action }),
          });
          return { status: response.status, text: await response.text() };
        },
      };
    },
    async close() {
      for (const cleanUp of cleanUps.reverse()) await cleanUp();
      await db.$disconnect();
    },
  };
  return t;
}

/** What a phone sends. `answer` is { answer, name, totalCents }, or nothing. */
export const phoneRequest = (appUrl, code, answer = {}) =>
  new Request(`${appUrl}/approve`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: appUrl },
    body: JSON.stringify({ code, ...answer }),
  });
export const readReply = async (response) => {
  const text = await response.text();
  return { status: response.status, text, ...JSON.parse(text) };
};

export const VIN = "1ALDR19X0BRAK4127"; // invented
export let numbers = 0;
export const message = (changes = {}) => {
  numbers += 1;
  return {
    messageNumber: `msg-${numbers}`,
    shopId: CEDAR,
    repairOrderNumber: "4127",
    vehicle: "2019 Alder Crossing",
    vin: VIN,
    work: "Front brakes",
    approvedCents: 46200,
    status: "open",
    changeNumber: numbers,
    ...changes,
  };
};
export const plain = (value) =>
  JSON.stringify(value, (_, v) => (typeof v === "bigint" ? String(v) : v));
export const same = (a, b) => plain(a) === plain(b);
export const has = (word) => (text) => text.includes(word);
export const lacks = (word) => (text) => !text.includes(word) && text !== "";

/** Sends pairs at the same moment and counts the rounds that end right. */
export async function race(t, makePair, isRight) {
  let right = 0;
  let wrong = "";
  for (let i = 0; i < ROUNDS; i++) {
    const repairOrderNumber = `race-${i}`;
    const pair = makePair(repairOrderNumber);
    const replies = await Promise.all(pair.map((m) => t.send(m)));
    const jobs = await t.db.job.findMany({ where: { repairOrderNumber } });
    if (isRight(jobs, replies, pair)) right++;
    else wrong ||= plain({ jobs: jobs.length, replies });
  }
  return [right === ROUNDS, `${right} of ${ROUNDS} rounds. ${wrong}`];
}

// ---------- run ----------

export let admin;
let postgres;

/** Runs the tests named on the command line, or all of them. */
export async function runTests(tests) {
  // More at once would make the computer slow, and then a test can fail for
  // that reason only.
  const atOnce = Math.max(2, Math.min(8, Math.floor(os.cpus().length / 2)));
  const results = [];
  const startedAt = Date.now();
  try {
    // The rule-breaking script shares one server between its runs.
    if (process.env.M2_TEST_PG) base = process.env.M2_TEST_PG;
    else {
      postgres = await startPostgres(BIN);
      base = postgres.base;
    }
    admin = new PrismaClient({
      datasourceUrl: `${base}/postgres?connection_limit=2`,
    });
    await admin.$executeRawUnsafe(`CREATE DATABASE ${run}_base`);
    const { ok, output } = migrate(`${base}/${run}_base`);
    if (!ok) throw new Error(output);
    console.log("Migrations applied to local PostgreSQL.");

    const unknown = ONLY.filter((name) => !tests[name]);
    if (unknown.length) throw new Error(`No such test: ${unknown.join(", ")}`);
    const names = ONLY.length ? ONLY : Object.keys(tests);
    const waiting = [...names];
    const runNext = async () => {
      for (let name; (name = waiting.shift());) {
        const from = Date.now();
        const checks = [];
        const check = (what, ok, detail = "") =>
          checks.push({ what, ok: Boolean(ok), detail });
        let t;
        try {
          t = await setUp(name);
          await tests[name](t, check);
        } catch (error) {
          check(`test ran (${error.message})`, false);
        }
        const bad = checks.filter((c) => !c.ok);
        results.push(bad.length === 0);
        console.log(
          `${bad.length ? "FAIL" : "PASS"}  ${name} (${checks.length} checks, ${((Date.now() - from) / 1000).toFixed(0)} s)`,
        );
        for (const c of bad)
          console.log(`      ${c.what}: ${String(c.detail).slice(0, 600)}`);
        await t?.close();
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(atOnce, names.length) }, runNext),
    );
  } catch (error) {
    results.push(false);
    console.log(`STOPPED: ${error.message}`);
  } finally {
    await admin?.$disconnect();
    postgres?.stop();
    fs.rmSync(work, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 200,
    });
  }
  const passed = results.filter(Boolean).length;
  console.log(
    `\nRESULT: ${passed} of ${results.length} tests passed in ${((Date.now() - startedAt) / 1000).toFixed(0)} s`,
  );
  process.exitCode = passed === results.length ? 0 : 1;
}
