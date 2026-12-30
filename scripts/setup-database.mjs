// Creates or updates the tables on the Neon dev branch. `shopify app dev` runs
// this first. Prisma's own output is hidden because it shows the Neon host.
import { spawnSync } from "node:child_process";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import {
  DatabaseCheckError,
  getDevDatabaseUrls,
} from "../app/database-check.server.mjs";
import { jobsBlockUpdate } from "./m2-old-jobs.mjs";

/** M0's jobs have no VIN or price. This never deletes them by itself. */
async function oldJobsAreLeft(url) {
  const { PrismaClient } = await import("@prisma/client");
  const db = new PrismaClient({ datasourceUrl: url });
  try {
    return await jobsBlockUpdate(db);
  } finally {
    await db.$disconnect();
  }
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

try {
  const { databaseUrl, directUrl } = getDevDatabaseUrls({ folder: root });
  if (await oldJobsAreLeft(directUrl)) {
    console.log(
      "STOPPED: M0's old jobs are still on dev. See them with: node scripts/m2-old-jobs.mjs",
    );
    process.exit(1);
  }
  const result = spawnSync(
    process.execPath,
    [
      path.join(root, "node_modules/prisma/build/index.js"),
      "migrate",
      "deploy",
    ],
    {
      cwd: root,
      env: {
        ...process.env,
        DATABASE_URL: databaseUrl,
        DIRECT_URL: directUrl,
      },
      encoding: "utf8",
      timeout: 90_000,
      windowsHide: true,
    },
  );
  if (result.status === 0) {
    console.log("Database check: both strings are for dev. Tables are ready.");
  } else {
    const code = `${result.stdout}${result.stderr}`.match(/\bP\d{4}\b/)?.[0];
    console.log(
      `STOPPED: the tables on dev could not be set up (${code ? `Prisma error ${code}` : "no error code"}). Details are hidden.`,
    );
    if (code === "P3015")
      console.log(
        "prisma/migrations has an empty folder, probably left by a git branch switch. Delete that empty folder.",
      );
    process.exitCode = 1;
  }
} catch (error) {
  console.log(
    `STOPPED before connecting: ${error instanceof DatabaseCheckError ? error.message : "the database check failed."}`,
  );
  process.exitCode = 1;
}
