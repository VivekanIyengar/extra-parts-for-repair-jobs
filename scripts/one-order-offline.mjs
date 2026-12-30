// Item 5 offline tests: separate programs, real local PostgreSQL, fake Shopify.
// Never connects to Neon or the store, and never reads .env.
//   node scripts/one-order-offline.mjs <folder with initdb and pg_ctl> [test names]
// Optional settings: ORDER_TEST_SPEED (1 = real time), ORDER_TEST_SHOW, and
// ORDER_TEST_POOLER, the path of pgbouncer, to connect the way Neon does.
import { fork, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, "..");
const [BIN, ...ONLY] = process.argv.slice(2);
if (!BIN) {
  console.log("Give the folder that holds PostgreSQL's initdb and pg_ctl.");
  process.exit(1);
}
const SPEED = Number(process.env.ORDER_TEST_SPEED ?? 12); // times faster than real
const AT_ONCE = Math.max(2, Math.min(8, Math.floor(os.cpus().length / 2)));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const real = (seconds) => Math.round((seconds * 1000) / SPEED);

const work = fs.mkdtempSync(path.join(os.tmpdir(), "one-order-"));
const data = path.join(work, "pg");
const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
const port = await freePort();
const POOLER = process.env.ORDER_TEST_POOLER;
const poolerPort = POOLER ? await freePort() : null;
const url = (name) =>
  `postgresql://postgres@127.0.0.1:${port}/${name}?connection_limit=2`;
const tool = (name, args) => {
  const result = spawnSync(path.join(BIN, name), args, {
    stdio: "ignore",
    windowsHide: true,
  });
  if (result.status !== 0) throw new Error(`${name} failed`);
};

// ---------- one test's own database, fake Shopify and programs ----------

async function setUp(name, config) {
  const database = `t_${name.replaceAll("-", "_")}`;
  await admin.$executeRawUnsafe(`CREATE DATABASE ${database} TEMPLATE base`);
  const fake = fork(
    path.join(HERE, "one-order-fake-shopify.mjs"),
    [JSON.stringify(config)],
    { silent: true },
  );
  const { url: shopify } = await new Promise((resolve) =>
    fake.once("message", resolve),
  );
  const env = {
    ...process.env,
    DATABASE_URL: "",
    DIRECT_URL: "",
    ORDER_TEST_OFFLINE: JSON.stringify({
      shopify,
      database: POOLER
        ? url(database).replace(`:${port}/`, `:${poolerPort}/`)
        : url(database),
      speed: SPEED,
      progress: path.join(work, `${name}.json`),
    }),
  };
  const db = new PrismaClient({ datasourceUrl: url(database) });
  const lines = [];
  const children = new Set();
  const t = {
    db,
    lines,
    env,
    state: () => t.fake("STATE"),
    // Plays the website customer or the store's staff.
    async fake(name, variables) {
      const response = await fetch(shopify, {
        method: "POST",
        body: JSON.stringify({ name, variables }),
      });
      return (await response.json()).data;
    },
    newest: () =>
      t.db.orderRequest.findFirst({ orderBy: { createdAt: "desc" } }),
    casesDone(...names) {
      fs.writeFileSync(
        path.join(work, `${name}.json.last-part`),
        JSON.stringify(
          Object.fromEntries(names.map((n) => [n, { result: "clear" }])),
        ),
      );
    },
    // Uses the real checkout script. Each turn waits for a question, then types
    // the answer. An answer can be a function that does something first.
    async talk(args, ...turns) {
      const child = spawn(
        process.execPath,
        [path.join(HERE, "last-part-checkout.mjs"), ...args],
        { env, windowsHide: true },
      );
      children.add(child);
      let output = "";
      t.killTalk = () => child.kill();
      t.output = () => output;
      let isOver = false;
      child.stdout.on("data", (x) => (output += x));
      child.stderr.on("data", (x) => (output += x));
      child.stdin.on("error", () => {});
      const closed = new Promise((resolve) =>
        child.on("close", (code) => {
          isOver = true;
          resolve(code);
        }),
      );
      let from = 0;
      for (const [question, answer] of turns) {
        while (!output.slice(from).includes(question) && !isOver)
          await sleep(20);
        if (isOver) break;
        from = output.length;
        const text = typeof answer === "function" ? await answer() : answer;
        if (text === null) child.stdin.end();
        else child.stdin.write(`${text}\n`);
      }
      child.stdin.end(); // no more answers: an extra question gets none
      const code = await closed;
      children.delete(child);
      lines.push(output);
      return { code, output };
    },
    async request(place) {
      const { saveRequest } = await import("./one-order.mjs");
      return (
        await saveRequest(db, {
          locationId: `gid://shopify/Location/${place === "North" ? 1 : 2}`,
          locationName: `Millrace ${place}`,
        })
      ).id;
    },
    wakeFile: path.join(work, `${name}.wake`),
    wake: () => fs.writeFileSync(t.wakeFile, ""),
    // Starts a program and lets it go once it is connected.
    async start(options) {
      const child = fork(
        path.join(HERE, "one-order-worker.mjs"),
        [JSON.stringify({ action: "yes", ...options })],
        { env, silent: true },
      );
      children.add(child);
      const seen = {};
      let isReady;
      const ready = new Promise((resolve) => (isReady = resolve));
      child.on("message", (m) => {
        Object.assign(seen, m);
        isReady();
      });
      for (const stream of [child.stdout, child.stderr])
        stream.on("data", (text) => lines.push(String(text).trimEnd()));
      const finished = new Promise((resolve) =>
        child.on("close", () => {
          children.delete(child);
          isReady();
          resolve(seen);
        }),
      );
      await ready;
      return { go: () => child.send("go"), finished };
    },
    async together(...list) {
      const programs = await Promise.all(list.map(t.start));
      programs.forEach((p) => p.go());
      return Promise.all(programs.map((p) => p.finished));
    },
    async waitFor(text) {
      for (let i = 0; i < 1200; i++) {
        if (lines.some((l) => l.includes(text))) return;
        await sleep(25);
      }
      throw new Error(`never saw "${text}"`);
    },
    // Uses the real-run script itself, and types the answer.
    async runScript(args, answer = "go") {
      const child = spawn(
        process.execPath,
        [path.join(HERE, "one-order-run.mjs"), ...args],
        { env, windowsHide: true },
      );
      children.add(child);
      let output = "";
      child.stdout.on("data", (x) => (output += x));
      child.stderr.on("data", (x) => (output += x));
      child.stdin.on("error", () => {});
      child.stdin.end(`${answer}\n`);
      const code = await new Promise((resolve) => child.on("close", resolve));
      children.delete(child);
      lines.push(output);
      return { code, output };
    },
    async close() {
      for (const child of children) child.kill();
      fake.disconnect();
      await db.$disconnect();
    },
  };
  return t;
}

