// Starts the app for `shopify app dev`, and next to it the helper that goes on
// with unfinished orders. Both end together.
import { spawn } from "node:child_process";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { askForever } from "./continue-orders.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

const app = spawn(
  process.execPath,
  [path.join(ROOT, "node_modules/@react-router/dev/bin.js"), "dev"],
  { cwd: ROOT, stdio: "inherit" },
);
app.on("error", () => {
  console.log("STOPPED: the app could not be started.");
  process.exit(1);
});
app.on("exit", (code) => process.exit(code ?? 1));
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => app.kill(signal));

await askForever(`http://localhost:${process.env.PORT || 3000}`);
