// M2 slice 1, offline tests: the job arrives.
//   node scripts/m2-slice-1-offline.mjs <folder with initdb and pg_ctl> [test names]
//
// Everything real or invented that these use is in m2-offline-kit.mjs.
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { PrismaClient } from "@prisma/client";
import { readShopSecrets, signMessage } from "../app/shop-signing.mjs";
import { SHOP } from "./b2b-order-test.mjs";
import { migrate } from "./local-postgres.mjs";
import { clearJobs } from "./m2-clear-jobs.mjs";
import {
  ADVISOR,
  CEDAR,
  HERE,
  MECHANIC,
  NAMES,
  ROOT,
  STRANGER,
  TIN,
  TIN_ADVISOR,
  VIN,
  admin,
  base,
  has,
  lacks,
  message,
  numbers,
  plain,
  race,
  run,
  runTests,
  same,
  secret,
  sleep,
  work,
} from "./m2-offline-kit.mjs";
import { jobsBlockUpdate, oldJobs } from "./m2-old-jobs.mjs";
import { people } from "./m2-people.mjs";

const tests = {
  "sent-twice-makes-one-job": async (t, check) => {
    check("start: no jobs", (await t.jobs()).length === 0);
    const first = message();
    const made = await t.send(first);
    const saved = await t.jobs();
    check(
      "the job is saved with its contents",
      made.status === 200 &&
        made.result === "created" &&
        saved.length === 1 &&
        saved[0].shopId === CEDAR &&
        saved[0].repairOrderNumber === "4127" &&
        saved[0].vehicle === first.vehicle &&
        saved[0].vin === VIN &&
        saved[0].work === first.work &&
        saved[0].isOpen === true,
      plain({ made, saved }),
    );
    const again = await t.send(first);
    check(
      "the same message again says OK and changes nothing",
      again.status === 200 &&
        again.result === "repeat" &&
        same(saved, await t.jobs()),
      plain(again),
    );
    check(
      "the same message twice at the same moment",
      ...(await race(
        t,
        (repairOrderNumber) => {
          const m = message({ repairOrderNumber });
          return [m, m];
        },
        (jobs, replies) =>
          jobs.length === 1 &&
          replies.every((r) => r.status === 200) &&
          replies.filter((r) => r.result === "created").length === 1,
      )),
    );
    // By luck, the two seldom meet inside the database. Now they always do: the
    // database looks for the job first, and then waits before it uses the numbers.
    const indexes = await t.db.$queryRaw`
      SELECT c.relname AS name, pg_get_indexdef(c.oid) AS text
      FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
      WHERE i.indrelid = '"Job"'::regclass AND i.indisunique AND NOT i.indisprimary
      ORDER BY c.oid`;
    for (const { name } of indexes)
      await t.db.$executeRawUnsafe(`DROP INDEX "${name}"`);
    await t.db.$executeRaw`
      CREATE FUNCTION wait_a_moment(text) RETURNS text IMMUTABLE LANGUAGE plpgsql
      AS 'BEGIN PERFORM pg_sleep(0.3); RETURN $1; END'`;
    await t.db.$executeRaw`
      CREATE INDEX ON "Job" (wait_a_moment("repairOrderNumber"))
      WHERE "repairOrderNumber" LIKE 'meet-%'`;
    for (const { text } of indexes) await t.db.$executeRawUnsafe(text);
    check("start: the two numbers are unique again", indexes.length === 2);
    for (let i = 0; i < 3; i++) {
      const m = message({ repairOrderNumber: `meet-${i}` });
      const replies = await Promise.all([t.send(m), t.send(m)]);
      const { repairOrderNumber } = m;
      check(
        "the same message twice, and they always meet at the same moment",
        (await t.db.job.count({ where: { repairOrderNumber } })) === 1 &&
          same(
            replies.map((r) => r.status),
            [200, 200],
          ) &&
          same(replies.map((r) => r.result).sort(), ["created", "repeat"]),
        plain(replies),
      );
    }
  },

  "older-never-replaces-newer": async (t, check) => {
    const older = message({ approvedCents: 46200 });
    const newer = message({ approvedCents: 51100, status: "closed" });
    check("start: no jobs", (await t.jobs()).length === 0);
    await t.send(newer);
    const saved = await t.jobs();
    check(
      "start: the newer message is saved",
      saved.length === 1 && saved[0].approvedCents === 51100,
    );
    const late = await t.send(older);
    check(
      "an older message that arrives late changes nothing",
      late.status === 200 &&
        late.result === "older" &&
        same(saved, await t.jobs()),
      plain({ late, now: await t.jobs() }),
    );
    const update = await t.send(message({ approvedCents: 60000 }));
    const [job, ...others] = await t.jobs();
    check(
      "a newer message changes the same job",
      update.result === "updated" &&
        !others.length &&
        job.id === saved[0].id &&
        job.approvedCents === 60000 &&
        job.isOpen,
      plain({ update, job }),
    );
    const twin = await t.send(
      message({ changeNumber: Number(job.changeNumber), approvedCents: 1 }),
    );
    check(
      "the same change number with other contents is refused",
      twin.status === 409 && same([job], await t.jobs()),
      plain(twin),
    );
    check(
      "an older and a newer one at the same moment: the newer stays",
      ...(await race(
        t,
        (repairOrderNumber) => {
          const pair = [
            message({ repairOrderNumber, approvedCents: 100 }),
            message({ repairOrderNumber, approvedCents: 200 }),
          ];
          return pair.reverse();
        },
        (jobs, replies) =>
          jobs.length === 1 &&
          jobs[0].approvedCents === 200 &&
          replies.every((r) => r.status === 200),
      )),
    );
  },

  "same-message-number-from-both-shops": async (t, check) => {
    check("start: no jobs", (await t.jobs()).length === 0);
    const cedar = message({ messageNumber: "msg-same" });
    const tin = message({
      messageNumber: "msg-same",
      shopId: TIN,
      vehicle: "2016 Birch Trail",
    });
    const replies = [await t.send(cedar), await t.send(tin)];
    const jobs = await t.jobs();
    check(
      "both shops get their own job",
      replies.every((r) => r.status === 200 && r.result === "created") &&
        jobs.length === 2 &&
        new Set(jobs.map((j) => j.shopId)).size === 2,
      plain({ replies, jobs }),
    );
    const reused = await t.send(
      message({ messageNumber: "msg-same", repairOrderNumber: "5000" }),
    );
    check(
      "one shop cannot use a number again for another job",
      reused.status === 409 && same(jobs, await t.jobs()),
      plain(reused),
    );
  },

  "only-the-right-signature": async (t, check) => {
    const refused = {};
    const good = message();
    const control = await t.send(good);
    const saved = await t.jobs();
    check(
      "start: a right signature is accepted",
      control.status === 200 && saved.length === 1,
    );
    const fresh = () => message({ repairOrderNumber: `new-${numbers}` });
    refused["wrong secret"] = await t.send(fresh(), { key: secret() });
    refused["no signature"] = await t.send(fresh(), { signature: "" });
    refused["made-up signature"] = await t.send(fresh(), {
      signature: "0".repeat(64),
    });
    const original = fresh();
    refused["changed after signing"] = await t.send(
      { ...original, approvedCents: 1 },
      { signature: signMessage(t.secrets[CEDAR], JSON.stringify(original)) },
    );
    refused["Tin Lantern's secret, sent as Cedar"] = await t.send(fresh(), {
      shop: CEDAR,
      key: t.secrets[TIN],
    });
    refused["sent as Tin Lantern, but the job says Cedar"] = await t.send(
      fresh(),
      { shop: TIN },
    );
    refused["unknown shop"] = await t.send(fresh(), {
      shop: "nobody",
      key: secret(),
    });
    refused["a built-in word as the shop"] = await t.send(fresh(), {
      shop: "constructor",
      key: secret(),
    });
    for (const [what, reply] of Object.entries(refused))
      check(`refused: ${what}`, reply.status === 401, plain(reply));
    check("nothing was saved", same(saved, await t.jobs()));

    const names = {
      SHOP_SYSTEM_SECRET_CEDAR_STREET_AUTO: secret(),
      SHOP_SYSTEM_SECRET_TIN_LANTERN_GARAGE: secret(),
    };
    const read = (env) => {
      try {
        return Object.keys(readShopSecrets({ env, folder: work })).length;
      } catch {
        return "refused";
      }
    };
    check("start: two good secrets are accepted", read(names) === 2);
    for (const [what, env] of [
      ["missing", { ...names, SHOP_SYSTEM_SECRET_CEDAR_STREET_AUTO: "" }],
      ["too short", { ...names, SHOP_SYSTEM_SECRET_CEDAR_STREET_AUTO: "abc" }],
      [
        "the same for both shops",
        {
          ...names,
          SHOP_SYSTEM_SECRET_CEDAR_STREET_AUTO:
            names.SHOP_SYSTEM_SECRET_TIN_LANTERN_GARAGE,
        },
      ],
    ])
      check(`secrets are refused when ${what}`, read(env) === "refused");
  },

  "money-is-whole-cents": async (t, check) => {
    check("start: no jobs", (await t.jobs()).length === 0);
    for (const bad of [462.5, -1, "46200", null, 1e12, true]) {
      const reply = await t.send(message({ approvedCents: bad }));
      check(`${plain(bad)} is refused`, reply.status === 400, plain(reply));
    }
    check("nothing was saved", (await t.jobs()).length === 0);
    const byHand = await t.db.job
      .create({
        data: {
          shopId: CEDAR,
          messageNumber: "by-hand",
          repairOrderNumber: "by-hand",
          vehicle: "x",
          vin: VIN,
          work: "x",
          approvedCents: -1,
          isOpen: true,
          changeNumber: 1,
        },
      })
      .then(
        () => "saved",
        () => "refused",
      );
    check("the database refuses a negative price too", byHand === "refused");

    const store = await t.startStore();
    const system = await t.startShopSystem(store.address, {
      stateFile: path.join(work, `${randomBytes(4).toString("hex")}.json`),
    });
    for (const [typed, cents] of [
      ["462.00", 46200],
      ["0.29", 29],
      ["1138.10", 113810],
      ["7", 700],
    ]) {
      await system.press("send", {
        repairOrderNumber: `ro-${cents}`,
        approved: typed,
      });
      const job = await t.db.job.findFirst({
        where: { repairOrderNumber: `ro-${cents}` },
      });
      check(
        `${typed} typed in the shop system is saved as ${cents}`,
        job?.approvedCents === cents,
        plain(job),
      );
    }
    const before = await t.jobs();
    for (const typed of ["462.5", "-1", "1,000.00", "abc", ""])
      await system.press("send", { approved: typed });
    check(
      "the shop system does not send an unclear price",
      same(before, await t.jobs()),
    );
    const { text } = await t.page(ADVISOR);
    check("the store shows $1,138.10", text.includes("$1,138.10"));
  },

  "bad-messages-are-refused": async (t, check) => {
    check("start: no jobs", (await t.jobs()).length === 0);
    for (const [what, changes] of [
      ["no VIN", { vin: undefined }],
      ["a VIN of 16", { vin: VIN.slice(1) }],
      ["a job that is neither open nor closed", { status: "maybe" }],
      ["no change number", { changeNumber: undefined }],
      ["a change number with decimals", { changeNumber: 1.5 }],
      ["an empty repair order number", { repairOrderNumber: " " }],
      ["a very long text", { work: "x".repeat(201) }],
    ]) {
      const reply = await t.send(message(changes));
      check(`refused: ${what}`, reply.status === 400, plain(reply));
    }
    const unreadable = await t.send(message(), { body: "{" });
    check("refused: unreadable", unreadable.status === 400);
    const huge = await t.send(message(), { body: "x".repeat(20_000) });
    check("refused: huge", huge.status === 413, plain(huge));
    check("nothing was saved", (await t.jobs()).length === 0);
  },

  "change-number-survives-a-restart": async (t, check) => {
    const store = await t.startStore();
    const stateFile = path.join(work, "restart-state.json");
    check("start: no jobs", (await t.jobs()).length === 0);
    check("start: no saved change number", !fs.existsSync(stateFile));
    const change = async (approved, wanted, what) => {
      const system = await t.startShopSystem(store.address, { stateFile });
      const { text } = await system.press("send", { approved });
      await system.stop();
      const jobs = await t.jobs();
      check(
        what,
        jobs.length === 1 && jobs[0].approvedCents === wanted,
        `${plain(jobs)} ${text.match(/role="status">([^<]*)/)?.[1]}`,
      );
      return jobs[0]?.changeNumber ?? 0n;
    };
    const first = await change("462.00", 46200, "the first message arrives");
    const second = await change("511.00", 51100, "a change after a restart");
    check("the number went up", second > first, `${first}, ${second}`);

    // A computer clock that was an hour ahead, and has been put right.
    const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    state.changeNumber += 3_600_000;
    fs.writeFileSync(stateFile, JSON.stringify(state));
    await t.db.job.updateMany({ data: { changeNumber: state.changeNumber } });
    const ahead = await change("520.00", 52000, "saved number ahead of clock");
    check("it continues from the saved number", ahead > second + 3_000_000n);
    await t.db.job.updateMany({ data: { changeNumber: second } });
    fs.rmSync(stateFile);
    await change("530.00", 53000, "a change after the saved number was lost");

    // The message is sent again exactly, also by a program started later.
    const before = await t.jobs();
    const system = await t.startShopSystem(store.address, { stateFile });
    const again = await system.press("again");
    check(
      "'Send same again' after a restart changes nothing",
      again.text.includes("No change") && same(before, await t.jobs()),
      again.text.match(/role="status">([^<]*)/)?.[1],
    );
  },

  "other-shop-sees-nothing": async (t, check) => {
    await t.send(message());
    await t.send(
      message({
        shopId: TIN,
        repairOrderNumber: "88",
        vehicle: "2016 Birch Trail",
      }),
    );
    const cedarJob = await t.db.job.findFirst({ where: { shopId: CEDAR } });
    const own = await t.page(ADVISOR);
    const ownJob = await t.page(ADVISOR, cedarJob.id);
    check(
      "start: Cedar's advisor sees 4127 in the list and by its address",
      own.text.includes("4127") &&
        own.text.includes("$462.00") &&
        ownJob.text.includes(VIN),
    );
    const list = await t.page(TIN_ADVISOR);
    check(
      "start: Tin Lantern sees its own job",
      list.text.includes("2016 Birch Trail"),
    );
    check("Tin Lantern's list has no 4127", !list.text.includes("4127"));
    check(
      "Cedar's list has no Tin Lantern job",
      !own.text.includes("2016 Birch Trail"),
    );
    const byAddress = await t.page(TIN_ADVISOR, cedarJob.id);
    const missing = await t.page(TIN_ADVISOR, "no-such-job");
    check(
      "the exact address shows Tin Lantern nothing",
      byAddress.status === 404 &&
        !/4127|Alder|462\.00/.test(byAddress.text) &&
        !byAddress.text.includes(VIN),
      byAddress.text,
    );
    check(
      "it looks the same as a job that does not exist",
      byAddress.status === missing.status &&
        byAddress.text.replace(/nonce[-="A-Za-z0-9+/]+/g, "") ===
          missing.text.replace(/nonce[-="A-Za-z0-9+/]+/g, ""),
    );
  },

  "only-shop-people-see-jobs": async (t, check) => {
    await t.send(message());
    const [job] = await t.jobs();
    check(
      "start: the advisor sees the job",
      (await t.page(ADVISOR)).text.includes("4127") &&
        (await t.page(ADVISOR, job.id)).text.includes("4127"),
    );
    const leaks = (text) => /4127|Alder|462\.00/.test(text);
    for (const jobId of [undefined, job.id]) {
      const where = jobId ? "job" : "list";
      const nobody = await t.page("", jobId);
      check(
        `${where}: nobody logged in is asked to log in`,
        nobody.text.includes("Please log in") && !leaks(nobody.text),
      );
      const stranger = await t.page(STRANGER, jobId);
      check(
        `${where}: a stranger sees no jobs`,
        stranger.text.includes("not on a shop") && !leaks(stranger.text),
        stranger.text,
      );
      const forged = await t.page(ADVISOR, jobId, { key: secret() });
      check(
        `${where}: a wrong signature is refused`,
        forged.status === 400 && !leaks(forged.text),
      );
      const old = await t.page(ADVISOR, jobId, { age: 600 });
      check(
        `${where}: a ten-minute-old request is refused`,
        old.status === 400 && !leaks(old.text),
      );
    }
    const swapped = await t.changedPage(STRANGER, (q) =>
      q.set("logged_in_customer_id", ADVISOR),
    );
    check(
      "a customer id changed in the address is refused",
      swapped.status === 400 && !leaks(swapped.text),
    );
    const extra = await t.page(TIN_ADVISOR);
    check("another shop's person sees no 4127", !leaks(extra.text));
    // Someone from this shop, on another store.
    await t.db.shop.update({
      where: { id: CEDAR },
      data: { store: "another-store.myshopify.com" },
    });
    check(
      "a person of another store's shop sees no jobs",
      !leaks((await t.page(ADVISOR)).text),
    );
  },

  "every-page-says-who-and-is-not-saved": async (t, check) => {
    await t.send(
      message({ vehicle: `<script>alert("x")</script>`, work: "A & B" }),
    );
    const [job] = await t.jobs();
    const logOut = `<a href="/account/logout">Not you? Log out</a>`;
    for (const [id, role] of [
      [ADVISOR, "Advisor"],
      [MECHANIC, "Mechanic"],
    ])
      for (const [where, jobId] of [
        ["list", undefined],
        ["job", job.id],
        ["missing job", "no-such-job"],
      ]) {
        const { text, noStore } = await t.page(id, jobId);
        check(
          `${role}, ${where}: shop, role and log-out link`,
          text.includes(`Cedar Street Auto · ${role}`) && text.includes(logOut),
          text,
        );
        check(`${role}, ${where}: no-store`, noStore);
      }
    const stranger = await t.page(STRANGER);
    check("a stranger can log out", stranger.text.includes(logOut));
    check("a stranger's page: no-store", stranger.noStore);
    check("the login page: no-store", (await t.page("")).noStore);
    check(
      "a refused page: no-store",
      (await t.page(ADVISOR, undefined, { key: secret() })).noStore,
    );
    for (const jobId of [undefined, job.id]) {
      const { text } = await t.page(ADVISOR, jobId);
      check(
        "text from the shop system is shown as plain text",
        text.includes("&lt;script&gt;alert(") &&
          !text.includes("<script>alert(") &&
          text.includes("A &amp; B"),
      );
    }
  },

  "open-list-in-a-browser": async (t, check) => {
    const { store, list, browser } = await t.openStoreInBrowser();
    store.loggedIn = ADVISOR;
    await browser.go(list);
    let text = await browser.until(has("No jobs yet"));
    check("start: the list is empty", has("No jobs yet")(text), text);
    await t.send(message());
    text = await browser.until(has("4127"));
    check("a new job appears by itself", has("4127")(text), text);

    store.loggedIn = "";
    text = await browser.until(lacks("4127"));
    check(
      "after a logout elsewhere, the jobs are cleared",
      lacks("4127")(text) && text.includes("Please log in"),
      text,
    );

    store.loggedIn = ADVISOR;
    text = await browser.until(has("4127"));
    check("start: the jobs are back after logging in", has("4127")(text), text);
    store.loggedIn = TIN_ADVISOR;
    text = await browser.until(lacks("4127"));
    check(
      "another person: the old jobs are cleared, and it says who is logged in",
      lacks("4127")(text) &&
        text.includes("Tin Lantern Garage") &&
        !text.includes("Cedar Street Auto"),
      text,
    );
  },

  "open-job-in-a-browser": async (t, check) => {
    const { store, list, browser } = await t.openStoreInBrowser();
    await t.send(message());
    store.loggedIn = ADVISOR;
    const [job] = await t.jobs();
    let text;
    await browser.go(`${list}/${job.id}`);
    text = await browser.until(has(VIN));
    check("start: one job is open", has(VIN)(text), text);
    store.loggedIn = TIN_ADVISOR;
    text = await browser.until(lacks(VIN));
    check("one job: cleared for another person", lacks(VIN)(text), text);

    store.loggedIn = ADVISOR;
    text = await browser.until(has(VIN));
    check("start: the job is back", has(VIN)(text), text);
    store.broken = true;
    text = await browser.until(lacks(VIN));
    check("no answer from the store: cleared", lacks(VIN)(text), text);
  },

  "back-after-logout-in-a-browser": async (t, check) => {
    const { store, list, browser } = await t.openStoreInBrowser();
    await t.send(message());
    store.loggedIn = ADVISOR;
    let text;
    await browser.go(list);
    text = await browser.until(has("4127"));
    check("start: the list is open", has("4127")(text), text);
    await browser.run(
      `document.querySelector('a[href="/account/logout"]').click()`,
    );
    text = await browser.until(has("You are logged out"));
    check("the log-out link works", has("You are logged out")(text), text);
    // A slow answer, so that old jobs cannot flash up unseen.
    store.slow = 800;
    await browser.back();
    let shown = false;
    const end = Date.now() + 2500;
    while (Date.now() < end) {
      text = await browser.text();
      shown ||= text.includes("4127");
      await sleep(20);
    }
    check(
      "Back never shows the last person's jobs",
      !shown && text.includes("Please log in"),
      text,
    );
  },

  "shop-system-keeps-its-secret": async (t, check) => {
    // Everything the program loads, followed from file to file.
    const files = new Set();
    const packages = new Set();
    const follow = (file) => {
      if (files.has(file)) return;
      files.add(file);
      const code = fs.readFileSync(file, "utf8");
      for (const [, name] of code.matchAll(
        /(?:from\s+|import\s*\(?\s*)["']([^"']+)["']/g,
      ))
        if (name.startsWith("."))
          follow(path.resolve(path.dirname(file), name));
        else packages.add(name);
    };
    follow(path.join(HERE, "shop-system.mjs"));
    check(
      "start: its files were found",
      files.size > 1 && packages.has("node:http"),
    );
    check(
      "it loads only Node's own parts and no database code",
      [...packages].every((name) => name.startsWith("node:")) &&
        ![...files].some((file) => /database|\bdb\.|store-pages/.test(file)),
      [...packages, ...files].join(", "),
    );

    const store = await t.startStore();
    const stateFile = path.join(work, "secret-state.json");
    const system = await t.startShopSystem(store.address, { stateFile });
    const seen = [await system.show()];
    const sent = await system.press("send");
    seen.push(sent.text, (await system.press("again")).text);
    seen.push((await system.press("send", { approved: "abc" })).text);
    seen.push((await system.press("send", { shopId: "nobody" })).text);
    check("start: a message was sent", (await t.jobs()).length === 1);
    store.broken = true;
    seen.push((await system.press("send")).text);
    store.broken = false;
    seen.push(system.seen.output, fs.readFileSync(stateFile, "utf8"));
    check(
      "no secret is in any page, its output or its file",
      Object.values(t.secrets).every((s) => !seen.some((x) => x.includes(s))),
    );
    const before = await t.jobs();
    const foreign = await system.press(
      "send",
      { approved: "999.00" },
      { Origin: "https://example.com" },
    );
    check(
      "another website cannot press its buttons",
      foreign.status === 403 && same(before, await t.jobs()),
      plain(foreign),
    );
  },

  "people-script": async (t, check) => {
    await t.db.shopPerson.deleteMany();
    await t.db.shopName.deleteMany();
    await t.db.shop.deleteMany();
    check("start: no people", (await t.db.shopPerson.count()) === 0);
    const place = { [CEDAR]: "CompanyLocation/1", [TIN]: "CompanyLocation/2" };
    const contact = (id, displayName) => ({
      companyContact: {
        customer: { id: `gid://shopify/Customer/${id}`, displayName },
      },
    });
    const contacts = {
      "gid://shopify/CompanyLocation/1": [
        contact(ADVISOR, "Test Advisor"),
        contact(MECHANIC, "Test Mechanic"),
      ],
      "gid://shopify/CompanyLocation/2": [contact(TIN_ADVISOR, "Test Tin")],
    };
    const gql = async (query, variables) =>
      query.includes("ShopPlaces")
        ? {
            companies: {
              nodes: [CEDAR, TIN].map((id) => ({
                name: NAMES[id],
                locations: {
                  nodes: [{ id: `gid://shopify/${place[id]}` }],
                  pageInfo: { hasNextPage: false },
                },
              })),
              pageInfo: { hasNextPage: false },
            },
          }
        : {
            companyLocation: {
              roleAssignments: {
                nodes: contacts[variables.id],
                pageInfo: { hasNextPage: false },
              },
            },
          };
    const lines = [];
    const go = (...args) =>
      people(gql, t.db, args, (x) => lines.push(x)).then(
        () => "done",
        (error) => error.message,
      );
    await go();
    check(
      "it lists everyone and saves nothing",
      lines.join("\n").includes("Test Advisor") &&
        (await t.db.shopPerson.count()) === 0,
      lines.join("\n"),
    );
    await go("save", CEDAR, ADVISOR, "advisor");
    await go("save", CEDAR, MECHANIC, "mechanic");
    await go("save", TIN, TIN_ADVISOR, "advisor");
    const saved = await t.db.shopPerson.findMany({
      orderBy: { customerId: "asc" },
    });
    check(
      "it saves three people with their shop and role",
      same(
        saved.map((p) => [p.customerId, p.shopId, p.role]),
        [
          [ADVISOR, CEDAR, "advisor"],
          [MECHANIC, CEDAR, "mechanic"],
          [TIN_ADVISOR, TIN, "advisor"],
        ],
      ),
      plain(saved),
    );
    for (const args of [
      ["save", CEDAR, TIN_ADVISOR, "advisor"],
      ["save", CEDAR, STRANGER, "advisor"],
      ["save", CEDAR, ADVISOR, "boss"],
      ["save", "nobody", ADVISOR, "advisor"],
    ])
      check(`refused: ${args.join(" ")}`, (await go(...args)) !== "done");
    check(
      "a refusal changes nothing",
      same(
        saved,
        await t.db.shopPerson.findMany({ orderBy: { customerId: "asc" } }),
      ),
    );
    await t.send(message());
    check(
      "a saved person sees the job",
      (await t.page(ADVISOR)).text.includes("4127"),
    );
    await go("remove", ADVISOR);
    check(
      "a removed person sees nothing",
      !(await t.page(ADVISOR)).text.includes("4127"),
    );
  },

  "old-jobs-need-an-ok": async (t, check) => {
    // The tables as they are on Neon today, before this slice.
    const folder = path.join(work, "old-prisma");
    fs.cpSync(path.join(ROOT, "prisma"), folder, { recursive: true });
    for (const name of fs.readdirSync(path.join(folder, "migrations")))
      if (/^\d+/.test(name) && name >= "20261226")
        fs.rmSync(path.join(folder, "migrations", name), { recursive: true });
    const database = `${run}_old_tables`;
    await admin.$executeRawUnsafe(`CREATE DATABASE ${database}`);
    const url = `${base}/${database}`;
    migrate(url, path.join(folder, "schema.prisma"));
    const db = new PrismaClient({ datasourceUrl: `${url}?connection_limit=2` });
    t.cleanUps.push(() => db.$disconnect());
    const add = (id, shopId) =>
      db.$executeRaw`INSERT INTO "Job" ("id", "messageNumber", "shopId", "repairOrderNumber", "vehicle", "work")
        VALUES (${id}, ${id}, ${shopId}, ${id}, '2019 Alder Crossing', 'Test')`;
    const count = async () =>
      Number((await db.$queryRaw`SELECT count(*) AS n FROM "Job"`)[0].n);
    check("an empty table does not block", !(await jobsBlockUpdate(db)));
    await add("one", "test-shop-aa");
    await add("two", "test-shop-bb");
    check("start: two old jobs", (await count()) === 2);
    check("old jobs stop the database update", await jobsBlockUpdate(db));

    const lines = [];
    const log = (x) => lines.push(x);
    const never = () => {
      throw new Error("asked");
    };
    await oldJobs(db, { log, ask: never });
    check(
      "listing shows both and deletes nothing",
      lines.join("\n").includes("test-shop-bb") && (await count()) === 2,
      lines.join("\n"),
    );
    await oldJobs(db, { remove: true, log, ask: async () => "yes" });
    check("another answer deletes nothing", (await count()) === 2);
    await add("three", CEDAR);
    await oldJobs(db, { remove: true, log, ask: async () => "delete 3" });
    await oldJobs(db, { remove: true, log, ask: async () => "delete 2" });
    check("any other shop's job stops it", (await count()) === 3);
    await db.$executeRaw`DELETE FROM "Job" WHERE "id" = 'three'`;
    await oldJobs(db, {
      remove: true,
      log,
      ask: async () => {
        await add("late", "test-shop-cc");
        return "delete 2";
      },
    });
    check(
      "only the listed jobs are deleted, not one added meanwhile",
      (await count()) === 1,
    );
    await oldJobs(db, { remove: true, log, ask: async () => "delete 1" });
    check("start: no old jobs left", (await count()) === 0);
    check("the update is free to run", !(await jobsBlockUpdate(db)));
    const { ok, output } = migrate(url);
    check("the update works on today's tables", ok, output);
    check("new jobs never block a later start", !(await jobsBlockUpdate(db)));
  },

  "clear-jobs": async (t, check) => {
    const { db } = t;
    const OTHER = "third-shop";
    await db.shop.create({
      data: {
        id: OTHER,
        name: "Third Shop",
        store: SHOP,
        companyLocationId: "gid://shopify/CompanyLocation/third",
      },
    });
    await db.session.create({
      data: { id: "s1", shop: SHOP, state: "", accessToken: "invented" },
    });
    await db.orderRequest.create({
      data: {
        id: "m0-order",
        shop: SHOP,
        variantId: "v1",
        locationId: "l1",
        locationName: "Millrace Main",
      },
    });
    const addJob = (shopId, number) =>
      db.job.create({
        data: {
          shopId,
          messageNumber: `clear-${number}`,
          repairOrderNumber: number,
          vehicle: "2019 Alder Crossing",
          vin: VIN,
          work: "Front brakes",
          approvedCents: 46200,
          isOpen: number !== "88",
          changeNumber: 1,
        },
      });
    const others = async () =>
      plain([
        await db.shop.findMany({ orderBy: { id: "asc" } }),
        await db.shopPerson.findMany({ orderBy: { customerId: "asc" } }),
        await db.session.findMany(),
        await db.orderRequest.findMany(),
        await db.job.findMany({ where: { shopId: OTHER } }),
      ]);
    let lines = [];
    const clear = async (answer) => {
      lines = [];
      return clearJobs(db, {
        remove: answer !== undefined,
        log: (x) => lines.push(x),
        ask: async (question) => {
          lines.push(question);
          return typeof answer === "function" ? answer() : answer;
        },
      }).catch((error) => `stopped: ${error.message}`);
    };
    const mine = () => db.job.count({ where: { shopId: { not: OTHER } } });

    // One job comes from the real shop system, with its own change number.
    const store = await t.startStore();
    const stateFile = path.join(work, "clear-state.json");
    const system = await t.startShopSystem(store.address, { stateFile });
    await system.press("send");
    // Each shop's first answer from the app is saved once, before the file is
    // compared as a whole.
    for (let i = 0; i < 200; i++) {
      if (!JSON.parse(fs.readFileSync(stateFile, "utf8")).mustAsk.length) break;
      await sleep(25);
    }
    await addJob(TIN, "88");
    await addJob(OTHER, "300");
    const [sent] = await db.job.findMany({ where: { shopId: CEDAR } });
    const kept = await others();
    const stateBefore = fs.readFileSync(stateFile, "utf8");
    check(
      "start: a job for each shop, one session, one M0 order",
      (await mine()) === 2 &&
        sent?.repairOrderNumber === "4127" &&
        (await db.job.count()) === 3 &&
        (await db.session.count()) === 1 &&
        (await db.orderRequest.count()) === 1 &&
        (await db.shopPerson.count()) === 3,
    );

    await clear();
    const listed = lines.join("\n");
    check(
      "listing shows both shops' jobs, asks nothing, deletes nothing",
      /cedar-street-auto {2}4127/.test(listed) &&
        /tin-lantern-garage {2}88/.test(listed) &&
        !listed.includes(OTHER) &&
        listed.includes("Together: 2 job(s)") &&
        !listed.includes("Type the number") &&
        (await mine()) === 2,
      listed,
    );
    for (const wrong of ["", "yes", "delete", "3", "2 "])
      check(
        `the answer "${wrong}" deletes nothing`,
        (await clear(wrong)) === 0 && (await mine()) === 2,
      );

    // Later tables, as slices 2 and 3 could add them.
    for (const [what, link] of [
      [
        "a request, with a link that deletes along",
        `TEXT REFERENCES "Job"("id") ON DELETE CASCADE`,
      ],
      ["an order, with no foreign key", "TEXT"],
    ]) {
      await db.$executeRawUnsafe(`CREATE TABLE "Later" ("jobId" ${link})`);
      const empty = await clear();
      await db.$executeRaw`INSERT INTO "Later" VALUES (${sent.id})`;
      const gone = await clear("1");
      const said = lines.join("\n");
      check(
        `${what} keeps its job, and the rest is cleared`,
        empty === 0 &&
          gone === 1 &&
          said.includes("Kept: 1 job(s).") &&
          (await mine()) === 1 &&
          (await db.job.count({ where: { id: sent.id } })) === 1,
        `${empty}, ${gone} ${said}`,
      );
      // It is cleared above. If a broken rule left it, the next checks still run.
      await db.job.deleteMany({
        where: { shopId: TIN, repairOrderNumber: "88" },
      });
      await addJob(TIN, "88");
      await db.$executeRaw`DELETE FROM "Later"`;
      const late = await clear(async () => {
        await db.$executeRaw`INSERT INTO "Later" VALUES (${sent.id})`;
        return "2";
      });
      check(
        `${what}, made while it asks, stops it`,
        String(late).includes("just sent for ordering") && (await mine()) === 2,
        late,
      );
      await db.$executeRaw`DROP TABLE "Later"`;
    }
    await db.$executeRaw`CREATE TABLE "Later" ("forJob" TEXT REFERENCES "Job"("id") ON DELETE CASCADE)`;
    await db.$executeRaw`INSERT INTO "Later" VALUES (${sent.id})`;
    await clear();
    check(
      "a foreign key with another name keeps the job",
      lines.join("\n").includes("Kept: 1 job(s).") && (await mine()) === 2,
      lines.join("\n"),
    );
    await db.$executeRaw`DROP TABLE "Later"`;

    const done = await clear(async () => {
      await addJob(CEDAR, "late");
      return "2";
    });
    const left = await db.job.findMany({ where: { shopId: CEDAR } });
    check(
      "the right number deletes the listed jobs, not one added meanwhile",
      done === 2 &&
        (await mine()) === 1 &&
        left[0]?.repairOrderNumber === "late",
      `${done} ${plain(left)}`,
    );
    check("the last one goes too", (await clear("1")) === 1);
    check("start: no jobs left", (await mine()) === 0);
    check(
      "shops, people, sessions, M0 orders and other shops' jobs are the same",
      (await others()) === kept,
    );
    check(
      "the shop system's change number is the same",
      fs.readFileSync(stateFile, "utf8") === stateBefore,
    );

    const { text } = await system.press("send", { approved: "511.00" });
    const [again] = await db.job.findMany({ where: { shopId: CEDAR } });
    check(
      "the next message makes a new job, with a higher change number",
      text.includes("The app has a new job") &&
        again?.approvedCents === 51100 &&
        again.changeNumber > sent.changeNumber,
      plain(again),
    );
  },

  "clear-jobs-only-on-dev": async (t, check) => {
    // The real program, in a folder with no .env, so that none can be read.
    const folder = path.join(work, "clear-program");
    for (const name of ["app", "scripts", "package.json"])
      fs.cpSync(path.join(ROOT, name), path.join(folder, name), {
        recursive: true,
      });
    // An invented dev branch, so the test does not depend on whose it is.
    fs.writeFileSync(
      path.join(folder, "app/dev-database.server.mjs"),
      'export const DEV_DATABASE = { branchId: "br-dev", pooledHost: "dev-pooler.example.com", directHost: "dev.example.com" };\n',
    );
    fs.symlinkSync(
      path.join(ROOT, "node_modules"),
      path.join(folder, "node_modules"),
      "junction",
    );
    // The link first, so that the real packages are never touched.
    t.cleanUps.push(() => fs.unlinkSync(path.join(folder, "node_modules")));
    await t.send(message());
    const [{ name }] = await t.db
      .$queryRaw`SELECT current_database()::text AS name`;
    const url = `${base}/${name}`;
    check("start: one job", (await t.jobs()).length === 1);
    for (const [args, words] of [
      [[], "NOT the dev branch"],
      [["delete"], "NOT the dev branch"],
      [["everything"], 'use "delete"'],
    ]) {
      const child = spawn(
        process.execPath,
        [path.join(folder, "scripts/m2-clear-jobs.mjs"), ...args],
        {
          cwd: folder,
          windowsHide: true,
          env: {
            SystemRoot: process.env.SystemRoot,
            DATABASE_URL: url,
            DIRECT_URL: url,
          },
        },
      );
      let output = "";
      child.stdout.on("data", (x) => (output += x));
      child.stderr.on("data", (x) => (output += x));
      child.stdin.end("1\n");
      const code = await new Promise((resolve) => child.once("close", resolve));
      check(
        `"${args.join(" ")}" on another database is refused`,
        code === 1 &&
          output.includes(words) &&
          !output.includes("postgresql:") &&
          (await t.jobs()).length === 1,
        output,
      );
    }
  },
};

await runTests(tests);
