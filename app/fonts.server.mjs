// Our own font and its license, from the npm package. Public, like any font. The
// store's pages ask for it through the store's address, the car owner's page asks
// the app. So no page loads anything from outside.
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import { FONT_FILE, LICENSE_FILE } from "./look.mjs";

const PACKAGE = "@fontsource-variable/hanken-grotesk";
const { resolve } = createRequire(import.meta.url);
/** Only these two files. @type {Record<string, [string, string]>} */
const FILES = {
  [FONT_FILE]: [
    `${PACKAGE}/files/hanken-grotesk-latin-wght-normal.woff2`,
    "font/woff2",
  ],
  [LICENSE_FILE]: [`${PACKAGE}/LICENSE`, "text/plain; charset=utf-8"],
};

/** @param {string | undefined} name */
export async function fontFile(name = "") {
  const headers = { "X-Content-Type-Options": "nosniff" };
  if (!Object.hasOwn(FILES, name))
    return new Response("Not found", { status: 404, headers });
  const [file, type] = FILES[name];
  try {
    return new Response(await fs.readFile(resolve(file)), {
      headers: {
        ...headers,
        "Content-Type": type,
        "Cache-Control": "public, max-age=31536000, immutable",
      },
    });
  } catch {
    // The pages then use the phone's own font.
    console.error("fonts: the font's file could not be read.");
    return new Response("Not found", { status: 404, headers });
  }
}
