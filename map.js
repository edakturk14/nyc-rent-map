import { addMapNavigation } from "./map-navigation.js";

const $ = selector => document.querySelector(selector);
const map = $("#rent-map");
const frame = $("#map-frame");
const details = $("#area-detail");
const clear = $("#clear-selection");
const back = $("#back-to-list");
const source = $("#area-source");
const tooltip = $("#map-tooltip");
const search = $("#neighborhood-search");
const query = $("#search-input");
const results = $("#search-results");
const status = $("#map-status");
const recovery = $("#map-recovery");
const retry = $("#retry-map");
const compareToggle = $("#compare-toggle");
const showComparison = $("#show-comparison");
const budget = $("#budget");
const dollars = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});
const svgNamespace = "http://www.w3.org/2000/svg";

function svg(name, attributes = {}) {
  const node = document.createElementNS(svgNamespace, name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  return node;
}

function span(text, tag = "span") {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function normalize(text) {
  return text.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]/g, "");
}

function buildMap({ areas, boroughs, width, height, labels }) {
  map.setAttribute("viewBox", `0 0 ${width} ${height}`);
  map.style.aspectRatio = `${width} / ${height}`;
  frame.style.setProperty("--map-ratio", width / height);
  const fitDesktopLabels = () => {
    if (map.clientWidth) map.style.setProperty("--desktop-rent-label-size", `${12 * width / map.clientWidth}px`);
  };
  fitDesktopLabels();
  new ResizeObserver(fitDesktopLabels).observe(map);
  const defs = svg("defs");
  const pattern = svg("pattern", { id: "missing-hatch", width: 8, height: 8, patternUnits: "userSpaceOnUse", patternTransform: "rotate(32)" });
  pattern.append(
    svg("rect", { width: 8, height: 8, fill: "var(--missing)" }),
    svg("path", { d: "M0,0V8", stroke: "var(--hatch)", "stroke-width": .75 }),
  );
  defs.append(pattern);
  const areaLayer = svg("g");
  const boroughOutlines = svg("g", { class: "borough-outlines", "aria-hidden": "true" });
  const boroughNames = svg("g", { class: "borough-names", "aria-hidden": "true" });
  for (const [name, x, y, angle, d] of boroughs) {
    boroughOutlines.append(svg("path", { d }));
    const label = svg("text", { transform: `translate(${x} ${y}) rotate(${angle})` });
    label.textContent = name.toUpperCase();
    boroughNames.append(label);
  }
  const outline = svg("g", { class: "highlight", "aria-hidden": "true" });
  const compareOutlines = svg("g", { class: "compare-outlines", "aria-hidden": "true" });
  const lineLayer = svg("g", { class: "leader-lines", "aria-hidden": "true" });
  const labelLayer = svg("g", { class: "map-labels", "aria-hidden": "true" });
  const rows = [...document.querySelectorAll(".rank-row")];
  const mapped = [];
  const keys = new Map();
  const selections = new Set();
  const compare = [];
  const labelNodes = [];
  let navigation;
  let pinned = null;
  let keyboardFocus = null;
  let hover = null;
  let tabStop = null;
  let keyboardMode = false;
  let returnRow = null;
  let matches = [];

  for (const row of rows) {
    mapped[Number(row.dataset.rentId)] = {
      name: row.querySelector(".rank-name").textContent,
      borough: row.querySelector(".rank-borough").textContent,
      rent: Number(row.dataset.rent),
      listings: Number(row.dataset.listings),
      url: row.dataset.source,
      bucket: row.dataset.bucket,
      paths: [],
      row,
    };
  }

  function price(selection) {
    return selection.rent == null ? "No data" : dollars.format(selection.rent);
  }

  function render() {
    const card = pinned ?? keyboardFocus;
    const active = pinned ?? keyboardFocus ?? hover;
    outline.replaceChildren();
    if (active) {
      for (const className of ["halo", "outline"]) {
        for (const path of active.paths) outline.append(svg("path", { d: path, class: className }));
      }
    }
    details.hidden = !card;
    back.hidden = card !== pinned || !returnRow;
    if (card) {
      $("#area-context").textContent = card.borough;
      $("#area-name").textContent = card.name;
      $("#area-rent").textContent = card.rent == null ? price(card) : `${price(card)} / month`;
      source.hidden = !card.url;
      $("#source-note").hidden = !card.url;
      const sample = $("#area-sample");
      sample.hidden = card.rent == null;
      sample.textContent = card.rent == null ? "" : `${card.listings.toLocaleString("en-US")} listings · approximate boundary`;
      if (card.url) source.href = card.url;
      else source.removeAttribute("href");
      const inCompare = compare.includes(card);
      compareToggle.hidden = !pinned || card.rent == null;
      compareToggle.disabled = !inCompare && compare.length >= 3;
      compareToggle.textContent = inCompare ? "Remove from compare" : compareToggle.disabled ? "Compare full (3)" : "Add to compare";
      showComparison.hidden = compare.length === 0;
      showComparison.textContent = `View compare (${compare.length})`;
    }
  }

  new ResizeObserver(() => {
    if (!details.hidden) document.documentElement.style.setProperty("--sheet-space", `${details.offsetHeight + 26}px`);
  }).observe(details);

  function renderComparison() {
    const list = $("#compare-list");
    compareOutlines.replaceChildren();
    list.replaceChildren();
    $("#comparison").hidden = compare.length === 0;
    const lowest = Math.min(...compare.map(selection => selection.rent));
    for (const [i, selection] of compare.entries()) {
      const marker = `compare-${i}`;
      for (const d of selection.paths) compareOutlines.append(svg("path", { d, class: marker }));
      const item = document.createElement("li");
      item.className = marker;
      const amount = span(`${selection.name} · ${price(selection)}`, "strong");
      const gap = selection.rent - lowest;
      const note = span(compare.length > 1
        ? `${selection.borough} · ${gap === 0 ? "lowest in comparison" : `+${dollars.format(gap)} vs. lowest`}`
        : selection.borough, "small");
      const text = span("");
      text.append(amount, note);
      const remove = document.createElement("button");
      remove.className = "text-button";
      remove.type = "button";
      remove.textContent = "Remove";
      remove.setAttribute("aria-label", `Remove ${selection.name} from comparison`);
      remove.addEventListener("click", () => {
        compare.splice(compare.indexOf(selection), 1);
        renderComparison();
        if (compare.length) $("#compare-heading").focus({ preventScroll: true });
        else $("#rank-heading").focus({ preventScroll: true });
      });
      item.append(text, remove);
      list.append(item);
    }
    render();
  }

  compareToggle.addEventListener("click", () => {
    if (!pinned || pinned.rent == null) return;
    const index = compare.indexOf(pinned);
    if (index >= 0) compare.splice(index, 1);
    else if (compare.length < 3) compare.push(pinned);
    renderComparison();
  });
  showComparison.addEventListener("click", () => {
    $("#compare-heading").focus({ preventScroll: true });
    $("#comparison").scrollIntoView({ block: "start" });
  });

  budget.addEventListener("input", () => {
    const limit = budget.value === "" || !Number.isFinite(budget.valueAsNumber) ? null : Math.max(0, budget.valueAsNumber);
    let within = 0;
    for (const selection of mapped) {
      const over = limit !== null && selection.rent > limit;
      if (!over) within += 1;
      selection.shape.classList.toggle("over-budget", over);
      selection.label.classList.toggle("over-budget", over);
      selection.leader?.classList.toggle("over-budget", over);
    }
    $("#budget-result").textContent = limit === null
      ? `All ${mapped.length} neighborhoods with published rents`
      : `${within} of ${mapped.length} at or under ${dollars.format(limit)}`;
  });

  function setPinned(selection, row = null) {
    if (pinned) {
      pinned.shape.setAttribute("aria-pressed", "false");
      pinned.row?.setAttribute("aria-pressed", "false");
    }
    pinned = selection;
    returnRow = row;
    if (pinned) {
      pinned.shape.setAttribute("aria-pressed", "true");
      pinned.row?.setAttribute("aria-pressed", "true");
    }
    render();
  }

  function updateTabStop(selection) {
    if (tabStop) tabStop.shape.setAttribute("tabindex", "-1");
    tabStop = selection;
    tabStop.shape.setAttribute("tabindex", "0");
  }

  function makeVisible(selection, always = false) {
    navigation?.reveal(selection.shape);
    const box = selection.shape.getBoundingClientRect();
    const bottom = details.hidden ? innerHeight : details.getBoundingClientRect().top;
    const center = (box.top + box.bottom) / 2;
    if (always || center < 44 || center > bottom - 16) {
      const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
      window.scrollTo({ top: scrollY + center - Math.max(55, bottom * .48), behavior: always && !reduced ? "smooth" : "instant" });
    }
  }

  function activate(selection, row = null, reveal = false) {
    const previous = pinned;
    hover = null;
    tooltip.hidden = true;
    if (previous === selection) {
      keyboardFocus = null;
      setPinned(null);
      return;
    }
    if (!keyboardMode) keyboardFocus = null;
    setPinned(selection, row);
    if (reveal) {
      updateTabStop(selection);
      selection.shape.focus({ preventScroll: true });
      makeVisible(selection, true);
    }
  }

  function clearSelection() {
    const restore = details.contains(document.activeElement) ? pinned ?? keyboardFocus : null;
    if (restore) {
      updateTabStop(restore);
      restore.shape.focus({ preventScroll: true });
    }
    keyboardFocus = null;
    hover = null;
    tooltip.hidden = true;
    setPinned(null);
    if (restore) makeVisible(restore);
  }

  function moveTooltip(selection, event) {
    if (!selection || (keyboardFocus && !pinned)) {
      tooltip.hidden = true;
      return;
    }
    $("#tooltip-name").textContent = selection.name;
    $("#tooltip-rent").textContent = price(selection);
    $("#tooltip-source").hidden = !selection.url;
    $("#tooltip-source").textContent = selection.url ? "Zumper · click to see source" : "";
    tooltip.hidden = false;
    const bounds = frame.getBoundingClientRect();
    const maxLeft = bounds.width - tooltip.offsetWidth - 8;
    const x = event.clientX - bounds.left;
    const y = event.clientY - bounds.top;
    const above = y - tooltip.offsetHeight - 12;
    const top = above >= 8 ? above : y + 12;
    tooltip.style.left = `${Math.max(8, Math.min(x + 12, maxLeft))}px`;
    tooltip.style.top = `${Math.max(8, Math.min(top, bounds.height - tooltip.offsetHeight - 8))}px`;
  }

  for (const area of areas) {
    const selection = area.rentId === null ? { ...area, paths: [] } : mapped[area.rentId];
    if (!selection.shape) {
      const color = selection.bucket ?? (area.muted ? "park" : "bucket-missing");
      const shape = svg("g", {
        class: `map-area ${color}`,
        role: "button",
        "aria-label": `${selection.name}, ${selection.borough}: ${price(selection)}`,
        "aria-pressed": "false",
        tabindex: "-1",
      });
      selection.shape = shape;
      areaLayer.append(shape);
      keys.set(shape, selection);
      selections.add(selection);
    }
    selection.paths.push(area.path);
    selection.shape.append(svg("path", { d: area.path }));
    (selection.aliases ??= new Set()).add(area.name);
  }
  updateTabStop(mapped[Number(rows[0].dataset.rentId)]);

  for (const [i, [x, y, anchorX, anchorY, overview]] of labels.entries()) {
    const selection = mapped[i];
    const distance = Math.hypot(x - anchorX, y - anchorY);
    if (overview && distance >= 8) {
      const line = svg("line", { x1: anchorX, y1: anchorY, x2: x, y2: y });
      selection.leader = line;
      lineLayer.append(line);
    }
    const label = svg("g", { class: overview ? "map-label" : "map-label zoom-only", "data-rent-id": i });
    const text = svg("text", { x: 0, y: 0 });
    text.textContent = `$${(Math.floor((selection.rent + 50) / 100) / 10).toFixed(1)}k`;
    label.append(text);
    const target = svg("rect", { x: -23, y: -11, width: 46, height: 22 });
    label.append(target);
    labelLayer.append(label);
    keys.set(label, selection);
    selection.label = label;
    labelNodes.push({ label, x, y });
  }
  map.append(defs, areaLayer, boroughOutlines, boroughNames, lineLayer, compareOutlines, outline, labelLayer);
  navigation = addMapNavigation(map, frame, width, height, scale => {
    for (const { label, x, y } of labelNodes) label.setAttribute("transform", `translate(${x} ${y}) scale(${1 / scale})`);
    hover = null;
    tooltip.hidden = true;
    render();
  });

  function getSelection(target) {
    return target instanceof Element ? keys.get(target.closest(".map-area, .map-label")) ?? null : null;
  }

  function hitTest(event) {
    const target = getSelection(event.target);
    if (event.pointerType !== "touch" || event.target.closest(".map-label")) return target;
    const rect = event.target.closest(".map-area path")?.getBoundingClientRect();
    if (target && (target.rent != null || Math.min(rect?.width ?? 0, rect?.height ?? 0) >= 14)) return target;
    for (const radius of [3, 6]) {
      for (let angle = 0; angle < 2 * Math.PI; angle += Math.PI / 4) {
        const candidate = getSelection(document.elementFromPoint(
          event.clientX + radius * Math.cos(angle), event.clientY + radius * Math.sin(angle),
        ));
        if (candidate?.rent != null) return candidate;
      }
    }
    return target;
  }

  map.addEventListener("pointermove", event => {
    if (event.pointerType === "touch" || navigation.dragging()) return;
    const next = getSelection(event.target);
    if (next !== hover) {
      hover = next;
      render();
    }
    moveTooltip(next, event);
  });
  map.addEventListener("pointerleave", () => {
    hover = null;
    tooltip.hidden = true;
    render();
  });
  map.addEventListener("click", event => {
    if (navigation.suppressClick()) return;
    const selection = hitTest(event);
    if (selection) activate(selection);
  });
  document.addEventListener("pointerdown", () => { keyboardMode = false; }, true);
  document.addEventListener("keydown", () => { keyboardMode = true; }, true);
  map.addEventListener("focusin", event => {
    const selection = getSelection(event.target);
    if (!selection) return;
    updateTabStop(selection);
    if (keyboardMode || event.target.matches(":focus-visible")) {
      keyboardFocus = selection;
      tooltip.hidden = true;
      render();
      makeVisible(selection);
    }
  });
  for (const region of [map, details]) {
    region.addEventListener("focusout", event => {
      if (map.contains(event.relatedTarget) || details.contains(event.relatedTarget)) return;
      keyboardFocus = null;
      render();
    });
  }
  map.addEventListener("keydown", event => {
    const selection = getSelection(event.target);
    if (!selection) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      activate(selection);
      return;
    }
    const direction = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[event.key];
    if (!direction) return;
    event.preventDefault();
    const from = selection.shape.getBBox();
    let minimum = Infinity;
    let next = null;
    for (const candidate of selections) {
      if (candidate === selection) continue;
      const to = candidate.shape.getBBox();
      const dx = to.x + to.width / 2 - from.x - from.width / 2;
      const dy = to.y + to.height / 2 - from.y - from.height / 2;
      const [u, v] = direction;
      const parallel = dx * u + dy * v;
      const perpendicular = Math.abs(dx * v - dy * u);
      if (parallel <= 0) continue;
      const score = parallel + perpendicular * 2 + perpendicular * perpendicular / parallel;
      if (score < minimum) {
        minimum = score;
        next = candidate;
      }
    }
    if (next) next.shape.focus({ preventScroll: true });
  });

  clear.addEventListener("click", clearSelection);
  back.addEventListener("click", () => {
    const row = returnRow;
    if (!row) return;
    keyboardFocus = null;
    hover = null;
    row.focus({ preventScroll: true });
    setPinned(null);
    row.scrollIntoView({ block: "center" });
  });
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && !event.defaultPrevented && (pinned || keyboardFocus || hover)) {
      event.preventDefault();
      clearSelection();
    }
  });
  for (const selection of mapped) {
    selection.row.disabled = false;
    selection.row.addEventListener("click", () => activate(selection, selection.row, true));
  }

  const abbreviations = { williamsburg: ["wburg"], bedstuy: ["bedfordstuyvesant"] };
  const catalog = [...selections].map(selection => ({
    selection,
    terms: [...new Set([selection.name, ...selection.aliases])].map(normalize)
      .concat(abbreviations[normalize(selection.name)] ?? []),
  }));
  function closeSearch() {
    results.hidden = true;
  }
  function selectSearch(selection) {
    query.value = selection.name;
    closeSearch();
    activate(selection, null, true);
  }
  function showResults() {
    const term = normalize(query.value);
    matches = [];
    if (!term) {
      closeSearch();
      return;
    }
    const scores = catalog.map(({ selection, terms }) => ({
      selection,
      score: Math.min(...terms.map(name => name === term ? 0 : name.startsWith(term) ? 1 : name.includes(term) ? 2 : 3)),
    }));
    matches = scores.filter(entry => entry.score < 3)
      .sort((a, b) => a.score - b.score || a.selection.name.localeCompare(b.selection.name))
      .slice(0, 6).map(entry => entry.selection);
    results.replaceChildren();
    if (!matches.length) {
      const message = span("No matching neighborhood in the four mapped boroughs.", "p");
      message.setAttribute("role", "status");
      results.append(message);
    }
    for (const selection of matches) {
      const button = document.createElement("button");
      button.type = "button";
      button.append(span(selection.name), span(`${selection.borough} · ${price(selection)}`, "small"));
      button.addEventListener("click", () => selectSearch(selection));
      results.append(button);
    }
    results.hidden = false;
  }

  query.addEventListener("input", showResults);
  query.addEventListener("focus", showResults);
  search.addEventListener("submit", event => {
    event.preventDefault();
    showResults();
    if (matches[0]) selectSearch(matches[0]);
  });
  search.addEventListener("focusout", event => {
    if (!search.contains(event.relatedTarget)) closeSearch();
  });
  search.addEventListener("keydown", event => {
    if (event.key === "Escape" && !results.hidden) {
      event.preventDefault();
      query.focus();
      closeSearch();
    }
    if (event.key === "Enter" && results.contains(event.target)) {
      const index = [...results.querySelectorAll("button")].indexOf(event.target);
      if (matches[index]) {
        event.preventDefault();
        selectSearch(matches[index]);
      }
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    if (results.hidden) showResults();
    const buttons = [...results.querySelectorAll("button")];
    if (!buttons.length) return;
    event.preventDefault();
    const index = buttons.indexOf(document.activeElement);
    const next = event.key === "ArrowDown" ? index + 1 : index - 1;
    if (next < 0) query.focus();
    else buttons[Math.min(next, buttons.length - 1)].focus();
  });
  query.disabled = false;
  $("#search-button").disabled = false;
  budget.disabled = false;
  render();
}

async function loadMap() {
  status.textContent = "Loading neighborhood map…";
  recovery.hidden = true;
  try {
    const response = await fetch("./data/map.json", { cache: "no-cache" });
    if (!response.ok) throw new Error(`Map data: ${response.status}`);
    buildMap(await response.json());
    status.textContent = "Neighborhood map ready.";
    status.classList.add("sr-only");
  } catch (error) {
    status.textContent = "Couldn’t load the neighborhood map. Rents are still available in the ranking and CSV.";
    recovery.hidden = false;
    console.error(error);
  }
}

retry.addEventListener("click", async () => {
  await loadMap();
  if (recovery.hidden) query.focus();
  else retry.focus();
});
loadMap();
