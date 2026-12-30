// The rules of M3 slices 1 to 3, for m2-break-rules.mjs. Each one is broken once, in a
// copy, and the named test must notice it with the named words.
// [rule, test, what that test must say, [file, from, to], ...]
const OFFERS = "app/offers.server.mjs";
const OWNER = "app/owner-page.server.mjs";
const ASKED = "app/request-pages.server.mjs";
const MESSAGES = "app/job-messages.server.mjs";
const RESULTS = "app/shop-results.server.mjs";
const PAGES = "app/store-pages.server.mjs";
const PICK = "app/part-pages.server.mjs";
const REMOVE = "app/phone-yes.server.mjs";
const SHELL = "app/page-shell.server.mjs";
const SYSTEM = "scripts/shop-system.mjs";
const CLEAR = "scripts/m2-clear-jobs.mjs";
const MARKUP = "scripts/m3-markup.mjs";
const TABLES = "prisma/migrations/20261230120000_car_owner_yes/migration.sql";

export const BREAKS_M3 = [
  // ---- the prices ----
  [
    "Half a cent goes up",
    "the-price-and-the-total",
    "4930 cents with 3500",
    [OFFERS, "(10_000 + markupBps) + 5000)", "(10_000 + markupBps) + 4999)"],
  ],
  [
    "The markup is on the part, not on the labor",
    "the-price-and-the-total",
    "with 60.00 of labor",
    [
      ASKED,
      "      ownerPriceCents: ownerPrice(part.priceCents, markupBps),\n      laborCents,",
      "      ownerPriceCents: ownerPrice(part.priceCents, markupBps),\n      laborCents: ownerPrice(laborCents, markupBps),",
    ],
  ],
  [
    "A sent price stays",
    "the-price-and-the-total",
    "a later markup does not touch the link",
    [
      OFFERS,
      "    partCents: offer.ownerPriceCents,",
      "    partCents: ownerPrice(offer.shopPriceCents, job.shop.markupBps),",
    ],
  ],
  [
    "The price is read again when it is sent",
    "the-price-and-the-total",
    "the shop's price is read again",
    [
      ASKED,
      "ownerPriceCents: ownerPrice(part.priceCents, markupBps)",
      "ownerPriceCents: ownerPrice(found.priceCents, markupBps)",
    ],
  ],
  [
    "Labor must be a clear amount",
    "what-cannot-be-sent",
    'labor "20000.00"',
    [ASKED, "cents !== null && cents <= LARGEST_LABOR", "cents !== null"],
  ],
  [
    "Unclear labor is never 0",
    "what-cannot-be-sent",
    'labor "abc"',
    [
      ASKED,
      "const laborCents = laborOf(typed.labor);",
      "const laborCents = laborOf(typed.labor) ?? 0;",
    ],
  ],
  [
    "A sold out part is not sent",
    "what-cannot-be-sent",
    "not sent: sold out",
    [
      ASKED,
      "  if (part.stock !== null && part.stock <= 0)\n",
      "  if (false)\n",
    ],
  ],
  [
    "Without a markup nothing is sent",
    "what-cannot-be-sent",
    "no markup",
    [OFFERS, "shop.markupBps === null", "false"],
  ],
  [
    "Without a buyer nothing is sent",
    "what-cannot-be-sent",
    "nobody to order for",
    [OFFERS, "shop.companyContactId === null", "false"],
  ],
  [
    "The send button works only for its own login",
    "what-cannot-be-sent",
    "refused: another login's code",
    [
      ASKED,
      '    SEND,\n    String(form?.get("code") ?? ""),\n    { who: person.customerId, ',
      '    SEND,\n    String(form?.get("code") ?? ""),\n    { ',
    ],
  ],

  // ---- the link ----
  [
    "Opening the link is not an answer",
    "a-tap-makes-one-order",
    "opening the link answers nothing",
    [
      OWNER,
      "const { status, body: shown } = await readLink(db, code);",
      'const { body: open } = await readLink(db, code);\n      const { status, body: shown } = await answerLink(db, { code, answer: "yes", name: "x", totalCents: open.totalCents });',
    ],
  ],
  [
    "An answer needs a name",
    "a-tap-makes-one-order",
    "no name",
    [OWNER, "if (!typed || typed.length > LONGEST_NAME)", "if (false)"],
  ],
  [
    "An answer needs the total that was on the screen",
    "a-tap-makes-one-order",
    "or no total",
    [OWNER, "!Number.isSafeInteger(totalCents)", "false"],
    [
      OFFERS,
      "if ((await totalWith(tx, job.id, before)) !== totalCents)",
      "totalCents ??= await totalWith(tx, job.id, before);\n  if ((await totalWith(tx, job.id, before)) !== Number(totalCents))",
    ],
  ],
  [
    "A tap starts the order",
    "a-tap-makes-one-order",
    "Shopify has exactly 1 order",
    [OWNER, "if (order) startOrder(order);", ""],
  ],
  [
    "The shop pays its own price",
    "a-tap-makes-one-order",
    "Shopify has exactly 1 order",
    [
      OFFERS,
      "priceCents: offer.shopPriceCents,",
      "priceCents: offer.ownerPriceCents,",
    ],
  ],
  [
    "The car owner's price never goes to Shopify",
    "a-tap-makes-one-order",
    "ever gets to Shopify",
    [
      OFFERS,
      "vehicle: job.vehicle,\n      },",
      'vehicle: job.vehicle + " " + offer.ownerPriceCents,\n      },',
    ],
  ],
  [
    "The link page gets no price of the shop",
    "what-the-link-page-receives",
    "never the shop's price",
    [
      OFFERS,
      "    partCents: offer.ownerPriceCents,",
      "    partCents: offer.ownerPriceCents,\n    shopCents: offer.shopPriceCents,",
    ],
  ],
  [
    "The link page gets no VIN",
    "what-the-link-page-receives",
    "never the shop's price, the markup, the VIN",
    [
      OFFERS,
      "    vehicle: job.vehicle,\n    repairOrderNumber",
      "    vehicle: job.vehicle,\n    vin: job.vin,\n    repairOrderNumber",
    ],
  ],
  [
    "Only the hash of the code is saved",
    "what-the-link-page-receives",
    "in no table",
    [ASKED, "    codeHash,\n    note:", "    codeHash: link,\n    note:"],
    [
      ASKED,
      "found.offer?.codeHash === codeHash",
      "found.offer?.codeHash === link",
    ],
    [ASKED, "now.offer.codeHash === codeHash", "now.offer.codeHash === link"],
    [
      OFFERS,
      "where: { codeHash: hashCode(code) }",
      "where: { codeHash: code }",
    ],
  ],
  [
    "Only our own page may answer",
    "what-the-link-page-receives",
    "refused: another website",
    [
      OWNER,
      'if (request.headers.get("Origin") !== new URL(appUrl).origin)',
      "if (false)",
    ],
  ],
  [
    "The code is not in the address",
    "by-hand-in-a-browser",
    "the code was never in an address",
    [
      OWNER,
      'fetch("/approve", {',
      'fetch("/approve?" + location.hash.slice(1), {',
    ],
  ],

  // ---- one answer ----
  [
    "Only the first answer counts",
    "two-phones-yes-and-no",
    "only one of the two counts",
    [
      OFFERS,
      `      AND r."status" = 'sent' AND r."offerId" = \${offerId}
      AND EXISTS (SELECT 1 FROM "Offer" o
        WHERE o."id" = r."offerId" AND o."answer" IS NULL`,
      `      AND r."offerId" = \${offerId}
      AND EXISTS (SELECT 1 FROM "Offer" o
        WHERE o."id" = r."offerId"`,
    ],
  ],
  [
    "An ended link takes no answer",
    "a-tap-and-a-new-link",
    "only one of the two counts",
    [
      OFFERS,
      `AND r."status" = 'sent' AND r."offerId" = \${offerId}`,
      `AND r."status" = 'sent'`,
    ],
    [
      OFFERS,
      `WHERE o."id" = r."offerId" AND o."answer" IS NULL`,
      `WHERE o."id" = \${offerId} AND o."answer" IS NULL`,
    ],
  ],
  [
    "A new link never replaces an answer",
    "a-tap-and-a-new-link",
    "only one of the two counts",
    [
      OFFERS,
      `        status: offerId ? "sent" : "started",
        offerId: offerId || null,`,
      "",
    ],
  ],
  [
    "A removal never replaces an answer",
    "a-tap-and-a-removal",
    "only one of the two counts",
    [REMOVE, '        status: { in: ["started", "sent"] },\n', ""],
  ],
  [
    "Closing a job ends its open links",
    "a-tap-and-a-closing-job",
    "only one of the two counts",
    [MESSAGES, 'status: { in: ["started", "sent"] }', 'status: "started"'],
  ],
  [
    "An answer after the end does not count",
    "a-tap-and-the-expiry",
    "a yes counts only before the end",
    [
      OFFERS,
      `AND (o."expiresAt" IS NULL OR o."expiresAt" > clock_timestamp())`,
      "",
    ],
  ],
  [
    "The end is measured when the answer is saved",
    "no-answer-no-order",
    "expired: nothing is saved",
    [
      OFFERS,
      `AND (o."expiresAt" IS NULL OR o."expiresAt" > clock_timestamp())`,
      `AND (o."expiresAt" IS NULL OR o."expiresAt" > clock_timestamp() - interval '1 hour')`,
    ],
  ],
  [
    "The link lasts 24 hours",
    "the-price-and-the-total",
    "for 24 hours",
    [OFFERS, "const LINK_HOURS = 24;", "const LINK_HOURS = 48;"],
  ],
  [
    "A no orders nothing",
    "no-answer-no-order",
    "a no is saved",
    [OFFERS, 'if (answer === "yes") {', "if (true) {"],
  ],
  [
    "After a no, the part can be requested again",
    "no-answer-no-order",
    "test ran",
    [PICK, '      "declined",\n', ""],
  ],
  [
    "An expired link does not block the part",
    "no-answer-no-order",
    "test ran",
    [PAGES, "await expireLinks(db, job.id);", ""],
  ],
  [
    "The database lets the part be requested again",
    "no-answer-no-order",
    "test ran",
    [
      TABLES,
      `'removed', 'ordered', 'declined', 'expired');`,
      `'removed', 'ordered');`,
    ],
    [PICK, "'ordered', 'declined', 'expired')", "'ordered')"],
  ],

  // ---- the total ----
  [
    "The total counts what is approved now",
    "two-parts-on-one-job",
    "the second shows the new total",
    [
      OFFERS,
      "...withTotal(offer, await totalWith(db, job.id, offer)),",
      "...withTotal(offer, job.approvedCents + offer.ownerPriceCents + offer.laborCents),",
    ],
  ],
  [
    "A tap with an old total saves nothing",
    "two-parts-on-one-job",
    "a yes with the old total saves nothing",
    [
      OFFERS,
      "if ((await totalWith(tx, job.id, before)) !== totalCents)",
      "if (false)",
    ],
  ],
  [
    "A no with an old total saves nothing either",
    "two-parts-on-one-job",
    "a no with the old total saves nothing",
    [
      OFFERS,
      "if ((await totalWith(tx, job.id, before)) !== totalCents)",
      'if (answer === "yes" && (await totalWith(tx, job.id, before)) !== totalCents)',
    ],
  ],
  [
    "Two yeses on one job come one after the other",
    "two-yeses-on-one-job-at-the-same-moment",
    "one counts, the other sees the new total",
    [OFFERS, "      FOR NO KEY UPDATE`", "`"],
  ],
  [
    "The phone yes follows the same rule",
    "the-shop-changes-its-price",
    "a phone yes with the old total saves nothing",
    [
      OFFERS,
      "if ((await totalWith(tx, job.id, before)) !== totalCents)",
      'if (how === "link" && (await totalWith(tx, job.id, before)) !== totalCents)',
    ],
  ],
  [
    "The exact total is saved",
    "two-parts-on-one-job",
    "the same link takes the yes to the new total",
    [
      OFFERS,
      "answeredTotalCents: totalCents,",
      "answeredTotalCents: totalCents - offerCents(before),",
    ],
    [
      OFFERS,
      "// ---------- the rows ----------",
      "const offerCents = (o) => o.ownerPriceCents + o.laborCents;",
    ],
  ],
  [
    "The phone yes reads the car owner's price aloud",
    "the-phone-yes-reads-the-owners-price",
    "the car owner's price to read aloud",
    [
      ASKED,
      "offer?.ownerPriceCents ?? ownerPrice(found.priceCents, markupBps)",
      "offer?.ownerPriceCents ?? found.priceCents",
    ],
  ],
  [
    "With an open link, the phone yes uses its price",
    "the-phone-yes-reads-the-owners-price",
    "with an open link",
    [
      ASKED,
      "offer?.ownerPriceCents ?? ownerPrice(found.priceCents, markupBps)",
      "ownerPrice(found.priceCents, person.shop.markupBps)",
    ],
  ],
  [
    "A stopped order leaves the total",
    "a-stopped-order-lowers-the-total",
    "the approved total goes down again",
    [
      OFFERS,
      "IN ('waiting', 'ordering', 'ordered', 'needs_person')",
      "IN ('waiting', 'ordering', 'ordered', 'needs_person', 'stopped')",
    ],
  ],
  [
    "The job says that a stopped one no longer counts",
    "a-stopped-order-lowers-the-total",
    "the approved total goes down again",
    [ASKED, '"It is no longer in the approved total."', '""'],
  ],
  [
    "A yes counts while it is ordered",
    "a-stopped-order-lowers-the-total",
    "while it is ordered, the yes counts",
    [OFFERS, "IN ('waiting', 'ordering',", "IN ('waiting',"],
  ],

  // ---- pressing send ----
  [
    "The same press gives the same link",
    "send-pressed-twice",
    "the same press twice",
    [
      ASKED,
      "linkCode(draw.buttonSecret, pressed.press)",
      "linkCode(draw.buttonSecret, randomUUID())",
    ],
  ],
  [
    "Of two quick presses, the second shows the first link",
    "send-pressed-twice",
    "the same press twice",
    [
      ASKED,
      "  if (now.offer.codeHash === codeHash)\n    return showLink(draw, now.offer, link, false);\n",
      "",
    ],
  ],
  [
    "An older page never ends a link",
    "send-pressed-twice",
    "another person's older page",
    [ASKED, 'pressed.offerId !== (found.offerId ?? "") ||', ""],
    [
      ASKED,
      "    offerId: pressed.offerId,\n",
      '    offerId: found.offerId ?? "",\n',
    ],
  ],
  [
    "A dead link does not stay on the screen",
    "send-pressed-twice",
    "a dead link does not stay",
    [
      ASKED,
      "          requestId,\n          action,\n          offerId,",
      "          requestId,\n          action,",
    ],
  ],

  // ---- the shop system ----
  [
    "The answer goes to the shop system",
    "the-shop-system-gets-the-answer",
    "every message is received",
    [
      OFFERS,
      "  await saveAnswer(tx, { job, shop, request, offer, order });\n",
      "",
    ],
  ],
  [
    "An answer has nothing more in it",
    "the-shop-system-gets-the-answer",
    "these fields and no others",
    [
      RESULTS,
      "    laborCents: offer.laborCents,",
      "    laborCents: offer.laborCents,\n    markupBps: offer.markupBps,",
    ],
  ],
  [
    "A yes that is in the shop's price is not added",
    "the-shop-system-gets-the-answer",
    "a new price that includes the yes",
    [OFFERS, `AND NOT q."id" = ANY(COALESCE(j."includedYeses", '{}'))`, ""],
  ],
  [
    "The shop system says which yeses are in its price",
    "the-shop-system-gets-the-answer",
    "a new price that includes the yes",
    [SYSTEM, "? orderedYeses(shop.id, values.repairOrderNumber)", "? []"],
  ],
  [
    "The shop system does not count one twice either",
    "the-shop-system-gets-the-answer",
    "a new price that includes the yes",
    [SYSTEM, "!job.includedYeses?.includes(number)", "true"],
  ],
  [
    "The list of yeses must be clear",
    "the-shop-system-gets-the-answer",
    "refused: a list that is not clear",
    [
      MESSAGES,
      "(Array.isArray(v) && v.length <= MOST_YESES && v.every(isText))",
      "Array.isArray(v)",
    ],
  ],
  [
    "Another list under the same number is refused",
    "the-shop-system-gets-the-answer",
    "a repeat is a repeat",
    [
      MESSAGES,
      "JSON.stringify(message.includedYeses ?? []) &&",
      "JSON.stringify(job.includedYeses) &&",
    ],
  ],
  [
    "After a lost file, the answers come again",
    "a-lost-file-and-the-yeses",
    "the answers of open jobs come again",
    [SYSTEM, "all: state.mustAsk.includes(shopId),", "all: false,"],
  ],
  [
    "Asking for all gives only the own shop's",
    "a-lost-file-and-the-yeses",
    "asking for all gives only the own shop's",
    [RESULTS, "            shopId,\n            OR: [", "            OR: ["],
  ],
  [
    "The VIN belongs to the car",
    "the-cars",
    "each car has its own VIN",
    [SYSTEM, "vin: car.vin,", 'vin: form.get("vin"),'],
  ],
  [
    "Only cars from the list",
    "the-cars",
    "another car is not sent",
    [
      SYSTEM,
      'if (!car) return ["Not sent. Choose a car from the list.", values];',
      'if (!car) return [await send(shop.id, "{}"), values];',
    ],
  ],

  // ---- clearing, the tables, the screens ----
  [
    "Clearing keeps every yes",
    "clearing-jobs-with-links",
    "kept: every yes",
    [CLEAR, `x."answer" IS DISTINCT FROM 'yes' AND NOT`, "NOT"],
    [CLEAR, `x."outcome" = 'no' AND x."receivedAt" IS NOT NULL`, "true"],
    [CLEAR, "for (const { jobId } of sent) used.add(jobId);", ""],
    [CLEAR, 'AND NOT (${MAY_GO[table] ?? "false"})', "AND NOT (true)"],
  ],
  [
    "Clearing keeps an open link",
    "clearing-jobs-with-links",
    "kept: every yes, an open link",
    [CLEAR, " AND NOT ${OPEN_LINK}`", "`"],
  ],
  [
    "Clearing keeps a no that is not received",
    "clearing-jobs-with-links",
    "a no that is not received yet",
    [
      CLEAR,
      `x."outcome" = 'no' AND x."receivedAt" IS NOT NULL`,
      `x."outcome" = 'no'`,
    ],
  ],
  [
    "Clearing says why",
    "clearing-jobs-with-links",
    "it says why a job is kept",
    [CLEAR, "const why = await whyKept(db);", "const why = new Map();"],
  ],
  [
    "The database wants a whole answer",
    "the-tables-of-m2",
    "refuses an answer without a name",
    [TABLES, "IN (0, 5))", "IN (0, 1, 5))"],
  ],
  [
    "The database wants an offer for a sent request",
    "the-tables-of-m2",
    "refuses a sent request without an offer",
    [
      TABLES,
      `CHECK ("status" <> 'sent' OR "offerId" IS NOT NULL)`,
      "CHECK (true)",
    ],
  ],
  [
    "The markup is a whole number of points",
    "the-markup-script",
    'refused: "40%"',
    [
      MARKUP,
      '!/^\\d{1,6}$/.test(points ?? "") || Number(points) > HIGHEST',
      "false",
    ],
    [MARKUP, "Number(points) },", 'parseInt(points || "0", 10) },'],
  ],
  [
    "Times are shown as on the other pages",
    "by-hand-in-a-browser",
    "times are like 2:05 PM",
    [SHELL, "time.textContent = date", "time.title = date"],
  ],
  [
    "The changed total is on the screen",
    "by-hand-in-a-browser",
    "the total changed meanwhile",
    [
      OWNER,
      "link.approvedCents : link.totalCents);",
      "link.approvedCents : (onScreen ?? link.totalCents));",
    ],
  ],
  [
    "A typed name is only text",
    "by-hand-in-a-browser",
    "code typed as a name is only text",
    [ASKED, "escapeHtml(offer.answeredName)", "offer.answeredName"],
  ],
];

