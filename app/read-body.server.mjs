// Reads what a request sends, but never more than a limit. The rest is not even
// waited for, so a huge request can't fill the memory.
import { Buffer } from "node:buffer";

/**
 * The text, or null if there is more than `largest` bytes of it.
 * @param {Request} request
 * @param {number} largest
 */
export async function readBody(request, largest) {
  if (Number(request.headers.get("Content-Length")) > largest) return null;
  const chunks = [];
  let size = 0;
  // Leaving the loop also ends the request.
  for await (const chunk of /** @type {any} */ (request.body ?? [])) {
    size += chunk.length;
    if (size > largest) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}
