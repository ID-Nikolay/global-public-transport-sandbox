# Global Public Transport Sandbox Editor

A browser-based public transport sandbox built on real maps, covering the whole world. Unlike blank-canvas map editors, it comes with the **existing networks of real cities already loaded**: S-Bahn and commuter rail, metro, light rail and tram.

## Status

**Step 1: explore (this version)**
- World map (OpenFreeMap base map)
- Starter cities: Vienna, Frankfurt Rhein-Main, Rotterdam – The Hague (one combined system), Paris – Île-de-France, London, Moscow, New York
- "Load networks in the current map view" works for any city in the world
- Mode toggles, a searchable line list, click a line to highlight it, click the map for line and station details
- Network data is saved in your browser after the first load, so a city opens instantly the next time

**Next steps**
1. Editor: draw new lines, extend existing ones, add stations, save and share your version
2. Simulation: station catchment population, ridership estimates, construction costs, budget
3. Automated data pipeline (GitHub Actions) so every city loads instantly from prepared files

## How it works

There's no server and no build step. It's a static website (`index.html`, `style.css`, `app.js`, `cities.js`) hosted on GitHub Pages.

- Networks come from OpenStreetMap route relations (`route=train|subway|light_rail|tram`) via the public Overpass API, fetched by your browser.
- Trains are sorted into "S-Bahn / commuter rail" or "Other regional rail" using the `service` tag, `S1`-style line numbers and known network names (RER, Overground, Sprinter, LIRR, МЦД…). Long-distance and high-speed services are left out.

To add a city, add a block to `cities.js` with its bounding box.

## Data and licence

Network and map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), available under the Open Database License (ODbL). If you publish a modified version of the network data, it must stay under the ODbL.
