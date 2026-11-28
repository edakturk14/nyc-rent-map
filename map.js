const map = document.querySelector("#rent-map");
const rankList = document.querySelector("#rank-list");
const clearButton = document.querySelector("#clear-selection");
const areaContext = document.querySelector("#area-context");
const areaName = document.querySelector("#area-name");
const areaValue = document.querySelector("#area-value");
const areaRent = document.querySelector("#area-rent");
const areaSource = document.querySelector("#area-source");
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

function span(className, text) {
  const node = document.createElement("span");
  node.className = className;
  node.textContent = text;
  return node;
}

function bucket(rent) {
  const index = [3000, 4000, 4500, 5000].findIndex(limit => rent < limit);
  return `bucket-${index === -1 ? 4 : index}`;
}

function buildMap({ areas, rents, city, width, height, labelOrder }) {
  const cityRent = document.querySelector("#city-rent");
  cityRent.textContent = dollars.format(city.rent);
  cityRent.href = city.url;
  map.setAttribute("viewBox", `0 0 ${width} ${height}`);

  const areaLayer = svg("g");
  const highlight = svg("g", { class: "highlight", "aria-hidden": "true" });
  const labels = svg("g", { class: "map-labels", "aria-hidden": "true" });
  const mapped = rents.map(rent => ({ ...rent, paths: [] }));
  const keys = new Map();
  let pinned = null;
  let hovered = null;
  let focused = null;

  function render() {
    const active = hovered ?? focused ?? pinned;
    highlight.replaceChildren();
    if (active) {
      for (const className of ["halo", "outline"]) {
        for (const path of active.paths) highlight.append(svg("path", { d: path, class: className }));
      }
    }
    areaContext.textContent = active?.borough ?? "On the map";
    areaName.textContent = active?.name ?? "Hover or tap a neighborhood";
    areaValue.hidden = !active;
    areaRent.textContent = active?.rent == null ? "Too few" : dollars.format(active.rent);
    areaSource.hidden = !active?.url;
    if (active?.url) areaSource.href = active.url;
    else areaSource.removeAttribute("href");
    clearButton.hidden = pinned === null;
  }

  function pin(selection) {
    if (pinned) {
      pinned.shape.setAttribute("aria-pressed", "false");
      pinned.row?.setAttribute("aria-pressed", "false");
    }
    pinned = pinned === selection ? null : selection;
    if (pinned) {
      pinned.shape.setAttribute("aria-pressed", "true");
      pinned.row?.setAttribute("aria-pressed", "true");
    }
    render();
  }

  for (const area of areas) {
    const selection = area.rentId === null ? { ...area, paths: [] } : mapped[area.rentId];
    const muted = area.muted && selection.rent == null;
    if (!selection.shape) {
      const color = muted ? "park" : selection.rent == null ? "bucket-missing" : bucket(selection.rent);
      const shape = svg("g", { class: `map-area ${color}` });
      selection.shape = shape;
      areaLayer.append(shape);
      if (!muted) {
        const value = selection.rent == null ? "Too few listings" : dollars.format(selection.rent);
        shape.setAttribute("role", "button");
        shape.setAttribute("aria-label", `${selection.name}, ${selection.borough}: ${value}`);
        shape.setAttribute("aria-pressed", "false");
        shape.setAttribute("tabindex", selection.rent == null ? "-1" : "0");
        keys.set(shape, selection);
      } else {
        shape.setAttribute("aria-hidden", "true");
      }
    }
    selection.paths.push(area.path);
    selection.shape.append(svg("path", { d: area.path }));
  }

  function getSelection(target) {
    return target instanceof Element ? keys.get(target.closest(".map-area")) ?? null : null;
  }

  areaLayer.addEventListener("pointerover", event => {
    if (event.pointerType === "touch") return;
    const next = getSelection(event.target);
    if (next !== hovered) {
      hovered = next;
      render();
    }
  });
  areaLayer.addEventListener("pointerout", event => {
    if (event.pointerType === "touch") return;
    const next = getSelection(event.relatedTarget);
    if (next !== hovered) {
      hovered = next;
      render();
    }
  });
  areaLayer.addEventListener("focusin", event => {
    focused = getSelection(event.target);
    render();
  });
  areaLayer.addEventListener("focusout", () => {
    focused = null;
    render();
  });
  areaLayer.addEventListener("click", event => {
    const selection = getSelection(event.target);
    if (selection) pin(selection);
  });
  areaLayer.addEventListener("keydown", event => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const selection = getSelection(event.target);
    if (selection) {
      event.preventDefault();
      pin(selection);
    }
  });
  function clearSelection() {
    hovered = null;
    focused = null;
    pin(null);
  }
  clearButton.addEventListener("click", clearSelection);
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && pinned) clearSelection();
  });

  mapped
    .slice()
    .sort((a, b) => a.rent - b.rent || a.name.localeCompare(b.name))
    .forEach((selection, index) => {
      const item = document.createElement("li");
      const row = document.createElement("button");
      row.type = "button";
      row.className = "rank-row";
      row.setAttribute("aria-pressed", "false");
      const rank = span("rank-number", String(index + 1).padStart(2, "0"));
      const text = document.createElement("span");
      text.append(span("rank-name", selection.name), span("rank-borough", selection.borough));
      row.append(rank, text, span(`rank-rent ${bucket(selection.rent)}`, dollars.format(selection.rent)));
      row.addEventListener("click", () => {
        hovered = null;
        focused = null;
        pin(selection);
        const detail = document.querySelector("#area-detail");
        if (pinned && detail.getBoundingClientRect().top < 0) {
          const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
          document.querySelector("#explore").scrollIntoView({ behavior: reduced ? "instant" : "smooth" });
        }
      });
      selection.row = row;
      item.append(row);
      rankList.append(item);
    });

  const anchors = [];
  for (const id of labelOrder) {
    const { anchor: [x, y], rent } = mapped[id];
    if (anchors.some(([ax, ay]) => Math.abs(ax - x) < 36 && Math.abs(ay - y) < 13)) continue;
    anchors.push([x, y]);
    const label = svg("text", { x, y });
    label.textContent = `$${rent / 1000}k`;
    labels.append(label);
  }
  map.append(areaLayer, highlight, labels);
  render();
}

try {
  const response = await fetch("./data/map.json");
  if (!response.ok) throw new Error(`Map data: ${response.status}`);
  buildMap(await response.json());
} catch (error) {
  areaName.textContent = "Couldn’t load the map. Try refreshing the page.";
  console.error(error);
}
