// The new look, offline tests.
//   node scripts/new-look-offline.mjs <folder with initdb and pg_ctl> [test names]
//
// The look on the pages: the car owner's page, the shop's pages, our own
// font, "Approved before", and the markup from 0 to 200. Everyone is invented.
import { Buffer } from "node:buffer";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { matchRoutes } from "react-router";
import { flatRoutes } from "@react-router/fs-routes";
import { createServer } from "vite";
import { hashCode } from "../app/offers.server.mjs";
import { FONT_FILE, LICENSE_FILE } from "../app/look.mjs";
import {
  ADVISOR,
  CEDAR,
  MECHANIC,
  PREFIX,
  ROOT,
  has,
  message,
  plain,
  runTests,
  same,
  sleep,
} from "./m2-offline-kit.mjs";
import { codeIn, words } from "./m2-order-kit.mjs";
import { openBrowser } from "./small-browser.mjs";

const NAME = "Sam Porter"; // an invented car owner
const OWNER = "1010"; // the shop owner of Cedar Street Auto
const QUESTION = "Your car needs one more part";
const NOTE = "The cable to this sensor is torn.";
const LONG_NOTE = "A long note about the torn cable. ".repeat(20).slice(0, 500);
const LONG_NAME =
  "Front Left Wheel Speed Sensor with Weatherproof-Connector-And-Bracket-Housing";
const LARGE = `document.documentElement.style.fontSize = "32px"`; // 200%
const ago = (minutes) => new Date(Date.now() - minutes * 60_000);

// ---------- invented jobs ----------

let number = 0;
const photo = sharp({
  create: { width: 500, height: 400, channels: 3, background: "#7a2a26" },
})
  .jpeg()
  .toBuffer();

/** A new job, with 462.00 approved. */
async function newJob(t, changes = {}) {
  const n = ++number; // tests run side by side
  await t.send(message({ repairOrderNumber: `41${100 + n}`, ...changes }));
  return (await t.jobs()).find(
    (j) =>
      j.repairOrderNumber === (changes.repairOrderNumber ?? `41${100 + n}`),
  );
}
/** One requested part in any state, with its link. The part price is 49.00. */
async function newPart(t, job, status, changes = {}) {
  const n = ++number; // tests run side by side
  const { title = "Wheel Speed Sensor", labor = 6000, note = null } = changes;
  const id = `r${n}`;
  const code = `code${n}`.padEnd(43, "a");
  await t.db.partRequest.create({
    data: {
      id,
      jobId: job.id,
      variantId: `v${n}`,
      sku: `MW-${1000 + n}`,
      title,
      priceCents: 3500,
      locationId: "l",
      readAt: new Date(),
      requestedBy: MECHANIC,
      requestedRole: "mechanic",
    },
  });
  if (status === "started") return { id, code };
  const answer = {
    waiting: "yes",
    ordering: "yes",
    ordered: "yes",
    needs_person: "yes",
    stopped: "yes",
    declined: "no",
  }[status];
  await t.db.offer.create({
    data: {
      id: `o${n}`,
      partRequestId: id,
      shopPriceCents: 3500,
      markupBps: 4000,
      ownerPriceCents: 4900,
      laborCents: labor,
      codeHash: hashCode(code),
      sentBy: MECHANIC,
      sentRole: "mechanic",
      expiresAt: status === "expired" ? ago(1) : ago(-600),
      note,
      ...(answer && {
        answer,
        answeredHow: "link",
        answeredName: NAME,
        answeredAt: ago(5),
        answeredTotalCents: job.approvedCents + 4900 + labor,
      }),
      ...(changes.hasPhoto && {
        photo: { create: { picture: await photo, width: 500, height: 400 } },
      }),
    },
  });
  if (answer === "yes")
    await t.db.orderRequest.create({
      data: {
        id: `request-${n}`,
        shop: "s",
        variantId: `v${n}`,
        locationId: "l",
        locationName: "Millrace Main",
        status: { ordering: "claimed", stopped: "failed" }[status] ?? status,
        ...(status === "ordered" && {
          orderId: `order-${n}`,
          orderName: `#${n}`,
        }),
        ...(status === "stopped" && { message: "Sold out." }),
        partRequestId: id,
        companyLocationId: "c",
        companyContactId: "c",
        priceCents: 3500,
        poNumber: "p",
        vehicle: "v",
      },
    });
  await t.db.partRequest.update({
    where: { id },
    data: { status, offerId: `o${n}` },
  });
  return { id, code };
}
const STATES = {
  started: "Not sent",
  sent: "Waiting for the car owner",
  waiting: "Waiting for an advisor",
  ordering: "Being ordered",
  ordered: "Ordered",
  stopped: "Stopped",
  declined: "Declined",
  expired: "Expired",
  needs_person: "Needs a person",
};
async function everyState(t) {
  const job = await newJob(t);
  for (const status of Object.keys(STATES))
    await newPart(t, job, status, {
      title: `Part ${status}`,
      note: status === "sent" ? NOTE : null,
      hasPhoto: status === "sent",
    });
  return job;
}

