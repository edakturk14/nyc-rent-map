"""Project NYC Planning NTAs into SVG coordinates and join the supplied CSV."""

import csv
import json
import math
import sys
from collections import Counter, defaultdict
from html import escape
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MAP_HEIGHT = 704
MAP_PADDING = 12
BOROUGH_LABELS = {
    "Manhattan": (-74.010, 40.791, -60),
    "Brooklyn": (-73.950, 40.605, 0),
    "Queens": (-73.784, 40.694, 0),
    "Bronx": (-73.825, 40.869, 0),
}


def project_features(features):
    polygons = [
        (feature["properties"], feature["geometry"]["coordinates"])
        for feature in features
        if feature["properties"]["boroname"] != "Staten Island"
    ]
    ratio = math.cos(math.radians(40.73))

    def north_up(point):
        lon, lat = point
        return lon * ratio, -lat

    xs, ys = zip(*(north_up(p) for _, shape in polygons for polygon in shape
                   for ring in polygon for p in ring))
    left, top = min(xs), min(ys)
    scale = (MAP_HEIGHT - 2 * MAP_PADDING) / (max(ys) - top)

    def project(point):
        x, y = north_up(point)
        return (round(MAP_PADDING + (x - left) * scale, 2), round(MAP_PADDING + (y - top) * scale, 2))

    width = math.ceil(2 * MAP_PADDING + (max(xs) - left) * scale)
    return width, project, [
        (props, [[list(map(project, ring)) for ring in polygon] for polygon in shape])
        for props, shape in polygons
    ]


def point_segment_distance(point, start, end):
    sx, sy = start
    dx, dy = end[0] - sx, end[1] - sy
    length_squared = dx * dx + dy * dy
    along = max(0, min(1, ((point[0] - sx) * dx + (point[1] - sy) * dy) / length_squared)) if length_squared else 0
    return math.hypot(point[0] - sx - along * dx, point[1] - sy - along * dy)


def simplify_line(points, tolerance):
    if len(points) <= 2:
        return points
    distance, split = max(
        (point_segment_distance(point, points[0], points[-1]), i)
        for i, point in enumerate(points[1:-1], start=1)
    )
    if distance <= tolerance:
        return points[:1] + points[-1:]
    return simplify_line(points[:split + 1], tolerance)[:-1] + simplify_line(points[split:], tolerance)


def simplify_shapes(shapes, tolerance=0.85):
    neighbors = defaultdict(set)
    for _, shape in shapes:
        for polygon in shape:
            for ring in polygon:
                for a, b in zip(ring, ring[1:]):
                    if a != b:
                        neighbors[a].add(b)
                        neighbors[b].add(a)
    arcs = {}

    def simplify_arc(arc):
        reverse = arc[-1] < arc[0]
        key = tuple(arc[::-1] if reverse else arc)
        if key not in arcs:
            arcs[key] = simplify_line(key, tolerance)
        return arcs[key][::-1] if reverse else arcs[key]

    def simplify_ring(ring):
        points = [p for i, p in enumerate(ring[:-1]) if not i or p != ring[i - 1]]
        if len(points) < 3:
            return []
        junctions = [i for i, p in enumerate(points) if len(neighbors[p]) != 2]
        if len(junctions) < 2:
            start = junctions[0] if junctions else min(range(len(points)), key=points.__getitem__)
            end = max(range(len(points)), key=lambda i: math.dist(points[i], points[start]))
            if start == end:
                return points
            junctions = sorted([start, end])
        result = []
        for start, stop in zip(junctions, junctions[1:] + [junctions[0] + len(points)]):
            arc = (points + points)[start:stop + 1]
            result.extend(simplify_arc(arc)[:-1])
        return result if len(set(result)) >= 3 else points

    return [(props, [[simplify_ring(ring) for ring in polygon] for polygon in shape])
            for props, shape in shapes]


def svg_path(shape):
    parts = []
    for polygon in shape:
        for ring in polygon:
            quantized = [(round(x), round(y)) for x, y in ring]
            points = [p for i, p in enumerate(quantized) if not i or p != quantized[i - 1]]
            if len(set(points)) >= 3:
                parts.append("M" + " ".join(f"{x},{y}" for x, y in points) + "Z")
    return "".join(parts)


def borough_outline(edges):
    return "".join(f"M{x},{y} {u},{v}" for ((x, y), (u, v)), count in edges.items() if count == 1)


def label_anchor(shape):
    best = (0, None)
    for polygon in shape:
        ys = [y for _, y in polygon[0]]
        low, high = min(ys), max(ys)
        for step in range(2, 19):
            y = low + (high - low) * step / 20
            crossings = sorted(
                x1 + (y - y1) * (x2 - x1) / (y2 - y1)
                for ring in polygon
                for (x1, y1), (x2, y2) in zip(ring, ring[1:])
                if (y1 <= y < y2) or (y2 <= y < y1)
            )
            for a, b in zip(crossings[::2], crossings[1::2]):
                score = min(b - a, (y - low) * 3, (high - y) * 3)
                if score > best[0]:
                    best = score, [round((a + b) / 2, 1), round(y, 1)]
    return best


