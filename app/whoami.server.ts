// Throwaway test, item 4: does the app reliably know who is logged in on the
// storefront? Shared by the two app proxy pages:
//   storefront.whoami.tsx        plain page, log and labels
//   storefront.whoami_.theme.tsx Liquid page, comparison only
import { randomBytes } from "node:crypto";
import { appendFile, readFile } from "node:fs/promises";
import path from "node:path";
import { authenticate } from "./shopify.server";

type ProxyContext = Awaited<
  ReturnType<typeof authenticate.public.appProxy>
>;

export const LABELS = [
  "logged in as mechanic",
  "logged in as advisor",
  "switched to mechanic",
  "switched to advisor",
  "logged out",
];
export const DEVICES = ["computer", "phone"];

const LOG_FILE = path.join(process.cwd(), "visit-log.jsonl");
const LOOKUP_TIMEOUT_MS = 10_000;
export const NO_STORE = { "Cache-Control": "private, no-store" };

export const escapeHtml = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        char
      ] as string,
  );

// ---------- signature ----------

export type Visitor = {
  context: ProxyContext;
  /** Digits, or "" when Shopify says nobody is logged in. */
  customerId: string;
  /** True when Shopify left the field out instead of sending it empty. */
  idFieldMissing: boolean;
  /** Where the page lives on the storefront, such as /apps/whoami. */
  base: string;
};

/**
 * Runs the template's app proxy check before anything else happens. Returns a
 * Response to send back when the request must go no further.
 */
export async function checkVisitor(
  request: Request,
): Promise<Visitor | Response> {
  let context: ProxyContext;
  try {
    context = await authenticate.public.appProxy(request);
  } catch (error) {
    // The library answers 400 for a bad signature. Anything else is a failure
    // after that, such as a token that could not be renewed.
    if (error instanceof Response && error.status === 400) {
      return page("Refused", "<h1>Refused</h1><p>No valid Shopify signature.</p>", 400);
    }
    console.error("whoami: the app could not load its saved Shopify session.");
    return page(
      "Error",
      "<h1>App error</h1><p>The app could not load its saved Shopify session, so this visit was <b>not logged</b>. This says nothing about who is logged in.</p>",
      500,
    );
  }

  const params = new URL(request.url).searchParams;
  const rawId = params.get("logged_in_customer_id");
  const customerId = rawId ?? "";
  const prefix = params.get("path_prefix") ?? "";
  if (!/^\d*$/.test(customerId)) {
    return page("Refused", "<h1>Refused</h1><p>Unexpected customer ID.</p>", 400);
  }
  return {
    context,
    customerId,
    idFieldMissing: rawId === null,
    base: /^\/(a|apps|community|tools)\/[\w-]+$/.test(prefix)
      ? prefix
      : "/apps/whoami",
  };
}

// ---------- log ----------

type LogEntry = Record<string, string | boolean>;

/** Returns false when the entry could not be written. */
async function writeLog(entry: LogEntry): Promise<boolean> {
  try {
    await appendFile(LOG_FILE, JSON.stringify(entry) + "\n", "utf8");
    return true;
  } catch {
    console.error("whoami: could not write to visit-log.jsonl.");
    return false;
  }
}

export type Visit = { number: string; time: Date; logged: boolean };

export async function recordVisit(
  visitor: Visitor,
  pageName: "main" | "theme",
): Promise<Visit> {
  const number = randomBytes(4).toString("hex").toUpperCase();
  const time = new Date();
  const logged = await writeLog({
    type: "visit",
    time: time.toISOString(),
    visit: number,
    page: pageName,
    customerId: visitor.customerId,
    ...(visitor.idFieldMissing ? { idFieldMissing: true } : {}),
  });
  return { number, time, logged };
}

async function visitExists(number: string): Promise<boolean> {
  try {
    const lines = (await readFile(LOG_FILE, "utf8")).split("\n");
    return lines.some((line) => {
      try {
        const entry = JSON.parse(line);
        return entry.type === "visit" && entry.visit === number;
      } catch {
        return false;
      }
    });
  } catch {
    return false;
  }
}