// ---------- the browser ----------

async function openPhone(t, store, [width, height] = [390, 844]) {
  const phone = await openBrowser();
  t.cleanUps.push(phone.close);
  await phone.size(width, height);
  return {
    ...phone,
    /** Opens a link of the car owner, and waits for these words. */
    link: async (code, word = QUESTION) => {
      await phone.go("about:blank");
      await phone.go(`${store.address}/approve#${code}`);
      return phone.until(has(word));
    },
    page: async (place, word) => {
      await phone.go(`${store.address}${PREFIX}${place}`);
      return phone.until(has(word));
    },
    press: (id) => phone.run(`document.getElementById("${id}").click()`),
    name: () => phone.run(`document.getElementById("name").value = "${NAME}"`),
  };
}
/** Nothing is wider than the screen, and no element ends outside it. */
const FITS = `(() => {
  const out = [...document.querySelectorAll("main *")].filter((x) => {
    const box = x.getBoundingClientRect();
    return box.width && (box.right > innerWidth + 1 || box.left < -1);
  });
  return document.documentElement.scrollWidth <= innerWidth && !out.length;
})()`;
/** Every text whose contrast is below 4.5 to 1, and how many were looked at. */
const CONTRAST = `(() => {
  const numbers = (color) => color.match(/[\\d.]+/g).map(Number);
  const light = (color) => {
    const [r, g, b] = numbers(color).map((x) => x / 255)
      .map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const behind = (x) => {
    for (; x; x = x.parentElement) {
      const color = getComputedStyle(x).backgroundColor;
      if ((numbers(color)[3] ?? 1) === 1) return color;
    }
    return "rgb(255, 255, 255)";
  };
  const weak = [];
  let count = 0;
  for (const x of document.querySelectorAll("body *")) {
    const own = [...x.childNodes].some((n) => n.nodeType === 3 && n.data.trim());
    if (!own || !x.offsetParent) continue;
    count++;
    const [a, b] = [light(getComputedStyle(x).color), light(behind(x))];
    const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    if (ratio < 4.5) weak.push(x.textContent.trim().slice(0, 40) + " " + ratio.toFixed(1));
  }
  return { weak, count };
})()`;
/** The ids of the page's pieces, from top to bottom. */
const ORDER = `["photo", "shop", "title", "message", "note", "details", "answer", "about"]
  .map((id) => document.getElementById(id))
  .filter((x) => x.offsetHeight)
  .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)
  .map((x) => x.id).join()`;
/** "$1,234.50" on the page to 123450. */
const cents = (text) => Number(text.replace(/[^\d]/g, ""));

