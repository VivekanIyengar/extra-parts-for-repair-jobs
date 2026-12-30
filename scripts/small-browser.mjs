// Drives a real Edge or Chrome without a window, for offline tests. It uses its
// own empty profile, so it never touches your browser or your logins.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const PLACES = [
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/opt/pw-browsers/chromium",
];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function openBrowser() {
  const program = PLACES.find((p) => fs.existsSync(p));
  if (!program) throw new Error("No Edge or Chrome was found.");
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "m2-browser-"));
  const child = spawn(
    program,
    [
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--disable-sync",
      // This computer only: an invented picture address is never looked up.
      "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1",
      "about:blank",
    ],
    { stdio: "ignore", windowsHide: true },
  );
  let socket;
  const close = async () => {
    const gone = new Promise((resolve) => child.once("exit", resolve));
    try {
      await send("Browser.close");
    } catch {
      child.kill();
    }
    await Promise.race([gone, sleep(5000).then(() => child.kill())]);
    socket?.close();
    try {
      fs.rmSync(profile, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 200,
      });
    } catch {
      // Windows can hold a file a little longer. It is an empty test profile.
    }
  };

  let next = 0;
  const waiting = new Map();
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const id = ++next;
      waiting.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params, sessionId }));
    });

  try {
    const portFile = path.join(profile, "DevToolsActivePort");
    let lines = [];
    for (let i = 0; i < 300 && lines.length < 2; i++) {
      await sleep(50);
      try {
        lines = fs.readFileSync(portFile, "utf8").trim().split("\n");
      } catch {
        // Not written yet.
      }
    }
    if (lines.length < 2) throw new Error("The browser did not start.");
    socket = new WebSocket(`ws://127.0.0.1:${lines[0].trim()}${lines[1]}`);
    await new Promise((resolve, reject) => {
      socket.onopen = resolve;
      socket.onerror = () => reject(new Error("The browser did not answer."));
    });
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      const call = waiting.get(message.id);
      if (!call) return;
      waiting.delete(message.id);
      if (message.error) call.reject(new Error(message.error.message));
      else call.resolve(message.result);
    };
    const { targetId } = await send("Target.createTarget", {
      url: "about:blank",
    });
    const { sessionId } = await send("Target.attachToTarget", {
      targetId,
      flatten: true,
    });
    const page = (method, params) => send(method, params, sessionId);
    await page("Page.enable");

    const run = async (expression) =>
      (
        await page("Runtime.evaluate", {
          expression,
          returnByValue: true,
          awaitPromise: true,
        })
      ).result.value;
    const text = async () => {
      try {
        return (
          (await run("document.body ? document.body.innerText : ''")) ?? ""
        );
      } catch {
        return ""; // between two pages
      }
    };
    /** Waits until the text passes. Returns the last text either way. */
    const until = async (passes, ms = 9000) => {
      const end = Date.now() + ms;
      let seen = await text();
      while (!passes(seen) && Date.now() < end) {
        await sleep(50);
        seen = await text();
      }
      return seen;
    };
    return {
      close,
      run,
      text,
      until,
      go: (url) => page("Page.navigate", { url }),
      /** Chooses files, as a person does in the file window. */
      choose: async (selector, files) => {
        const { result } = await page("Runtime.evaluate", {
          expression: `document.querySelector(${JSON.stringify(selector)})`,
        });
        await page("DOM.setFileInputFiles", {
          objectId: result.objectId,
          files,
        });
      },
      /** Moves the mouse there, in pixels from the top left. */
      mouse: (x, y) =>
        page("Input.dispatchMouseEvent", { type: "mouseMoved", x, y }),
      back: () => run("history.back()"),
      /** Shows pages the size of a phone or a tablet. */
      size: (width, height) =>
        page("Emulation.setDeviceMetricsOverride", {
          width,
          height,
          deviceScaleFactor: 1,
          mobile: true,
        }),
    };
  } catch (error) {
    await close();
    throw error;
  }
}
