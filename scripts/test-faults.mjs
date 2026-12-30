/* global Atomics, SharedArrayBuffer */
// Only for tests: a program can kill itself, freeze, or throw away a reply.
// `o` says what: { killAt, freezeAt, wakeFile, loseReplyTo }.
import fs from "node:fs";
import process from "node:process";
import { Stop } from "../app/order-shopify.server.mjs";

export function testFaults(o, { log, tell }) {
  const parent = process.ppid;
  // Stops the whole program, timers and all, like a frozen computer, until the
  // test makes the file o.wakeFile. A frozen program never hears that its parent
  // is gone. Linux then gives it another parent, so it looks at that itself. On
  // Windows the number stays, and Windows ends the program.
  const freeze = async () => {
    const frozen = o.freezeAt;
    o.freezeAt = null;
    log(`FROZEN at ${frozen} (program ${process.pid})`);
    await tell({ frozen });
    const nothing = new Int32Array(new SharedArrayBuffer(4));
    while (!fs.existsSync(o.wakeFile)) {
      if (process.ppid !== parent) process.exit(1);
      Atomics.wait(nothing, 0, 0, 20);
    }
    log("AWAKE again");
  };

  async function step(name) {
    if (o.killAt === name) {
      log(`KILLED at ${name}`);
      await tell({ killed: name });
      process.kill(process.pid, "SIGKILL");
      await new Promise(() => {});
    }
    if (o.freezeAt === name) await freeze();
  }

  function withFaults(gql) {
    const faulty = async (query, variables) => {
      const name = query.match(/(?:query|mutation)\s+(\w+)/)[1];
      // "sending" is after the last check of the turn: too late to stop it.
      if (o.freezeAt === `sending:${name}`) await freeze();
      const reply = gql(query, variables);
      if (o.freezeAt === `during:${name}`) {
        reply.catch(() => {});
        await new Promise((resolve) => setTimeout(resolve, 10)); // let it leave
        await freeze();
      }
      const data = await reply;
      if (o.loseReplyTo === name) {
        o.loseReplyTo = null;
        log(`THREW AWAY Shopify's reply to ${name}`);
        const stop = new Stop("The reply was lost.");
        stop.requestFailed = true;
        throw stop;
      }
      return data;
    };
    faulty.prepare = gql.prepare;
    return faulty;
  }
  return { step, withFaults };
}
