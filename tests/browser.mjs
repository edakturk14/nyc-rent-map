import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";

const site = process.env.SITE_URL ?? "http://127.0.0.1:8080/";

async function openBrowser(t) {
  const profile = await mkdtemp(join(tmpdir(), "rent-map-chrome-"));
  const chrome = spawn(process.env.CHROME ?? "google-chrome", [
    "--headless", "--disable-gpu", "--no-first-run", "--remote-debugging-port=0",
    `--user-data-dir=${profile}`, "about:blank",
  ], { stdio: "ignore" });
  const exited = new Promise(resolve => {
    chrome.once("exit", resolve);
    chrome.once("error", resolve);
  });
  t.after(async () => {
    chrome.kill();
    await exited;
    await rm(profile, { recursive: true, force: true });
  });
  const portFile = join(profile, "DevToolsActivePort");
  const waitUntil = Date.now() + 5000;
  let port;
  while (!port) {
    try {
      [port] = (await readFile(portFile, "utf8")).split("\n");
    } catch (error) {
      if (error.code !== "ENOENT" || Date.now() > waitUntil) throw error;
      await delay(50);
    }
  }
  const tabs = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const tab = tabs.find(candidate => candidate.type === "page");
  const socket = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  t.after(() => socket.close());
  const commands = new Map();
  const exceptions = [];
  let serial = 0;
  socket.addEventListener("message", event => {
    const msg = JSON.parse(event.data);
    if (msg.method === "Runtime.exceptionThrown") exceptions.push(msg.params.exceptionDetails);
    if (commands.has(msg.id)) {
      const { resolve, reject } = commands.get(msg.id);
      commands.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    }
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++serial;
    commands.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async expression => {
    const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    assert.equal(result.exceptionDetails, undefined);
    return result.result.value;
  };
  return { send, evaluate, exceptions };
}

async function load({ send, evaluate }, width, height, mobile) {
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
  await send("Emulation.setTouchEmulationEnabled", { enabled: mobile });
  const navigation = await send("Page.navigate", { url: site });
  assert.equal(navigation.errorText, undefined);
  const deadline = Date.now() + 5000;
  while (!(await evaluate("document.querySelectorAll('.rank-row').length === 68"))) {
    if (Date.now() > deadline) {
      const page = await evaluate(`[location.href, document.title, document.querySelector("#area-name")?.textContent]`);
      throw new Error(`Ranked data did not load: ${JSON.stringify(page)}`);
    }
    await delay(50);
  }
  await evaluate("document.fonts.ready.then(() => true)");
}

function targetPoint(selector) {
  return `(() => {
    const group = document.querySelector(${JSON.stringify(selector)});
    for (const path of group.querySelectorAll("path")) {
      const box = path.getBBox();
      for (let i = 1; i < 20; i++) for (let j = 1; j < 20; j++) {
        const loc = new DOMPoint(box.x + box.width*i/20, box.y + box.height*j/20);
        const p = loc.matrixTransform(path.getScreenCTM());
        if (path.isPointInFill(loc) && document.elementFromPoint(p.x, p.y) === path) {
          return { x: p.x, y: p.y };
        }
      }
    }
    throw new Error("No visible area for " + group.getAttribute("aria-label"));
  })()`;
}

const detail = `[
  document.querySelector("#area-name").textContent,
  document.querySelector("#area-rent").textContent,
  document.querySelector("#area-source").getAttribute("href"),
  document.querySelectorAll(".highlight .outline").length,
]`;

async function screenshot({ send, evaluate }, file, full = false) {
  if (!process.env.SCREENSHOT_DIR) return;
  const clip = full ? await evaluate(`({
    x: 0, y: 0, width: innerWidth, height: document.documentElement.scrollHeight, scale: 1
  })`) : undefined;
  const { data } = await send("Page.captureScreenshot", {
    format: "png", captureBeyondViewport: full, clip,
  });
  await writeFile(join(process.env.SCREENSHOT_DIR, file), Buffer.from(data, "base64"));
}

test("desktop: ranking, hover, sources, missing data, and keyboard selection", { timeout: 20000 }, async t => {
  const app = await openBrowser(t);
  await app.send("Runtime.enable");
  await load(app, 1440, 1024, false);
  const { send, evaluate } = app;
  assert.equal(await evaluate("document.querySelector('#city-rent').textContent"), "$4,769");
  assert.deepEqual(await evaluate(`[...document.querySelectorAll(".rank-row")].map(
    row => Number(row.querySelector(".rank-rent").textContent.replace(/[^0-9]/g, ""))
  ).map((n, i, a) => !i || n >= a[i]).filter(ok => !ok)`), []);

  const greenpoint = '.map-area[aria-label^="Greenpoint,"]';
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...await evaluate(targetPoint(greenpoint)) });
  assert.deepEqual(await evaluate(detail), [
    "Greenpoint", "$4,650", "https://www.zumper.com/rent-research/new-york-ny/greenpoint", 1,
  ]);
  const missing = ".map-area.bucket-missing";
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...await evaluate(targetPoint(missing)) });
  assert.deepEqual((await evaluate(detail)).slice(1), ["Too few", null, 1]);
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 0, y: 0 });
  await evaluate(`document.querySelector(${JSON.stringify(greenpoint)}).focus()`);
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter" });
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(greenpoint)}).getAttribute("aria-pressed")`), "true");
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape" });
  assert.equal(await evaluate("document.querySelector('#clear-selection').hidden"), true);
  const williamsburg = `[...document.querySelectorAll(".rank-row")].find(
    row => row.querySelector(".rank-name").textContent === "Williamsburg")`;
  await evaluate(`(${williamsburg}).click()`);
  assert.deepEqual(await evaluate(detail), [
    "Williamsburg", "$4,850", "https://www.zumper.com/rent-research/new-york-ny/williamsburg", 2,
  ]);
  assert.equal(await evaluate(`(${williamsburg}).getAttribute("aria-pressed")`), "true");
  await evaluate(`(${williamsburg}).scrollIntoView({ block: "center" }); window.scrollTo(0, 0)`);
  await screenshot(app, "desktop.png");
  assert.deepEqual(app.exceptions, []);
});

test("390px: tap to pin a neighborhood; page fits without horizontal scrolling", { timeout: 20000 }, async t => {
  const app = await openBrowser(t);
  await app.send("Runtime.enable");
  await load(app, 390, 844, true);
  const { send, evaluate } = app;
  assert.deepEqual(await evaluate("[innerWidth, document.documentElement.scrollWidth]"), [390, 390]);
  const point = await evaluate(targetPoint('.map-area[aria-label^="Chelsea,"]'));
  await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
  await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  assert.deepEqual(await evaluate(detail), [
    "Chelsea", "$6,200", "https://www.zumper.com/rent-research/new-york-ny/chelsea", 1,
  ]);
  assert.equal(await evaluate("document.querySelector('#clear-selection').hidden"), false);
  await screenshot(app, "mobile-390.png", true);
  assert.deepEqual(app.exceptions, []);
});
