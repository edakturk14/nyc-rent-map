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
    await rm(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 35 });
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
  const events = new Map();
  const exceptions = [];
  let serial = 0;
  socket.addEventListener("message", event => {
    const msg = JSON.parse(event.data);
    events.get(msg.method)?.(msg.params);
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
    assert.equal(result.exceptionDetails, undefined, result.exceptionDetails?.exception?.description);
    return result.result.value;
  };
  return { send, evaluate, exceptions, events };
}

async function load({ send, evaluate }, width, height, mobile, ready = "document.querySelectorAll('.map-label').length === 68") {
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
  await send("Emulation.setTouchEmulationEnabled", { enabled: mobile });
  const navigation = await send("Page.navigate", { url: site });
  assert.equal(navigation.errorText, undefined);
  const deadline = Date.now() + 5000;
  while (!(await evaluate(ready))) {
    if (Date.now() > deadline) {
      const page = await evaluate(`[location.href, document.title, document.querySelector("#map-status")?.textContent]`);
      throw new Error(`Page did not reach the expected state: ${JSON.stringify(page)}`);
    }
    await delay(50);
  }
  await evaluate("document.fonts.ready.then(() => true)");
}

function targetPoint(selector) {
  return `(() => {
    const group = document.querySelector(${JSON.stringify(selector)});
    for (const path of group.matches("path") ? [group] : group.querySelectorAll("path")) {
      const box = path.getBBox();
      for (let i = 1; i < 20; i++) for (let j = 1; j < 20; j++) {
        const loc = new DOMPoint(box.x + box.width*i/20, box.y + box.height*j/20);
        const p = loc.matrixTransform(path.getScreenCTM());
        const x = Math.round(p.x), y = Math.round(p.y);
        if (path.isPointInFill(loc) && document.elementFromPoint(x, y) === path) {
          return { x, y };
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
const row = name => `[...document.querySelectorAll(".rank-row")].find(
  row => row.querySelector(".rank-name").textContent === ${JSON.stringify(name)})`;
const parkSlope = '.map-land path[data-area-name="Park Slope"]';
const unpricedDetail = `[
  document.querySelector("#area-name").textContent,
  document.querySelector("#area-rent").textContent,
  ...["#area-source", "#source-note", "#compare-toggle", "#show-comparison"].map(selector => document.querySelector(selector).hidden),
  document.querySelector("#area-source").hasAttribute("href"),
]`;
const tightMap = `(() => {
  const map = document.querySelector("#rent-map").getBoundingClientRect();
  const background = document.querySelector(".map-land").getBoundingClientRect();
  const priced = document.querySelector(".map-area").parentNode.getBoundingClientRect();
  return Math.max(background.right, priced.right) - Math.min(background.left, priced.left) >= map.width * .94 &&
    Math.max(background.bottom, priced.bottom) - Math.min(background.top, priced.top) >= map.height * .94;
})()`;
const desktopMapFillsColumn = `(() => {
  const frame = document.querySelector(".map-frame").getBoundingClientRect();
  const section = document.querySelector(".map-section").getBoundingClientRect();
  return section.width >= document.querySelector(".layout").clientWidth * .60 &&
    Math.abs(frame.width - section.width) < 1;
})()`;
const overlappingLabels = `(() => {
  const labels = [...document.querySelectorAll(".map-label text")].map(label => label.getBoundingClientRect()).filter(box => box.width);
  return labels.flatMap((a, i) => labels.slice(i + 1).filter(b =>
    a.right + 1 > b.left && b.right + 1 > a.left && a.bottom + 1 > b.top && b.bottom + 1 > a.top
  ).map(() => i));
})()`;
const scrollToArea = selector => `document.querySelector(${JSON.stringify(selector)})
  .scrollIntoView({ block: 'nearest', behavior: 'instant' })`;

async function screenshot({ send, evaluate }, file, fullMap = false) {
  if (!process.env.SCREENSHOT_DIR) return;
  const clip = fullMap ? await evaluate(`({
    x: 0, y: 0, width: innerWidth,
    height: Math.max(innerHeight, Math.ceil(document.querySelector(".map-frame").getBoundingClientRect().bottom + scrollY) + 72),
    scale: 1
  })`) : undefined;
  const { data } = await send("Page.captureScreenshot", {
    format: "png", captureBeyondViewport: fullMap, clip,
  });
  await writeFile(join(process.env.SCREENSHOT_DIR, file), Buffer.from(data, "base64"));
}

async function shareCard({ send, evaluate }) {
  if (!process.env.SHARE_IMAGE_FILE) return;
  await send("Emulation.setDeviceMetricsOverride", { width: 1200, height: 630, deviceScaleFactor: 1, mobile: false });
  await evaluate(`(() => {
    const map = document.querySelector("#rent-map").cloneNode(true);
    map.querySelector(".highlight").replaceChildren();
    const heading = document.querySelector(".masthead").cloneNode(true);
    const key = document.querySelector(".map-key").cloneNode(true);
    key.querySelector(".map-controls").remove();
    const city = document.querySelector(".city-card").cloneNode(true);
    const style = document.createElement("style");
    style.textContent = \`
      body { height: 630px; display: grid; grid-template-columns: 1.08fr 1fr; padding: 30px; gap: 22px; overflow: hidden; }
      .share-copy { align-self: center; padding-left: 22px; }
      .masthead { padding: 0; text-align: left; }
      .masthead h1 { font-size: 64px; line-height: 1; }
      .masthead .snapshot { margin-block: 16px 22px; }
      .city-card { width: max-content; padding-right: 42px; margin-bottom: 20px; }
      .map-key { display: block; max-width: 490px; }
      #rent-map { width: 100%; height: 570px; border: 1px solid var(--rule); background: var(--water); }
    \`;
    document.head.append(style);
    const copy = document.createElement("div");
    copy.className = "share-copy";
    copy.append(heading, city, key);
    document.body.replaceChildren(copy, map);
    window.scrollTo(0, 0);
  })()`);
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  await writeFile(process.env.SHARE_IMAGE_FILE, Buffer.from(data, "base64"));
}

test("1366px desktop: 68 priced neighborhoods, unpriced area hover and click, and keyboard focus", { timeout: 20000 }, async t => {
  const app = await openBrowser(t);
  await app.send("Runtime.enable");
  await load(app, 1366, 768, false);
  const { send, evaluate } = app;
  assert.equal(await evaluate("document.querySelectorAll('#rank-list > li').length"), 68);
  assert.equal(await evaluate("document.querySelectorAll('#rent-map [role=button]').length"), 68);
  assert.equal(await evaluate("document.querySelectorAll('.map-key li').length"), 5);
  assert.equal(await evaluate("document.querySelector('.map-land').getAttribute('aria-hidden')"), "true");
  assert.equal(await evaluate("document.querySelectorAll('.map-land [tabindex]').length"), 0);
  assert.equal(await evaluate("document.querySelector('#city-rent').textContent"), "$4,769");
  assert.equal(await evaluate("document.querySelector('.rank-name').textContent"), "Flatiron District");
  assert.deepEqual(await evaluate(`[...document.querySelectorAll(".rank-row")].map(
    row => Number(row.querySelector(".rank-rent").textContent.replace(/[^0-9]/g, ""))
  ).map((n, i, a) => !i || n <= a[i]).filter(ok => !ok)`), []);
  assert.equal(await evaluate("document.querySelector('.map-key').getBoundingClientRect().bottom <= innerHeight"), true);
  assert.equal(await evaluate(desktopMapFillsColumn), true);
  assert.equal(await evaluate(tightMap), true);
  assert.deepEqual(await evaluate(overlappingLabels), []);
  const priceSize = await evaluate('parseFloat(getComputedStyle(document.querySelector(".map-label text")).fontSize) * document.querySelector("#rent-map").getScreenCTM().a');
  assert.ok(priceSize >= 11 && priceSize <= 13);
  assert.equal(await evaluate(`(() => {
    const center = name => document.querySelector('.map-area[aria-label^="' + name + ',"]').getBBox();
    const chelsea = center("Chelsea"), bedford = center("Bedford Park");
    return chelsea.y - bedford.y > Math.abs(chelsea.x - bedford.x);
  })()`), true);
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.borough-names text')].map(label => label.textContent)"),
    ["MANHATTAN", "BROOKLYN", "QUEENS", "BRONX"]);
  assert.equal(await evaluate("document.querySelectorAll('.borough-outlines path[d]:not([d=\"\"])').length"), 4);
  assert.equal(await evaluate(`(() => {
    const top = [...document.querySelectorAll(".rank-row")].slice(0, 10);
    return top.every(row => getComputedStyle(document.querySelector('.map-label[data-rent-id="' + row.dataset.rentId + '"]')).display !== "none");
  })()`), true);
  assert.equal(await evaluate("document.querySelectorAll('.map-area[tabindex=\"0\"]').length"), 1);
  assert.equal(await evaluate("document.querySelector('#rank-list').scrollHeight === document.querySelector('#rank-list').clientHeight"), true);

  const greenpoint = '.map-area[aria-label^="Greenpoint,"]';
  await evaluate(scrollToArea(greenpoint));
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...await evaluate(targetPoint(greenpoint)) });
  assert.deepEqual(await evaluate("[document.querySelector('#tooltip-name').textContent, document.querySelector('#tooltip-rent').textContent]"), ["Greenpoint", "$4,650"]);
  await evaluate(scrollToArea(parkSlope));
  const background = await evaluate(targetPoint(parkSlope));
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...background });
  assert.deepEqual(await evaluate(`[
    document.querySelector("#map-tooltip").hidden,
    document.querySelector("#tooltip-name").textContent,
    document.querySelector("#tooltip-rent").textContent,
    document.querySelector("#tooltip-source").hidden,
  ]`), [false, "Park Slope", "No rent data", true]);
  await send("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, ...background });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, ...background });
  assert.equal(await evaluate("document.querySelector('#area-detail').hidden"), false);
  assert.deepEqual(await evaluate(unpricedDetail), ["Park Slope", "No rent data", true, true, true, true, false]);
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape" });
  assert.equal(await evaluate("document.querySelector('#area-detail').hidden"), true);
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab" });
  await evaluate(`document.querySelector(${JSON.stringify(greenpoint)}).focus({ preventScroll: true })`);
  assert.equal(await evaluate("document.querySelector('#map-tooltip').hidden"), true);
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter" });
  assert.deepEqual(await evaluate(detail), [
    "Greenpoint", "$4,650 / month", "https://www.zumper.com/rent-research/new-york-ny/greenpoint", 1,
  ]);
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape" });
  assert.equal(await evaluate(`document.activeElement.matches(${JSON.stringify(greenpoint)} + ':focus-visible')`), true);
  assert.equal(await evaluate("document.querySelector('#area-detail').hidden"), true);
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowLeft" });
  assert.equal(await evaluate(`document.activeElement.matches(${JSON.stringify(`.map-area:not(${greenpoint})`)})`), true);
  await evaluate("document.activeElement.blur(); window.scrollTo(0, 0)");
  await screenshot(app, "v4-1366.png", true);
  await screenshot(app, "after-desktop.png", true);
  await shareCard(app);
  assert.deepEqual(app.exceptions, []);
});

