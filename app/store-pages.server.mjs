// The shop's pages on the store: the job list, one job, picking a part, what waits
// for an advisor, and the shop owner's settings.
//
// Who is asking comes ONLY from the customer id Shopify signs. The shop and the
// role come from our own table. Nothing else in the request is trusted.
import { page, priceRows } from "./page-shell.server.mjs";
import { approvals, expireLinks } from "./offers.server.mjs";
import { escapeHtml, showMoney } from "./page-text.mjs";
import { partPages } from "./part-pages.server.mjs";
import { isAdvisor, isShopOwner } from "./phone-yes.server.mjs";
import { requestPages, requestedParts } from "./request-pages.server.mjs";
import {
  countWaiting,
  settingsPage,
  waitingList,
} from "./shop-decides.server.mjs";

const MOST_JOBS = 100;
const SHOPIFY_MS = 8000; // how long Shopify may take to answer
const LOG_OUT = `<a href="/account/logout">Not you? Log out</a>`;
/** @type {Record<string, string>} */
const ROLES = {
  advisor: "Advisor",
  mechanic: "Mechanic",
  "shop-owner": "Shop owner",
};

/** @typedef {import("@prisma/client").PrismaClient} Db */
/** @typedef {import("@prisma/client").Job} Job */
/**
 * @typedef {object} Parts
 * @property {Db} db
 * @property {(request: Request) => Promise<any>} checkProxy the Shopify
 *   library's check of the signature and its age. Its answer can ask Shopify.
 * @property {string} buttonSecret signs the buttons
 * @property {(order: { id: string, shop: string }) => void} startOrder
 *   makes the order after a yes. It must return at once.
 * @property {string} appUrl the app's own address, for the car owner's link
 * @property {() => number} [now]
 */
/** @typedef {{ list?: "settings" | "waiting", jobId?: string, isPicking?: boolean, sku?: string, requestId?: string, action?: string }} Place */

/**
 * @param {Parts} parts
 * @param {Request} request
 * @param {Place} [place] empty for the list of jobs
 */
export async function storePage(parts, request, place = {}) {
  return allowPhotos(await anyPage(parts, request, place), place);
}

/**
 * Only the job and the page "Send to car owner" may show our own photos. The
 * second one also shows a photo that is only in the browser. It goes by the
 * address, because a page that says "Trying again" turns into the real one.
 * @param {Response} response
 * @param {Place} place
 */
function allowPhotos(response, { jobId, isPicking, requestId, action }) {
  const policy = response.headers.get("Content-Security-Policy");
  const isJob = jobId && !isPicking && requestId === undefined;
  if (policy && (isJob || action === "send"))
    response.headers.set(
      "Content-Security-Policy",
      policy.replace(
        /img-src [^;]+/,
        `$& 'self'${action === "send" ? " blob:" : ""}`,
      ),
    );
  return response;
}

/**
 * @param {Parts} parts
 * @param {Request} request
 * @param {Place} place
 */
async function anyPage(parts, request, place) {
  let context;
  try {
    context = await parts.checkProxy(request);
  } catch (error) {
    // The library answers 400 for a request that Shopify did not sign.
    return error instanceof Response && error.status === 400
      ? page("<h1>Refused</h1><p>Open this page on the store.</p>", {
          status: 400,
        })
      : failed();
  }
  try {
    return await answer(parts, context, request, place);
  } catch {
    return failed();
  }
}

function failed() {
  // A raw error can contain database details.
  console.error("store page: it could not be made.");
  return page("<h1>Something went wrong</h1><p>Trying again.</p>", {
    status: 500,
  });
}

/**
 * @param {Parts} parts
 * @param {any} context
 * @param {Request} request
 * @param {Place} place
 */
