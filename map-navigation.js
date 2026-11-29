export function addMapNavigation(map, frame, width, height, updateLabels) {
  const zoomIn = document.querySelector("#zoom-in");
  const zoomOut = document.querySelector("#zoom-out");
  const reset = document.querySelector("#zoom-reset");
  const pointers = new Map();
  let scale = 1;
  let left = 0;
  let top = 0;
  let initial = null;
  let suppressUntil = 0;
  const cap = (n, low, high) => Math.min(high, Math.max(low, n));

  function draw(nextScale, x, y) {
    scale = cap(nextScale, 1, 6);
    const w = width / scale;
    const h = height / scale;
    left = cap(x, 0, width - w);
    top = cap(y, 0, height - h);
    map.setAttribute("viewBox", `${left} ${top} ${w} ${h}`);
    frame.classList.toggle("is-zoomed", scale > 1);
    map.classList.toggle("show-neighborhood-labels", scale >= 2);
    zoomIn.disabled = scale >= 6;
    zoomOut.disabled = reset.disabled = scale === 1;
    updateLabels(scale);
  }

  function position(x, y) {
    return new DOMPoint(x, y).matrixTransform(map.getScreenCTM().inverse());
  }

  function zoom(factor, point = { x: left + width / (2 * scale), y: top + height / (2 * scale) }) {
    const next = cap(scale * factor, 1, 6);
    draw(next, point.x - (point.x - left) * scale / next, point.y - (point.y - top) * scale / next);
  }

  function control(button, apply) {
    button.addEventListener("click", () => {
      apply();
      if (button.disabled && document.activeElement === button) {
        (button === zoomIn ? zoomOut : zoomIn).focus({ preventScroll: true });
      }
    });
  }
  control(zoomIn, () => zoom(1.6));
  control(zoomOut, () => zoom(1 / 1.6));
  control(reset, () => draw(1, 0, 0));
  map.addEventListener("wheel", event => {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    zoom(Math.exp(-event.deltaY * .004), position(event.clientX, event.clientY));
  }, { passive: false });

  function gesture() {
    const [a, b] = pointers.values();
    return b ? {
      x: (a.x + b.x) / 2,
      y: (a.y + b.y) / 2,
      distance: Math.hypot(a.x - b.x, a.y - b.y),
    } : { ...a, distance: 0 };
  }

  function startGesture() {
    const { x, y, distance } = gesture();
    initial = { x, y, distance, scale, units: 1 / map.getScreenCTM().a, anchor: position(x, y) };
  }

  map.addEventListener("pointerdown", event => {
    if (event.button !== 0 || pointers.size >= 2) return;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    startGesture();
  });
  map.addEventListener("pointermove", event => {
    if (!pointers.has(event.pointerId)) return;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const { x, y, distance } = gesture();
    if (!initial || (!distance && scale === 1)) return;
    const dx = x - initial.x;
    const dy = y - initial.y;
    if (!frame.classList.contains("is-dragging") && Math.max(Math.hypot(dx, dy), Math.abs(distance - initial.distance)) < 5) return;
    frame.classList.add("is-dragging");
    for (const id of pointers.keys()) {
      if (!map.hasPointerCapture(id)) map.setPointerCapture(id);
    }
    const next = distance && initial.distance ? cap(initial.scale * distance / initial.distance, 1, 6) : initial.scale;
    const anchor = position(initial.x, initial.y);
    const nextUnits = initial.units * initial.scale / next;
    draw(next, initial.anchor.x - dx * nextUnits - (anchor.x - left) * scale / next,
      initial.anchor.y - dy * nextUnits - (anchor.y - top) * scale / next);
    suppressUntil = performance.now() + 300;
  });
  function endGesture(event) {
    if (!pointers.delete(event.pointerId)) return;
    if (pointers.size) startGesture();
    else {
      if (frame.classList.contains("is-dragging")) suppressUntil = performance.now() + 300;
      frame.classList.remove("is-dragging");
      initial = null;
    }
  }
  for (const name of ["pointerup", "pointercancel", "lostpointercapture"]) {
    map.addEventListener(name, endGesture);
  }
  document.addEventListener("pointerup", endGesture);
  draw(1, 0, 0);
  return {
    dragging: () => frame.classList.contains("is-dragging"),
    suppressClick: () => performance.now() < suppressUntil,
    reveal(shape) {
      if (scale === 1) return;
      const b = shape.getBBox();
      const x = b.x + b.width / 2;
      const y = b.y + b.height / 2;
      const w = width / scale, h = height / scale;
      if (x < left || x > left + w || y < top || y > top + h) draw(scale, x - w / 2, y - h / 2);
    },
  };
}