test("390px touch: tap twice, search for unpriced and priced neighborhoods, and return to the ranking", { timeout: 20000 }, async t => {
  const app = await openBrowser(t);
  await app.send("Runtime.enable");
  await load(app, 390, 844, true);
  const { send, evaluate } = app;
  assert.deepEqual(await evaluate("[innerWidth, document.documentElement.scrollWidth]"), [390, 390]);
  assert.equal(await evaluate(tightMap), true);
  assert.equal(await evaluate(`(() => {
    const buttons = document.querySelector(".map-controls").getBoundingClientRect();
    const map = document.querySelector("#rent-map").getBoundingClientRect();
    return buttons.bottom <= map.top && buttons.height >= 44;
  })()`), true);
  async function tap(point) {
    await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
    await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  }
  await evaluate(scrollToArea(parkSlope));
  const unpricedPoint = await evaluate(targetPoint(parkSlope));
  await tap(unpricedPoint);
  assert.equal(await evaluate("document.querySelector('#area-detail').hidden"), false);
  assert.deepEqual(await evaluate(unpricedDetail), ["Park Slope", "No rent data", true, true, true, true, false]);
  await tap(unpricedPoint);
  assert.equal(await evaluate("document.querySelector('#area-detail').hidden"), true);
  await evaluate("window.scrollTo({ top: 0, behavior: 'instant' })");
  const point = await evaluate(targetPoint('.map-area[aria-label^="Chelsea,"]'));
  await tap(point);
  assert.deepEqual(await evaluate(detail), [
    "Chelsea", "$6,200 / month", "https://www.zumper.com/rent-research/new-york-ny/chelsea", 1,
  ]);
  assert.equal(await evaluate("document.querySelector('#area-source').getBoundingClientRect().height >= 44"), true);
  assert.equal(await evaluate("document.querySelector('#source-note').hidden"), false);
  await screenshot(app, "v3-390.png");
  await evaluate(`(() => {
    const map = document.querySelector("#rent-map").getBoundingClientRect();
    const card = document.querySelector("#area-detail").getBoundingClientRect();
    window.scrollBy({ top: map.bottom - card.top + 8, behavior: "instant" });
  })()`);
  await screenshot(app, "after-phone.png");
  await evaluate("window.scrollTo({ top: 0, behavior: 'instant' })");
  await tap(point);
  assert.equal(await evaluate("document.querySelector('#area-detail').hidden"), true);
  await evaluate(`(() => {
    const input = document.querySelector("#search-input");
    input.focus();
    input.value = "Park Slope";
    input.dispatchEvent(new Event("input"));
  })()`);
  assert.match(await evaluate("document.querySelector('#search-results button').textContent"), /^Park SlopeBrooklyn · No rent data$/);
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowDown" });
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter" });
  assert.equal(await evaluate("document.querySelector('#area-detail').hidden"), false);
  assert.deepEqual(await evaluate(unpricedDetail), ["Park Slope", "No rent data", true, true, true, true, false]);
  assert.equal(await evaluate("document.activeElement.id"), "clear-selection");
  assert.equal(await evaluate("document.querySelectorAll('.map-land [tabindex]').length"), 0);
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape" });
  assert.equal(await evaluate("document.querySelector('#area-detail').hidden"), true);
  assert.equal(await evaluate("document.activeElement.id"), "search-input");
  await evaluate(`(() => {
    const input = document.querySelector("#search-input");
    input.value = "Greenpoint";
    input.dispatchEvent(new Event("input"));
  })()`);
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowDown" });
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter" });
  assert.deepEqual((await evaluate(detail)).slice(0, 3), ["Greenpoint", "$4,650 / month", "https://www.zumper.com/rent-research/new-york-ny/greenpoint"]);
  assert.match(await evaluate("document.activeElement.getAttribute('aria-label')"), /^Greenpoint,/);
  await evaluate("document.querySelector('#clear-selection').focus(); document.querySelector('#clear-selection').click()");
  assert.match(await evaluate("document.activeElement.getAttribute('aria-label')"), /^Greenpoint,/);
  await evaluate(`(${row("Williamsburg")}).focus(); (${row("Williamsburg")}).click()`);
  assert.match(await evaluate("document.activeElement.getAttribute('aria-label')"), /^Williamsburg,/);
  assert.deepEqual(await evaluate(detail), [
    "Williamsburg", "$4,850 / month", "https://www.zumper.com/rent-research/new-york-ny/williamsburg", 2,
  ]);
  await evaluate("document.querySelector('#back-to-list').click()");
  assert.equal(await evaluate(`document.activeElement === (${row("Williamsburg")})`), true);
  assert.equal(await evaluate("document.querySelector('#area-detail').hidden"), true);
  await evaluate("window.scrollTo({ top: 0, behavior: 'instant' })");
  const center = await evaluate(`(() => {
    const map = document.querySelector("#rent-map").getBoundingClientRect();
    return { x: map.left + map.width / 2, y: map.top + map.height / 2 };
  })()`);
  const pinch = distance => [1, 2].map(id => ({ id, x: center.x + (id === 1 ? -distance : distance), y: center.y }));
  await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: pinch(35) });
  await send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: pinch(72) });
  await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  assert.equal(await evaluate("document.querySelector('#map-frame').classList.contains('is-zoomed')"), true);
  assert.deepEqual(app.exceptions, []);
});