async function answer(
  { db, buttonSecret, startOrder, appUrl, now = Date.now },
  context,
  request,
  { list, jobId, isPicking, sku, requestId, action },
) {
  const query = new URL(request.url).searchParams;
  const customerId = query.get("logged_in_customer_id");
  if (!customerId)
    return page(
      `<h1>Please log in</h1><p><a class="button" href="/account/login">Log in</a></p>`,
    );

  const person = await db.shopPerson.findFirst({
    where: { customerId, shop: { store: query.get("shop") ?? "" } },
    include: { shop: true },
  });
  if (!person)
    return page(
      `<p class="who">${LOG_OUT}</p>
<h1>No jobs to show</h1><p>This login is not on a shop's list.</p>`,
    );

  // The store owner can change this address, so it is read, never written here.
  const prefix = query.get("path_prefix") ?? "";
  const base = /^\/(a|apps|community|tools)\/[\w-]+$/.test(prefix)
    ? prefix
    : "/apps/repair-jobs";
  const who = `<p class="who"><b>${escapeHtml(person.shop.name)} · ${ROLES[person.role]}</b> ${LOG_OUT}</p>`;
  // Every question about jobs is limited to this shop.
  const { shopId } = person;

  if (list) {
    const visit = { db, request, person, who, base, buttonSecret, now };
    return list === "settings" ? settingsPage(visit) : waitingList(visit);
  }
  if (!jobId)
    return jobList(
      db,
      shopId,
      `${who}${await shopLinks(db, person, base)}`,
      base,
      query.get("closed") === "1",
    );

  const job = await db.job.findFirst({ where: { id: jobId, shopId } });
  const back = `<p><a href="${base}">All jobs</a></p>`;
  if (!job) return page(`${who}${back}<h1>No such job</h1>`, { status: 404 });
  const jobPlace = `${base}/${encodeURIComponent(job.id)}`;
  await expireLinks(db, job.id);
  if (!isPicking && requestId === undefined)
    return page(
      `${who}${back}${oneJob(job, (await approvals(db, [job.id])).get(job.id))}${await requestedParts(db, job, person, jobPlace, now())}${
        job.isOpen
          ? `<p><a class="button" href="${jobPlace}/parts">Add a part</a></p>`
          : ""
      }`,
    );

  /**
   * @param {string} text
   * @param {object} variables
   */
  const ask = async (text, variables) => {
    const response = await context.admin.graphql(text, {
      variables,
      signal: AbortSignal.timeout(SHOPIFY_MS),
    });
    return (await response.json()).data;
  };
  const visit = { db, ask, buttonSecret, now, request, person, job, who, base };
  return requestId === undefined
    ? partPages({ ...visit, sku })
    : requestPages({
        ...visit,
        startOrder,
        appUrl,
        requestId,
        action: action ?? "",
      });
}

/**
 * What waits, for advisors, and the settings, for the shop owner.
 * @param {Db} db
 * @param {import("./phone-yes.server.mjs").Person} person
 * @param {string} base
 */
async function shopLinks(db, person, base) {
  if (!isAdvisor(person)) return "";
  const waiting = await countWaiting(db, person.shopId);
  return `<p class="bar"><a class="button${waiting ? "" : " light"}" href="${base}/waiting">Waiting for an advisor: ${waiting}</a>
${isShopOwner(person) ? `<a class="button light" href="${base}/settings">Settings</a>` : ""}</p>`;
}

/**
 * @param {Db} db
 * @param {string} shopId
 * @param {string} who
 * @param {string} base
 * @param {boolean} isClosedList
 */
async function jobList(db, shopId, who, base, isClosedList) {
  const [jobs, closed] = await Promise.all([
    db.job.findMany({
      where: { shopId, isOpen: !isClosedList },
      orderBy: { receivedAt: "desc" },
      take: MOST_JOBS,
    }),
    db.job.count({ where: { shopId, isOpen: false } }),
  ]);
  const approved = await approvals(
    db,
    jobs.map(({ id }) => id),
  );
  const items = jobs.map(
    (job) => `<li><a class="card" href="${base}/${encodeURIComponent(job.id)}">
<div class="top"><b class="name">${escapeHtml(job.repairOrderNumber)}</b> ${state(job)}</div>
<p>${escapeHtml(job.vehicle)}<br><span class="small">${escapeHtml(job.work)}</span></p>
${priceRows([["Approved", showMoney(approved.get(job.id)?.totalCents ?? job.approvedCents)]])}</a></li>`,
  );
  const none = isClosedList
    ? "No closed jobs."
    : closed
      ? "No open jobs."
      : "No jobs yet.";
  const link = isClosedList
    ? `<a href="${base}">Show open jobs</a>`
    : closed
      ? `<a href="${base}?closed=1">Show closed jobs (${closed})</a>`
      : "";
  return page(
    `${who}<h1>${isClosedList ? "Closed jobs" : "Jobs"}</h1>${items.length ? `<ul class="two">${items.join("\n")}</ul>` : `<p>${none}</p>`}
<p class="small">${link}</p>`,
  );
}

/** @param {Job} job */
const state = (job) =>
  `<span class="state">${job.isOpen ? "Open" : "Closed"}</span>`;

/**
 * @param {Job} job
 * @param {{ totalCents: number, parts: { title: string, cents: number }[] } | undefined} approved
 */
const oneJob = (
  job,
  approved = { totalCents: job.approvedCents, parts: [] },
) => `<div class="top"><h1>Repair order ${escapeHtml(job.repairOrderNumber)}</h1> ${state(job)}</div>
<div class="card"><dl class="facts">
<div><dt>Car</dt><dd>${escapeHtml(job.vehicle)}</dd></div>
<div><dt>VIN</dt><dd>${escapeHtml(job.vin)}</dd></div>
<div><dt>Work</dt><dd>${escapeHtml(job.work)}</dd></div>
</dl>
${priceRows([
  ["Approved so far", showMoney(approved.totalCents), "", true],
  ...(approved.parts.length
    ? [
        ["From your shop system", showMoney(job.approvedCents)],
        ...approved.parts.map(({ title, cents }) => [
          `The car owner's yes to: ${escapeHtml(title)}`,
          showMoney(cents),
        ]),
      ]
    : []),
])}</div>`;