const PHOTOS = "app/photos.server.mjs";
const BODY = "app/read-body.server.mjs";
const SCRIPT = "app/send-script.mjs";
const PHOTO_TABLES =
  "prisma/migrations/20261231120000_photo_and_note/migration.sql";

export const BREAKS_M3_2 = [
  // ---- the picture ----
  [
    "The place is taken out of the photo",
    "a-photo-and-a-note",
    "everything else about the photo is gone",
    [
      PHOTOS,
      "        .jpeg({ quality })",
      "        .keepMetadata()\n        .jpeg({ quality })",
    ],
  ],
  [
    "The photo is made smaller",
    "a-photo-and-a-note",
    "saved as a new, smaller JPEG",
    [PHOTOS, "  [1600, 80],", "  [2400, 30],"],
  ],
  [
    "The photo is turned upright",
    "a-photo-that-lies-on-its-side",
    "it stands upright now",
    [PHOTOS, "        .autoOrient()\n", ""],
  ],
  [
    "A file that is not an image is refused",
    "photos-that-are-refused",
    "refused: half an image",
    [PHOTOS, "sharp(sent, {", 'sharp(sent, { failOn: "none",'],
  ],
  [
    "Only a JPEG is unpacked",
    "photos-that-are-refused",
    "refused: another kind",
    [
      PHOTOS,
      'if (sent.subarray(0, 3).toString("hex") !== "ffd8ff")',
      "if (false)",
    ],
  ],
  [
    "Too many bytes are refused",
    "photos-that-are-refused",
    "refused: too many bytes",
    [PHOTOS, "if ((text.length * 3) / 4 > LARGEST)", "if (false)"],
  ],
  [
    "Too many pixels are refused before unpacking",
    "photos-that-are-refused",
    "refused: too many pixels",
    [PHOTOS, "limitInputPixels: MOST_PIXELS,", ""],
  ],
  [
    "After a bad photo, the labor and the note stay",
    "photos-that-are-refused",
    "the labor and the note are still there",
    [ASKED, "{ ...typed, isPhotoBad }", "{ isPhotoBad }"],
  ],
  [
    "The page knows that the photo was the problem",
    "photos-that-are-refused",
    "refused: a text file",
    [
      ASKED,
      "again(escapeHtml(photoProblem), true)",
      "again(escapeHtml(photoProblem))",
    ],
  ],
  [
    "Without the image program, everything else works",
    "without-the-image-program",
    "a photo is refused, and it says why",
    [PHOTOS, "  } catch {\n    return null;\n  }", "  } finally {\n  }"],
  ],
  [
    "The image program is only loaded for a photo",
    "without-the-image-program",
    "test ran",
    [
      PHOTOS,
      'import { Buffer } from "node:buffer";',
      'import { Buffer } from "node:buffer";\nimport "sharp";',
    ],
  ],

  // ---- the limits ----
  [
    "Reading stops at the limit",
    "nobody-reads-past-the-limit",
    "the car owner's address stops at its limit",
    [BODY, "    if (size > largest) return null;\n", ""],
  ],
  [
    "The photo has a limit too",
    "nobody-reads-past-the-limit",
    "the photo's address stops at its limit",
    [
      PHOTOS,
      "LARGEST_PHOTO_FORM = 1_500_000",
      "LARGEST_PHOTO_FORM = 15_000_000",
    ],
  ],
  [
    "Other buttons keep the small limit",
    "nobody-reads-past-the-limit",
    "keeps its small limit",
    [
      "app/button-code.server.mjs",
      "const LARGEST_FORM = 5000;",
      "const LARGEST_FORM = 5_000_000;",
    ],
  ],

  // ---- the note ----
  [
    "The note is only text on the text message page",
    "the-note",
    "only text on the text message page",
    [
      ASKED,
      '${escapeHtml(offer.note)}</p>` : "<p>No note</p>"}',
      '${offer.note}</p>` : "<p>No note</p>"}',
    ],
  ],
  [
    "The note is only text on the job",
    "the-note",
    "only text on the job",
    [ASKED, '${escapeHtml(offer.note)}</p>` : ""}', '${offer.note}</p>` : ""}'],
  ],
  [
    "The note is only text in the form",
    "the-note",
    "in the form of a new link",
    [
      ASKED,
      'escapeHtml(typed.note ?? offer?.note ?? "")',
      '(typed.note ?? offer?.note ?? "")',
    ],
  ],
  [
    "The note is only text for the car owner",
    "a-photo-by-hand",
    "and the note, only as text",
    [OWNER, 'get("note").textContent =', 'get("note").innerHTML ='],
  ],
  [
    "The note has a size limit",
    "the-note",
    "501 are refused",
    [ASKED, "if (note.length > LONGEST_NOTE)", "if (false)"],
  ],
  [
    "Signs that nobody can see are taken out",
    "the-note",
    "lines stay, and signs",
    [
      ASKED,
      '    .replace(/[\\u0000-\\u0009\\u000b-\\u001f\\u007f]/g, "")\n',
      "",
    ],
  ],

  // ---- who can see it ----
  [
    "The photo's address must name the request's own link",
    "who-can-see-the-photo",
    "not shown: another request's photo",
    [ASKED, "link && link === found.offerId", "link"],
  ],
  [
    "The other shop gets no photo",
    "who-can-see-the-photo",
    "not shown: the other shop",
    [PAGES, "where: { id: jobId, shopId } });", "where: { id: jobId } });"],
  ],
  [
    "The photo may not be kept by the browser",
    "who-can-see-the-photo",
    "it may not be kept",
    [ASKED, '          "Cache-Control": "private, no-store",\n', ""],
  ],
  [
    "The car owner's photo may not be kept either",
    "a-photo-and-a-note",
    "nobody may keep it",
    [
      OWNER,
      '{ ...HEADERS, "Content-Type": "image/jpeg" }',
      '{ "Content-Type": "image/jpeg" }',
    ],
  ],
  [
    "The photo follows the rules of the link",
    "who-can-see-the-photo",
    "a replaced link: no photo",
    [
      OFFERS,
      "  if (status !== 200) return { status, body };\n  const photo = body.hasPhoto\n",
      '  const photo = typeof code === "string"\n',
    ],
  ],
  [
    "After its 24 hours, an answered link shows no photo",
    "who-can-see-the-photo",
    "an answered link, a day later",
    [
      OFFERS,
      "hasPhoto: !isOver && offer.photo !== null",
      "hasPhoto: offer.photo !== null",
    ],
  ],
  [
    "After its 24 hours, an answered link shows no note",
    "who-can-see-the-photo",
    "an answered link, a day later",
    [OFFERS, "note: isOver ? null : offer.note", "note: offer.note"],
  ],
  [
    "The phone takes the photo away when the link ended",
    "a-photo-by-hand",
    "a link that ended shows neither",
    [OWNER, "if (!isShown || !link.hasPhoto) dropPhoto();\n    else if", "if"],
  ],
  [
    "The phone looks again when the person comes back",
    "a-photo-by-hand",
    "a link that ended shows neither",
    [
      OWNER,
      "if (!document.hidden && !buttons[0].disabled) send(undefined, true);",
      "",
    ],
  ],
  [
    "Only the job's page may show our photos",
    "the-pages-allow-only-these-pictures",
    "the list: ",
    [PAGES, 'if (policy && (isJob || action === "send"))', "if (policy)"],
  ],
  [
    "Only the page for sending may show a photo from the browser",
    "the-pages-allow-only-these-pictures",
    "the job: ",
    [PAGES, '${action === "send" ? " blob:" : ""}', " blob:"],
  ],
  [
    "The job's page may show the photo",
    "a-photo-by-hand",
    "the job shows the photo",
    [PAGES, "(isJob || action", "(action"],
  ],

  // ---- sending ----
  [
    "Photo and link are saved together",
    "fixed-when-it-is-sent",
    "pressed twice: one link, one photo",
    [
      OFFERS,
      "  if (photo) await tx.offerPhoto.create({ data: { offerId: id, ...photo } });\n",
      "",
    ],
  ],
  [
    "A new link starts with the old note",
    "fixed-when-it-is-sent",
    "a new link starts with the old note",
    [ASKED, 'typed.note ?? offer?.note ?? ""', 'typed.note ?? ""'],
  ],
  [
    "The page shows what was saved, not what was pressed",
    "a-lost-reply-then-without-photo",
    "the page shows what was really sent",
    [
      ASKED,
      "    return showLink(draw, found.offer, link, false);\n  const note",
      '    return showLink(draw, form?.get("photo") ? found.offer : { ...found.offer, photo: null }, link, false);\n  const note',
    ],
  ],
  [
    "After a lost reply, the page stays",
    "a-lost-reply-then-without-photo",
    "the page stays, with everything on it",
    [ASKED, "same: isOwn ? sameFor(before || null) : same,", "same,"],
  ],
  [
    "After a lost reply, nothing is thrown away",
    "a-lost-reply-then-without-photo",
    "the page stays, with everything on it",
    [
      SCRIPT,
      "    if (!next) {\n",
      "    if (!next) {\n      dropPhoto(); showPhoto();\n",
    ],
  ],
  [
    "A failed refresh does not touch the form",
    "a-photo-by-hand",
    "after a failed refresh",
    [SHELL, "if (check) hide(true);\n      else clear(", "clear("],
  ],
  [
    "A good refresh does not touch the form",
    "a-photo-by-hand",
    "after a good refresh",
    [
      SHELL,
      "check ? next.dataset.same !== main().dataset.same : next.innerHTML !== shown",
      "next.innerHTML !== shown",
    ],
  ],
  [
    "When something else is wrong, the photo stays",
    "a-photo-by-hand",
    "labor that is not clear",
    [SCRIPT, "if (!sendForm()) dropPhoto();", "dropPhoto();"],
  ],
  [
    "The browser makes the photo smaller",
    "a-photo-by-hand",
    "the photo is made smaller, and shown",
    [SCRIPT, "of [1600, 1200, 800]", "of [2400]"],
  ],
  [
    "The browser keeps it under 400 KB",
    "a-photo-by-hand",
    "never over 400 KB",
    [SCRIPT, "of [0.8, 0.65, 0.5]", "of [1]"],
    [SCRIPT, "blob.size <= 400 * 1024", "true"],
  ],
  [
    "A file that can't be read is said",
    "a-file-that-is-no-photo",
    "it says so, keeps the labor and note",
    [SCRIPT, '    piece("without").hidden = false;\n    tell(', "    tell("],
  ],
  [
    "A photo that was taken back is not sent",
    "a-photo-can-be-taken-back",
    "it is gone",
    [
      SCRIPT,
      'if (!sendForm() || event.target !== piece("drop")) return;',
      "return;",
    ],
  ],
  [
    "Without a photo really sends none",
    "a-lost-request-then-without-photo",
    "one link without a photo",
    [SCRIPT, "if (photo && !isWithout)", "if (photo)"],
  ],

  // ---- where it must never be ----
  [
    "The note never goes to Shopify",
    "the-photo-and-the-note-stay-here",
    "in nothing sent to Shopify",
    [
      OFFERS,
      "vehicle: job.vehicle,\n      },",
      'vehicle: job.vehicle + " " + offer.note,\n      },',
    ],
  ],
  [
    "The note is in no result for the shop system",
    "the-photo-and-the-note-stay-here",
    "in no result for the shop system",
    [
      RESULTS,
      "    laborCents: offer.laborCents,",
      "    laborCents: offer.laborCents,\n    remark: offer.note,",
    ],
  ],
  [
    "The note is in no log",
    "the-photo-and-the-note-stay-here",
    "in no log",
    [OFFERS, "  if (photo) await", "  console.log(note);\n  if (photo) await"],
  ],

  // ---- the tables and clearing ----
  [
    "The database has the note's limit too",
    "the-tables-of-slice-1",
    "refuses a note of 501 characters",
    [PHOTO_TABLES, "BETWEEN 1 AND 500", "BETWEEN 1 AND 5000"],
  ],
  [
    "The database has the photo's limit too",
    "the-tables-of-slice-1",
    "refuses a photo over 400 KB",
    [PHOTO_TABLES, "BETWEEN 1 AND 409600", "BETWEEN 1 AND 4096000"],
  ],
  [
    "A link with a photo can't be deleted alone",
    "the-tables-of-slice-1",
    "refuses deleting a link that has a photo",
    [PHOTO_TABLES, "ON DELETE RESTRICT", "ON DELETE CASCADE"],
  ],
  [
    "Clearing deletes only the photos of the links that go",
    "clearing-jobs-with-photos",
    "the photo goes with its link",
    [
      CLEAR,
      "tx.offerPhoto.deleteMany({ where: itsPhotos })",
      "tx.offerPhoto.deleteMany({})",
    ],
  ],
  [
    "Clearing says how many photos go",
    "clearing-jobs-with-photos",
    "how many photos go",
    [CLEAR, "if (photos)", "if (false)"],
  ],
  [
    "The lock file is for Linux too",
    "the-lock-file",
    "the lock file has @img/sharp-linux-x64",
    [
      "pnpm-lock.yaml",
      "\n  '@img/sharp-linux-x64@0.35.6':\n    resolution:",
      "\n  '@img/sharp-gone@0.35.6':\n    resolution:",
    ],
  ],
];