test("2560px and 320px: map labels do not overlap and the legend reflows", { timeout: 20000 }, async t => {
  const app = await openBrowser(t);
  for (const [width, height] of [[2560, 1440], [320, 667]]) {
    await load(app, width, height, width === 320);
    const [content, viewport] = await app.evaluate("[document.documentElement.scrollWidth, document.documentElement.clientWidth]");
    assert.equal(content, viewport);
    assert.deepEqual(await app.evaluate(overlappingLabels), []);
    const labelSize = `parseFloat(getComputedStyle(document.querySelector(".map-label text")).fontSize) * document.querySelector("#rent-map").getScreenCTM().a`;
    const size = await app.evaluate(labelSize);
    assert.ok(width === 320 ? size >= 7.5 && size <= 8 : size >= 11 && size <= 13);
    if (width === 2560) {
      assert.equal(await app.evaluate(desktopMapFillsColumn), true);
      assert.equal(await app.evaluate(tightMap), true);
      await screenshot(app, "v4-2560.png", true);
    } else {
      await screenshot(app, "v3-320.png");
    }
  }
});

test("static numbers survive a geometry failure; the error announces and retry works", { timeout: 20000 }, async t => {
  const app = await openBrowser(t);
  let paused;
  app.events.set("Fetch.requestPaused", ({ requestId }) => { paused = requestId; });
  await app.send("Fetch.enable", { patterns: [{ urlPattern: "*/data/map.json" }] });
  await load(app, 1366, 768, false, "document.querySelectorAll('.rank-row').length === 68");
  assert.equal(await app.evaluate("document.querySelector('#city-rent').textContent"), "$4,769");
  assert.match(await app.evaluate("document.querySelector('#map-status').textContent"), /^Loading/);
  while (!paused) await delay(20);
  await app.send("Fetch.fulfillRequest", { requestId: paused, responseCode: 503 });
  while (!(await app.evaluate("!document.querySelector('#map-recovery').hidden"))) await delay(20);
  assert.equal(await app.evaluate("document.querySelector('#map-status').getAttribute('role')"), "status");
  assert.equal(await app.evaluate("document.querySelectorAll('.rank-row').length"), 68);
  assert.equal(await app.evaluate("document.querySelector('#map-recovery a').getAttribute('href')"), "./data/rents.csv");
  await app.send("Fetch.disable");
  await app.evaluate("document.querySelector('#retry-map').click()");
  while (!(await app.evaluate("document.querySelectorAll('.map-label').length === 68"))) await delay(20);
  assert.equal(await app.evaluate("document.activeElement.id"), "search-input");
});