// ---------- the tests ----------

// The usual answers in a checkout case.
const GO = ['Type "go"', "go"];
const READY = ["say so", "ready"];
const PAY = (t, at) => [
  "Click Pay NOW",
  async () => ((await t.fake("PAY", { at })).paid ? "paid" : "refused"),
];
const setNorth1 = (t) => t.fake("SET_STOCK", { north: 1, main: 0 });
const verdictOf = (output) =>
  output.match(/==== RESULT: \w+ ====\r?\n(.+)/)?.[1].trim();

const results = [];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Checks what the fake Shopify really holds, not what the programs say. */
async function expectState(t, check, { orders, stock, lowest = 0, open }) {
  const s = await t.state();
  check("orders", s.orders.length === orders, `${s.orders.length}`);
  check(
    "never two orders for one request",
    new Set(s.orders).size === s.orders.length,
    s.orders.join(),
  );
  check(
    "stock Main/North",
    same(
      s.levels.map((l) => l[1]),
      stock,
    ),
    s.levels.map((l) => l[1]).join("/"),
  );
  check("never below zero", s.lowest >= lowest, `lowest ${s.lowest}`);
  if (open !== undefined)
    check("open drafts", s.open.length === open, `${s.open.length}`);
  return s;
}

const tests = {
  "two-yeses": [
    { north: 2 },
    async (t, check) => {
      const id = await t.request("North");
      const all = await t.together(
        ...["A", "B", "C", "D"].map((who) => ({ who, id })),
      );
      const ids = all.map((x) => x.result?.orderId);
      check("all four got the same order", ids[0] && new Set(ids).size === 1);
      check(
        "one first yes",
        t.lines.join("\n").split("said yes FIRST").length === 2,
      );
      const s = await expectState(t, check, {
        orders: 1,
        stock: [0, 1],
        open: 0,
      });
      check("one complete sent", s.counts.CompleteDraft === 1);
    },
  ],

  // Kills the program at every point where something could be lost.
  ...Object.fromEntries(
    [
      "before:Preflight",
      "before:CreateDraft",
      "after:CreateDraft",
      "saved:drafted",
      "after:AddTerms",
      "reserve:checked",
      "before:ReservePart",
      "after:ReservePart",
      "reserve:shown",
      "before-completing",
      "saved:completing",
      "after:CompleteDraft",
      "saved:ordered",
      "before:MoveFulfillmentOrder",
      "after:MoveFulfillmentOrder",
    ].map((killAt) => [
      `kill-${killAt.replace(":", "-").toLowerCase()}`,
      [
        { north: 1, main: 1 }, // the fake picks Main, so a move is needed
        async (t, check) => {
          const id = await t.request("North");
          const [a] = await t.together({ who: "A", id, killAt });
          check("was killed", a.killed === killAt);
          const [b] = await t.together({ who: "B", id });
          check("next one finished", b.result?.status === "done", b.error);
          check(
            "a reservation that can be removed is not waited for",
            !t.lines.join("\n").includes("waiting until it ends by itself"),
          );
          await expectState(t, check, { orders: 1, stock: [1, 0], open: 0 });
        },
      ],
    ]),
  ),

  "lost-draft-reply": [
    { north: 1, searchLag: real(20), dropReplies: { CreateDraft: 1 } },
    async (t, check) => {
      const id = await t.request("North");
      const [a] = await t.together({ who: "A", id });
      check("finished", a.result?.status === "done", a.error);
      const s = await expectState(t, check, {
        orders: 1,
        stock: [0, 0],
        open: 0,
      });
      check("found it, made one draft", s.counts.CreateDraft === 1);
    },
  ],

  // Search is slower than the search time: a second draft, but one order.
  "lost-draft-reply-search-too-slow": [
    { north: 2, searchLag: real(90), dropReplies: { CreateDraft: 1 } },
    async (t, check) => {
      const id = await t.request("North");
      const [a] = await t.together({ who: "A", id });
      check("finished", a.result?.status === "done", a.error);
      const s = await expectState(t, check, {
        orders: 1,
        stock: [0, 1],
        open: 1,
      });
      check("two drafts were made", s.counts.CreateDraft === 2);
    },
  ],

  "lost-complete-reply": [
    { north: 2, searchLag: real(300), dropReplies: { CompleteDraft: 1 } },
    async (t, check) => {
      const id = await t.request("North");
      const [a] = await t.together({ who: "A", id });
      const [b] = await t.together({ who: "B", id });
      check(
        "both got the order",
        a.result?.orderId && a.result.orderId === b.result?.orderId,
      );
      const s = await expectState(t, check, {
        orders: 1,
        stock: [0, 1],
        open: 0,
      });
      check("one complete sent", s.counts.CompleteDraft === 1);
    },
  ],

  // The order appears while the app is reserving the part for a second try.
  "complete-takes-effect-late": [
    { north: 2, completeDelays: [real(85)] },
    async (t, check) => {
      const id = await t.request("North");
      const [a] = await t.together({ who: "A", id });
      check("finished", a.result?.status === "done", a.error);
      const s = await expectState(t, check, {
        orders: 1,
        stock: [0, 1],
        open: 0,
      });
      check("no second complete", s.counts.CompleteDraft === 1);
    },
  ],

  // Shopify acts on the first complete only after the second one was sent.
  "complete-takes-effect-very-late": [
    { north: 2, completeDelays: [real(135)] },
    async (t, check) => {
      const id = await t.request("North");
      const [a] = await t.together({ who: "A", id });
      check("finished", a.result?.status === "done", a.error);
      await sleep(real(30));
      const s = await expectState(t, check, {
        orders: 1,
        stock: [0, 1],
        open: 0,
      });
      check("two completes sent", s.counts.CompleteDraft === 2);
    },
  ],

  // The old program freezes, another takes over, then the old one wakes up.
  ...Object.fromEntries(
    [
      ["before:CreateDraft", 0, 1],
      ["sending:CreateDraft", 1, 1],
      ["before-completing", 0, 1],
      ["before:CompleteDraft", 0, 1],
      ["sending:CompleteDraft", 0, 2],
      ["during:CompleteDraft", 0, 1],
      ["sending:ReservePart", 0, 1],
      ["sending:MoveFulfillmentOrder", 0, 1],
    ].map(([freezeAt, open, completes]) => [
      `wakes-late-${freezeAt.replace(":", "-").toLowerCase()}`,
      [
        { north: 1, main: 1 },
        async (t, check) => {
          const id = await t.request("North");
          const a = await t.start({
            who: "OLD",
            id,
            freezeAt,
            wakeFile: t.wakeFile,
          });
          a.go();
          await t.waitFor("FROZEN");
          const [b] = await t.together({ who: "NEW", id });
          check("new one finished", b.result?.status === "done", b.error);
          const text = t.lines.join("\n");
          check("new one took over", text.includes("TOOK OVER"));
          check("old one was still frozen", !text.includes("AWAKE"));
          t.wake();
          const old = await a.finished;
          check(
            "old one woke up and got the same order",
            old.result?.orderId === b.result?.orderId,
            old.error,
          );
          await sleep(300);
          const s = await expectState(t, check, {
            orders: 1,
            stock: [1, 0],
            open,
          });
          check(
            `${completes} complete(s) reached Shopify`,
            s.counts.CompleteDraft === completes,
            `${s.counts.CompleteDraft}`,
          );
        },
      ],
    ]),
  ),

  // The old program wakes up in the middle of the NEXT request's turn.
  "wakes-late-during-next-request": [
    { north: 1, main: 1, completeDelays: [0, real(8), 0] },
    async (t, check) => {
      const [first, second] = [
        await t.request("North"),
        await t.request("Main"),
      ];
      const a = await t.start({
        who: "OLD",
        id: first,
        freezeAt: "sending:CompleteDraft",
        wakeFile: t.wakeFile,
      });
      a.go();
      await t.waitFor("FROZEN");
      const next = t.together({ who: "NEW", id: second });
      await t.waitFor(`NEW: ${second}: completing`);
      t.wake();
      const [b] = await next;
      const old = await a.finished;
      check(
        "both done",
        b.result?.status === "done" && old.result?.status === "done",
      );
      await sleep(300);
      const s = await expectState(t, check, {
        orders: 2,
        stock: [0, 0],
        open: 0,
      });
      check("the late complete reached Shopify", s.counts.CompleteDraft === 3);
    },
  ],

  "slow-but-alive-is-not-replaced": [
    { north: 2, completeDelays: [real(12)] },
    async (t, check) => {
      const id = await t.request("North");
      const [a, b] = await t.together({ who: "A", id }, { who: "B", id });
      check(
        "same order",
        a.result?.orderId && a.result.orderId === b.result?.orderId,
      );
      check("no takeover", !t.lines.join("\n").includes("TOOK OVER"));
      await expectState(t, check, { orders: 1, stock: [0, 1], open: 0 });
    },
  ],

  "last-part-two-locations": [
    { north: 1, main: 0 },
    async (t, check) => {
      const [n, m] = [await t.request("North"), await t.request("Main")];
      const [a, b] = await t.together({ who: "A", id: n }, { who: "B", id: m });
      check("North ordered", a.result?.status === "done", a.error);
      check(
        "Main told sold out",
        b.result?.status === "sold_out",
        b.result?.message,
      );
      await expectState(t, check, { orders: 1, stock: [0, 0], open: 0 });
    },
  ],

  "last-part-crowd": [
    { north: 1, main: 2 },
    async (t, check) => {
      const places = ["North", "Main", "Main", "North", "Main", "North"];
      const ids = [];
      for (const place of places) ids.push(await t.request(place));
      const all = await t.together(
        ...ids.map((id, i) => ({ who: `P${i}`, id })),
      );
      const got = all.map((x) => x.result?.status);
      check(
        "three ordered, three sold out",
        got.filter((x) => x === "done").length === 3 &&
          got.filter((x) => x === "sold_out").length === 3,
        got.join(),
      );
      await expectState(t, check, { orders: 3, stock: [0, 0], open: 0 });
    },
  ],

  "resend-off-asks-for-a-person": [
    { north: 2 },
    async (t, check) => {
      const [id, other] = [await t.request("North"), await t.request("North")];
      await t.together({ who: "A", id, killAt: "saved:completing" });
      const [b] = await t.together({ who: "B", id, resend: false });
      check("needs a person", b.result?.status === "needs_person");
      const [c] = await t.together({ who: "C", id: other });
      check(
        "next request waits",
        c.result?.message?.includes("needs a person"),
      );
      // A complete may have been sent, so nobody touches the reservation.
      await expectState(t, check, { orders: 0, stock: [0, 1], open: 1 });
      await sleep(real(300));
      await expectState(t, check, { orders: 0, stock: [0, 2], open: 1 });
    },
  ],

  // The server stops with the last part reserved, and removing it does nothing.
  // The next one must wait until it ends, and not say "sold out".
  "reserved-by-a-dead-program-ends-by-itself": [
    { north: 1, keepsReservation: true },
    async (t, check) => {
      const id = await t.request("North");
      const [a] = await t.together({ who: "A", id, killAt: "reserve:shown" });
      check("was killed", a.killed === "reserve:shown");
      const s = await t.state();
      check(
        "start: reserved, nothing is available",
        s.reserved === 1 && s.levels[1][1] === 0,
      );
      const [b] = await t.together({ who: "B", id });
      check("next one finished", b.result?.status === "done", b.error);
      check(
        "it waited",
        t.lines.join("\n").includes("waiting until it ends by itself"),
      );
      await expectState(t, check, { orders: 1, stock: [0, 0], open: 0 });
    },
  ],

  // The same, but a customer really buys one meanwhile. That sale is not ours.
  "reserved-by-a-dead-program-and-a-real-sale": [
    { north: 2, main: 0 },
    async (t, check) => {
      const [id, next] = [await t.request("North"), await t.request("North")];
      await t.together({ who: "A", id, killAt: "reserve:shown" });
      check(
        "the customer paid",
        (await t.fake("PAY", { at: "Millrace North" })).paid,
      );
      check(
        "start: nothing is available",
        (await t.state()).levels[1][1] === 0,
      );
      const [b] = await t.together({ who: "B", id });
      check("our part is still ours", b.result?.status === "done", b.error);
      const [c] = await t.together({ who: "C", id: next });
      check(
        "the next one is told sold out",
        c.result?.status === "sold_out",
        c.error,
      );
      await expectState(t, check, { orders: 2, stock: [0, 0], open: 0 });
    },
  ],

  // The real-run script, from the first run to the last.
  "real-run-script": [
    { north: 8, main: 1, searchLag: real(20) },
    async (t, check) => {
      const early = await t.runScript(["killed"]);
      check(
        "refuses the wrong sequence",
        early.output.includes("must pass first"),
      );
      const no = await t.runScript(["double"], "no");
      check(
        "anything but go stops it",
        no.output.includes("Nothing was created"),
      );
      for (const name of [
        "double",
        "two-yeses",
        "killed",
        "lost-reply",
        "last-part",
      ]) {
        const { code, output } = await t.runScript([name]);
        check(`${name} passed`, code === 0, output.slice(-1500));
        check(
          `${name} printed its plan first`,
          output.indexOf("Real orders it will place") <
            output.indexOf("Saved request"),
        );
      }
      await expectState(t, check, { orders: 9, stock: [0, 0], open: 0 });
    },
  ],

  // If Shopify does make two orders, the script must notice and block the rest.
  "real-run-script-stops": [
    { north: 8, main: 1, allowDouble: true },
    async (t, check) => {
      const { code, output } = await t.runScript(["double"]);
      check(
        "failed",
        code === 1 && output.includes("FAIL  Exactly 1 order(s)"),
        output.slice(-1500),
      );
      const next = await t.runScript(["two-yeses"]);
      check(
        "next run is blocked",
        next.code === 1 && next.output.includes("did not pass"),
      );
      const s = await t.state();
      check("nothing sent after the failure", s.counts.CreateDraft === 1);
    },
  ],

  "real-run-script-wrong-stock": [
    { north: 5, main: 1 },
    async (t, check) => {
      const { code, output } = await t.runScript(["double"]);
      check("refused", code === 1 && output.includes("needs exactly North 8"));
      const s = await t.state();
      check("nothing was made", !s.counts.CreateDraft);
    },
  ],

  // ---- item 3: the app's order meets a website checkout ----

  // Shopify refuses whoever comes second. All five cases, in order.
  "checkout-all-refused": [
    { north: 1, draftsNeedStock: true, searchLag: real(10) },
    async (t, check) => {
      const early = await t.talk(["b1"], GO);
      check("trial must come first", early.output.includes("must come first"));
      const no = await t.talk(["trial"], ['Type "go"', "no"]);
      check("anything but go stops it", no.output.includes("Not started"));
      const stop = await t.talk(["trial"], GO, ["say so", "stop"]);
      check("stop sends nothing", stop.output.includes("Nothing was sent"));
      for (const [name, status, payment] of [
        ["trial", null, "paid"],
        ["a", "done", "refused"],
        ["b1", "done", "refused"], // was sold twice before case D
        ["b3", "done", "refused"],
        ["c", "sold_out", "paid"],
      ]) {
        await setNorth1(t);
        // A wrong word is asked again.
        const { code, output } = await t.talk(
          [name],
          GO,
          ["say so", "huh"],
          READY,
          PAY(t),
        );
        check(`${name} is clear`, code === 0, output.slice(-2500));
        check(
          `${name}: published, so it passes`,
          output.includes("PASS  The product is in the Online Store channel"),
        );
        check(`${name} sold once`, verdictOf(output) === "SOLD ONCE");
        check(`${name}: ${payment}`, output.includes(`payment: ${payment}`));
        if (status)
          check(`${name}: ${status}`, (await t.newest()).status === status);
      }
      check("no draft in case c", (await t.newest()).draftId === null);
      const s = await t.state();
      check("five orders", s.orders.length === 5, s.orders.join());
    },
  ],

  "checkout-a-sold-twice-not-noticed": [
    { north: 1, websiteOversells: true },
    async (t, check) => {
      t.casesDone("trial");
      const { code, output } = await t.talk(["a"], GO, READY, PAY(t));
      check("clear", code === 0, output.slice(-2500));
      check(
        "says so",
        verdictOf(output) === "SOLD TWICE, NOT NOTICED",
        verdictOf(output),
      );
      check("two orders", (await t.state()).orders.length === 2);
    },
  ],

  // The website sells the reserved part anyway, and Shopify accepts the app's
  // order with no stock left, at either location. The app must notice.
  ...Object.fromEntries(
    ["North", "Main"].map((place) => [
      `checkout-b1-sold-twice-${place.toLowerCase()}`,
      [
        {
          north: 1,
          draftsGoTo: `Millrace ${place}`,
          websiteOversells: true,
        },
        async (t, check) => {
          t.casesDone("trial", "a");
          const { code, output } = await t.talk(
            ["b1"],
            GO,
            READY,
            PAY(t, "Millrace North"),
          );
          check("clear", code === 0, output.slice(-2500));
          check(
            "says so",
            verdictOf(output) === "SOLD TWICE AND NOTICED",
            verdictOf(output),
          );
          const { id } = await t.newest();
          check("tells how to release", output.includes(`release ${id}`));
          await setNorth1(t);
          const next = await t.talk(["b3"], GO);
          check("next case waits", next.output.includes("holds the part"));
          const wrong = await t.talk(
            ["release", id],
            ["Type the request number", "yes"],
          );
          check("needs the number", wrong.output.includes("Not released"));
          check("still held", (await t.newest()).holdsTurn);
          const done = await t.talk(
            ["release", id],
            ["Type the request number", id],
          );
          const row = await t.newest();
          check(
            "released as done",
            done.code === 0 && row.status === "done" && !row.holdsTurn,
            done.output,
          );
          const again = await t.talk(["release", id]);
          check("only once", again.output.includes("nothing to release"));
          check("orders untouched", (await t.state()).orders.length === 2);
        },
      ],
    ]),
  ),

  // Shopify gives the app's order to Main, so North still looks free.
  "checkout-b3-sold-twice": [
    { north: 1, draftsGoTo: "Millrace Main" },
    async (t, check) => {
      t.casesDone("trial", "a", "b1");
      const { code, output } = await t.talk(["b3"], GO, READY, PAY(t));
      check("clear", code === 0, output.slice(-2500));
      check(
        "says so",
        verdictOf(output) === "SOLD TWICE AND NOTICED",
        verdictOf(output),
      );
      check(
        "recorded the stock at that moment",
        /before you try to pay: Millrace Main -1, Millrace North 1/.test(
          output,
        ),
      );
      check(
        "the app was frozen while you paid",
        output.indexOf("You answered: paid") < output.indexOf("AWAKE"),
      );
    },
  ],

  // With no sale on the website, the app moves its order to North.
  "checkout-b3-moved": [
    { north: 1, draftsGoTo: "Millrace Main" },
    async (t, check) => {
      t.casesDone("trial", "a", "b1");
      const { code, output } = await t.talk(["b3"], GO, READY, [
        "Click Pay NOW",
        "refused",
      ]);
      check("clear", code === 0, output.slice(-2500));
      check("sold once", verdictOf(output) === "SOLD ONCE");
      check("done", (await t.newest()).status === "done");
    },
  ],

  // ---- case D: reserve the part first ----

  "checkout-d1-website-refused": [
    { north: 1, reserveLag: real(6) },
    async (t, check) => {
      t.casesDone("trial", "a", "b1", "b3", "c");
      const { code, output } = await t.talk(["d1"], GO, READY, PAY(t));
      check("clear", code === 0, output.slice(-2500));
      check("sold once", verdictOf(output) === "SOLD ONCE");
      check("website refused", output.includes("payment: refused"));
      check("done", (await t.newest()).status === "done");
      check(
        "decided only after the reservation showed",
        output.includes("at the decision: Millrace Main 0, Millrace North 0"),
      );
      await expectState(t, check, { orders: 1, stock: [0, 0], open: 0 });
    },
  ],

  // The website sells the part although it is reserved. The app must not order.
  "checkout-d1-website-sells-too": [
    { north: 1, websiteOversells: true },
    async (t, check) => {
      t.casesDone("trial", "a", "b1", "b3", "c");
      const { code, output } = await t.talk(["d1"], GO, READY, PAY(t));
      check("clear", code === 0, output.slice(-2500));
      check("sold once", verdictOf(output) === "SOLD ONCE", verdictOf(output));
      check("says why", output.includes("one reservation can't explain"));
      const s = await expectState(t, check, {
        orders: 1,
        stock: [-1, 1], // the website's sale went to Main; North is free again
        lowest: -1,
        open: 1,
      });
      check("never tried to order", !s.counts.CompleteDraft);
      const { id, status, draftId } = await t.newest();
      check("needs a person", status === "needs_person");
      const early = await t.talk(["release", id]);
      check(
        "no release while the draft is open",
        early.code === 1 && early.output.includes("still open"),
        early.output,
      );
      await t.fake("DELETE_DRAFT", { id: draftId });
      const done = await t.talk(
        ["release", id],
        ["Type the request number", id],
      );
      check("can be released for D2", done.code === 0, done.output);
    },
  ],

  // The person pays so late that the reservation is gone.
  "checkout-d1-reservation-ran-out": [
    { north: 1 },
    async (t, check) => {
      t.casesDone("trial", "a", "b1", "b3", "c");
      const { output } = await t.talk(["d1"], GO, READY, [
        "Click Pay NOW",
        async () => {
          await sleep(real(310));
          return "refused";
        },
      ]);
      const s = await t.state();
      check("says so", output.includes("The reservation ran out"));
      check("nothing was ordered", !s.counts.CompleteDraft && !s.orders.length);
    },
  ],

  // The reservation counts against North, where the part was just sold, or
  // against Main, like in the real case D2. North then reads 0, but that is the
  // website's sale, not our reservation.
  ...Object.fromEntries(
    [
      ["north", "Millrace North", "Millrace Main 0, Millrace North -1"],
      ["main", "Millrace Main", "Millrace Main -1, Millrace North 0"],
    ].map(([name, reservesAt, seen]) => [
      `checkout-d2-reserved-at-${name}`,
      [
        { north: 1, reservesAt, reserveLag: real(6) },
        async (t, check) => {
          t.casesDone("trial", "a", "b1", "b3", "c", "d1");
          const { code, output } = await t.talk(["d2"], GO, READY, PAY(t));
          check("clear", code === 0, output.slice(-2500));
          check("sold once", verdictOf(output) === "SOLD ONCE");
          check("sold out", (await t.newest()).status === "sold_out");
          check(
            "saw where the reservation landed",
            output.includes(`at the decision: ${seen}`),
            output.slice(-2500),
          );
          const s = await expectState(t, check, {
            orders: 1,
            stock: [0, 0],
            lowest: -1,
            open: 0, // new: a stopped request deletes its draft
          });
          check("never tried to order", !s.counts.CompleteDraft);
          check(
            "the reservation went before the draft",
            s.counts.RemoveReservation === 1 && !s.deletedWhileReserved,
          );
        },
      ],
    ]),
  ),

  // The customer takes North's last part. Main has 5, and gets the reservation.
  "reserve-at-main-north-just-sold": [
    { north: 1, main: 5, reservesAt: "Millrace Main" },
    async (t, check) => {
      const id = await t.request("North");
      const app = await t.start({
        who: "APP",
        id,
        freezeAt: "reserve:checked",
        wakeFile: t.wakeFile,
      });
      app.go();
      await t.waitFor("FROZEN");
      await t.fake("PAY", { at: "Millrace North" });
      check("North is sold", same((await t.state()).levels[1][1], 0));
      t.wake();
      const seen = await app.finished;
      check("sold out", seen.result?.status === "sold_out", seen.error);
      check(
        "Main was reserved",
        t.lines
          .join("\n")
          .includes("at the decision: Millrace Main 4, Millrace North 0"),
      );
      const s = await expectState(t, check, {
        orders: 1,
        stock: [5, 0], // Main's part is free again
        open: 0,
      });
      check("never tried to order", !s.counts.CompleteDraft);
    },
  ],

  // Shopify is slow: longer than the stock must stay the same, but not too long.
  "reserve-shows-late": [
    { north: 1, reserveLag: real(45) },
    async (t, check) => {
      const id = await t.request("North");
      const [app] = await t.together({ who: "APP", id });
      check("it waited, and ordered", app.result?.status === "done", app.error);
      await expectState(t, check, { orders: 1, stock: [0, 0], open: 0 });
    },
  ],

  // Main gets the reservation, but North still has the part: order and move.
  "reserve-at-main-north-still-has-it": [
    { north: 1, main: 5, reservesAt: "Millrace Main" },
    async (t, check) => {
      const id = await t.request("North");
      const [app] = await t.together({ who: "APP", id });
      check("done", app.result?.status === "done", app.error);
      const s = await expectState(t, check, {
        orders: 1,
        stock: [5, 0],
        open: 0,
      });
      check("moved to North once", s.counts.MoveFulfillmentOrder === 1);
    },
  ],

  // A sale lands just as the app reserves. The app can't tell whose is whose.
  ...Object.fromEntries(
    [
      // Nothing is left at North, and Main has the reservation.
      ["other-place", 5, 1, "North", "Main", 0, [5, 0]],
      // North would read 0, which looks fine if only North is read.
      ["same-place", 0, 2, "North", "North", 0, [0, 1]],
      // At first only the sale shows, and looks just like the reservation.
      ["sale-shows-first", 5, 1, "Main", "Main", real(10), [4, 1]],
    ].map(([name, main, north, sale, reserved, reserveLag, stock]) => [
      `reserve-sale-same-moment-${name}`,
      [
        {
          main,
          north,
          saleAsReserved: `Millrace ${sale}`,
          reservesAt: `Millrace ${reserved}`,
          reserveLag,
        },
        async (t, check) => {
          const id = await t.request("North");
          const [app] = await t.together({ who: "APP", id });
          const { status, message } = await t.newest();
          check("needs a person", status === "needs_person", app.error);
          check(
            "says why",
            message?.includes("one reservation can't explain"),
            message,
          );
          check("reservation is gone", !message?.includes("not seen to go"));
          // One order: the customer's. The draft stays, for the person to see.
          const s = await expectState(t, check, { orders: 1, stock, open: 1 });
          check("never tried to order", !s.counts.CompleteDraft);
        },
      ],
    ]),
  ),

  "checkout-d2-reservation-never-shows": [
    { north: 1, neverReserves: true },
    async (t, check) => {
      t.casesDone("trial", "a", "b1", "b3", "c", "d1");
      const { output } = await t.talk(["d2"], GO, READY, PAY(t));
      const s = await t.state();
      check("says so", output.includes("never showed in the stock"));
      check("needs a person", (await t.newest()).status === "needs_person");
      check(
        "did not order",
        !s.counts.CompleteDraft && s.orders.length === 1,
        s.orders.join(),
      );
    },
  ],

  // Removing it does nothing. The draft is deleted only after it ended.
  "checkout-d2-reservation-stays": [
    { north: 1, reservesAt: "Millrace North", keepsReservation: true },
    async (t, check) => {
      t.casesDone("trial", "a", "b1", "b3", "c", "d1");
      const { output } = await t.talk(["d2"], GO, READY, PAY(t));
      check(
        "waits until it ends",
        output.includes("waiting until it ends by itself"),
        output.slice(-2500),
      );
      const s = await expectState(t, check, {
        orders: 1,
        stock: [0, 0],
        lowest: -1,
        open: 0,
      });
      check("the draft went last", !s.deletedWhileReserved && !s.reserved);
    },
  ],

  "checkout-trial-locked": [
    { north: 1 },
    async (t, check) => {
      const { code, output } = await t.talk(["trial"], GO, READY, [
        "Click Pay NOW",
        "locked",
      ]);
      check("stops", code === 1 && output.includes("CHECKOUT IS LOCKED"));
      const next = await t.talk(["a"], GO);
      check("a cannot start", next.output.includes("was not clear"));
      check("no orders", (await t.state()).orders.length === 0);
    },
  ],

  "checkout-trial-keeps-stock": [
    { north: 1, testOrdersKeepStock: true },
    async (t, check) => {
      const { code, output } = await t.talk(["trial"], GO, READY, PAY(t));
      check(
        "stops",
        code === 1 && output.includes("TEST ORDERS DON'T LOWER STOCK"),
        output.slice(-2500),
      );
      const next = await t.talk(["a"], GO);
      check("a cannot start", next.output.includes("was not clear"));
    },
  ],

  // Search never shows the website order. Stock still gives it away.
  "checkout-hidden-order": [
    { north: 1, searchLag: 10 * 60_000 },
    async (t, check) => {
      t.casesDone("trial", "a", "b1", "b3");
      const { code, output } = await t.talk(["c"], GO, READY, PAY(t));
      check("not clear", code === 1);
      check(
        "cannot tell",
        verdictOf(output) === "CANNOT TELL",
        output.slice(-2500),
      );
    },
  ],

  "checkout-wrong-answer": [
    { north: 1 },
    async (t, check) => {
      const { code, output } = await t.talk(["trial"], GO, READY, [
        "Click Pay NOW",
        async () => {
          await t.fake("PAY");
          return "refused";
        },
      ]);
      check(
        "noticed",
        code === 1 && output.includes('You answered "refused", but'),
        output.slice(-2500),
      );
    },
  ],

  "checkout-wrong-start": [
    { north: 2 },
    async (t, check) => {
      const two = await t.talk(["trial"], GO);
      check("two at North", two.output.includes("exactly 1 available"));
      await setNorth1(t);
      const id = await t.request("North");
      const { sayYes } = await import("./one-order.mjs");
      await sayYes(t.db, id);
      const line = await t.talk(["trial"], GO);
      check("a request is in line", line.output.includes(id));
      check("nothing was sent", !(await t.state()).counts.CreateDraft);
    },
  ],

  // One wrong setting each. The trial must name it and not start.
  ...Object.fromEntries(
    [
      ["policy", { inventoryPolicy: "CONTINUE" }, '"Continue selling'],
      ["tracked", { tracked: false }, "Stock is tracked"],
      ["north-online", { northSellsOnline: false }, "Millrace North fulfills"],
      ["not-published", { onOnlineStore: false }, "in the Online Store"],
      ["wrong-product", { findsWrongProduct: true }, "in the Online Store"],
      ["draft-product", { productStatus: "DRAFT" }, "The product is active"],
    ].map(([name, wrong, line]) => [
      `checkout-setting-${name}`,
      [
        { north: 1, ...wrong },
        async (t, check) => {
          const { code, output } = await t.talk(["trial"], GO, READY, PAY(t));
          const failed = output.match(/^FAIL .*/gm) ?? [];
          check(
            "names only that setting",
            failed.length === 1 && failed[0].includes(line),
            output,
          );
          check("the other four pass", output.match(/^PASS /gm)?.length === 4);
          check(
            "did not start",
            code === 1 &&
              output.includes("did not start") &&
              !output.includes("As the customer") &&
              !output.includes("say so"),
          );
          check("no orders", (await t.state()).orders.length === 0);
          const list = await t.talk([]);
          check("can be tried again", /^trial .*not run/m.test(list.output));
        },
      ],
    ]),
  ),

  "checkout-setting-no-permission": [
    { north: 1, denied: "LastPartStart" },
    async (t, check) => {
      const { code, output } = await t.talk(["trial"], GO, READY, PAY(t));
      check(
        "says why and does not start",
        code === 1 &&
          output.includes("Access denied") &&
          !output.includes("say so"),
        output,
      );
      check("no orders", (await t.state()).orders.length === 0);
    },
  ],

  // The person closes the window while the app is frozen before sending.
  "checkout-closed-while-frozen": [
    { north: 1 },
    async (t, check) => {
      t.casesDone("trial", "a");
      const { code, output } = await t.talk(["b1"], GO, READY, [
        "Click Pay NOW",
        null,
      ]);
      check("not clear", code === 1, output.slice(-2500));
      const row = await t.newest();
      check("was about to send", row.status === "completing");
      await sleep(real(65));
      const s = await t.state();
      check("never sent it", !s.counts.CompleteDraft && !s.orders.length);
      const refused = await t.talk(["release", row.id]);
      check(
        "release refuses",
        refused.code === 1 && refused.output.includes("could still appear"),
        refused.output,
      );
      await t.fake("DELETE_DRAFT", { id: row.draftId });
      const done = await t.talk(
        ["release", row.id],
        ["Type the request number", row.id],
      );
      check("then released", done.code === 0, done.output);
      check("as failed", (await t.newest()).status === "failed");
    },
  ],

  // The main program is killed. The frozen app must end too, not wait forever.
  "checkout-killed-while-frozen": [
    { north: 1 },
    async (t, check) => {
      t.casesDone("trial", "a");
      let endedAt;
      let frozen;
      const talk = t
        .talk(["b1"], GO, READY, [
          "Click Pay NOW",
          () => {
            frozen = Number(t.output().match(/FROZEN .*program (\d+)/)?.[1]);
            t.killTalk();
            return null;
          },
        ])
        .then(() => (endedAt = Date.now()));
      const from = Date.now();
      // The output only closes when the frozen program has ended as well.
      await Promise.race([talk, sleep(20_000)]);
      check("start: it was frozen", frozen > 0);
      check("the frozen app ended", endedAt, `${Date.now() - from} ms`);
      // Otherwise it would hold this test open for ever.
      if (!endedAt && frozen > 0) process.kill(frozen, "SIGKILL");
      check("nothing was sent", !(await t.state()).counts.CompleteDraft);
    },
  ],
  // An old program is frozen just before it sends. An order could still appear.
  ...Object.fromEntries(
    ["order-appears", "draft-deleted"].map((ending) => [
      `release-refuses-then-${ending}`,
      [
        { north: 1, searchLag: real(20) },
        async (t, check) => {
          const id = await t.request("North");
          const old = await t.start({
            who: "OLD",
            id,
            freezeAt: "sending:CompleteDraft",
            wakeFile: t.wakeFile,
          });
          old.go();
          await t.waitFor("FROZEN");
          const alive = await t.talk(["release", id]);
          check(
            "refuses while it may be working",
            alive.output.includes("may still be working"),
            alive.output,
          );
          await t.together({ who: "NEW", id, resend: false });
          const row = await t.newest();
          check("needs a person", row.status === "needs_person");
          const refused = await t.talk(["release", id]);
          check(
            "refuses while an order could appear",
            refused.code === 1 && refused.output.includes("could still appear"),
            refused.output,
          );
          const after = await t.newest();
          check(
            "changed nothing",
            after.status === "needs_person" &&
              after.holdsTurn &&
              after.attempt === row.attempt,
          );
          const type = ["Type the request number", id];
          let done;
          if (ending === "order-appears") {
            t.wake();
            await old.finished;
            check("it did appear", (await t.state()).orders.length === 1);
            done = await t.talk(["release", id], type);
          } else {
            await t.fake("DELETE_DRAFT", { id: row.draftId });
            done = await t.talk(["release", id], type);
            t.wake();
            await old.finished;
            check("no order", (await t.state()).orders.length === 0);
          }
          const last = await t.newest();
          check(
            "released with the right result",
            done.code === 0 &&
              !last.holdsTurn &&
              last.status === (ending === "order-appears" ? "done" : "failed"),
            `${last.status} ${done.output}`,
          );
        },
      ],
    ]),
  ),

  // The draft was deleted after it became an order that search shows late.
  "release-finds-a-late-order": [
    { north: 1, searchLag: real(90) },
    async (t, check) => {
      const id = await t.request("North");
      await t.together({ who: "A", id, killAt: "after:CompleteDraft" });
      const { draftId } = await t.newest();
      await t.fake("DELETE_DRAFT", { id: draftId });
      await sleep(real(62));
      const done = await t.talk(
        ["release", id],
        ["Type the request number", id],
      );
      const row = await t.newest();
      check(
        "found it",
        row.status === "done" && Boolean(row.orderId),
        done.output,
      );
    },
  ],

  "release-cancelled-order": [
    { north: 1, draftsGoTo: "Millrace Main" },
    async (t, check) => {
      t.casesDone("trial", "a", "b1");
      await t.talk(["b3"], GO, READY, PAY(t));
      const { id, orderId } = await t.newest();
      await t.fake("CANCEL_ORDER", { id: orderId });
      await t.talk(["release", id], ["Type the request number", id]);
      const row = await t.newest();
      check("failed, and free", row.status === "failed" && !row.holdsTurn);
    },
  ],

  "real-run-script-lists-leftovers": [
    { north: 3, main: 1, searchLag: real(75) },
    async (t, check) => {
      const passed = { result: "passed" };
      fs.writeFileSync(
        JSON.parse(t.env.ORDER_TEST_OFFLINE).progress,
        JSON.stringify({ double: passed, "two-yeses": passed, killed: passed }),
      );
      const { code, output } = await t.runScript(["lost-reply"]);
      check("passed", code === 0, output.slice(-1500));
      const s = await expectState(t, check, {
        orders: 2,
        stock: [1, 1],
        open: 1,
      });
      check(
        "listed by request number and not deleted",
        output.includes("From this run: 1") &&
          output.includes(`request ${s.open[0]}: draft`),
      );
    },
  ],
};