def place_labels(anchors, order, width, height):
    angles = [math.radians(deg) for deg in (0, 180, 90, 270, 45, 135, 225, 315, 22.5, 157.5,
                                             202.5, 337.5, 67.5, 112.5, 247.5, 292.5)]
    placements = {}
    for rank, index in enumerate(order):
        _, (ax, ay) = anchors[index]
        offsets = [(0, 0)] + [(math.cos(a) * radius, math.sin(a) * radius)
                             for radius in range(5, 66 if rank < 10 else 26, 5) for a in angles]
        for dx, dy in offsets:
            x, y = round(ax + dx), round(ay + dy)
            if not (34 <= x <= width - 34 and 16 <= y <= height - 16):
                continue
            if any(visible and abs(x - px) < 49 and abs(y - py) < 23 for px, py, _, _, visible in placements.values()):
                continue
            placements[index] = [x, y, round(ax), round(ay), True]
            break
        else:
            if rank < 10:
                raise ValueError(f"No available label position for top rent index {index}")
            placements[index] = [round(ax), round(ay), round(ax), round(ay), False]
    return [placements[i] for i in range(len(anchors))]


def update_ranking(city, rents, order):
    html_file = ROOT / "index.html"
    html = html_file.read_text()
    before, _, rest = html.partition("<!-- ranks:start -->")
    _, _, after = rest.partition("<!-- ranks:end -->")
    if not rest or not after:
        raise ValueError("No rank markers in index.html")
    entries = []
    for rank, i in enumerate(order, start=1):
        row = rents[i]
        rent = int(row["median_1br_rent"])
        bucket = sum(rent >= threshold for threshold in (3000, 4000, 5000, 6000))
        name, borough, url = (escape(row[key], quote=True) for key in ("neighborhood", "borough", "source_url"))
        entries.append(
            f'        <li><button type="button" class="rank-row" data-rent-id="{i}" data-rent="{rent}" '
            f'data-source="{url}" data-bucket="bucket-{bucket}" data-listings="{int(row["listing_count"])}" aria-pressed="false" disabled>'
            f'<span class="rank-number">{rank:02}</span><span><span class="rank-name">{name}</span>'
            f'<span class="rank-borough">{borough}</span></span>'
            f'<span class="rank-rent bucket-{bucket}">${rent:,}</span></button></li>'
        )
    html = before + "<!-- ranks:start -->\n" + "\n".join(entries) + "\n        <!-- ranks:end -->" + after
    start_marker = 'id="city-rent">'
    before, _, rest = html.partition(start_marker)
    _, _, after = rest.partition("</a>")
    html_file.write_text(before + start_marker + f'${int(city["raw_value"]):,}</a>' + after)


def build(source):
    width, project, shapes = project_features(json.loads(source.read_text())["features"])
    with (ROOT / "data/rents.csv").open(newline="") as file:
        rows = list(csv.DictReader(file))
    city, = (row for row in rows if row["map_status"] == "Citywide")
    rents = [row for row in rows if row["map_status"] != "Citywide"]
    joined = {}
    for i, row in enumerate(rents):
        codes = row["nta2020"].split()
        if not codes or any(code in joined for code in codes):
            raise ValueError(f"Missing or duplicate NTA mapping for {row['neighborhood']}")
        joined.update(dict.fromkeys(codes, i))

    areas, anchors = [], {}
    borough_edges = defaultdict(Counter)
    for (props, raw_shape), (_, shape) in zip(shapes, simplify_shapes(shapes)):
        edges = borough_edges[props["boroname"]]
        for polygon in shape:
            for ring in polygon:
                points = [(round(x), round(y)) for x, y in ring]
                edges.update(tuple(sorted((a, b))) for a, b in zip(points, points[1:] + points[:1]) if a != b)
        index = joined.pop(props["nta2020"], None)
        areas.append({
            "name": props["ntaname"],
            "borough": props["boroname"],
            "rentId": index,
            "muted": props["ntatype"] != "0",
            "path": svg_path(shape),
        })
        if index is not None:
            candidate = label_anchor(raw_shape)
            if candidate[0] > anchors.get(index, (0, None))[0]:
                anchors[index] = candidate
    if joined or len(anchors) != len(rents):
        raise ValueError(f"Unmatched NTA codes: {', '.join(joined)}")

    order = sorted(range(len(rents)), key=lambda i: (-int(rents[i]["median_1br_rent"]), rents[i]["neighborhood"]))
    result = {
        "width": width,
        "height": MAP_HEIGHT,
        "areas": areas,
        "boroughs": [[name, *map(round, project((lon, lat))), angle, borough_outline(borough_edges[name])]
                     for name, (lon, lat, angle) in BOROUGH_LABELS.items()],
        "labels": place_labels(anchors, order, width, MAP_HEIGHT),
    }
    (ROOT / "data/map.json").write_text(json.dumps(result, ensure_ascii=False, separators=(",", ":")) + "\n")
    update_ranking(city, rents, order)
    print(f"Matched {len(rents)} rents across {sum(a['rentId'] is not None for a in areas)} NTAs; "
          f"{len(areas)} total NTAs.")


if __name__ == "__main__":
    build(Path(sys.argv[1]))
