// What every store page has in common: the look, the refresh, and the headers.
import { randomBytes } from "node:crypto";
import { FONT_FILE, LICENSE_FILE, LOOK } from "./look.mjs";
import { escapeHtml } from "./page-text.mjs";
import { SEND_SCRIPT } from "./send-script.mjs";

const REFRESH_MS = 5000;

const STYLE = `/* Hanken Grotesk, SIL Open Font License 1.1: fonts/${LICENSE_FILE} */
${LOOK}
body { font-size: 1.0625rem; margin: 0 auto; max-width: 50rem; padding: 16px 16px 48px; background: var(--soft); }
h1 { font-size: 1.75rem; line-height: 1.2; letter-spacing: -0.01em; margin: 24px 0 16px; }
h2 { font-size: 1.25rem; line-height: 1.3; margin: 32px 0 12px; }
p { margin: 12px 0; }
a { color: var(--accent); }
a:not(.button, .card):hover { color: var(--accent-dark); }
time { white-space: nowrap; }
.who { border-bottom: 1px solid var(--line); margin: 0 0 16px; padding-bottom: 12px; display: flex; flex-wrap: wrap; justify-content: space-between; gap: 4px 16px; }
.who b { font-weight: 600; }
ul { list-style: none; padding: 0; margin: 12px 0; display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; }
.card { display: block; margin: 12px 0; padding: 16px; border: 1px solid var(--line); border-radius: var(--corner); background: #fff; color: inherit; text-decoration: none; }
li > .card { height: 100%; margin: 0; }
.card > :first-child { margin-top: 0; }
.card > input[type=hidden] + * { margin-top: 0; }
.card > :last-child { margin-bottom: 0; }
.part { display: grid; grid-template-columns: 72px minmax(0, 1fr); gap: 4px 14px; align-items: start; margin: 12px 0; }
/* The label is at the top right, or below the name where both do not fit. */
.part > div { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-start; gap: 6px 12px; }
.part > div > div { flex: 1 1 6.5rem; min-width: 0; }
.part .state { display: block; flex: none; max-width: 100%; }
.part b, .name { font-size: 1.125rem; font-weight: 600; line-height: 1.3; }
.part span { display: block; }
.picture { display: flex; align-items: center; justify-content: center; width: 72px; height: 72px; border-radius: 8px; background: var(--soft); color: var(--quiet); font-size: 0.9375rem; line-height: 1.2; text-align: center; object-fit: contain; }
.picture.large { width: 100%; max-width: 24rem; height: 15rem; }
.state { display: inline-block; padding: 2px 10px; border: 1px solid; border-radius: 6px; font-size: 0.9375rem; font-weight: 600; line-height: 1.5; background: #fff; color: #3d4248; }
.state.asked, .state.ordering { background: #e8f0f9; color: var(--accent); }
.state.waiting { background: #fbeecb; color: #654300; }
.state.ordered { background: #e2f2e5; color: #1c5630; }
.state.stopped, .state.declined, .state.expired { background: #4a4f55; border-color: #4a4f55; color: #fff; }
.state.person { background: #fde7e4; color: #8f1d16; }
.top { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 4px 12px; }
.sku { font-weight: 400; letter-spacing: 0; white-space: nowrap; }
.small { color: var(--quiet); font-size: 0.9375rem; }
.small span { display: block; }
.notice { border: 1px solid var(--edge); border-radius: var(--corner); background: #fff; padding: 12px 16px; }
.notice.error { border-color: var(--error); background: #fdeceb; }
.bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.button { display: inline-flex; align-items: center; justify-content: center; min-height: 48px; padding: 10px 18px; border: 1px solid var(--accent); border-radius: var(--corner); font: inherit; font-weight: 600; line-height: 1.25; text-align: center; background: var(--accent); color: #fff; text-decoration: none; cursor: pointer; }
.button:not(.light, .quiet):hover { border-color: var(--accent-dark); background: var(--accent-dark); }
.button.light { border-color: var(--edge); background: #fff; color: var(--text); }
.button.quiet { padding: 10px 12px; border-color: transparent; background: none; color: var(--quiet); text-decoration: underline; }
.button:disabled { opacity: .5; }
fieldset { min-width: 0; border: 1px solid var(--line); border-radius: var(--corner); margin: 16px 0; padding: 4px 16px 8px; }
legend { padding: 0 6px; margin-left: -6px; font-weight: 600; }
.choice { display: flex; align-items: center; gap: 12px; min-height: 48px; }
.choice input { flex: none; width: 24px; height: 24px; margin: 0; accent-color: var(--accent); }
.field { display: block; margin: 16px 0; font-weight: 600; }
.field input, .field textarea { display: block; width: 100%; max-width: 12rem; min-height: 48px; margin-top: 4px; padding: 10px 14px; font: inherit; font-weight: 400; color: inherit; background: #fff; border: 1px solid var(--edge); border-radius: var(--corner); }
.field textarea, .field input[type=file] { max-width: 32rem; }
::file-selector-button { margin-right: 12px; padding: 4px 12px; font: inherit; color: inherit; background: var(--soft); border: 1px solid var(--edge); border-radius: 8px; }
.photo, .preview { display: block; width: 100%; max-width: 24rem; height: auto; border-radius: var(--corner); margin: 12px 0; }
.note { white-space: pre-wrap; text-wrap: pretty; margin: 4px 0; }
.message { border: 1px solid var(--edge); border-radius: var(--corner); padding: 16px; background: #fff; user-select: all; }
dl { margin: 16px 0; }
dt { color: var(--quiet); font-size: 0.9375rem; }
dd { margin: 0 0 12px; }
.prices { margin: 12px 0; border-top: 1px solid var(--line); }
.prices > div { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: 0 16px; padding: 6px 0; border-bottom: 1px solid var(--line); }
.prices:last-child > div:last-child { padding-bottom: 0; border-bottom: 0; }
.prices dt { flex: 1 1 8rem; min-width: 0; }
.prices dd { margin: 0 0 0 auto; text-align: right; font-variant-numeric: tabular-nums; }
.prices .more { flex-basis: 100%; text-align: left; }
.prices .total dt, .prices .total dd { color: var(--text); font-weight: 700; font-size: 1.25rem; }
@media (min-width: 700px) {
  body { padding: 24px 24px 64px; }
  .two { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .facts { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0 24px; }
}
@media (max-width: 480px) { .picture.large { height: 10rem; } form .button, .bar > .button:not(.light, .quiet):first-child { width: 100%; } }
`;