const DECIDES = "app/shop-decides.server.mjs";
const NEW_TABLES =
  "prisma/migrations/20270101120000_shop_decides/migration.sql";
const ADVISOR_FIRST =
  "prisma/migrations/20270102120000_advisor_first/migration.sql";

export const BREAKS_M3_3 = [
  // ---- the settings ----
  [
    "Only the shop owner may open or change the settings",
    "only-the-shop-owner-changes-settings",
    "an advisor can't see or change them",
    [DECIDES, "if (!isShopOwner(person))", "if (!isAdvisor(person))"],
    [DECIDES, "    { who: person.customerId, shopId },\n", "    {},\n"],
  ],
  [
    "A settings button works only for its own shop",
    "only-the-shop-owner-changes-settings",
    "the other shop's owner can't see or change them",
    [DECIDES, "    { who: person.customerId, shopId },\n", "    {},\n"],
    [
      DECIDES,
      "      id: shopId,\n      markupBps",
      "      id: pressed.shopId,\n      markupBps",
    ],
  ],
  [
    "The settings need our own button",
    "only-the-shop-owner-changes-settings",
    "a press without a code saves nothing",
    [
      DECIDES,
      "  if (!pressed)\n    return settingsForm(",
      '  if (!pressed && form?.get("code"))\n    return settingsForm(',
    ],
    [
      DECIDES,
      "  if (pressed.isTooOld)\n",
      "  if (!pressed) await db.shop.updateMany({ where: { id: shopId }, data: { checksFirst: true } });\n  if (pressed?.isTooOld)\n",
    ],
  ],
  [
    "The markup must be a clear number",
    "only-the-shop-owner-changes-settings",
    'an unclear markup saves nothing: "200.01"',
    [
      DECIDES,
      "markupBps === null || markupBps > HIGHEST",
      "markupBps === null",
    ],
  ],
  [
    "The choice must be a known one",
    "only-the-shop-owner-changes-settings",
    'an unknown choice saves nothing: "constructor"',
    [
      DECIDES,
      "if (!Object.hasOwn(CHOICES, typed.choice))",
      "if (!(typed.choice in CHOICES))",
    ],
    [
      DECIDES,
      "checksFirst: CHOICES[typed.choice] };",
      "checksFirst: Boolean(CHOICES[typed.choice]) };",
    ],
  ],
  [
    "An old settings page saves nothing",
    "only-the-shop-owner-changes-settings",
    "an old page saves nothing",
    [DECIDES, "if (pressed.isTooOld)", "if (false)"],
  ],
  [
    "A page about older settings saves nothing",
    "only-the-shop-owner-changes-settings",
    "a page about older settings saves nothing",
    [
      DECIDES,
      '      markupBps: pressed.markup === "null" ? null : Number(pressed.markup),\n      checksFirst: pressed.choice === "true",\n',
      "",
    ],
  ],
  [
    "A new shop starts with an advisor's check",
    "the-tables-of-slice-2",
    "a new shop starts with an advisor's check",
    [ADVISOR_FIRST, "SET DEFAULT true", "SET DEFAULT false"],
  ],
  [
    "A shop from before keeps its choice",
    "the-tables-of-slice-2",
    "a shop from before keeps order at once",
    [
      NEW_TABLES,
      "BOOLEAN NOT NULL DEFAULT false",
      "BOOLEAN NOT NULL DEFAULT true",
    ],
  ],

  // ---- the markup ----
  [
    "The next link has the new markup",
    "a-new-markup-counts-from-now",
    "the next link has the new markup",
    [
      ASKED,
      "ownerPriceCents: ownerPrice(part.priceCents, markupBps)",
      "ownerPriceCents: ownerPrice(part.priceCents, 4000)",
    ],
  ],
  [
    "A sent link keeps its price",
    "a-new-markup-counts-from-now",
    "a sent link keeps its price",
    [
      OFFERS,
      "    partCents: offer.ownerPriceCents,",
      "    partCents: ownerPrice(offer.shopPriceCents, job.shop.markupBps),",
    ],
  ],
  [
    "An open phone page with an older markup saves nothing",
    "a-new-markup-counts-from-now",
    "an open phone page with the old markup saves nothing",
    [OFFERS, "      await checkMarkup(tx, shopId, prices);\n", ""],
  ],
  [
    "A link's markup is the one of the moment it is saved",
    "settings-saved-at-the-same-moment",
    "no link is made with a markup that ended",
    [OFFERS, "    await checkMarkup(tx, person.shopId, prices);\n", ""],
  ],
  [
    "A yes and a new setting come one after the other",
    "settings-saved-at-the-same-moment",
    "a yes has the choice that was saved before it",
    [OFFERS, 'WHERE "id" = ${shopId} FOR SHARE', 'WHERE "id" = ${shopId}'],
  ],

  // ---- a yes that waits ----
  [
    "With advisor checks first, a yes waits",
    "a-yes-waits-and-then-orders",
    "it waits, also after a restart",
    [
      OFFERS,
      'how === "link" && (await lockSettings(tx, shop.id)).checksFirst;',
      "false;",
    ],
  ],
  [
    "A waiting yes is not in line for an order",
    "a-yes-waits-and-then-orders",
    "it waits, also after a restart",
    [
      OFFERS,
      "    if (!mustWait) await sayYes(tx, order.id);",
      "    await sayYes(tx, order.id);",
    ],
  ],
  [
    "A waiting yes counts in the total",
    "a-yes-waits-and-then-orders",
    "it counts in the approved total",
    [OFFERS, "IN ('waiting', 'ordering',", "IN ('ordering',"],
  ],
  [
    "The car owner's page never says ordered",
    "a-yes-waits-and-then-orders",
    "the car owner's page never has ordered",
    [
      OFFERS,
      "        message: ANSWER_SAVED,",
      '        message: request.status === "waiting" ? "Not ordered yet." : ANSWER_SAVED,',
    ],
  ],
  [
    "The car owner's page never gets the markup",
    "a-yes-waits-and-then-orders",
    "the car owner's page never has ordered",
    [
      OFFERS,
      "    laborCents: offer.laborCents,\n    // After",
      "    laborCents: offer.laborCents,\n    markupBps: offer.markupBps,\n    // After",
    ],
  ],
  [
    "A new setting does not change a waiting yes",
    "a-yes-waits-and-then-orders",
    "a new setting does not change a yes that waits",
    [
      DECIDES,
      "  const saved = await db.shop.findUniqueOrThrow({ where: { id: shopId } });",
      '  const saved = await db.shop.findUniqueOrThrow({ where: { id: shopId } });\n  if (!saved.checksFirst) await db.partRequest.updateMany({ where: { status: "waiting", job: { shopId } }, data: { status: "ordering" } });',
    ],
  ],
  [
    "The choice counts at the yes, not when the link was sent",
    "a-yes-keeps-its-choice",
    "the choice at the yes counts",
    [
      OFFERS,
      'how === "link" && (await lockSettings(tx, shop.id)).checksFirst;',
      'how === "link" && false;',
    ],
  ],
  [
    "A phone yes never waits",
    "a-yes-keeps-its-choice",
    "a phone yes never waits",
    [OFFERS, 'how === "link" && (await', "true && (await"],
  ],
  [
    "Order it orders",
    "a-yes-waits-and-then-orders",
    "Order it: says so",
    [
      OFFERS,
      "if (!(await sayYes(tx, order.id))) throw new TooLate();",
      "throw new TooLate();",
    ],
  ],

  // ---- Don't order it ----
  [
    "Don't order it leaves the total",
    "dont-order-it",
    "it leaves the approved total",
    [
      OFFERS,
      "IN ('waiting', 'ordering', 'ordered', 'needs_person')",
      "IN ('waiting', 'ordering', 'ordered', 'needs_person', 'stopped')",
    ],
  ],
  [
    "Don't order it needs a reason",
    "dont-order-it",
    "a reason is needed, not 0 characters",
    [
      ASKED,
      "if (!isOrder && (!reason || reason.length > LONGEST_REASON))",
      "if (!isOrder && reason.length > LONGEST_REASON)",
    ],
    [
      NEW_TABLES,
      'char_length("stopReason") BETWEEN 1 AND 200',
      'char_length("stopReason") < 201',
    ],
  ],
  [
    "The button for no can't order",
    "dont-order-it",
    "the button for no can't order",
    [ASKED, "isOrder ? ORDER : DONT", "DONT"],
  ],
  [
    "The reason is only text",
    "dont-order-it",
    "the job shows the reason, as plain text",
    [ASKED, "Nothing ordered. ${escapeHtml(why)}", "Nothing ordered. ${why}"],
  ],
  [
    "The reason never goes to Shopify",
    "dont-order-it",
    "the reason never goes to Shopify",
    [
      OFFERS,
      "        vehicle: job.vehicle,\n",
      '        vehicle: job.vehicle + ((await tx.partRequest.findFirst({ where: { stopReason: { not: null } } }))?.stopReason ?? ""),\n',
    ],
  ],

  // ---- who, and what they see ----
  [
    "Only an advisor decides",
    "who-may-decide",
    "a mechanic can't decide",
    [ASKED, 'if (action === "decide" && !isAdvisor(person))', "if (false)"],
    [
      ASKED,
      '    isOrder ? ORDER : DONT,\n    String(form?.get("code") ?? ""),\n    { who: person.customerId, ',
      '    isOrder ? ORDER : DONT,\n    String(form?.get("code") ?? ""),\n    { ',
    ],
  ],
  [
    "A button works only for its own login",
    "who-may-decide",
    "another login's button does not work",
    [
      ASKED,
      '    isOrder ? ORDER : DONT,\n    String(form?.get("code") ?? ""),\n    { who: person.customerId, ',
      '    isOrder ? ORDER : DONT,\n    String(form?.get("code") ?? ""),\n    { ',
    ],
  ],
  [
    "A mechanic does not see the list",
    "who-may-decide",
    "a mechanic sees nothing of the list",
    [DECIDES, "if (!isAdvisor(person))", "if (false)"],
  ],
  [
    "The list has only the own shop's",
    "who-may-decide",
    "the other shop's advisor sees nothing of the list",
    [
      DECIDES,
      'where: { status: "waiting", job: { shopId: person.shopId } },',
      'where: { status: "waiting" },',
    ],
  ],
  [
    "The oldest comes first",
    "who-may-decide",
    "the oldest first",
    [DECIDES, 'answeredAt: "asc"', 'answeredAt: "desc"'],
  ],

  // ---- the three cases ----
  [
    "With another price it can't be ordered",
    "the-price-and-the-stock-while-it-waits",
    "another price: only Don't order it",
    [ASKED, "const orderIt = changed\n", "const orderIt = false\n"],
  ],
  [
    "Sold out, it can't be ordered",
    "the-price-and-the-stock-while-it-waits",
    "sold out: only Don't order it",
    [ASKED, "if (isSoldOut)", "if (false)"],
  ],
  [
    "The order steps have the last word about the price",
    "the-price-and-the-stock-while-it-waits",
    "the order steps stop it",
    [
      "app/order-steps.server.mjs",
      "if (now === row.priceCents * 100) return;",
      "return;",
    ],
  ],
  [
    "Closing the job stops a waiting yes",
    "the-job-closes-while-it-waits",
    "it stops, because the job was closed",
    [MESSAGES, "      await stopWaitingOn(tx, rows[0].id);\n", ""],
  ],
  [
    "Closing one job leaves the others",
    "the-job-closes-while-it-waits",
    "another job's yes still waits",
    [
      OFFERS,
      'where: { jobId, status: "waiting" },\n  });\n  for',
      'where: { status: "waiting" },\n  });\n  for',
    ],
  ],
  [
    "The shop system is told that the job was closed",
    "the-job-closes-while-it-waits",
    "the shop system is told",
    [RESULTS, '  job_closed: "The job was closed.",\n', ""],
  ],

  // ---- at the same moment ----
  [
    "Of two advisors, the first counts",
    "two-advisors-order-it",
    "only one of the two counts",
    [
      OFFERS,
      'const where = { id: requestId, jobId, status: "waiting" };',
      "const where = { id: requestId, jobId };",
    ],
    [
      OFFERS,
      "if (!(await sayYes(tx, order.id))) throw new TooLate();",
      "await sayYes(tx, order.id);",
    ],
  ],
  [
    "Order it and Don't order it: the first counts",
    "order-it-and-dont-order-it",
    "only one of the two counts",
    [
      OFFERS,
      'const where = { id: requestId, jobId, status: "waiting" };',
      "const where = { id: requestId, jobId };",
    ],
    [
      OFFERS,
      'where: { id: requestId, status: "waiting" },\n    data: { status: "stopped"',
      'where: { id: requestId },\n    data: { status: "stopped"',
    ],
    [
      OFFERS,
      'where: { partRequestId: requestId, status: "waiting" },',
      "where: { partRequestId: requestId },",
    ],
    [
      OFFERS,
      "if (!(await sayYes(tx, order.id))) throw new TooLate();",
      "await sayYes(tx, order.id);",
    ],
  ],
  [
    "A decision and a closing job: the first counts",
    "a-decision-and-a-closing-job",
    "only one of the two counts",
    [
      OFFERS,
      'const where = { id: requestId, jobId, status: "waiting" };',
      "const where = { id: requestId, jobId };",
    ],
    [
      OFFERS,
      "if (!(await sayYes(tx, order.id))) throw new TooLate();",
      "await sayYes(tx, order.id);",
    ],
    [
      OFFERS,
      'WHERE "id" = ${jobId} AND "shopId" = ${shopId} AND "isOpen"',
      'WHERE "id" = ${jobId} AND "shopId" = ${shopId}',
    ],
  ],
  [
    "A yes and a withdrawal: the first counts",
    "a-yes-and-a-withdrawal",
    "only one of the two counts",
    [
      OFFERS,
      'where: { id: requestId, jobId, status: "sent", offerId },',
      "where: { id: requestId, jobId },",
    ],
    [
      NEW_TABLES,
      'CHECK ("withdrawnAt" IS NULL OR "answer" IS NULL)',
      "CHECK (true)",
    ],
  ],

  // ---- withdrawing ----
  [
    "Only an advisor withdraws a link",
    "a-withdrawn-link",
    "the mechanic who sent it can't withdraw it",
    [ASKED, 'if (action === "withdraw" && !isAdvisor(person))', "if (false)"],
    [
      ASKED,
      '    WITHDRAW,\n    String(form?.get("code") ?? ""),\n    { who: person.customerId, ',
      '    WITHDRAW,\n    String(form?.get("code") ?? ""),\n    { ',
    ],
  ],
  [
    "A withdrawn link has ended",
    "a-withdrawn-link",
    "a withdrawn link takes no answer",
    [
      OFFERS,
      '      data: { status: "started", offerId: null },',
      '      data: { status: "sent" },',
    ],
    [OFFERS, '  if (offer.withdrawnAt) return ended("ended");\n', ""],
    [
      NEW_TABLES,
      'CHECK ("withdrawnAt" IS NULL OR "answer" IS NULL)',
      "CHECK (true)",
    ],
  ],
  [
    "A withdrawn link does not speak of a newer one",
    "a-withdrawn-link",
    "a withdrawn link takes no answer",
    [OFFERS, '  if (offer.withdrawnAt) return ended("ended");\n', ""],
  ],
  [
    "An older Send page does not send after a withdrawal",
    "a-withdrawn-link",
    "an older Send page can't bring it back",
    [ASKED, "pressed.withdrawn !== found.offers.length", "false"],
  ],
  [
    "The same press never sends twice, also around a withdrawal",
    "the-same-send-while-it-is-withdrawn",
    "it stays withdrawn",
    [
      OFFERS,
      "!request || (await tx.offer.findUnique({ where: { codeHash } }))",
      "!request",
    ],
  ],
  [
    "A page about an older link does not end the new one",
    "a-withdrawn-link",
    "a page about the older link does not end the new one",
    [
      ASKED,
      "  const { offerId } = pressed;\n",
      "  const { offerId } = found;\n",
    ],
  ],

  // ---- the tables ----
  [
    "The database knows only three roles",
    "the-tables-of-slice-2",
    "refuses an unknown role",
    [
      NEW_TABLES,
      `CHECK ("role" IN ('mechanic', 'advisor', 'shop-owner'))`,
      "CHECK (true)",
    ],
  ],

  // ---- the shop system in a Codespace ----
  [
    "Another host is refused",
    "the-shop-system-in-a-codespace",
    "refused: another host",
    [SYSTEM, "!HOSTS.includes(request.headers.host) ||", ""],
  ],
  [
    "Another forwarded address is refused",
    "the-shop-system-in-a-codespace",
    "refused: another forwarded address",
    [SYSTEM, "(passedOn !== undefined && !HOSTS.includes(passedOn))", "false"],
  ],
  [
    "The form needs this program's code",
    "the-shop-system-in-a-codespace",
    "refused, also with a right origin",
    [SYSTEM, 'if (form.get("formCode") !== FORM_CODE)', "if (false)"],
  ],
  [
    "Another origin is refused, also in a Codespace",
    "the-shop-system-in-a-codespace",
    "refused: another website's origin",
    [SYSTEM, "if (!ORIGINS.includes(request.headers.origin))", "if (false)"],
  ],
  [
    "Outside a Codespace, localhost is refused",
    "the-shop-system-in-a-codespace",
    "outside a Codespace only the one address works",
    [
      SYSTEM,
      "...(outside ? [`localhost:${port}`, outside] : []),",
      "`localhost:${port}`,\n  outside,",
    ],
    [
      SYSTEM,
      "const ORIGINS = [\n  home,\n",
      "const ORIGINS = [\n  home,\n  `http://localhost:${port}`,\n",
    ],
  ],
];