/** Handles the label and device buttons. */
export async function saveChoice(
  request: Request,
  visitor: Visitor,
): Promise<Response> {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return page("Not saved", "<h1>Not saved</h1><p>Unreadable form.</p>", 400);
  }
  const text = (name: string) => String(form.get(name) ?? "");
  const visit = text("visit");
  const label = text("label");
  const device = text("device");
  const back = `<p><a class="button" href="${visitor.base}">New visit</a></p>`;

  const valid =
    /^[0-9A-F]{8}$/.test(visit) &&
    (label || device) &&
    (!label || LABELS.includes(label)) &&
    (!device || DEVICES.includes(device));
  if (!valid) {
    return page("Not saved", `<h1>Not saved</h1><p>Unknown choice.</p>${back}`, 400);
  }
  if (!(await visitExists(visit))) {
    return page(
      "Not saved",
      `<h1>Not saved</h1><p>Visit ${visit} is not in the log.</p>${back}`,
      404,
    );
  }

  const saved = await writeLog({
    type: label ? "label" : "device",
    time: new Date().toISOString(),
    visit,
    ...(label ? { label } : {}),
    ...(device ? { device } : {}),
    customerIdAtTap: visitor.customerId,
  });
  if (!saved) {
    return page("Not saved", `<h1>Not saved</h1><p>The log could not be written.</p>${back}`, 500);
  }
  return page(
    "Saved",
    `<h1>Saved for visit ${visit}</h1>
<p class="big">${escapeHtml([label, device].filter(Boolean).join(", "))}</p>
<p>Customer ID seen at this tap: <b>${visitor.customerId || "NOBODY"}</b></p>${back}`,
  );
}

// ---------- customer lookup ----------

const CUSTOMER_QUERY = `#graphql
  query WhoAmI($id: ID!) {
    customer(id: $id) {
      displayName
      companyContactProfiles {
        company { name }
        roleAssignments(first: 50) {
          nodes { companyLocation { name } }
          pageInfo { hasNextPage }
        }
      }
    }
  }`;

type CustomerData = {
  displayName: string;
  companyContactProfiles: {
    company: { name: string };
    roleAssignments: {
      nodes: { companyLocation: { name: string } }[];
      pageInfo: { hasNextPage: boolean };
    };
  }[];
};

/** Never throws, so a failed lookup cannot hide the customer ID. */
export async function describeCustomer(visitor: Visitor): Promise<string> {
  if (!visitor.customerId) return "";
  const failed = (reason: string) =>
    `<p class="warn">Lookup failed: ${escapeHtml(reason)}</p>`;
  const { admin } = visitor.context;
  if (!admin) return failed("the app has no saved session for this store.");

  let timer: NodeJS.Timeout | undefined;
  try {
    const response = await Promise.race([
      admin.graphql(CUSTOMER_QUERY, {
        variables: { id: `gid://shopify/Customer/${visitor.customerId}` },
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Shopify took too long to answer.")),
          LOOKUP_TIMEOUT_MS,
        );
      }),
    ]);
    const body = (await response.json()) as {
      data?: { customer?: CustomerData | null };
    };
    const customer = body.data?.customer;
    if (!customer) return failed("Shopify found no customer with this ID.");

    const companies = customer.companyContactProfiles.map((profile) => {
      const names = [
        ...new Set(
          profile.roleAssignments.nodes.map((node) => node.companyLocation.name),
        ),
      ];
      if (profile.roleAssignments.pageInfo.hasNextPage) names.push("and more");
      return `<dt>Company</dt><dd>${escapeHtml(profile.company.name)}</dd>
<dt>Assigned location(s)</dt><dd>${escapeHtml(names.join(", ") || "none")}</dd>`;
    });
    return `<dl><dt>Name</dt><dd>${escapeHtml(customer.displayName)}</dd>
${companies.join("\n") || "<dt>Company</dt><dd>none</dd>"}</dl>`;
  } catch (error) {
    if (error instanceof Response) {
      return failed(`Shopify answered with status ${error.status}.`);
    }
    return failed(error instanceof Error ? error.message : "unknown reason.");
  } finally {
    clearTimeout(timer);
  }
}

// ---------- page parts ----------

