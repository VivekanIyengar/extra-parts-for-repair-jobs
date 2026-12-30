// The car owner's page. Public, with no login. The code is after the # in the
// link, so the browser never sends it with the page's address. The page sends it
// in the body of a second request. Opening the page answers nothing, because
// messaging apps open links too.
import { randomBytes } from "node:crypto";
import { FONT_FILE, LICENSE_FILE, LOOK } from "./look.mjs";
import {
  QUESTION,
  TOTAL_CHANGED,
  answerLink,
  readLink,
  readLinkPhoto,
} from "./offers.server.mjs";
import { readBody } from "./read-body.server.mjs";

const HEADERS = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex",
};
const LARGEST = 2000; // bytes
const LONGEST_NAME = 100;

/** @typedef {import("@prisma/client").PrismaClient} Db */

/**
 * GET is the empty page. POST { code } reads the link. POST { code, answer, name,
 * totalCents } is a tap, with the total that was on the screen. POST { code,
 * photo: true } is the photo, so it has no address that could be passed on.
 * @param {{ db: Db, startOrder: (order: { id: string, shop: string }) => void, appUrl: string }} parts
 * @param {Request} request
 */
export async function handleOwnerPage({ db, startOrder, appUrl }, request) {
  if (request.method === "GET") return shell();
  const reply = (status, body) =>
    Response.json(body, { status, headers: HEADERS });
  const refuse = (status, message) =>
    reply(status, { state: "refused", message });
  try {
    // Browsers always send Origin here, so a missing one is refused too.
    if (request.headers.get("Origin") !== new URL(appUrl).origin)
      return refuse(403, "Not allowed.");
    const text = await readBody(request, LARGEST);
    if (text === null) return refuse(413, "Not allowed.");
    let body = null;
    try {
      body = JSON.parse(text);
    } catch {
      // Not from our page, see below.
    }
    const { code, answer, name, totalCents } = body ?? {};
    if (body?.photo === true) {
      const { status, body: shown, picture } = await readLinkPhoto(db, code);
      return picture
        ? new Response(picture, {
            headers: { ...HEADERS, "Content-Type": "image/jpeg" },
          })
        : reply(status, shown);
    }
    if (answer === undefined) {
      const { status, body: shown } = await readLink(db, code);
      return reply(status, shown);
    }
    const typed = typeof name === "string" ? name.trim() : "";
    if (!typed || typed.length > LONGEST_NAME)
      return refuse(400, "Please type your name.");
    if (
      (answer !== "yes" && answer !== "no") ||
      !Number.isSafeInteger(totalCents)
    )
      return refuse(400, "Not allowed.");
    const {
      status,
      body: shown,
      order,
    } = await answerLink(db, { code, answer, name: typed, totalCents });
    // Not waited for: the page answers now, and the order goes on by itself.
    if (order) startOrder(order);
    return reply(status, shown);
  } catch {
    // A raw error can contain database details.
    console.error("approve: a link could not be read or answered.");
    return refuse(500, "Something went wrong. Please try again.");
  }
}

function shell() {
  const nonce = randomBytes(16).toString("base64");
  return new Response(page(nonce), {
    headers: {
      ...HEADERS,
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; img-src blob:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    },
  });
}

