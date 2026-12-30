// M3 slice 2, offline tests: the photo and the note.
//   node scripts/m3-slice-2-offline.mjs <folder with initdb and pg_ctl> [test names]
//
// The demo photo is drawn, not taken, and the place in it is invented.
import { Buffer } from "node:buffer";
import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import sharp from "sharp";
import { handleOwnerPage } from "../app/owner-page.server.mjs";
import { SHOP } from "./b2b-order-test.mjs";
import { migrate } from "./local-postgres.mjs";
import { clearJobs } from "./m2-clear-jobs.mjs";
import {
  ADVISOR,
  CEDAR,
  MECHANIC,
  ROOT,
  STRANGER,
  TIN_ADVISOR,
  admin,
  base,
  has,
  message,
  plain,
  run,
  runTests,
  same,
  shopifyQuery,
  sleep,
  work,
} from "./m2-offline-kit.mjs";
import {
  SENSOR,
  codeIn,
  expectOrders,
  linkIn,
  openShop,
  requestPart,
  words,
} from "./m2-order-kit.mjs";
import { openBrowser } from "./small-browser.mjs";

const DEMO_FILE = path.join(
  ROOT,
  "scripts/test-images/broken-wheel-speed-sensor-with-location.jpg",
);
const DEMO = fs.readFileSync(DEMO_FILE);
const NOTE = "The zebrawood cable is worn through.\nBrakes can fail.";
const HTML_NOTE = `<img src=x onerror=alert(1)> & "quotes" <b>bold</b>`;
const NAME = "Avery Fields"; // an invented car owner
const MOST_SAVED = 400 * 1024;

const text64 = (bytes) => Buffer.from(bytes).toString("base64url");
const drawn = (width, height, color = "red") =>
  sharp({ create: { width, height, channels: 3, background: color } });
const SMALL = await drawn(300, 200).jpeg().toBuffer();

const photosOf = (t) =>
  t.db.offerPhoto.findMany({ orderBy: { offerId: "asc" } });
/** The address of the photo on a page, as a place after /apps/repair-jobs. */
const photoIn = (html) =>
  html
    .match(/<img class="photo"[^>]* src="([^"]+)"/)?.[1]
    ?.replaceAll("&amp;", "&")
    .replace("/apps/repair-jobs", "");
/** The photo's address, opened by any login. */
async function openPhoto(app, who, place, { change, method } = {}) {
  const [at, more = ""] = place.split("?");
  const query = shopifyQuery(who, {
    extra: Object.fromEntries(new URLSearchParams(more)),
  });
  change?.(query);
  const response = await app.show(at, query, method && { method });
  return {
    status: response.status,
    type: response.headers.get("Content-Type") ?? "",
    headers: response.headers,
    bytes: Buffer.from(await response.arrayBuffer()),
  };
}
const isImage = (answer) =>
  answer.type.startsWith("image/") ||
  answer.bytes.subarray(0, 3).toString("hex") === "ffd8ff";
const expire = (t, r) =>
  t.db.offer.updateMany({
    where: { partRequestId: r.request.id },
    data: { expiresAt: new Date(Date.now() - 1000) },
  });
async function tap(app, code, answer = "yes") {
  const { totalCents } = await app.link(code);
  return app.link(code, { answer, name: NAME, totalCents });
}