// Asks again every few seconds and shows whatever the server says NOW, for
// whoever is logged in NOW.
//
// A page with data-check is one where a person is choosing. It asks another
// address, which answers from our own database only, and as long as the answer
// has the same data-same, nothing on the page is touched.
//
// Without a clear answer the page is cleared (or hidden, where a person is
// choosing), because nobody can say who is looking. A browser can also keep a
// whole page in memory for the Back button, so it is cleared when it is left.
const SCRIPT = `
(function () {
  var run = 0;
  var shown;
  var notice = document.getElementById("notice");
  function main() { return document.querySelector("main"); }
  function hide(isHidden) {
    main().hidden = isHidden;
    notice.hidden = !isHidden;
  }
  function clear(text) {
    var p = document.createElement("p");
    p.textContent = text;
    main().replaceChildren(p);
    main().removeAttribute("data-check");
    main().removeAttribute("data-same");
    dropPhoto();
    shown = "";
  }
  // Times are sent as UTC and shown the way this device writes them.
  function begin() {
    shown = main().innerHTML;
    document.querySelectorAll("main time").forEach(function (time) {
      var date = new Date(time.dateTime);
      var clock = { hour: "numeric", minute: "2-digit" };
      time.textContent = date.toDateString() === new Date().toDateString()
        ? date.toLocaleTimeString([], clock)
        : date.toLocaleString([], Object.assign({ month: "short", day: "numeric" }, clock));
    });
    showPhoto();
    if (main().dataset.go) location.replace(main().dataset.go);
  }
  function mainOf(text) {
    return new DOMParser().parseFromString(text, "text/html").querySelector("main[data-repair-jobs]");
  }
  async function refresh(mine) {
    var check = main().dataset.check;
    var next = null;
    try {
      var response = await fetch(check || location.href, {
        cache: "no-store",
        signal: AbortSignal.timeout(check ? 10000 : 20000)
      });
      if (!check || response.status < 500)
        next = mainOf(await response.text());
    } catch (error) {}
    if (mine !== run) return;
    if (!next) {
      if (check) hide(true);
      else clear("The store did not answer. Trying again.");
      return;
    }
    if (check) hide(false);
    if (check ? next.dataset.same !== main().dataset.same : next.innerHTML !== shown) {
      dropPhoto(); // another person or another link: not theirs
      main().replaceWith(document.adoptNode(next));
      begin();
    }
  }
  async function start(now) {
    var mine = ++run;
    if (now) await refresh(mine);
    while (mine === run) {
      await new Promise(function (r) { setTimeout(r, ${REFRESH_MS}); });
      if (mine === run) await refresh(mine);
    }
  }
  addEventListener("pagehide", function () { run++; clear("Loading..."); });
  addEventListener("pageshow", function (event) { if (event.persisted) start(true); });
${SEND_SCRIPT}
  addEventListener("submit", function (event) {
    if (event.target === sendForm()) {
      event.preventDefault();
      sendIt(event.submitter === piece("without"));
      return;
    }
    if (event.submitter && event.target.method === "post") event.submitter.textContent = "Saving...";
  });
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden) start(true);
  });
  // The font comes from this store's own address, wherever the pages live on it.
  var home = location.pathname.match(/^.*?\\/(?:a|apps|community|tools)\\/[^/]+/);
  if (home && window.FontFace)
    document.fonts.add(new FontFace("Hanken Grotesk", 'url("' + home[0] + '/fonts/${FONT_FILE}")', { weight: "400 700", display: "swap" }));
  begin();
  start(false);
})();
`;

