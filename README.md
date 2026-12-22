# Global Public Transport Sandbox Editor

A browser-based public transport sandbox built on real maps, covering the whole world. Unlike blank-canvas map editors, it comes with the **existing networks of real cities already loaded**: S-Bahn and commuter rail, metro, light rail and tram.

## Status

**Step 1: explore (this version)**
- World map (OpenFreeMap base map)
- Starter cities: Vienna, Frankfurt Rhein-Main, Rotterdam – The Hague (one combined system), Paris – Île-de-France, London, Moscow, New York
- "Load networks in the current map view" works for any city in the world
- Mode toggles, a searchable line list, click a line to highlight it, click the map for line and station details
- Network data is saved in your browser after the first load, so a city opens instantly the next time

**Step 2: plan your own lines (this version)**
- "Your plan": start a new line and click the map to add stations; click near a station to connect to it
- Pick any existing line and choose "Extend this line"
- Drag stations to move them, click them to rename or remove them
- Name, label, colour and type per line, with station count and length
- Your plan is saved in your browser (one per city). "Share link" puts the whole plan into a link; "Download" saves it as GeoJSON

**Step 3: grid designer (in progress)**
- "View" switch: "Real map" or "Grid designer"
- The grid designer is a schematic map canvas (like a classic metro map) for each city: a snap-to-grid drawing area. Drag to move around, scroll or pinch to zoom, `+`/`-` and the arrow keys work too, `0` goes back to the middle
- Undo/redo (Ctrl/⌘ + Z, Ctrl/⌘ + Shift + Z)
- One canvas per city, saved in your browser
- Stations: "Add stations" (shortcut `S`), then click a grid point to place a station. Click a station to rename it, make it an interchange or delete it (`Delete` key); drag it to move it. "Select and move" is shortcut `V`
- Lines: "Draw lines" (shortcut `L`), then click stations (or empty grid points) one after another; click the last station again or press `Enter` to finish. Lines only run horizontally, vertically or at 45°; a stretch that needs a bend gets one, and clicking a stretch of the selected line flips the bend. Lines that share a stretch are drawn side by side, in an order that keeps them from crossing (the line that turns off to the right sits on the right), and bends are drawn as nested curves. A station where several lines stop side by side is a rounded bar across all of them (an upright box where lines meet from different directions). Each line has a name, label, colour and type, and can be reversed or deleted
- Station names are placed automatically where they don't overlap lines, stations or other names: on one of 8 sides, on two lines for long names, or inside a station's box when it's big enough. Drag a name to put it on another side, or pick its position (8 sides, "Inside the station" or "Automatic") and angle (level or turned 45°) on the station card
- Save and share: your grid map is saved in your browser automatically (one per city). "Share link" puts the whole map into a link; whoever opens it sees a copy and can save it as their own. "Download PNG" and "Download SVG" save a clean picture of the map with its title, cropped to the drawing
- Rivers and fare zones: "Draw rivers" (`R`) and "Draw zones" (`Z`), then click grid points; they follow the grid (straight or 45°) and sit underneath lines and stations. Rivers have a name and a width, zones a name and a colour; drag the round handles of a selected river or zone to reshape it
- Start from the real network: pick the types of line (S-Bahn, metro, light rail, tram) and "Build grid map" turns the city's real network into a grid map in about a second, which you can then change like any other. It finds the stations on each line's tracks, puts them in order (branches become their own lines in the same colour, rings are closed), merges stations that are one place under two names, gives the busy centre more room than the outskirts, and lays each line out the way printed metro maps are drawn: its real course is simplified into a few straight runs (straight or 45°), stations sit evenly spaced along them, and all lines are solved together so interchanges line up. A last tidy-up removes leftover bends. Where stations are missing from the data, a line is split rather than drawn across the gap. A "Layout" slider sets how true to the real map the result stays (stations near their real place, links pointing their real way) versus how simple the lines get (fewer bends, more room in the centre). Tick "Your plan" to draw the lines you planned on the real map into the grid map too, so both views show the same network: planned stations at an existing station become interchanges with the real lines there. Rivers and zones you drew stay; undo brings back the previous map