const tests = {
  "a-photo-and-a-note": async (t, check) => {
    const w = await openShop(t);
    const app = await w.app();
    const r = await requestPart(t, app, { sku: SENSOR });
    const before = await sharp(DEMO).metadata();
    check(
      "start: the photo is large, and has a place in it",
      before.width === 2400 && before.exif?.length > 100 && DEMO.length > 7e5,
    );
    // Straight to the server, without the browser's step.
    const sent = await r.send(MECHANIC, "60.00", app, {
      note: NOTE,
      photo: text64(DEMO),
    });
    const [saved] = await photosOf(t);
    check("the link is made, with one photo", sent.link && saved, sent.text);
    const after = await sharp(Buffer.from(saved.picture)).metadata();
    check(
      "saved as a new, smaller JPEG",
      after.format === "jpeg" &&
        after.width === 1600 &&
        after.height === 1200 &&
        saved.width === 1600 &&
        saved.height === 1200 &&
        saved.picture.length <= MOST_SAVED,
      plain([after.width, after.height, saved.picture.length]),
    );
    check(
      "the place and everything else about the photo is gone",
      !after.exif &&
        !after.xmp &&
        !after.iptc &&
        !after.icc &&
        !Buffer.from(saved.picture).includes("Exif"),
    );
    const [offer] = await r.offers();
    check("the note is saved", offer.note === NOTE, offer.note);

    const job = await app.visit(ADVISOR, `/${r.job.id}`);
    for (const [what, html] of [
      ["the text message page", sent.text],
      ["the job", job.text],
    ]) {
      check(
        `${what} shows the note`,
        html.includes("The zebrawood cable is worn through."),
        words(html),
      );
      const seen = await openPhoto(app, MECHANIC, photoIn(html) ?? "/none");
      check(
        `${what} shows exactly the saved photo`,
        seen.status === 200 &&
          seen.type === "image/jpeg" &&
          seen.bytes.equals(Buffer.from(saved.picture)),
        seen.status,
      );
    }
    const page = await app.link(sent.link);
    check(
      "the car owner's page gets the note, and that there is a photo",
      page.note === NOTE && page.hasPhoto === true,
      page.text,
    );
    const theirs = await app.photo(sent.link);
    check(
      "and exactly the saved photo",
      theirs.status === 200 &&
        theirs.type === "image/jpeg" &&
        theirs.bytes.equals(Buffer.from(saved.picture)),
      theirs.status,
    );
    check(
      "nobody may keep it",
      /no-store/.test(theirs.headers.get("Cache-Control")) &&
        theirs.headers.get("X-Content-Type-Options") === "nosniff",
    );
  },

  "a-photo-that-lies-on-its-side": async (t, check) => {
    const w = await openShop(t);
    const app = await w.app();
    const r = await requestPart(t, app);
    // Left red and right blue, and the camera says: turn it to the right.
    const side = await drawn(300, 200)
      .composite([
        {
          input: await drawn(150, 200, "blue").png().toBuffer(),
          left: 150,
          top: 0,
        },
      ])
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    check(
      "start: it lies on its side",
      (await sharp(side).metadata()).orientation === 6,
    );
    await r.send(MECHANIC, "0.00", app, { photo: text64(side) });
    const [saved] = await photosOf(t);
    const { data, info } = await sharp(Buffer.from(saved.picture))
      .raw()
      .toBuffer({ resolveWithObject: true });
    const at = (x, y) => [
      ...data.subarray((y * info.width + x) * 3, (y * info.width + x) * 3 + 3),
    ];
    const [top, bottom] = [at(100, 40), at(100, 260)];
    check(
      "it stands upright now",
      info.width === 200 &&
        info.height === 300 &&
        top[0] > 200 &&
        top[2] < 60 &&
        bottom[2] > 200 &&
        bottom[0] < 60,
      plain([info, top, bottom]),
    );
    const [offer] = await r.offers();
    check("without a note, none is saved", offer.note === null);
  },

  "photos-that-are-refused": async (t, check) => {
    const w = await openShop(t);
    const app = await w.app();
    const many = await drawn(8000, 8000).jpeg({ quality: 1 }).toBuffer();
    check("start: a small file with many pixels", many.length < 500_000);
    const large = Buffer.concat([DEMO, Buffer.alloc(300_000)]);
    check("start: a real image over 1 MB", large.length > 1024 * 1024);
    for (const [what, bytes, said] of [
      ["a text file", Buffer.from("not a photo ".repeat(50)), "not a JPEG"],
      ["half an image", DEMO.subarray(0, 300_000), "not a JPEG"],
      ["another kind", await drawn(30, 20).png().toBuffer(), "not a JPEG"],
      ["a drawing with code", Buffer.from("<svg/>"), "not a JPEG"],
      ["too many bytes", large, "too large"],
      ["too many pixels", many, "too many pixels"],
    ]) {
      const r = await requestPart(t, app);
      const answer = await r.send(MECHANIC, "60.00", app, {
        note: NOTE,
        photo: text64(bytes),
      });
      check(
        `refused: ${what}, and nothing is saved`,
        answer.status === 200 &&
          !answer.link &&
          answer.text.includes(said) &&
          answer.text.includes("data-send data-photo-problem") &&
          (await r.now()).status === "started" &&
          (await r.offers()).length === 0,
        words(answer.text),
      );
      check(
        `${what}: the labor and the note are still there`,
        answer.text.includes('value="60.00"') &&
          answer.text.includes("Brakes can fail.</textarea>"),
        answer.text,
      );
      const again = await r.press(MECHANIC, "send", {
        code: codeIn(answer.text),
        labor: "60.00",
        note: NOTE,
      });
      const offers = await r.offers();
      check(
        `${what}: the link can be sent with the note alone`,
        linkIn(again.text) && offers.length === 1 && offers[0].note === NOTE,
        words(again.text),
      );
    }
    check("no photo was saved", (await photosOf(t)).length === 0);
  },

  "nobody-reads-past-the-limit": async (t, check) => {
    const w = await openShop(t);
    const app = await w.app();
    const r = await requestPart(t, app);
    const code = await r.code(MECHANIC, "send");
    /** A request that never ends by itself. Counts what is taken from it. */
    const endless = (start) => {
      const taken = { bytes: 0 };
      const chunk = Buffer.alloc(16 * 1024, "a");
      const body = new ReadableStream({
        start: (c) => c.enqueue(Buffer.from(start)),
        pull(c) {
          taken.bytes += chunk.length;
          if (taken.bytes > 20e6) c.close();
          else c.enqueue(chunk);
        },
      });
      return { taken, body };
    };
    const owner = endless('{"code":"');
    const answer = await handleOwnerPage(
      { db: t.db, startOrder: () => {}, appUrl: "https://example.com" },
      new Request("https://example.com/approve", {
        method: "POST",
        headers: { Origin: "https://example.com" },
        body: owner.body,
        duplex: "half",
      }),
    );
    check(
      "the car owner's address stops at its limit",
      answer.status === 413 && owner.taken.bytes < 100_000,
      `${answer.status} ${owner.taken.bytes}`,
    );
    const photo = endless(`code=${code}&labor=0.00&photo=`);
    const pressed = await t.visitRaw(MECHANIC, r.place("send"), photo.body);
    check(
      "the photo's address stops at its limit",
      pressed.status === 403 && photo.taken.bytes < 2_000_000,
      `${pressed.status} ${photo.taken.bytes}`,
    );
    const small = endless(`code=${await r.code(ADVISOR, "remove")}&x=`);
    const removed = await t.visitRaw(ADVISOR, r.place("remove"), small.body);
    check(
      "a button without a photo keeps its small limit",
      removed.status === 403 && small.taken.bytes < 100_000,
      `${removed.status} ${small.taken.bytes}`,
    );
    check(
      "nothing was saved",
      (await r.now()).status === "started" && (await t.db.offer.count()) === 0,
    );
  },

  "the-note": async (t, check) => {
    const w = await openShop(t);
    const app = await w.app();
    const send = async (note) => {
      const r = await requestPart(t, app);
      const answer = await r.send(MECHANIC, "0.00", app, { note });
      return { r, answer, offers: await r.offers() };
    };
    const code = await send(HTML_NOTE);
    const job = await app.visit(MECHANIC, `/${code.r.job.id}`);
    for (const [what, html] of [
      ["the text message page", code.answer.text],
      ["the job", job.text],
    ])
      check(
        `code in a note is only text on ${what}`,
        html.includes("&lt;img src=x onerror=alert(1)&gt;") &&
          !html.includes("<img src=x") &&
          !html.includes("<b>bold"),
        html,
      );
    const again = await app.visit(MECHANIC, code.r.place("send"));
    check(
      "and in the form of a new link",
      again.text.includes("&lt;b&gt;bold&lt;/b&gt;") &&
        !again.text.includes("<b>bold"),
      again.text,
    );
    const longest = await send("x".repeat(500));
    check("500 characters are fine", longest.offers[0]?.note.length === 500);
    const long = await send("y".repeat(501));
    check(
      "501 are refused, and stay in the form",
      long.offers.length === 0 &&
        long.answer.text.includes("too long") &&
        long.answer.text.includes("y".repeat(501)),
      words(long.answer.text),
    );
    const lines = await send("  one\r\ntwo\u0000\u0007  ");
    check(
      "lines stay, and signs that nobody can see go",
      lines.offers[0]?.note === "one\ntwo",
      plain(lines.offers[0]?.note),
    );
    const blank = await send(" \r\n ");
    check(
      "a blank note is no note",
      blank.offers.length === 1 && blank.offers[0].note === null,
    );
  },

  "who-can-see-the-photo": async (t, check) => {
    const w = await openShop(t);
    const app = await w.app("A", { isIdle: true });
    const give = { note: NOTE, photo: text64(SMALL) };
    const r = await requestPart(t, app);
    const sent = await r.send(MECHANIC, "0.00", app, give);
    const place = photoIn(sent.text);
    for (const who of [MECHANIC, ADVISOR]) {
      const seen = await openPhoto(app, who, place);
      check(
        `start: the shop's own ${who === ADVISOR ? "advisor" : "mechanic"} sees it`,
        seen.status === 200 && isImage(seen),
      );
      check(
        "it may not be kept, and is only ever a picture",
        /no-store/.test(seen.headers.get("Cache-Control")) &&
          seen.headers.get("X-Content-Type-Options") === "nosniff",
      );
    }
    const other = await requestPart(t, app);
    const others = await other.send(MECHANIC, "0.00", app, give);
    const [otherOffer] = await other.offers();
    for (const [what, who, at, options] of [
      ["the other shop", TIN_ADVISOR, place],
      ["a login on no list", STRANGER, place],
      ["nobody logged in", "", place],
      [
        "an address that Shopify did not sign",
        TIN_ADVISOR,
        place,
        { change: (q) => q.set("logged_in_customer_id", MECHANIC) },
      ],
      [
        "another request's photo",
        MECHANIC,
        `${r.place("photo")}?link=${otherOffer.id}`,
      ],
      ["no link named", MECHANIC, r.place("photo")],
      ["a press", MECHANIC, place, { method: "POST" }],
    ]) {
      const seen = await openPhoto(app, who, at, options);
      check(`not shown: ${what}`, !isImage(seen), seen.status);
    }
    const theirs = await openPhoto(app, TIN_ADVISOR, place);
    check("the other shop is told: not found", theirs.status === 404);

    // The car owner's link.
    const gone = async (what, link, status) => {
      const photo = await app.photo(link);
      const { note, hasPhoto, text } = await app.link(link);
      check(
        `${what}: no photo and no note`,
        !isImage(photo) &&
          (status === undefined || photo.status === status) &&
          !note &&
          !hasPhoto &&
          !text.includes("zebrawood"),
        `${photo.status} ${text}`,
      );
    };
    check(
      "start: the link shows both",
      isImage(await app.photo(others.link)) &&
        (await app.link(others.link)).note === NOTE,
    );
    await gone("a wrong code", "x".repeat(43), 404);
    const newer = await other.send(MECHANIC, "0.00", app, give);
    await gone("a replaced link", others.link, 410);
    check("the newer one shows it", isImage(await app.photo(newer.link)));
    await expire(t, other);
    await gone("an expired link", newer.link, 410);

    const removed = await requestPart(t, app);
    const itsLink = (await removed.send(MECHANIC, "0.00", app, give)).link;
    check("start: shown", isImage(await app.photo(itsLink)));
    await removed.press(ADVISOR, "remove", {
      code: await removed.code(ADVISOR, "remove"),
    });
    await gone("a removed part", itsLink, 410);

    const closed = await requestPart(t, app);
    const closedLink = (await closed.send(MECHANIC, "0.00", app, give)).link;
    await closed.close();
    await gone("a closed job", closedLink, 410);

    const answered = await requestPart(t, app);
    const { link } = await answered.send(MECHANIC, "0.00", app, give);
    const said = await tap(app, link, "no");
    check(
      "after the answer both are still shown",
      said.note === NOTE && said.hasPhoto && isImage(await app.photo(link)),
      said.text,
    );
    await expire(t, answered);
    const later = await app.link(link);
    check(
      "a day later the answer is still shown",
      later.state === "answered" && later.answer === "no",
      later.text,
    );
    await gone("an answered link, a day later", link);
  },

  "fixed-when-it-is-sent": async (t, check) => {
    const w = await openShop(t);
    const [a, b] = [await w.app("A"), await w.app("B")];
    const r = await requestPart(t, a);
    const first = await r.send(MECHANIC, "0.00", a, {
      note: NOTE,
      photo: text64(SMALL),
    });
    const form = await a.visit(MECHANIC, r.place("send"));
    check(
      "a new link starts with the old note",
      form.text.includes("Brakes can fail.</textarea>"),
      form.text,
    );
    const second = await r.press(MECHANIC, "send", {
      code: codeIn(form.text),
      labor: "0.00",
      note: "Another note",
    });
    const [old, now] = await r.offers();
    const photos = await photosOf(t);
    check(
      "a new link has its own note and photo, and the old ones stay as sent",
      first.link &&
        linkIn(second.text) &&
        old.note === NOTE &&
        now.note === "Another note" &&
        photos.length === 1 &&
        photos[0].offerId === old.id,
      plain([old.note, now?.note, photos.map((p) => p.offerId)]),
    );
    check(
      "the page of the new link shows no photo",
      !photoIn(second.text) && second.text.includes("No photo"),
      words(second.text),
    );

    // The same button twice at the same moment, on two programs.
    let wrong = "";
    for (let i = 0; i < 6; i++) {
      const twice = await requestPart(t, a);
      const code = await twice.code(MECHANIC, "send");
      const press = (on, note) =>
        twice.press(
          MECHANIC,
          "send",
          { code, labor: "0.00", note, photo: text64(SMALL) },
          on,
        );
      const both = await Promise.all([press(a, "one"), press(b, "two")]);
      const offers = await twice.offers();
      const its = await t.db.offerPhoto.count({
        where: { offerId: { in: offers.map((o) => o.id) } },
      });
      const links = both.map((x) => linkIn(x.text));
      if (
        offers.length !== 1 ||
        its !== 1 ||
        !links[0] ||
        links[0] !== links[1] ||
        !both.every((x) => x.text.includes(`>${offers[0].note}<`))
      )
        wrong ||= plain([links, offers, its]);
    }
    check(
      "pressed twice: one link, one photo, and both pages show what was sent",
      !wrong,
      wrong,
    );
  },

  "the-photo-and-the-note-stay-here": async (t, check) => {
    const w = await openShop(t);
    const app = await w.app();
    const r = await requestPart(t, app, { sku: SENSOR });
    const { link } = await r.send(MECHANIC, "60.00", app, {
      note: NOTE,
      photo: text64(DEMO),
    });
    await app.photo(link);
    await tap(app, link);
    check("the order is made", await w.settled(), w.lines.join("\n"));
    await expectOrders(t, w, check, [r]);
    const asked = (await w.fake("ASKED")).join("\n");
    const results = (await t.ask(CEDAR)).text;
    const [saved] = await photosOf(t);
    const signs = [
      "zebrawood",
      "Brakes can fail",
      text64(DEMO).slice(0, 60),
      Buffer.from(saved.picture).toString("base64").slice(40, 100),
      text64(saved.picture).slice(40, 100),
    ];
    check(
      "start: Shopify got the order, and the shop system the yes",
      asked.includes("CompleteDraft") && results.includes('"yes"'),
      results,
    );
    for (const [what, all] of [
      ["nothing sent to Shopify", asked],
      ["no result for the shop system", results],
      ["no log", w.lines.join("\n")],
    ])
      check(
        `the photo and the note are in ${what}`,
        !signs.some((x) => all.includes(x)) && !/photo/i.test(all),
        all.slice(0, 600),
      );
  },

  "without-the-image-program": async (t, check) => {
    const w = await openShop(t);
    const app = await w.app("A", { noSharp: true });
    check(
      "start: sharp can't be loaded in this app",
      app.seen.noSharp === true,
      plain(app.seen),
    );
    const r = await requestPart(t, app);
    const refused = await r.send(MECHANIC, "60.00", app, {
      note: NOTE,
      photo: text64(SMALL),
    });
    check(
      "a photo is refused, and it says why",
      !refused.link &&
        refused.text.includes("Photos can&#39;t be used") &&
        refused.text.includes("data-send data-photo-problem") &&
        (await r.offers()).length === 0,
      words(refused.text),
    );
    const sent = await r.press(MECHANIC, "send", {
      code: codeIn(refused.text),
      labor: "60.00",
      note: NOTE,
    });
    const page = await app.link(linkIn(sent.text));
    check(
      "a link with only a note works",
      page.state === "open" && page.note === NOTE && page.hasPhoto === false,
      page.text,
    );
    await tap(app, linkIn(sent.text));
    await w.settled();
    await expectOrders(t, w, check, [r]);
  },

  "clearing-jobs-with-photos": async (t, check) => {
    const w = await openShop(t);
    const app = await w.app("A", { isIdle: true });
    const make = async () => {
      const r = await requestPart(t, app);
      const { link } = await r.send(MECHANIC, "0.00", app, {
        note: NOTE,
        photo: text64(SMALL),
      });
      return { r, link };
    };
    const yes = await make();
    await tap(app, yes.link);
    const open = await make();
    const over = await make();
    await expire(t, over.r);
    check(
      "start: three jobs, each with a photo",
      (await photosOf(t)).length === 3,
    );
    const lines = [];
    const gone = await clearJobs(t.db, {
      remove: true,
      log: (x) => lines.push(x),
      ask: async () => "1",
    });
    const left = (await photosOf(t)).map((p) => p.offerId).sort();
    const kept = [await yes.r.now(), await open.r.now()]
      .map((x) => x.offerId)
      .sort();
    check(
      "the photo goes with its link, and every other one stays",
      gone === 1 && left.length === 2 && same(left, kept),
      `${gone} ${left} ${kept}\n${lines.join("\n")}`,
    );
    check(
      "it says how many photos go",
      /Photos of these links: 1/.test(lines.join("\n")),
      lines.join("\n"),
    );
  },

  "the-tables-of-slice-1": async (t, check) => {
    const folder = path.join(work, "m3-1-prisma");
    fs.cpSync(path.join(ROOT, "prisma"), folder, { recursive: true });
    for (const name of fs.readdirSync(path.join(folder, "migrations")))
      if (/^\d+/.test(name) && name >= "20261231")
        fs.rmSync(path.join(folder, "migrations", name), { recursive: true });
    const database = `${run}_m3_1_tables`;
    await admin.$executeRawUnsafe(`CREATE DATABASE ${database}`);
    const url = `${base}/${database}`;
    migrate(url, path.join(folder, "schema.prisma"));
    const db = new PrismaClient({ datasourceUrl: `${url}?connection_limit=2` });
    t.cleanUps.push(() => db.$disconnect());
    await db.$executeRaw`INSERT INTO "Shop" ("id", "name", "store", "companyLocationId", "companyContactId", "markupBps") VALUES (${CEDAR}, 'Cedar Street Auto', ${SHOP}, 'x', 'y', 4000)`;
    await db.$executeRaw`INSERT INTO "Job" ("id", "shopId", "messageNumber", "repairOrderNumber", "vehicle", "vin", "work", "approvedCents", "isOpen", "changeNumber")
      VALUES ('j', ${CEDAR}, 'm', '1', 'x', 'x', 'x', 46200, true, 1)`;
    await db.$executeRaw`INSERT INTO "PartRequest" ("id", "jobId", "status", "variantId", "sku", "title", "priceCents", "locationId", "readAt", "requestedBy", "requestedRole")
      VALUES ('p', 'j', 'started', 'v', 's', 't', 3500, 'l', now(), '1', 'advisor')`;
    await db.$executeRaw`INSERT INTO "Offer" ("id", "partRequestId", "shopPriceCents", "markupBps", "ownerPriceCents", "laborCents", "codeHash", "expiresAt", "sentBy", "sentRole")
      VALUES ('o', 'p', 3500, 4000, 4900, 0, 'h', now() + interval '1 day', '1', 'advisor')`;
    await db.$executeRaw`UPDATE "PartRequest" SET "status" = 'sent', "offerId" = 'o'`;
    const look = async () =>
      plain([
        await db.$queryRaw`SELECT "id", "ownerPriceCents", "expiresAt" FROM "Offer"`,
        await db.$queryRaw`SELECT "id", "status", "offerId" FROM "PartRequest"`,
      ]);
    const before = await look();
    const { ok, output } = migrate(url);
    check("the change works on slice 1's tables", ok, output);
    check(
      "no row is changed, and an old link has no note",
      (await look()) === before &&
        (await db.offer.findFirst()).note === null &&
        (await db.offerPhoto.count()) === 0,
    );
    const save = (size) =>
      db.$executeRaw`INSERT INTO "OfferPhoto" ("offerId", "picture", "width", "height") VALUES ('o', ${Buffer.alloc(size)}, 1, 1)`;
    for (const [what, act] of [
      [
        "a note of 501 characters",
        () => db.$executeRaw`UPDATE "Offer" SET "note" = ${"x".repeat(501)}`,
      ],
      ["an empty note", () => db.$executeRaw`UPDATE "Offer" SET "note" = ''`],
      ["a photo over 400 KB", () => save(MOST_SAVED + 1)],
      ["an empty photo", () => save(0)],
      [
        "a second photo for one link",
        async () => {
          await save(MOST_SAVED);
          check("start: a photo of 400 KB is fine", true);
          await save(10);
        },
      ],
      [
        "deleting a link that has a photo",
        async () => {
          await db.$executeRaw`UPDATE "PartRequest" SET "status" = 'expired', "offerId" = NULL`;
          await db.$executeRaw`DELETE FROM "Offer"`;
        },
      ],
    ])
      check(
        `the database refuses ${what}`,
        (await act().then(
          () => "saved",
          () => "refused",
        )) === "refused",
      );
  },

  "the-lock-file": async (t, check) => {
    const read = (name) =>
      fs.readFileSync(path.join(ROOT, name), "utf8").replaceAll("\r\n", "\n");
    check(
      "exactly this version is asked for",
      JSON.parse(read("package.json")).dependencies.sharp === "0.35.6",
    );
    for (const name of [
      "@img/sharp-win32-x64",
      "@img/sharp-linux-x64",
      "@img/sharp-libvips-linux-x64",
      "@img/sharp-linuxmusl-x64",
      "@img/sharp-libvips-linuxmusl-x64",
    ])
      check(
        `the lock file has ${name}`,
        new RegExp(
          `\n  '${name}@[\\d.]+':\n    resolution: \\{integrity: sha512-`,
        ).test(read("pnpm-lock.yaml")),
      );
  },

  "the-pages-allow-only-these-pictures": async (t, check) => {
    const w = await openShop(t);
    const app = await w.app();
    const r = await requestPart(t, app);
    const pictures = async (place, who = ADVISOR) => {
      const response = await app.show(place, shopifyQuery(who));
      const policy = response.headers.get("Content-Security-Policy");
      return [
        policy.match(/img-src ([^;]+)/)?.[1] ?? "none",
        /default-src 'none'/.test(policy),
      ].join();
    };
    const cdn = "https://cdn.shopify.com";
    for (const [what, place, expected, who] of [
      ["the list", "", cdn],
      ["the parts", `/${r.job.id}/parts`, cdn],
      ["the phone yes", r.place("yes"), cdn],
      ["removing", r.place("remove"), cdn],
      ["the job", `/${r.job.id}`, `${cdn} 'self'`],
      ["sending", r.place("send"), `${cdn} 'self' blob:`],
      // Such a page can turn into the real one by itself, without a new load.
      ["the job, logged out", `/${r.job.id}`, `${cdn} 'self'`, ""],
      ["sending, logged out", r.place("send"), `${cdn} 'self' blob:`, ""],
    ]) {
      const seen = await pictures(place, who);
      check(`${what}: ${expected}`, seen === `${expected},true`, seen);
    }
    const owner = (await fetch(`${app.url}/approve`)).headers.get(
      "Content-Security-Policy",
    );
    check(
      "the car owner's page: only a photo that it asked for itself",
      /img-src blob:;/.test(owner) && /default-src 'none'/.test(owner),
      owner,
    );
  },

  // ---- in a real browser ----

  "a-photo-by-hand": async (t, check) => {
    const b = await openSendPage(t);
    const { browser, store, r, list } = b;
    await b.fill("60.00", HTML_NOTE);
    await browser.choose("input[type=file]", [DEMO_FILE]);
    let text = await browser.until(has("Photo ready"));
    check(
      "the photo is made smaller, and shown",
      /Photo ready, \d+ KB/.test(text) && (await b.preview()) === 1600,
      text,
    );
    // The camera: the browser goes to the background and comes back, and the
    // first question after that fails.
    const still = async (what) => {
      const now = await b.look();
      check(
        `${what}: the photo, labor and note are still there`,
        now.labor === "60.00" &&
          now.note === HTML_NOTE &&
          now.picture === 1600 &&
          now.isSeen,
        plain(now),
      );
    };
    store.broken = true;
    await b.background(true);
    await sleep(300);
    store.seen.length = 0;
    await b.background(false);
    text = await browser.until(has("The store did not answer"));
    check(
      "start: the refresh failed once",
      text.includes("The store did not answer"),
      text,
    );
    store.broken = false;
    await browser.until(has("Photo ready"));
    await still("after a failed refresh");
    await b.background(true);
    await b.background(false);
    await sleep(1000);
    check("start: it did ask again", store.seen.length > 0);
    await still("after a good refresh");

    // Something else is wrong first. The photo must not be chosen again.
    await b.fill("abc", HTML_NOTE);
    await b.click("Send to car owner");
    text = await browser.until(has("Type the labor"));
    const kept = await b.look();
    check(
      "labor that is not clear: the photo and the note are still there",
      text.includes("Nothing was saved") &&
        kept.picture === 1600 &&
        kept.note === HTML_NOTE &&
        (await t.db.offer.count()) === 0,
      text + plain(kept),
    );
    await b.fill("60.00", HTML_NOTE);
    await b.click("Send to car owner");
    text = await browser.until(has("/approve#"));
    const link = text.match(/https?:\S+\/approve#[\w-]{43}/)?.[0];
    const [saved] = await photosOf(t);
    const about = saved && (await sharp(Buffer.from(saved.picture)).metadata());
    check(
      "sent: one link, one small photo, and no place in it",
      Boolean(link) &&
        (await t.db.offer.count()) === 1 &&
        about?.width === 1600 &&
        !about.exif &&
        saved.picture.length <= MOST_SAVED,
      text,
    );
    check(
      "the browser had made it smaller: never over 400 KB as a photo",
      b.largestSent() > 10_000 && b.largestSent() < (MOST_SAVED * 4) / 3 + 5000,
      b.largestSent(),
    );
    const isSeen = async (on, selector) => {
      for (let i = 0; i < 80; i++) {
        if (
          (await on.run(
            `document.querySelector(${JSON.stringify(selector)})?.naturalWidth`,
          )) === 1600
        )
          return true;
        await sleep(50);
      }
      return false;
    };
    check(
      "the text message page shows the photo",
      await isSeen(browser, "img.photo"),
    );
    await sleep(6000);
    check("the link stays on the screen", has(link)(await browser.text()));
    await browser.go(`${list}/${r.job.id}`);
    await browser.until(has("Waiting for the car owner"));
    check("the job shows the photo", await isSeen(browser, "img.photo"));
    check(
      "code in the note is only text on the job",
      (await browser.text()).includes("<b>bold</b>") &&
        !(await browser.run(`Boolean(document.querySelector("img[src=x]"))`)),
    );

    const phone = await openBrowser();
    t.cleanUps.push(phone.close);
    await phone.size(360, 740);
    await phone.go(link);
    text = await phone.until(has("$571.00"));
    check(
      "the car owner's page shows the photo",
      await isSeen(phone, "#photo img"),
      text,
    );
    check(
      "and the note, only as text",
      text.includes("<b>bold</b>") &&
        !(await phone.run(`Boolean(document.querySelector("img[src=x]"))`)),
      text,
    );
    check(
      "both are above the price, and it fits on a phone",
      await phone.run(`(() => {
        const top = (id) => document.getElementById(id).getBoundingClientRect().top;
        return top("photo") < top("price") && top("note") < top("price")
          && document.documentElement.scrollWidth <= innerWidth;
      })()`),
    );
    // The link ends while the page is open on the phone.
    await expire(t, r);
    await phone.run(BACKGROUND(true));
    await phone.run(BACKGROUND(false));
    text = await phone.until(has("expired"));
    check(
      "a link that ended shows neither, once the phone looks again",
      text.includes("expired") &&
        !text.includes("bold") &&
        !(await phone.run(`Boolean(document.querySelector("#photo img"))`)),
      text,
    );
  },

  "a-file-that-is-no-photo": async (t, check) => {
    const b = await openSendPage(t);
    const { browser } = b;
    const wrong = path.join(work, "not-a-photo.jpg");
    fs.writeFileSync(wrong, "This is only text.");
    const isOffered = () =>
      browser.run(
        `[...document.querySelectorAll("button")].some((x) => x.textContent.includes("Send without photo") && x.offsetParent)`,
      );
    await b.fill("60.00", NOTE);
    check("start: not offered yet", !(await isOffered()));
    await browser.choose("input[type=file]", [wrong]);
    let text = await browser.until(has("can't be read"));
    const kept = await b.look();
    check(
      "it says so, keeps the labor and note, and offers to go on without",
      text.includes("can't be read") &&
        kept.labor === "60.00" &&
        kept.note === NOTE &&
        (await isOffered()),
      text + plain(kept),
    );
    await b.click("Send without photo");
    text = await browser.until(has("/approve#"));
    const [offer] = await t.db.offer.findMany();
    check(
      "the link has the note alone",
      text.includes("/approve#") &&
        text.includes("No photo") &&
        offer.note === NOTE &&
        offer.laborCents === 6000 &&
        (await photosOf(t)).length === 0,
      text,
    );
  },

  "a-photo-can-be-taken-back": async (t, check) => {
    const b = await openSendPage(t);
    const { browser } = b;
    await browser.choose("input[type=file]", [DEMO_FILE]);
    await browser.until(has("Photo ready"));
    check("start: there is a photo", (await b.preview()) === 1600);
    await b.click("Remove photo");
    check("it is gone", !(await b.preview()));
    await b.click("Send to car owner");
    const text = await browser.until(has("/approve#"));
    check(
      "and is not sent",
      text.includes("No photo") && (await photosOf(t)).length === 0,
      text,
    );
  },

  "a-lost-reply-then-without-photo": async (t, check) => {
    const b = await openSendPage(t);
    const { browser, store } = b;
    await b.fill("60.00", NOTE);
    await browser.choose("input[type=file]", [DEMO_FILE]);
    await browser.until(has("Photo ready"));
    store.loseReplies = 1;
    await b.click("Send to car owner");
    let text = await browser.until(has("No answer"));
    check(
      "start: the link was made, but the reply was lost",
      text.includes("No answer") &&
        store.loseReplies === 0 &&
        (await t.db.offer.count()) === 1 &&
        !text.includes("/approve#"),
      text,
    );
    await sleep(6000); // the page asks the app again meanwhile
    const kept = await b.look();
    check(
      "the page stays, with everything on it",
      kept.isSeen && kept.note === NOTE && kept.picture === 1600,
      plain(kept),
    );
    await b.click("Send without photo");
    text = await browser.until(has("/approve#"));
    const offers = await t.db.offer.findMany();
    check(
      "one link, and it is the first one",
      offers.length === 1 &&
        (await t.db.partRequest.findFirst()).offerId === offers[0].id &&
        text.includes("/approve#"),
      text + offers.length,
    );
    check(
      "the page shows what was really sent: with the photo",
      text.includes("first press") &&
        !text.includes("No photo") &&
        (await browser.run(`Boolean(document.querySelector("img.photo"))`)) &&
        (await photosOf(t)).length === 1,
      text,
    );
  },

  "a-lost-request-then-without-photo": async (t, check) => {
    const b = await openSendPage(t);
    const { browser, store } = b;
    await b.fill("60.00", NOTE);
    await browser.choose("input[type=file]", [DEMO_FILE]);
    await browser.until(has("Photo ready"));
    store.broken = true;
    await b.click("Send to car owner");
    await sleep(500);
    store.broken = false;
    let text = await browser.until(has("No answer"));
    check(
      "start: nothing reached the app",
      text.includes("No answer") && (await t.db.offer.count()) === 0,
      text,
    );
    await b.click("Send without photo");
    text = await browser.until(has("/approve#"));
    check(
      "one link without a photo, and the page says so",
      text.includes("No photo") &&
        (await t.db.offer.count()) === 1 &&
        (await photosOf(t)).length === 0,
      text,
    );
  },
};

const BACKGROUND = (isHidden) => `(() => {
  Object.defineProperty(document, "hidden", { configurable: true, get: () => ${isHidden} });
  document.dispatchEvent(new Event("visibilitychange"));
})()`;

/** The page "Send to car owner" in a real browser, on a phone's screen. */
async function openSendPage(t) {
  const { store, browser, list } = await t.openStoreInBrowser();
  await t.send(message());
  const [job] = await t.jobs();
  store.loggedIn = MECHANIC;
  await browser.size(360, 740);
  const click = (label) =>
    browser.run(
      `[...document.querySelectorAll("a, button")].find((x) => x.textContent.includes(${JSON.stringify(label)}) && x.offsetParent).click()`,
    );
  await browser.go(`${list}/${job.id}/parts/${SENSOR}`);
  await browser.until(has("Request this part"));
  await click("Request this part");
  await browser.until(has("Send to car owner"));
  await click("Send to car owner");
  await browser.until(has("Note for the car owner"));
  const [request] = await t.requests();
  const preview = () =>
    browser.run(
      `(() => { const x = document.querySelector("img.preview"); return x && x.offsetParent ? x.naturalWidth : 0; })()`,
    );
  return {
    store,
    browser,
    list,
    click,
    preview,
    r: { job, request },
    background: (isHidden) => browser.run(BACKGROUND(isHidden)),
    fill: (labor, note) =>
      browser.run(`(() => {
        document.querySelector("input[name=labor]").value = ${JSON.stringify(labor)};
        document.querySelector("textarea[name=note]").value = ${JSON.stringify(note)};
      })()`),
    look: async () => ({
      ...(await browser.run(`({
        labor: document.querySelector("input[name=labor]")?.value,
        note: document.querySelector("textarea[name=note]")?.value,
        isSeen: Boolean(document.querySelector("textarea[name=note]")?.offsetParent),
      })`)),
      picture: await preview(),
    }),
    largestSent: () => Math.max(0, ...store.sizes),
  };
}

await runTests(tests);
