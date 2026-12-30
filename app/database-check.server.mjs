// Runs before every database connection: only the Neon dev branch is allowed.
// Never put a connection string, or any part of one, in a message.
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { parseEnv } from "node:util";
import { DEV_DATABASE } from "./dev-database.server.mjs";

export class DatabaseCheckError extends Error {}

// These can send the connection somewhere other than the host in the string.
const REDIRECTING_OPTIONS = ["host", "hostaddr", "port", "options", "service"];

function readEnvFile(folder) {
  try {
    const text = fs.readFileSync(path.join(folder, ".env"), "utf8");
    return parseEnv(text.replace(/^\uFEFF/, "")); // Notepad can add this mark
  } catch {
    return {};
  }
}

function parse(name, value) {
  if (!value)
    throw new DatabaseCheckError(`${name} is missing. Add it to .env.`);
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new DatabaseCheckError(`${name} is not a connection string.`);
  }
  if (!["postgresql:", "postgres:"].includes(url.protocol))
    throw new DatabaseCheckError(
      `${name} is not a PostgreSQL connection string.`,
    );
  const names = [...url.searchParams.keys()].map((key) => key.toLowerCase());
  if (names.some((key) => REDIRECTING_OPTIONS.includes(key)))
    throw new DatabaseCheckError(
      `${name} has an extra option that could change where it connects.`,
    );
  return url;
}

/**
 * Returns both connection strings, or throws if either is not for dev.
 * Callers must connect with the returned values, so what was checked is used.
 */
export function getDevDatabaseUrls({
  folder = process.cwd(),
  env = process.env,
  allowed = DEV_DATABASE,
} = {}) {
  if (!allowed.branchId || !allowed.pooledHost || !allowed.directHost)
    throw new DatabaseCheckError(
      "The dev branch is not filled in yet in app/dev-database.server.mjs.",
    );
  const file = readEnvFile(folder);
  const databaseUrl = env.DATABASE_URL || file.DATABASE_URL;
  const directUrl = env.DIRECT_URL || file.DIRECT_URL;
  const pooled = parse("DATABASE_URL", databaseUrl);
  const direct = parse("DIRECT_URL", directUrl);

  const { pooledHost, directHost } = allowed;
  const check = (name, url, wanted, other, kind) => {
    if (url.hostname === wanted) return;
    throw new DatabaseCheckError(
      url.hostname === other
        ? `${name} is for dev, but it must be the ${kind} string.`
        : `${name} is NOT the dev branch.`,
    );
  };
  check("DATABASE_URL", pooled, pooledHost, directHost, "pooled");
  check("DIRECT_URL", direct, directHost, pooledHost, "direct");
  if (pooled.pathname.length < 2 || pooled.pathname !== direct.pathname)
    throw new DatabaseCheckError(
      "DATABASE_URL and DIRECT_URL do not name the same database.",
    );
  return { databaseUrl, directUrl };
}