const tests = {
  // ---- the numbers ----

  "the-numbers-always-add-up": async (t, check) => {
    const job = await newJob(t);
    const { code } = await newPart(t, job, "sent");
    const first = await t.link(code);
    check(
      "start: 462.00 before, 49.00, 60.00, and 571.00",
      same(
        [
          first.approvedCents,
          first.partCents,
          first.laborCents,
          first.totalCents,
        ],
        [46200, 4900, 6000, 57100],
      ),
      first.text,
    );
    // The approved total keeps changing while the link is read.
    let isOver = false;
    let changes = 0;
    const changing = (async () => {
      while (!isOver)
        await t.db.job.update({
          where: { id: job.id },
          data: { approvedCents: 46200 + (++changes % 90) * 100 },
        });
    })();
    const seen = [];
    for (let i = 0; i < 40; i++)
      seen.push(...(await Promise.all([t.link(code), t.link(code)])));
    isOver = true;
    await changing;
    const wrong = seen.filter(
      (x) => x.approvedCents + x.partCents + x.laborCents !== x.totalCents,
    );
    check(
      "start: many totals were seen",
      new Set(seen.map((x) => x.totalCents)).size > 5,
      String(changes),
    );
    check("the numbers add up in every answer", !wrong.length, wrong[0]?.text);

    await t.db.job.update({
      where: { id: job.id },
      data: { approvedCents: 50000 },
    });
    const late = await t.link(code, {
      answer: "yes",
      name: NAME,
      totalCents: 57100,
    });
    check(
      "the total changed: both are the new ones",
      late.status === 409 &&
        late.approvedCents === 50000 &&
        late.totalCents === 60900,
      late.text,
    );
    await t.link(code, { answer: "yes", name: NAME, totalCents: 60900 });
    await t.db.job.update({
      where: { id: job.id },
      data: { approvedCents: 90000 },
    });
    const saved = await t.link(code);
    check(
      "a saved yes keeps its numbers",
      saved.state === "answered" &&
        saved.approvedCents === 50000 &&
        saved.totalCents === 60900,
      saved.text,
    );
  },

  // ---- the car owner's page ----

  "with-and-without-photo-and-note": async (t, check) => {
    const store = await t.startStore();
    const phone = await openPhone(t, store);
    for (const [what, changes, order] of [
      [
        "both",
        { hasPhoto: true, note: NOTE },
        "photo,shop,title,note,details,answer,about",
      ],
      ["only a note", { note: NOTE }, "shop,title,note,details,answer,about"],
      [
        "only a photo",
        { hasPhoto: true },
        "photo,shop,title,details,answer,about",
      ],
      ["neither", {}, "shop,title,details,answer,about"],
    ]) {
      const job = await newJob(t);
      const { code } = await newPart(t, job, "sent", changes);
      const text = await phone.link(code);
      if (changes.hasPhoto)
        for (let i = 0; i < 100; i++) {
          if (
            await phone.run(
              `document.querySelector("#photo img")?.naturalWidth > 0`,
            )
          )
            break;
          await sleep(50);
        }
      const seen = await phone.run(ORDER);
      check(`${what}: from top to bottom`, seen === order, seen);
      const rows = await phone.run(
        `[...document.querySelectorAll("#details > div")].map((x) => x.innerText.split("\\n"))`,
      );
      check(
        `${what}: the four numbers, in this order`,
        same(rows, [
          ["Approved before", "$462.00"],
          ["Wheel Speed Sensor", "$49.00"],
          ["Labor", "$60.00"],
          ["New total", "$571.00"],
        ]),
        plain(rows),
      );
      check(
        `${what}: the buttons, the car, and never what only the shop may know`,
        text.includes("Yes, replace it") &&
          text.includes("No, leave it") &&
          text.includes(`repair order ${job.repairOrderNumber}`) &&
          !/ordered|\$35\.00|markup|40%/i.test(text),
        text,
      );
    }
    check(
      "the photo has the full width",
      await phone
        .link(
          (await newPart(t, await newJob(t), "sent", { hasPhoto: true })).code,
        )
        .then(async () => {
          await sleep(500);
          return phone.run(
            `document.querySelector("#photo img").getBoundingClientRect().width === innerWidth`,
          );
        }),
    );
  },

  "every-message-has-its-place": async (t, check) => {
    const store = await t.startStore();
    const phone = await openPhone(t, store);
    const job = await newJob(t);
    const sent = () => newPart(t, job, "sent", { note: NOTE });
    const headline = () =>
      phone.run(`document.getElementById("title").innerText`);
    const said = () =>
      phone.run(`document.getElementById("message").innerText`);
    const BELOW_TOTAL = "shop,title,note,details,message,answer,about";
    const BELOW_TITLE = "shop,title,message,note,details,about";

    const one = await sent();
    store.slow = 1500;
    let text = await phone.link(one.code, "Loading...");
    check(
      "loading: only that",
      (await phone.run(ORDER)) === "title,message" && text.includes("Loading"),
      text,
    );
    store.slow = 0;
    await phone.until(has(QUESTION));
    check("open: no message", (await said()) === "", await said());

    await phone.press("yes");
    check(
      "no name yet: below the total, above the buttons",
      (await said()) === "Please type your name first." &&
        (await phone.run(ORDER)) === BELOW_TOTAL,
      await phone.run(ORDER),
    );
    await phone.name();
    store.broken = true;
    await phone.press("yes");
    text = await phone.until(has("No reply"));
    check(
      "no reply: the same place, and it can be tapped again",
      (await said()) === "No reply. Please tap again." &&
        (await phone.run(ORDER)) === BELOW_TOTAL &&
        !(await phone.run(`document.getElementById("yes").disabled`)),
      text,
    );
    store.broken = false;
    await t.db.job.update({
      where: { id: job.id },
      data: { approvedCents: 50000 },
    });
    await phone.press("yes");
    text = await phone.until(has("The total has changed"));
    check(
      "the total changed: below the total, above the buttons, and on the screen",
      (await phone.run(ORDER)) === BELOW_TOTAL &&
        text.includes("$609.00") &&
        (await phone.run(
          `(() => { const b = document.getElementById("message").getBoundingClientRect(); return b.top >= 0 && b.bottom <= innerHeight; })()`,
        )),
      text,
    );
    await phone.press("yes");
    await phone.until(has("You said yes"));
    check(
      "a saved yes: the headline, and the message right below it",
      (await headline()) === "You said yes" &&
        (await said()) ===
          "Your answer is saved. The shop will take it from here." &&
        (await phone.run(ORDER)) === BELOW_TITLE,
      await phone.text(),
    );
    const two = await sent();
    await phone.link(two.code);
    await phone.name();
    await phone.press("no");
    await phone.until(has("You said no"));
    check(
      "a saved no: the same",
      (await headline()) === "You said no" &&
        (await phone.run(ORDER)) === BELOW_TITLE,
      await phone.text(),
    );
    const three = await newPart(t, job, "expired");
    const four = await sent();
    await t.db.partRequest.update({
      where: { id: four.id },
      data: { status: "stopped" },
    });
    for (const [what, code, word] of [
      ["expired", three.code, "This link has expired. Please call the shop."],
      ["ended", four.code, "This link has ended. Please call the shop."],
      ["wrong", "x".repeat(43), "This link doesn't work."],
    ]) {
      text = await phone.link(code, word);
      check(
        `${what}: only a headline and the message`,
        (await said()) === word && (await phone.run(ORDER)) === "title,message",
        text,
      );
    }
    store.broken = true;
    const system = await openPhone(t, store);
    text = await system.link(two.code, "Broken");
    store.broken = false;
    check("start: a broken store shows nothing of ours", !text.includes("$"));
  },

  "after-a-no-the-total-stays": async (t, check) => {
    const store = await t.startStore();
    const phone = await openPhone(t, store);
    const rows = () =>
      phone.run(
        `[...document.querySelectorAll("#details > div")].filter((x) => x.offsetHeight).map((x) => x.innerText.split("\\n"))`,
      );
    const job = await newJob(t);
    const no = await newPart(t, job, "sent", { note: NOTE });
    const yes = await newPart(t, job, "sent", { note: NOTE });
    await phone.link(no.code);
    check(
      "start: four lines, and a new total with the part",
      same((await rows()).at(-1), ["New total", "$571.00"]) &&
        (await rows()).length === 4,
      plain(await rows()),
    );
    const stays = async (when) => {
      const text = await phone.text();
      check(
        `${when}: only "Your total stays", with the amount from before`,
        same(await rows(), [["Your total stays", "$462.00"]]) &&
          !/New total|Approved before|Wheel Speed Sensor|Labor|\$(49|60|571)\.00/.test(
            text,
          ),
        text,
      );
      check(
        `${when}: the message stays`,
        text.includes("You said no") && text.includes("Your answer is saved."),
        text,
      );
    };
    await phone.name();
    await phone.press("no");
    await phone.until(has("You said no"));
    await stays("right after the no");
    // Later the job changes. The page still shows what was saved with the answer.
    await t.db.job.update({
      where: { id: job.id },
      data: { approvedCents: 90000 },
    });
    await phone.link(no.code, "You said no");
    await stays("opened again, after the job changed");
    await phone.link(yes.code);
    await phone.name();
    await phone.press("yes");
    await phone.until(has("You said yes"));
    check(
      "a saved yes still has its four lines",
      same(await rows(), [
        ["Approved before", "$900.00"],
        ["Wheel Speed Sensor", "$49.00"],
        ["Labor", "$60.00"],
        ["New total", "$1,009.00"],
      ]),
      plain(await rows()),
    );
  },

  "small-phones-long-words-and-large-text": async (t, check) => {
    const store = await t.startStore();
    await t.db.shopPerson.create({
      data: { customerId: OWNER, shopId: CEDAR, role: "shop-owner" },
    });
    const job = await newJob(t, {
      vehicle: "2019 Alder Crossing Grand Touring Extended Wagon",
      approvedCents: 12345678,
    });
    const { code } = await newPart(t, job, "sent", {
      title: LONG_NAME,
      note: LONG_NOTE,
      hasPhoto: true,
    });
    await newPart(t, job, "waiting", { title: LONG_NAME });
    const phone = await openPhone(t, store, [320, 640]);
    const text = await phone.link(code);
    check(
      "start: the long name and all 500 characters",
      text.includes(LONG_NAME) &&
        LONG_NOTE.length === 500 &&
        text.includes(LONG_NOTE.trim()),
      text,
    );
    check("the car owner's page fits 320 pixels", await phone.run(FITS));
    await phone.run(LARGE);
    check("the car owner's page, with text of 200%", await phone.run(FITS));
    store.loggedIn = OWNER;
    for (const [what, place, word] of [
      ["the list", "", "Jobs"],
      ["a job", `/${job.id}`, "Requested parts"],
      ["what waits", "/waiting", "Waiting for an advisor"],
      ["the settings", "/settings", "Markup on parts"],
      ["the parts", `/${job.id}/parts`, "Pick a part"],
    ]) {
      await phone.size(320, 640);
      await phone.page(place, word);
      const small = await phone.run(FITS);
      await phone.run(LARGE);
      const large = await phone.run(FITS);
      await phone.size(1280, 800);
      await phone.run(`document.documentElement.style.fontSize = ""`);
      const wide = await phone.run(
        `${FITS} && document.querySelector("main").offsetWidth <= 800`,
      );
      check(
        `${what}: at 320 pixels, with large text, and calm on a computer`,
        small && large && wide,
        plain([small, large, wide]),
      );
    }
  },

  "no-single-word-on-the-last-line": async (t, check) => {
    const store = await t.startStore();
    const phone = await openPhone(t, store);
    const job = await newJob(t);
    const { code } = await newPart(t, job, "sent", {
      note: "The cable to this sensor is torn. The brake warning light will stay on until we replace it.",
    });
    /** How many words are on the last line, and how many lines there are. */
    const LAST = `["title", "note"].map((id) => {
      const text = document.getElementById(id).firstChild;
      const tops = [...text.data.matchAll(/\\S+/g)].map((m) => {
        const range = document.createRange();
        range.setStart(text, m.index);
        range.setEnd(text, m.index + m[0].length);
        return Math.round(range.getBoundingClientRect().top);
      });
      return [new Set(tops).size, tops.filter((x) => x === tops.at(-1)).length];
    })`;
    await phone.link(code);
    await phone.run("document.fonts.ready.then(() => true)");
    const alone = [];
    let lines = 0;
    for (let width = 320; width <= 440; width += 5) {
      await phone.size(width, 844);
      for (const [i, [count, last]] of (await phone.run(LAST)).entries()) {
        if (count > 1) lines++;
        if (count > 1 && last < 2)
          alone.push(`${["headline", "note"][i]} at ${width}`);
      }
    }
    check("start: they have more than one line", lines > 40, String(lines));
    check("never one word alone", !alone.length, alone.join(", "));
  },

  "blue-and-gray-on-every-page": async (t, check) => {
    const store = await t.startStore();
    await t.db.shopPerson.create({
      data: { customerId: OWNER, shopId: CEDAR, role: "shop-owner" },
    });
    const phone = await openPhone(t, store, [1280, 800]);
    const job = await newJob(t);
    const { id, code } = await newPart(t, job, "sent", { note: NOTE });
    const { id: open } = await newPart(t, job, "started");
    await newPart(t, job, "waiting");
    /** Every color that is clearly red, and what has it. */
    const RED = `[...document.querySelectorAll("body, body *")].flatMap((x) => {
      const style = getComputedStyle(x);
      return ["color", "backgroundColor", "borderTopColor"].filter((name) => {
        const [r, g, b, a = 1] = style[name].match(/[\\d.]+/g).map(Number);
        const isPink = r > 200 && r - g > 10 && Math.abs(g - b) < 10;
        return a > 0 && (isPink || (r > 100 && r > 2 * Math.max(g, b)));
      }).map((name) => x.className + " " + name);
    })`;
    const color = (what, name) =>
      phone.run(
        `getComputedStyle(document.querySelector(${JSON.stringify(what)}))["${name}"]`,
      );
    const BLUE = "rgb(27, 79, 138)";
    const DARK = "rgb(21, 62, 109)";
    const under = async (what) => {
      const [x, y] = await phone.run(
        `(() => { const x = document.querySelector(${JSON.stringify(what)}); x.scrollIntoView({ block: "center" }); const b = x.getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; })()`,
      );
      await phone.mouse(x, y);
      return color(what, "backgroundColor");
    };
    await phone.link(code);
    let red = await phone.run(RED);
    check(
      "the car owner's page: blue, and nothing red",
      (await color("#yes", "backgroundColor")) === BLUE &&
        (await color("#shop", "color")) === BLUE &&
        !red.length,
      plain(red),
    );
    check("its yes button under the mouse", (await under("#yes")) === DARK);
    await phone.press("yes");
    red = await phone.run(RED);
    check(
      "a mistake is red, with its words",
      same(red, ["error borderTopColor"]),
      plain(red),
    );
    store.loggedIn = OWNER;
    const place = `/${job.id}`;
    for (const [what, where, word] of [
      ["the list", "", "Jobs"],
      ["a job", place, "Requested parts"],
      ["what waits", "/waiting", "Waiting for an advisor"],
      ["the settings", "/settings", "Markup on parts"],
      ["the parts", `${place}/parts`, "Pick a part"],
      ["sending", `${place}/requests/${open}/send`, "Send to car owner"],
      ["withdrawing", `${place}/requests/${id}/withdraw`, "Withdraw this"],
    ]) {
      await phone.page(where, word);
      red = await phone.run(RED);
      const background = await color("body", "backgroundColor");
      check(
        `${what}: light gray, and nothing red`,
        background === "rgb(246, 247, 248)" && !red.length,
        plain([background, red]),
      );
    }
    await phone.page("/settings", "Markup on parts");
    const before = await color("form .button", "backgroundColor");
    check(
      "the shop's main button, and under the mouse",
      before === BLUE && (await under("form .button")) === DARK,
      before,
    );
  },

  "enough-contrast": async (t, check) => {
    const store = await t.startStore();
    const phone = await openPhone(t, store);
    const job = await everyState(t);
    const open = await newPart(t, await newJob(t), "sent", { note: NOTE });
    const good = async (what, least) => {
      const { weak, count } = await phone.run(CONTRAST);
      check(
        `${what}: at least 4.5 to 1`,
        !weak.length && count >= least,
        `${count} texts. ${weak.join(", ")}`,
      );
    };
    await phone.link(open.code);
    await phone.press("yes");
    await good("the car owner's page", 14);
    await phone.name();
    await phone.press("yes");
    await phone.until(has("You said yes"));
    await good("the car owner's page, after a yes", 10);
    store.loggedIn = ADVISOR;
    for (const [what, place, word, least] of [
      ["the list", "", "Jobs", 10],
      ["a job with every state", `/${job.id}`, "Requested parts", 60],
      ["what waits", "/waiting", "Waiting for an advisor", 10],
      ["the parts", `/${job.id}/parts`, "Pick a part", 40],
    ]) {
      await phone.page(place, word);
      await good(what, least);
    }
  },

  // ---- the font ----

  "our-own-font-and-nothing-from-outside": async (t, check) => {
    const { dependencies } = JSON.parse(
      fs.readFileSync(path.join(ROOT, "package.json"), "utf8"),
    );
    check(
      "the package has one exact version",
      dependencies["@fontsource-variable/hanken-grotesk"] === "6.0.1" &&
        FONT_FILE.includes("6.0.1"),
    );
    const store = await t.startStore();
    for (const place of ["", PREFIX]) {
      const get = (name) => fetch(`${store.address}${place}/fonts/${name}`);
      const font = await get(FONT_FILE);
      const bytes = Buffer.from(await font.arrayBuffer());
      const license = await get(LICENSE_FILE);
      check(
        `the font and its license are served, ${place || "by the app"}`,
        font.headers.get("Content-Type") === "font/woff2" &&
          bytes.subarray(0, 4).toString() === "wOF2" &&
          license.status === 200 &&
          (await license.text()).includes("SIL Open Font License"),
      );
      for (const name of [
        "LICENSE",
        "package.json",
        "..%2f..%2fpackage.json",
        "constructor",
      ])
        check(
          `nothing else is served, ${place || "by the app"}: ${name}`,
          (await get(name)).status === 404,
        );
    }
    const phone = await openPhone(t, store);
    const job = await everyState(t);
    const { code } = await newPart(t, await newJob(t), "sent");
    /** Really loaded, and everything that the page asked for. */
    const loaded = async () => {
      let state;
      for (let i = 0; i < 60; i++) {
        state = await phone.run(
          `[...document.fonts].map((x) => x.family.replaceAll('"', "") + " " + x.status).join()`,
        );
        if (state === "Hanken Grotesk loaded") break;
        await sleep(50);
      }
      const asked = await phone.run(
        `performance.getEntriesByType("resource").map((x) => x.name).filter((x) => !x.startsWith("blob:"))`,
      );
      return {
        state,
        outside: asked.filter((x) => !x.startsWith(store.address)),
      };
    };
    await phone.link(code);
    let seen = await loaded();
    check(
      "the car owner's page has our font, and nothing from outside",
      seen.state === "Hanken Grotesk loaded" && !seen.outside.length,
      plain(seen),
    );
    const policy = (await fetch(`${store.address}/approve`)).headers.get(
      "Content-Security-Policy",
    );
    check(
      "the car owner's page: exactly these rules",
      policy.replace(/'nonce-[^']+'/g, "NONCE") ===
        "default-src 'none'; script-src NONCE; style-src NONCE; img-src blob:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      policy,
    );
    store.loggedIn = ADVISOR;
    await phone.page(`/${job.id}`, "Requested parts");
    seen = await loaded();
    check(
      "the shop's pages have our font, and nothing from outside",
      seen.state === "Hanken Grotesk loaded" && !seen.outside.length,
      plain(seen),
    );
    const { policy: shops } = await t.visit(ADVISOR, "/waiting");
    check(
      "the shop's pages: exactly these rules",
      shops.replace(/'nonce-[^']+'/g, "NONCE") ===
        "default-src 'none'; script-src NONCE; style-src NONCE; img-src https://cdn.shopify.com; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
      shops,
    );
  },

  // The app's real routes answer here. Only Shopify's own address, which sends
  // /apps/repair-jobs/... to the app, is played: from the app's own settings.
  "the-font-through-both-addresses": async (t, check) => {
    const app = path.join(ROOT, "app");
    globalThis.__reactRouterAppDirectory = app;
    const routes = await flatRoutes();
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "font-routes-"));
    t.cleanUps.push(() => fs.rmSync(folder, { recursive: true, force: true }));
    const vite = await createServer({
      root: ROOT,
      configFile: false,
      logLevel: "silent",
      cacheDir: path.join(folder, "vite"),
      server: { middlewareMode: true, hmr: false, ws: false, watch: null },
      optimizeDeps: { noDiscovery: true },
    });
    t.cleanUps.push(() => vite.close());
    const settings = fs.readFileSync(
      path.join(ROOT, "shopify.app.toml"),
      "utf8",
    );
    const proxy = Object.fromEntries(
      [
        ...settings
          .split("[app_proxy]")[1]
          .split("\n[")[0]
          .matchAll(/^(\w+) = "([^"]+)"/gm),
      ].map(([, name, value]) => [name, value]),
    );
    const store = await t.startStore();
    const used = [];
    store.font = async (place) => {
      const front = `/${proxy.prefix}/${proxy.subpath}`;
      const pathname = place.startsWith(`${front}/`)
        ? proxy.url + place.slice(front.length)
        : place;
      const found = matchRoutes(routes, { pathname })?.at(-1);
      if (!found) return new Response("No route", { status: 404 });
      used.push(found.route.file);
      const { loader } = await vite.ssrLoadModule(
        path.join(app, found.route.file),
      );
      return loader({
        params: found.params,
        request: new Request(store.address + pathname),
      });
    };
    const original = fs.readFileSync(
      path.join(
        ROOT,
        "node_modules/@fontsource-variable/hanken-grotesk/files/hanken-grotesk-latin-wght-normal.woff2",
      ),
    );
    for (const [what, front, file] of [
      ["the app's address", "", "routes/fonts.$name.tsx"],
      [
        "the store's address",
        PREFIX,
        "routes/storefront.jobs_.fonts.$name.tsx",
      ],
    ]) {
      used.length = 0;
      const answer = await fetch(`${store.address}${front}/fonts/${FONT_FILE}`);
      const bytes = Buffer.from(await answer.arrayBuffer());
      check(
        `${what}: the whole font, from its own route`,
        answer.status === 200 &&
          answer.headers.get("Content-Type") === "font/woff2" &&
          bytes.equals(original) &&
          same(used, [file]),
        `${answer.status}, ${bytes.length} bytes, ${used}`,
      );
      const license = await fetch(
        `${store.address}${front}/fonts/${LICENSE_FILE}`,
      );
      check(
        `${what}: the license`,
        license.status === 200 &&
          (await license.text()).includes("SIL Open Font License"),
      );
    }
    const phone = await openPhone(t, store);
    const job = await newJob(t);
    const { code } = await newPart(t, job, "sent");
    const isLoaded = async () => {
      for (let i = 0; i < 60; i++) {
        if (
          await phone.run(
            `[...document.fonts].some((x) => x.family.includes("Hanken Grotesk") && x.status === "loaded")`,
          )
        )
          return true;
        await sleep(50);
      }
      return false;
    };
    used.length = 0;
    await phone.link(code);
    check(
      "a browser on the car owner's page loads it from the app",
      (await isLoaded()) && used.at(-1) === "routes/fonts.$name.tsx",
      plain(used),
    );
    store.loggedIn = ADVISOR;
    used.length = 0;
    await phone.page(`/${job.id}`, "Requested parts");
    check(
      "a browser on the shop's page loads it from the store",
      (await isLoaded()) &&
        used.at(-1) === "routes/storefront.jobs_.fonts.$name.tsx",
      plain(used),
    );
  },

  // ---- the settings ----

  "the-markup-and-its-example": async (t, check) => {
    await t.db.shopPerson.create({
      data: { customerId: OWNER, shopId: CEDAR, role: "shop-owner" },
    });
    const save = async (markup) => {
      const { text } = await t.visit(OWNER, "/settings");
      const form = { code: codeIn(text), markup, choice: "at-once" };
      return words((await t.visit(OWNER, "/settings", { form })).text);
    };
    const saved = async () =>
      (await t.db.shop.findUnique({ where: { id: CEDAR } })).markupBps;
    const start = words((await t.visit(OWNER, "/settings")).text);
    check(
      "start: the example at 40%",
      start.includes("a part at $35.00 becomes $49.00 at 40%."),
      start,
    );
    for (const [markup, bps, example] of [
      ["0", 0, "becomes $35.00 at 0%."],
      ["37.50", 3750, "becomes $48.13 at 37.50%."],
      ["200", 20000, "becomes $105.00 at 200%."],
    ]) {
      const text = await save(markup);
      check(
        `the example at ${markup}%`,
        (await saved()) === bps &&
          text.includes("Saved.") &&
          text.includes(example),
        text,
      );
    }
    for (const markup of ["200.01", "201", "1000", "-1"]) {
      const text = await save(markup);
      check(
        `${markup} is refused, and the example stays the saved one`,
        (await saved()) === 20000 &&
          text.includes("at most 200.") &&
          text.includes("becomes $105.00 at 200%."),
        text,
      );
    }
  },

  // ---- the shop's cards ----

  "a-card-for-every-state": async (t, check) => {
    const store = await t.startStore();
    const phone = await openPhone(t, store);
    const job = await everyState(t);
    store.loggedIn = ADVISOR;
    await phone.page(`/${job.id}`, "Requested parts");
    const READ = `[...document.querySelectorAll("main ul > li")].map((li) => {
      const box = (x) => x.getBoundingClientRect();
      const loud = (x) => getComputedStyle(x).backgroundColor === "rgb(27, 79, 138)";
      const framed = (x) => getComputedStyle(x).borderTopColor !== "rgba(0, 0, 0, 0)";
      const buttons = [...li.querySelectorAll(".button")];
      return {
        title: li.querySelector("b").innerText,
        label: li.querySelector(".state")?.innerText,
        color: getComputedStyle(li.querySelector(".state")).backgroundColor,
        labels: li.querySelectorAll(".state").length,
        ...(({ part, name, state, prices }) => ({
          isRight: Math.abs(state.right - part.right) < 1 && Math.abs(state.top - part.top) < 1 && state.left >= name.right,
          isAbove: state.bottom <= prices.top,
        }))({ part: box(li.querySelector(".part")), name: box(li.querySelector(".part b")), state: box(li.querySelector(".state")), prices: box(li.querySelector(".prices")) }),
        hasAll: Boolean(li.querySelector(".picture") && li.querySelector(".sku").innerText && li.querySelector(".prices dd").innerText === "$35.00"),
        main: buttons.filter(loud).map((x) => x.innerText),
        framed: buttons.filter((x) => !loud(x) && framed(x)).map((x) => x.innerText),
        quiet: buttons.filter((x) => !loud(x) && !framed(x)).map((x) => x.innerText),
        right: [...li.querySelectorAll(".prices dd")].map((x) => Math.round(box(x).right)),
      };
    })`;
    const cards = await phone.run(READ);
    await phone.size(320, 640);
    const small = await phone.run(READ);
    await phone.size(1280, 800);
    const wide = await phone.run(READ);
    const wanted = Object.entries(STATES).map(([s, label]) => [
      `Part ${s}`,
      label,
    ]);
    check(
      "a word for each state",
      same(
        cards.map((c) => [c.title, c.label]),
        wanted,
      ),
      plain(cards),
    );
    const kind = (color) => {
      const [r, g, b] = color.match(/\d+/g).map(Number);
      const [most, least] = [Math.max(r, g, b), Math.min(r, g, b)];
      if (most - least < 12) return most < 110 ? "dark gray" : "light";
      if (g === most) return "green";
      if (b === most) return "blue";
      return g - b > r - g ? "amber" : "red";
    };
    check(
      "each color has one meaning",
      same(Object.fromEntries(cards.map((c) => [c.label, kind(c.color)])), {
        "Not sent": "light",
        "Waiting for the car owner": "blue",
        "Waiting for an advisor": "amber",
        "Being ordered": "blue",
        Ordered: "green",
        Stopped: "dark gray",
        Declined: "dark gray",
        Expired: "dark gray",
        "Needs a person": "red",
      }),
      plain(cards.map((c) => [c.label, c.color])),
    );
    check(
      "on a computer: one label, at the top right, next to the name",
      wide.length === cards.length &&
        wide.every((c) => c.labels === 1 && c.isRight && c.isAbove),
      plain(wide),
    );
    check(
      "on a phone: above the prices, also at 320 pixels",
      [...cards, ...small].every((c) => c.labels === 1 && c.isAbove),
      plain(small),
    );
    check(
      "each card has its picture, name, number and price",
      cards.every((c) => c.hasAll),
      plain(cards),
    );
    const buttons = Object.fromEntries(
      cards.map((c) => [c.title.slice(5), [c.main, c.framed, c.quiet]]),
    );
    check(
      "one main button at most, and none while the car owner has the link",
      cards.every((c) => c.main.length <= 1) &&
        same(
          [buttons.started[0], buttons.sent[0], buttons.waiting[0]],
          [["Send to car owner"], [], ["Decide"]],
        ),
      plain(buttons),
    );
    check(
      "removing and withdrawing are the quietest",
      same(
        [buttons.started[2], buttons.sent.slice(1)],
        [
          ["Remove"],
          [
            ["Make a new link", "Record phone yes"],
            ["Withdraw link", "Remove"],
          ],
        ],
      ),
      plain(buttons),
    );
    const edges = new Set(cards.flatMap((c) => c.right));
    check(
      "prices line up on the right",
      edges.size === 1 && cards[1].right.length === 3,
      plain([...edges]),
    );
    const sent = await t.db.partRequest.findFirst({
      where: { status: "sent" },
    });
    for (const [action, loud] of [
      ["remove", "Remove it"],
      ["withdraw", "Withdraw link"],
    ]) {
      const { text } = await t.visit(
        ADVISOR,
        `/${job.id}/requests/${sent.id}/${action}`,
      );
      check(
        `on its own page too: ${loud}`,
        text.includes(`<button class="button light">${loud}</button>`) &&
          text.includes(`>Keep it</a>`),
        words(text),
      );
    }
  },
};

await runTests(tests);