const LOOK = "app/look.mjs";

export const BREAKS_LOOK = [
  [
    "Approved before comes from the same total",
    "the-numbers-always-add-up",
    "the numbers add up in every answer",
    [
      OFFERS,
      "...withTotal(offer, await totalWith(db, job.id, offer)),",
      "approvedCents: (await approvedTotals(db, [job.id])).get(job.id),\n      totalCents: await totalWith(db, job.id, offer),",
    ],
  ],
  [
    "After an answer, the numbers are those of the answer",
    "the-numbers-always-add-up",
    "a saved yes keeps its numbers",
    [
      OFFERS,
      "...withTotal(offer, offer.answeredTotalCents),",
      "...withTotal(offer, offer.answeredTotalCents),\n        approvedCents: (await approvedTotals(db, [job.id])).get(job.id),",
    ],
  ],
  [
    "The message is next to the buttons",
    "every-message-has-its-place",
    "the total changed: below the total, above the buttons",
    [
      OWNER,
      "[data-state=open] #message { order: 1;",
      "[data-state=open] #message {",
    ],
  ],
  [
    "A saved answer is the headline",
    "every-message-has-its-place",
    "a saved yes",
    [OWNER, 'link.answer ? "You said " + link.answer', 'false ? ""'],
  ],
  [
    "Without a note, nothing is shown there",
    "with-and-without-photo-and-note",
    "neither",
    [
      OWNER,
      'get("note").hidden = !isShown || !link.note;',
      'get("note").hidden = !isShown;',
    ],
    [
      OWNER,
      '(isShown && link.note) || ""',
      '(isShown && link.note) || "No note"',
    ],
  ],
  [
    "The car owner's page fits a small phone",
    "small-phones-long-words-and-large-text",
    "the car owner's page",
    [LOOK, "overflow-wrap: anywhere; }", "white-space: nowrap; }"],
  ],
  [
    "The colors have enough contrast",
    "enough-contrast",
    "the car owner's page",
    [LOOK, "--quiet: #57504c;", "--quiet: #a39a95;"],
  ],
  [
    "The car owner's page may load our font, and nothing else",
    "our-own-font-and-nothing-from-outside",
    "the car owner's page has our font",
    [OWNER, "font-src 'self'; ", ""],
  ],
  [
    "The shop's pages may load our font, and nothing else",
    "our-own-font-and-nothing-from-outside",
    "the shop's pages have our font",
    [SHELL, "font-src 'self'; ", ""],
  ],
  [
    "Only the font and its license are served",
    "our-own-font-and-nothing-from-outside",
    "nothing else is served",
    [
      "app/fonts.server.mjs",
      "if (!Object.hasOwn(FILES, name))",
      'if (name === "LICENSE") return new Response(await fs.readFile(resolve(`${PACKAGE}/LICENSE`)));\n  if (!Object.hasOwn(FILES, name))',
    ],
  ],
  [
    "The markup is at most 200 percent",
    "the-markup-and-its-example",
    "200.01 is refused",
    [DECIDES, "const HIGHEST = 20_000;", "const HIGHEST = 100_000;"],
  ],
  [
    "The example uses the saved markup",
    "the-markup-and-its-example",
    "the example at 37.50%",
    [DECIDES, "ownerPrice(EXAMPLE, markupBps)", "ownerPrice(EXAMPLE, 4000)"],
  ],
  [
    "Every state has its word",
    "a-card-for-every-state",
    "a word for each state",
    [SHELL, "${STATES[state]}</span>", "</span>"],
  ],
  [
    "One main button for each part",
    "a-card-for-every-state",
    "one main button at most",
    [
      ASKED,
      'class="button light" href="${place}/yes"',
      'class="button" href="${place}/yes"',
    ],
  ],
  [
    "Removing is never the loudest",
    "a-card-for-every-state",
    "removing and withdrawing are the quietest",
    [
      ASKED,
      'class="button quiet" href="${place}/remove"',
      'class="button light" href="${place}/remove"',
    ],
  ],
  [
    "Prices line up on the right",
    "a-card-for-every-state",
    "prices line up on the right",
    [SHELL, "margin: 0 0 0 auto; text-align: right;", "margin: 0;"],
    [SHELL, ".prices dt { flex: 1 1 8rem;", ".prices dt { flex: none;"],
    [
      SHELL,
      "justify-content: space-between; align-items: baseline;",
      "align-items: baseline;",
    ],
  ],

  [
    "The accent is blue",
    "blue-and-gray-on-every-page",
    "the car owner's page: blue",
    [LOOK, "--accent: #1b4f8a;", "--accent: #a3231b;"],
  ],
  [
    "The yes button is darker under the mouse",
    "blue-and-gray-on-every-page",
    "its yes button under the mouse",
    [OWNER, "#yes:hover {", "#yes:active {"],
  ],
  [
    "The shop's main button is darker under the mouse",
    "blue-and-gray-on-every-page",
    "and under the mouse",
    [
      SHELL,
      ".button:not(.light, .quiet):hover {",
      ".button:not(.light, .quiet):active {",
    ],
  ],
  [
    "The shop's pages are light gray, not pink",
    "blue-and-gray-on-every-page",
    "light gray, and nothing red",
    [LOOK, "--soft: #f6f7f8;", "--soft: #f7f4f2;"],
  ],
  [
    "Red says that something is wrong",
    "blue-and-gray-on-every-page",
    "a mistake is red",
    [
      OWNER,
      'say("Please type your name first.", true)',
      'say("Please type your name first.")',
    ],
  ],
  [
    "Green is only for ordered",
    "a-card-for-every-state",
    "each color has one meaning",
    [
      SHELL,
      "background: #e8f0f9; color: var(--accent);",
      "background: #e0f0e4; color: var(--accent);",
    ],
  ],
  [
    "A no is called Declined",
    "a-card-for-every-state",
    "a word for each state",
    [ASKED, '"declined",\n      "The car', '"stopped",\n      "The car'],
  ],
  [
    "A link that ran out is called Expired",
    "a-card-for-every-state",
    "a word for each state",
    [ASKED, '"expired",\n      "The link', '"stopped",\n      "The link'],
  ],
  [
    "The label is at the top right",
    "a-card-for-every-state",
    "at the top right",
    [
      SHELL,
      ".part > div > div { flex: 1 1 6.5rem;",
      ".part > div > div { flex: 0 1 auto;",
    ],
    [
      SHELL,
      "flex-wrap: wrap; justify-content: space-between; align-items: flex-start;",
      "flex-wrap: wrap; align-items: flex-start;",
    ],
  ],
  [
    "The label is above the prices",
    "a-card-for-every-state",
    "above the prices, also at 320 pixels",
    [
      SHELL,
      ".part .state { display: block;",
      ".part .state { display: block; position: relative; top: 300px;",
    ],
  ],
  [
    "No main button while the car owner has the link",
    "a-card-for-every-state",
    "none while the car owner has the link",
    [
      ASKED,
      'class="button light" href="${place}/send"',
      'class="button" href="${place}/send"',
    ],
  ],
  [
    "No single word on the headline's last line",
    "no-single-word-on-the-last-line",
    "never one word alone",
    [LOOK, "h1 { text-wrap: balance; }", ""],
  ],
  [
    "No single word on the note's last line",
    "no-single-word-on-the-last-line",
    "never one word alone",
    [OWNER, "pre-wrap; text-wrap: pretty;", "pre-wrap;"],
  ],
  [
    "The app's address serves the font",
    "the-font-through-both-addresses",
    "the app's address: the whole font",
    ["app/routes/fonts.$name.tsx", "fontFile(params.name)", "fontFile()"],
  ],
  [
    "The store's address serves the font",
    "the-font-through-both-addresses",
    "the store's address: the whole font",
    ["shopify.app.toml", 'url = "/storefront/jobs"', 'url = "/storefront"'],
  ],
  [
    "The shop's pages ask the store for the font",
    "the-font-through-both-addresses",
    "loads it from the store",
    [SHELL, "'url(\"' + home[0] + '/fonts/", "'url(\"/apps/fonts/"],
  ],

  [
    "After a no, the total is without the part",
    "after-a-no-the-total-stays",
    "with the amount from before",
    [OWNER, 'const isNo = link.answer === "no";', "const isNo = false;"],
  ],
];
