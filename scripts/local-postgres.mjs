// A throwaway PostgreSQL on this computer, for offline tests. Never Neon.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

export const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

/** `bin` is the folder with initdb and pg_ctl. `url(name)` names a database. */
export async function startPostgres(bin) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "m2-pg-"));
  const data = path.join(work, "pg");
  const port = await freePort();
  const tool = (name, args) => {
    const result = spawnSync(path.join(bin, name), args, {
      stdio: "ignore",
      windowsHide: true,
    });
    if (result.status !== 0) throw new Error(`${name} failed`);
  };
  const stop = () => {
    if (fs.existsSync(path.join(data, "postmaster.pid")))
      tool("pg_ctl", ["-D", data, "-m", "immediate", "-w", "stop"]);
    fs.rmSync(work, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 200,
    });
  };
  try {
    tool("initdb", [
      "-D",
      data,
      "-U",
      "postgres",
      "-A",
      "trust",
      "-E",
      "UTF8",
      "--no-sync",
    ]);
    tool("pg_ctl", [
      "-D",
      data,
      "-w",
      "-l",
      path.join(work, "pg.log"),
      "-o",
      `-p ${port} -c listen_addresses=127.0.0.1 -c fsync=off -c max_connections=300`,
      "start",
    ]);
  } catch (error) {
    stop();
    throw error;
  }
  return { base: `postgresql://postgres@127.0.0.1:${port}`, stop };
}

/** Applies the project's own migrations, exactly as they are. */
export function migrate(url, schema = path.join(ROOT, "prisma/schema.prisma")) {
  const result = spawnSync(
    process.execPath,
    [
      path.join(ROOT, "node_modules/prisma/build/index.js"),
      "migrate",
      "deploy",
      "--schema",
      schema,
    ],
    {
      cwd: ROOT,
      env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url },
      encoding: "utf8",
      windowsHide: true,
    },
  );
  return { ok: result.status === 0, output: result.stdout + result.stderr };
}