const page = (nonce) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>A part for your car</title>
<style nonce="${nonce}">
/* Hanken Grotesk, SIL Open Font License 1.1: /fonts/${LICENSE_FILE} */
@font-face { font-family: "Hanken Grotesk"; src: url("/fonts/${FONT_FILE}") format("woff2"); font-weight: 400 700; font-display: swap; }
${LOOK}
body { margin: 0; background: #fff; font-size: 1.0625rem; }
main { max-width: 30rem; margin: 0 auto; }
p, h1, dl, dd { margin: 0; }
#photo img { display: block; width: 100%; height: auto; }
#photo.failed { padding: 24px 22px 0; color: var(--quiet); }
/* The message is read right after the headline. While there is a question, it is
   shown next to the total and the buttons, where the person is looking. */
#page { display: flex; flex-direction: column; padding: 24px 22px 32px; }
#shop { color: var(--accent); font-weight: 600; font-size: 1rem; margin-bottom: 4px; }
h1 { font-size: 1.875rem; line-height: 1.15; font-weight: 700; letter-spacing: -0.01em; }
#message { margin-top: 20px; padding: 14px 16px; border: 1px solid var(--edge); border-radius: var(--corner); background: var(--soft); font-weight: 600; text-wrap: pretty; }
#message:empty { display: none; }
[data-state=loading] #message { padding: 0; border: 0; background: none; color: var(--quiet); font-weight: 400; }
[data-state=open] #message { order: 1; border-color: var(--accent); }
#page #message.error { border-color: var(--error); }
[data-state=open] #answer, [data-state=open] #about { order: 2; }
#note { margin-top: 20px; font-size: 1.125rem; line-height: 1.45; white-space: pre-wrap; text-wrap: pretty; }
#details { margin-top: 24px; padding-top: 18px; border-top: 1px solid var(--line); }
#details div { display: flex; flex-wrap: wrap; justify-content: space-between; column-gap: 16px; padding: 2px 0; }
#details dt { flex: 1 1 7rem; min-width: 0; }
#details dd { margin-left: auto; text-align: right; }
#details .before { color: var(--quiet); }
#details .total { padding-top: 10px; font-size: 1.5rem; line-height: 1.25; font-weight: 700; }
#answer { margin-top: 20px; }
label { display: block; font-weight: 600; font-size: 1rem; }
input { display: block; width: 100%; min-height: 52px; margin-top: 4px; padding: 10px 14px; font: inherit; font-size: 1.0625rem; font-weight: 400; color: inherit; background: #fff; border: 1px solid var(--edge); border-radius: var(--corner); }
button { display: block; width: 100%; min-height: 52px; margin-top: 10px; padding: 10px 16px; font: inherit; font-size: 1.125rem; font-weight: 600; border: 1px solid var(--text); border-radius: var(--corner); background: #fff; color: var(--text); }
#yes { min-height: 60px; margin-top: 18px; border-color: var(--accent); background: var(--accent); color: #fff; }
#yes:hover { border-color: var(--accent-dark); background: var(--accent-dark); }
button:disabled { opacity: .5; }
#about { margin-top: 14px; color: var(--quiet); font-size: 0.9375rem; text-align: center; }
</style>
</head>
<body>
<main>
  <div id="photo" hidden></div>
  <div id="page" data-state="loading">
    <p id="shop" hidden></p>
    <h1 id="title">A part for your car</h1>
    <p id="message" role="status">Loading...</p>
    <p id="note" hidden></p>
    <dl id="details" hidden>
      <div class="before"><dt>Approved before</dt><dd id="before"></dd></div>
      <div><dt id="part"></dt><dd id="price"></dd></div>
      <div><dt>Labor</dt><dd id="labor"></dd></div>
      <div class="total"><dt id="total-name">New total</dt><dd id="total"></dd></div>
    </dl>
    <div id="answer" hidden>
      <label>Your name <input id="name" maxlength="${LONGEST_NAME}" autocomplete="name"></label>
      <button id="yes" type="button">Yes, replace it</button>
      <button id="no" type="button">No, leave it</button>
    </div>
    <p id="about" hidden></p>
    <noscript>This page needs JavaScript.</noscript>
  </div>
</main>
<script nonce="${nonce}">
  const get = (id) => document.getElementById(id);
  /** The question itself is the page. Everything else is said in words. */
  const say = (text, isError = false) => {
    get("message").className = isError ? "error" : "";
    get("message").textContent = text === ${JSON.stringify(QUESTION)} ? "" : text;
  };
  /** After a tap, the person sees what it did. */
  const look = (id, block) => get(id).scrollIntoView({ block });
  const money = (cents) => "$" + Math.floor(cents / 100).toLocaleString("en-US")
    + "." + String(cents % 100).padStart(2, "0");
  const buttons = [get("yes"), get("no")];
  let onScreen; // the total that the person sees
  let photo = null; // the address of the photo in this browser, or "asked"
  const ask = (more, signal) => fetch("/approve", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code: location.hash.slice(1), ...more }),
    signal,
  });
  function dropPhoto() {
    if (photo && photo !== "asked") URL.revokeObjectURL(photo);
    photo = null;
    get("photo").replaceChildren();
    get("photo").hidden = true;
    get("photo").className = "";
  }
  async function loadPhoto() {
    photo = "asked";
    let url = null;
    try {
      const response = await ask({ photo: true });
      if (response.ok) url = URL.createObjectURL(await response.blob());
    } catch {
      // It is said below.
    }
    if (photo !== "asked") return; // the link ended meanwhile
    photo = url;
    get("photo").hidden = false;
    if (!url) {
      get("photo").className = "failed";
      get("photo").textContent = "The photo could not be loaded.";
      return;
    }
    const image = new Image();
    image.alt = "Photo from the shop";
    image.src = url;
    get("photo").replaceChildren(image);
  }
  /** isAgain: the person came back to this page. Then a failure says nothing. */
  async function send(answer, isAgain) {
    const name = get("name").value.trim();
    if (answer && !name) {
      say("Please type your name first.", true);
      get("name").focus();
      return look("message", "nearest");
    }
    buttons.forEach((b) => { b.disabled = true; });
    try {
      // Yes and No wait for this, so looking again never takes long.
      const response = await ask(
        answer ? { answer, name, totalCents: onScreen } : {},
        isAgain ? AbortSignal.timeout(8000) : undefined,
      );
      const link = await response.json();
      const before = onScreen;
      if (!isAgain || link.state !== "refused") show(link);
      if (isAgain && link.state === "open" && link.totalCents !== before)
        say(${JSON.stringify(TOTAL_CHANGED)});
    } catch {
      if (!isAgain) {
        if (onScreen === undefined) get("page").dataset.state = "ended";
        say(answer ? "No reply. Please tap again." : "Could not load. Please reload the page.", true);
      }
    }
    if (answer) {
      const isOver = get("page").dataset.state !== "open";
      look(isOver ? "page" : "message", isOver ? "start" : "nearest");
    }
    buttons.forEach((b) => { b.disabled = false; });
  }
  function show(link) {
    // A refused tap changes nothing on the screen.
    const isRefused = link.state === "refused" && onScreen !== undefined;
    say(link.message, isRefused);
    if (isRefused) return;
    const isOpen = link.state === "open";
    const isShown = isOpen || link.state === "answered";
    get("page").dataset.state = isOpen ? "open" : "ended";
    get("title").textContent = isOpen
      ? "Your car needs one more part"
      : link.answer ? "You said " + link.answer : "A part for your car";
    get("about").hidden = !isShown;
    get("details").hidden = !isShown;
    get("answer").hidden = !isOpen;
    get("note").hidden = !isShown || !link.note;
    get("note").textContent = (isShown && link.note) || "";
    if (!isShown || !link.hasPhoto) dropPhoto();
    else if (!photo) loadPhoto();
    if (!isShown) return;
    get("shop").textContent = link.shopName;
    get("shop").hidden = false;
    get("about").textContent = link.vehicle + ", repair order " + link.repairOrderNumber;
    get("before").textContent = money(link.approvedCents);
    get("part").textContent = link.part;
    get("price").textContent = money(link.partCents);
    get("labor").textContent = money(link.laborCents);
    // After a no, the part is not in the total: only what was approved before it.
    const isNo = link.answer === "no";
    for (const row of get("details").children)
      row.hidden = isNo && !row.contains(get("total"));
    get("total-name").textContent = isNo ? "Your total stays" : "New total";
    get("total").textContent = money(isNo ? link.approvedCents : link.totalCents);
    onScreen = link.totalCents;
  }
  get("yes").addEventListener("click", () => send("yes"));
  get("no").addEventListener("click", () => send("no"));
  // The link can end while the page is open.
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && !buttons[0].disabled) send(undefined, true);
  });
  addEventListener("hashchange", () => location.reload());
  send();
</script>
</body>
</html>`;
