// Item 10's test sent M0's messages to Neon `dev`. Messages have more in them
// now, and each shop has its own secret. Its checks are now in
// scripts/m2-slice-1-offline.mjs, which adds nothing to Neon.
import process from "node:process";

console.log(
  "Replaced by: node scripts/m2-slice-1-offline.mjs <folder with initdb and pg_ctl>",
);
process.exitCode = 1;
