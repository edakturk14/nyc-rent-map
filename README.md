# NYC 1BR rent map

A static, interactive map of Zumper’s November 21, 2026 one-bedroom asking-rent snapshot. Search by name, zoom into the map, set a monthly budget, or pin up to three neighborhoods for comparison.

[Open the NYC rent map](https://edakturk14.github.io/nyc-rent-map/) · [Watch the 15-second demo](https://edakturk14.github.io/nyc-rent-map/assets/demo.mp4)

<a href="https://edakturk14.github.io/nyc-rent-map/assets/demo.mp4"><img src="assets/demo-poster.png" alt="Watch the NYC rent map demo" width="300"></a>

```sh
python3 -m http.server 8080
```

Open [localhost:8080](http://localhost:8080). There’s no build step, service worker, or external JavaScript.

The original `data/rents.csv` and the source notes in `data/sources.md` accompany the site. The static ranking in `index.html` and the simplified shared-boundary geometry in `data/map.json` are generated from that CSV and [NYC Planning’s 2020 NTA GeoJSON](https://data.cityofnewyork.us/d/9nt8-h7nd):

```sh
curl -fsSL 'https://data.cityofnewyork.us/resource/9nt8-h7nd.geojson?$limit=500' -o /path/to/nta.geojson
python3 scripts/build-data.py /path/to/nta.geojson
```

The 68 published neighborhood values match 92 NTAs. The citywide value is Zumper’s unrounded median; it is not calculated from the neighborhoods. The map follows the source snapshot’s four-borough coverage (no Staten Island).

With the server running, use Node.js 24 and Chrome to run the browser checks:

```sh
node --test tests/browser.mjs
```

Set `SITE_URL` to use a different preview port, `SCREENSHOT_DIR` to save desktop and mobile screenshots, or `SHARE_IMAGE_FILE=assets/share.png` to regenerate the social card. Set `CHROME` if your Chrome executable isn’t on the path as `google-chrome`.