/**
 * Every page goes through here, so none can be saved by the browser.
 * @param {string} content
 * @param {{ status?: number, check?: string, same?: string, go?: string }} [options]
 *   check and same: see the script. go: where the browser moves on to.
 */
export function page(content, { status = 200, check, same, go } = {}) {
  const nonce = randomBytes(16).toString("base64");
  const data = Object.entries({ check, same, go })
    .map(([name, value]) =>
      value ? ` data-${name}="${escapeHtml(value)}"` : "",
    )
    .join("");
  return new Response(
    `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>Repair jobs</title><style nonce="${nonce}">${STYLE}</style></head>
<body><main data-repair-jobs${data}>${content}</main>
<p id="notice" role="status" hidden>The store did not answer. Trying again.</p>
<script nonce="${nonce}">${SCRIPT}</script></body></html>`,
    {
      status,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "private, no-store",
        "Referrer-Policy": "same-origin",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; img-src https://cdn.shopify.com; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`,
      },
    },
  );
}

/** @param {Date} date */
export const timeTag = (date) =>
  `<time datetime="${date.toISOString()}">${date.toISOString().slice(0, 16).replace("T", " ")} UTC</time>`;

/**
 * @param {string | null} url
 * @param {string} title
 */
export const pictureTag = (url, title, size = "") =>
  url
    ? `<img class="picture ${size}" src="${escapeHtml(url)}" alt="${escapeHtml(title)}" loading="lazy">`
    : `<span class="picture ${size}">No picture</span>`;

/**
 * A part's picture, name and number, as every card shows them.
 * @param {{ pictureUrl: string | null, title: string, sku: string }} part
 * @param {string} [more] a line below, already escaped
 * @param {keyof typeof STATES} [state] its label
 */
export const partCard = ({ pictureUrl, title, sku }, more = "", state) =>
  `<div class="part">${pictureTag(pictureUrl, title)}
<div><div><b>${escapeHtml(title)}</b> <span class="small sku">${escapeHtml(sku)}</span>${more ? ` <span class="small">${more}</span>` : ""}</div>${state ? ` ${stateTag(state)}` : ""}</div></div>`;

/**
 * Names on the left and prices on the right. All already escaped.
 * @param {[name: string, price: string, more?: string, isTotal?: boolean][]} rows
 */
export const priceRows = (rows) =>
  `<dl class="prices">${rows
    .map(
      ([name, price, more, isTotal]) =>
        `<div${isTotal ? ' class="total"' : ""}><dt>${name}</dt> <dd>${price}</dd>${more ? ` <dd class="more small">${more}</dd>` : ""}</div>`,
    )
    .join("\n")}</dl>`;

/** Where a part is, in one short word or two. The color only helps. */
const STATES = {
  open: "Not sent",
  asked: "Waiting for the car owner",
  waiting: "Waiting for an advisor",
  ordering: "Being ordered",
  ordered: "Ordered",
  stopped: "Stopped",
  declined: "Declined",
  expired: "Expired",
  person: "Needs a person",
  removed: "Removed",
};
/** @param {keyof typeof STATES} state */
const stateTag = (state) =>
  `<span class="state ${state}">${STATES[state]}</span>`;