// ---------- run ----------

let admin;
let pooler;
const startedAt = Date.now();
try {
  tool("initdb", [
    "-D",
    data,
    "-U",
    "postgres",
    "-A",
    "trust",
    "-E",
    "UTF8",
    "--no-sync",
  ]);
  tool("pg_ctl", [
    "-D",
    data,
    "-w",
    "-l",
    path.join(work, "pg.log"),
    "-o",
    `-p ${port} -c listen_addresses=127.0.0.1 -c fsync=off`,
    "start",
  ]);
  admin = new PrismaClient({ datasourceUrl: url("postgres") });
  await admin.$executeRawUnsafe("CREATE DATABASE base");
  // The project's own migrations, exactly as they are.
  const migrated = spawnSync(
    process.execPath,
    [
      path.join(ROOT, "node_modules/prisma/build/index.js"),
      "migrate",
      "deploy",
    ],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        DATABASE_URL: url("base"),
        DIRECT_URL: url("base"),
      },
      encoding: "utf8",
      windowsHide: true,
    },
  );
  if (migrated.status !== 0) throw new Error(migrated.stdout + migrated.stderr);
  console.log("Migrations applied to local PostgreSQL.");

  if (POOLER) {
    const ini = path.join(work, "pooler.ini");
    fs.writeFileSync(
      ini,
      `[databases]\n* = host=127.0.0.1 port=${port} user=postgres\n[pgbouncer]\nlisten_addr = 127.0.0.1\nlisten_port = ${poolerPort}\nauth_type = any\npool_mode = transaction\nmax_prepared_statements = 1000\nmax_client_conn = 200\n`,
    );
    pooler = spawn(POOLER, ["-q", ini], { stdio: "ignore", windowsHide: true });
    await sleep(1000);
    if (pooler.exitCode !== null) throw new Error("The pooler did not start.");
    console.log("Programs connect through PgBouncer in transaction mode.");
  }
  const unknown = ONLY.filter((name) => !tests[name]);
  if (unknown.length) throw new Error(`No such test: ${unknown.join(", ")}`);
  // The longest ones first, so that everything ends at about the same time.
  const names = (ONLY.length ? ONLY : Object.keys(tests)).sort(
    (a, b) => b.startsWith("real-run") - a.startsWith("real-run"),
  );
  const runNext = async () => {
    for (let name; (name = names.shift());) {
      const [config, body] = tests[name];
      const from = Date.now();
      const checks = [];
      const check = (what, ok, detail = "") =>
        checks.push({ what, ok: Boolean(ok), detail });
      let t;
      try {
        t = await setUp(name, config);
        await body(t, check);
      } catch (error) {
        check(`test ran (${error.message})`, false);
      }
      const bad = checks.filter((c) => !c.ok);
      results.push(bad.length === 0);
      console.log(
        `${bad.length ? "FAIL" : "PASS"}  ${name} (${checks.length} checks, ${((Date.now() - from) / 1000).toFixed(0)} s)`,
      );
      for (const c of bad) console.log(`      ${c.what}: ${c.detail}`);
      if (bad.length || process.env.ORDER_TEST_SHOW)
        console.log(t?.lines.join("\n").replace(/^/gm, "      | "));
      await t?.close();
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, runNext));
} catch (error) {
  results.push(false);
  console.log(`STOPPED: ${error.message}`);
} finally {
  pooler?.kill();
  await admin?.$disconnect();
  if (fs.existsSync(path.join(data, "postmaster.pid")))
    tool("pg_ctl", ["-D", data, "-m", "immediate", "-w", "stop"]);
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