const STYLE = `
body { font: 20px/1.4 system-ui, sans-serif; margin: 0 auto; max-width: 40rem; padding: 16px; color: #111; background: #fff; }
h1 { font-size: 28px; margin: 8px 0; }
.big { font-size: 40px; font-weight: 700; margin: 8px 0; overflow-wrap: anywhere; }
.warn { background: #ffe08a; padding: 8px; }
.good { background: #b7ecc0; padding: 8px; }
.bad { background: #b00020; color: #fff; padding: 8px; }
dt { color: #555; font-size: 16px; }
dd { margin: 0 0 8px; font-size: 26px; font-weight: 600; overflow-wrap: anywhere; }
button, .button { display: block; box-sizing: border-box; width: 100%; margin: 8px 0; padding: 14px; font: inherit; font-weight: 600; text-align: center; color: #111; background: #e8e8e8; border: 1px solid #777; border-radius: 8px; text-decoration: none; }
`;

// Shopify removes cookies from proxy requests, so the device choice stays in
// the browser, in a cookie that ends with the browser session, and this script
// sends it with each visit. It must not contain Liquid tags.
const SCRIPT = `
(function () {
  var root = document.getElementById("whoami");
  var visit = root.dataset.visit;
  var made = Number(root.dataset.time);
  var age = document.getElementById("age");
  var stale = document.getElementById("stale");
  var state = document.getElementById("device-state");
  var choices = document.getElementById("device-choices");

  function savedDevice() {
    var match = document.cookie.match(/(?:^|; )whoami_device=(computer|phone)(?:;|$)/);
    return match ? match[1] : "";
  }
  function fillForms(device) {
    document.querySelectorAll(".label-device").forEach(function (input) {
      input.value = device;
    });
  }
  function send(device) {
    fillForms(device);
    choices.hidden = true;
    state.textContent = device + " (saving...)";
    fetch(root.dataset.action, {
      method: "POST",
      keepalive: true,
      body: new URLSearchParams({ visit: visit, device: device })
    }).then(function (response) {
      return response.text();
    }).then(function (text) {
      var ok = text.indexOf("Saved for visit " + visit) !== -1;
      state.textContent = device + (ok ? " (saved)" : " (NOT saved for this visit)");
    }).catch(function () {
      state.textContent = device + " (NOT saved for this visit)";
    });
  }
  function showAge() {
    age.textContent = Math.round((Date.now() - made) / 1000);
  }
  function checkStale() {
    showAge();
    stale.hidden = Math.abs(Date.now() - made) < 60000;
  }

  choices.addEventListener("submit", function (event) {
    var device = event.submitter && event.submitter.value;
    if (!device) return;
    event.preventDefault();
    document.cookie = "whoami_device=" + device + "; path=/; SameSite=Lax; Secure";
    send(device);
  });
  window.addEventListener("pageshow", checkStale);
  checkStale();
  setInterval(showAge, 1000);
  if (savedDevice()) send(savedDevice());
})();
`;

export function page(title: string, body: string, status = 200): Response {
  return new Response(documentHtml(title, body), {
    status,
    headers: { ...NO_STORE, "Content-Type": "text/html; charset=utf-8" },
  });
}

export const documentHtml = (title: string, body: string) =>
  `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>${title}</title><style>${STYLE}</style></head>
<body>${body}</body></html>`;

/** The time, visit number, age and stale-copy warning, on both pages. */
export const visitHeader = (visit: Visit) => `
<p id="stale" class="warn" hidden>This page was already more than a minute old, or this device's clock is wrong. It may be a saved copy. Load a new visit and compare visit numbers.</p>
<p>${escapeHtml(
  visit.time.toLocaleString("en-US", {
    dateStyle: "medium",
    timeStyle: "long",
  }),
)}<br>Page age: <span id="age">?</span> seconds</p>
<h1>Visit ${visit.number}</h1>
${visit.logged ? "" : '<p class="bad">This visit was NOT LOGGED.</p>'}`;

/** The label and device buttons and the script, on both pages. */
export const visitControls = (visit: Visit, base: string) => `
<h1>What is really true?</h1>
<form method="post" action="${base}">
<input type="hidden" name="visit" value="${visit.number}">
<input type="hidden" name="device" value="" class="label-device">
${LABELS.map((label) => `<button name="label" value="${label}">${label}</button>`).join("\n")}
</form>
<h1>Device: <span id="device-state">not chosen</span></h1>
<form method="post" id="device-choices" action="${base}">
<input type="hidden" name="visit" value="${visit.number}">
${DEVICES.map((device) => `<button name="device" value="${device}">${device}</button>`).join("\n")}
</form>
<div id="whoami" data-visit="${visit.number}" data-time="${visit.time.getTime()}" data-action="${base}"></div>
<script>${SCRIPT}</script>`;
