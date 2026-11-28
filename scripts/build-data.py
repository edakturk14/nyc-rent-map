"""Project NYC Planning NTAs into SVG coordinates and join the supplied CSV."""

import csv
import json
import math
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def project_features(features):
    polygons = [
        (feature["properties"], feature["geometry"]["coordinates"])
        for feature in features
        if feature["properties"]["boroname"] != "Staten Island"
    ]
    points = [point for _, shape in polygons for poly in shape for ring in poly for point in ring]
    lons, lats = zip(*points)
    left, top = min(lons), max(lats)
    ratio = math.cos(math.radians((min(lats) + top) / 2))
    scale = 680 / (top - min(lats))

    def project(ring):
        return [
            (round(12 + (lon - left) * ratio * scale, 1), round(12 + (top - lat) * scale, 1))
            for lon, lat in ring
        ]

    width = math.ceil(24 + (max(lons) - left) * ratio * scale)
    return width, [
        (props, [[project(ring) for ring in polygon] for polygon in shape])
        for props, shape in polygons
    ]


def svg_path(shape):
    parts = []
    for polygon in shape:
        for ring in polygon:
            points = [point for i, point in enumerate(ring[:-1]) if i == 0 or point != ring[i - 1]]
            if len(set(points)) >= 3:
                parts.append("M" + " ".join(f"{x:g},{y:g}" for x, y in points) + "Z")
    return "".join(parts)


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


def build(source):
    width, shapes = project_features(json.loads(source.read_text())["features"])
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
    for props, shape in shapes:
        index = joined.pop(props["nta2020"], None)
        areas.append({
            "name": props["ntaname"],
            "borough": props["boroname"],
            "rentId": index,
            "muted": props["ntatype"] != "0",
            "path": svg_path(shape),
        })
        if index is not None:
            candidate = label_anchor(shape)
            if candidate[0] > anchors.get(index, (0, None))[0]:
                anchors[index] = candidate
    if joined or len(anchors) != len(rents):
        raise ValueError(f"Unmatched NTA codes: {', '.join(joined)}")

    def rent(row):
        return {
            "name": row["neighborhood"],
            "borough": row["borough"],
            "rent": int(row["median_1br_rent"]),
            "url": row["source_url"],
        }

    labels = sorted(range(len(rents)), key=lambda i: anchors[i][0], reverse=True)
    result = {
        "width": width,
        "height": 704,
        "city": {**rent(city), "rent": int(city["raw_value"]), "date": city["as_of_date"]},
        "rents": [{**rent(row), "anchor": anchors[i][1]} for i, row in enumerate(rents)],
        "areas": areas,
        "labelOrder": labels,
    }
    (ROOT / "data/map.json").write_text(json.dumps(result, ensure_ascii=False, separators=(",", ":")) + "\n")
    print(f"Matched {len(rents)} rents across {sum(a['rentId'] is not None for a in areas)} NTAs; "
          f"{len(areas)} total NTAs.")


if __name__ == "__main__":
    build(Path(sys.argv[1]))