**Step 4: simulation (this version)**
- Works on "Your plan" on the real map, for the starter cities
- **People reached:** everyone living within walking distance of a planned station (500 m for metro, light rail and tram, 1 km for S-Bahn and regional rail). Each person counts once, at the nearest station. The station popup and the results show how many of them aren't near a station of the existing network today. Light circles on the map show the walking distance (switch them off under "Simulation")
- **Riders a day:** a simple model you can follow. Riders grow with the people living near a station (more for metro than for tram), with how much the line connects to (the existing network, or enough of your plan to take people places) and with interchanges. People who already live near an existing station count less. Calibrated so the real Vienna U-Bahn comes out at its real ridership. The line card says why a line scores high or low
- **Construction costs:** per km and per station, by how the line is built: tunnel, elevated, surface rail or tram in the street. Pick it on the line card, or leave "Automatic" (metro = tunnel, tram = street, others = surface). Interchange stations cost more; a new line also needs a depot and trains, an extension of an existing line doesn't. Figures are European averages from real projects, multiplied by a country factor (building costs in the UK and especially the US are much higher, in Russia lower)
- **Sandbox or budget:** sandbox has no limits. Budget mode gives each city a starting budget (you can change it) and warns when the plan goes over
- **Results table:** every line with length, stations, people reached, riders a day, cost and cost per daily rider, plus totals for the whole plan. Sort by any column, click a line to show it on the map
- Budget settings and build types are part of the plan, so they're in the share link; the numbers are worked out again when the link is opened. "Download" adds the numbers to the GeoJSON

**Next steps**
1. Simulation in the grid designer; yearly budget with fare income

## How it works

There's no server and no build step. It's a static website (`index.html`, `style.css`, `app.js`, `editor.js`, `sim.js`, `grid.js`, `grid-stations.js`, `grid-lines.js`, `grid-extras.js`, `grid-autogen.js`, `grid-export.js`, `network.js`, `cities.js`) hosted on GitHub Pages.

- Networks come from OpenStreetMap route relations (`route=train|subway|light_rail|tram`) via the public Overpass API.
- Starter cities are prepared in advance: the **Update network data** workflow (GitHub → Actions) downloads OpenStreetMap region files from Geofabrik, extracts the rail routes with osmium (`scripts/build-data.mjs`) every Monday, whenever `cities.js` changes, or when you start it by hand. It saves one file per city in `data/`, so those cities open instantly and don't depend on the busy public servers. If Geofabrik can't be reached, the script falls back to the same region file on download.openstreetmap.fr, and a city that still fails is retried once after 5 minutes. A city that fails anyway keeps its previous data file.
- "Load networks in the current map view" asks Overpass live from your browser, so it works for any city.
- Every line that reaches the wider area around a city is kept with its full length, so the whole regional network shows up (e.g. Frankfurt's S-Bahn runs all the way to Wiesbaden and Mainz). Neighbouring region files are listed per city in `cities.js`.
- Lines that share a track are drawn side by side instead of on top of each other.
- A place with two names is one station: "Praterstern" (metro, tram) and "Wien Praterstern" (S-Bahn) are joined when they are up to 350 m apart and their names differ only by the town or a word like "Bahnhof".
- Lines under construction or planned are drawn striped, with their stations. Lines whose service is suspended for works are still shown as normal lines (marked "Service suspended" in the list).
- Trains are sorted into "S-Bahn / commuter rail" or "Other regional rail" using the `service` tag, `S1`-style line numbers and known network names (RER, Overground, Sprinter, LIRR, МЦД…). Long-distance and high-speed services are left out.

- Population for the simulation comes from [WorldPop](https://www.worldpop.org) (2020, 100 m grid, constrained to built-up areas). The **Update population data** workflow (`scripts/build-population.mjs`) downloads each country file once, cuts out the area around each starter city, adds it up into cells of about 250 m and saves it as `data/population/<city>.json`. It runs when `cities.js` changes (only for cities without a file) or when you start it by hand.

When you change any of the site's own files, change the `?v=` number on the file links in `index.html` (e.g. to today's date). Otherwise browsers may keep old files for up to 10 minutes and mix them with new ones.

To add a city, add a block to `cities.js` with its bounding box and the country code of its population file (`pop: ['AUT']`). The workflows then build its data files automatically.

## Data and licence

Network and map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), available under the Open Database License (ODbL). If you publish a modified version of the network data, it must stay under the ODbL.

Population data © WorldPop (www.worldpop.org), School of Geography and Environmental Science, University of Southampton, available under the Creative Commons Attribution 4.0 licence (CC BY 4.0).