test("renters can keep a pin during hover, compare three rents, set a budget and navigate the map", { timeout: 20000 }, async t => {
  const app = await openBrowser(t);
  await app.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await load(app, 1366, 768, false);
  const { send, evaluate } = app;
  await evaluate(`(async () => {
    for (const name of ["Chelsea", "Williamsburg", "Fort Greene"]) {
      const row = [...document.querySelectorAll(".rank-row")].find(row => row.querySelector(".rank-name").textContent === name);
      row.click();
      document.querySelector("#compare-toggle").click();
    }
  })()`);
  assert.deepEqual(await evaluate("[...document.querySelectorAll('#compare-list strong')].map(x => x.textContent)"), [
    "Chelsea · $6,200", "Williamsburg · $4,850", "Fort Greene · $4,700",
  ]);
  assert.deepEqual(await evaluate("[...document.querySelectorAll('#compare-list small')].map(x => x.textContent)"), [
    "Manhattan · +$1,500 vs. lowest", "Brooklyn · +$150 vs. lowest", "Brooklyn · lowest in comparison",
  ]);
  const greenpoint = '.map-area[aria-label^="Greenpoint,"]';
  await evaluate(scrollToArea(greenpoint));
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...await evaluate(targetPoint(greenpoint)) });
  assert.equal(await evaluate("document.querySelector('#tooltip-name').textContent"), "Greenpoint");
  assert.equal(await evaluate("document.querySelector('#area-name').textContent"), "Fort Greene");
  assert.equal(await evaluate("document.querySelector('#area-source').textContent"), "Zumper (choose 1 bed) ↗");
  assert.match(await evaluate("document.querySelector('#area-sample').textContent"), /^32 listings/);
  await evaluate(`(() => {
    const budget = document.querySelector("#budget");
    budget.value = "3000";
    budget.dispatchEvent(new Event("input"));
  })()`);
  assert.equal(await evaluate("document.querySelector('#budget-result').textContent"), "36 of 68 at or under $3,000");
  assert.equal(await evaluate("document.querySelectorAll('.map-area.over-budget').length"), 32);
  const original = await evaluate("document.querySelector('#rent-map').getAttribute('viewBox')");
  await evaluate("document.querySelector('#zoom-in').click(); document.querySelector('#zoom-in').click()");
  assert.notEqual(await evaluate("document.querySelector('#rent-map').getAttribute('viewBox')"), original);
  assert.equal(await evaluate("document.querySelector('#rent-map').classList.contains('show-neighborhood-labels')"), true);
  const start = await evaluate(`(() => {
    const box = document.querySelector("#rent-map").getBoundingClientRect();
    return { x: box.left + box.width / 2, y: (Math.max(0, box.top) + Math.min(innerHeight, box.bottom)) / 2 };
  })()`);
  const zoomed = await evaluate("document.querySelector('#rent-map').getAttribute('viewBox')");
  await send("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", buttons: 1, clickCount: 1, ...start });
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", buttons: 1, x: start.x + 45, y: start.y + 30 });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, x: start.x + 45, y: start.y + 30 });
  assert.notEqual(await evaluate("document.querySelector('#rent-map').getAttribute('viewBox')"), zoomed);
  await evaluate("document.querySelector('#zoom-reset').click()");
  assert.equal(await evaluate("document.querySelector('#rent-map').getAttribute('viewBox')"), original);
  await send("Input.dispatchMouseEvent", { type: "mouseWheel", deltaX: 0, deltaY: -160, modifiers: 2, ...start });
  assert.notEqual(await evaluate("document.querySelector('#rent-map').getAttribute('viewBox')"), original);
});
