# Fish Nasty

A browser-based, add-to-home-screen fishing app for Minnesota lakes. Think onX Fish / Navionics, built on free public data:

- **Depth maps** — Minnesota DNR lake bathymetry rendered live as color-coded contour lines (0–5 ft through 100+ ft), shaded depth fill, depth labels, and a depth-range highlighter. Tap anywhere on a mapped lake to read the depth at that spot.
- **Fish species** — the species list from DNR fisheries surveys, with game fish highlighted and a "stocked" badge.
- **DNR surveys** — the Survey tab lists walleye, northern pike, crappie and largemouth bass, plus smallmouth bass and muskie on lakes where the DNR found them; tap a fish, pick a survey year (chips or the older/newer arrows) and see how many fish were measured at each inch of length, plus the number measured, the longest and the most common length. The DNR's "Status of the fishery" write-up is one tap away.
- **Top 20 lakes** — every surveyed lake in Minnesota (about 3,800) ranked for the biggest and the most walleye, pike, crappie and largemouth bass, built from the DNR survey length and catch data. Trophy button in the top bar.
- **Stocking records** — year-by-year stocking table (species, size, number, pounds) with DNR footnotes.
- **Public accesses** — boat ramps and carry-ins from the DNR access inventory, mapped, with directions.
- **Bite forecast** — a 7-day, hour-by-hour bite score that blends solunar periods (moon overhead/underfoot, moonrise/set), moon phase, dawn/dusk, barometric trend, wind, cloud cover, precipitation, temperature swings and the season. Pick a species (walleye, pike, muskie, bass, crappie, panfish, perch, lake trout, trout, catfish…) and the weighting changes to match how that fish behaves.
- **Pins (waypoints)** — drop a pin at your GPS position, at a spot you tap, from the depth popup, or by long-pressing (right-click on a computer) anywhere on the map. Pins pick up the lake name and depth automatically, can be named, colored and annotated, and have one-tap directions. Saved on the device.
- **Favorite lakes, recent lakes, search** by name or DOW number, "lakes with depth maps near me", deep links (`#lake/48000200`).
- **Account & sync (Supabase)** — sign in with email + password or an emailed link. Pins, favorites and catches are backed up and synced across your phone and computer. Everything still works signed out; it just stays on that device.
- **Catch log by spot** — tap any pin and hit "Log a catch here" to record species, length, weight, bait, time, notes and a photo. The app saves the weather for that moment on its own: sky and air temperature, the day's high/low, modeled water temperature, wind and gusts, barometer and trend, moon and solunar period, sunrise/sunset, and the bite score for that hour and day. The pin's popup and editor keep a running tally (count, species, biggest, last), and "Catches here" opens the log scoped to that spot. After 5+ catches of a species the forecast adds a personal adjustment from your own history, and the Forecast tab shows your best times, barometer and moon.
- **Panel gestures (phones)** — the panel slides with a transform (no re-layout per frame), so opening, closing and dragging stay smooth. Drag the bar to resize, tap it to cycle heights, flick down to shrink or close, and when the content is scrolled to the top, pulling down on it drags the panel too. Swiping most of the way down closes it; anything that opens content brings it back.
- **Weather & radar** — the Weather button in the tool stack (or "Weather" on the home card and "Full weather & radar" on a lake's Forecast tab) opens a weather page for the map center, your location or the open lake: temperature and feel-like, wind with direction arrows and gusts, barometer with 3-hour trend, humidity, clouds, precipitation, sunrise/sunset, moon, the next 24 hours and 7 days. Active National Weather Service alerts (warnings, watches, advisories such as Lake Wind Advisories) are listed there and as a banner on the home page and lake page. "Show radar on the map" overlays live NWS NEXRAD radar, animated over the last 30 minutes with a new frame every 5 minutes (also in Map layers). Radar is never cached and is off at every launch.
- **Profile** — tap your initials in the top-left corner. A fish tracker (this year or all time): fish caught, species, lakes, biggest and heaviest, days on the water, catches by species and by lake (tap to see those catches), catches by month, personal bests, recent catches, a CSV export of the whole log with the saved conditions, plus your favorite lakes, pins, buddies, backup status and account settings.
- **Add to home screen** — a one-time card at the top of the home page the first time you are signed in on a phone: Safari steps on iPhone/iPad, an Install button on Android/Chrome when the browser offers it (otherwise Chrome and Samsung Internet menu steps). "Got it" hides it for good on that device; it never shows once the app is installed.
- **Buddies** — invite by email, accept requests, and share pins, catches (with photos) and lake reports with each other. Shared items show up in the Buddies feed with "Show on map" and "Save to my pins".
- **Lake finder** — every surveyed lake's walleye, pike, crappie and largemouth bass metrics live in the database: rank by biggest or most, statewide, within a radius of you, or by county, with a minimum "longest netted" filter. The DNR data is re-scanned automatically once a month by a scheduled Supabase Edge Function.

**Live:** https://fishnasty.netlify.app (deploys automatically from the `main` branch of https://github.com/rTorms12/fish-nasty). Open it on your phone and use Share → Add to Home Screen.

Everything runs in the browser. There is no build step, no server-side code, and no API keys.

## Run it

**On your Mac:** double-click `serve.command` (or run `python3 serve.py` in Terminal). It starts a tiny local web server and opens http://localhost:8765. The same window prints a `http://<your-mac-ip>:8765` address you can open on your phone while it is on the same Wi-Fi.

**On your phone as a home-screen app:** the app is a Progressive Web App.

1. Open the app's URL in Safari (iPhone) or Chrome (Android).
2. iPhone: tap Share → **Add to Home Screen**. Android: menu → **Install app** / **Add to Home screen**.
3. Launch it from the icon — it opens full-screen like a native app.

For the icon to work everywhere and for offline caching to turn on, the app needs to be served over **https**. The simplest free way is GitHub Pages:

1. Create a GitHub repository and push this folder to it.
2. In the repo: Settings → Pages → Source: *Deploy from a branch* → `main` / root.
3. Open `https://<you>.github.io/<repo>/` on your phone and add it to the home screen.

Netlify Drop (drag the folder onto app.netlify.com/drop) and Cloudflare Pages work the same way.

## How the data flows

| Feature | Source | Endpoint |
|---|---|---|
| Lake search, species list, size/depth, special regs, invasives | MN DNR LakeFinder | `maps.dnr.state.mn.us/cgi-bin/lakefinder/search.cgi` |
| Air photos (Aerial basemap) | MnGeo image server, USDA FSA and county flights | `imageserver.gisdata.mn.gov/cgi-bin/wms` (layers `fsa2025` … `fsa2015`, county layers) |
| Weather radar tiles | NWS NEXRAD composite via Iowa State Mesonet | `mesonet.agron.iastate.edu/cache/tile.py/1.0.0/nexrad-n0q-900913[-m05m…]/{z}/{x}/{y}.png` |
| Weather alerts | National Weather Service API | `api.weather.gov/alerts/active?point=lat,lon` |
| Fisheries surveys, catch tables, lengths, narrative, clarity | MN DNR LakeFinder | `maps.dnr.state.mn.us/cgi-bin/lakefinder/detail.cgi?type=lake_survey` |
| Stocking records | MN DNR LakeFinder | `maps.dnr.state.mn.us/cgi-bin/lakefinder/fish_stocking.cgi` |
| Depth contours, lake outlines, depth at a point | MN Geospatial Commons (DNR Lake Bathymetry) | `enterprise.gisdata.mn.gov/aghost/rest/services/us_mn_state_dnr/water_lake_bathymetry/MapServer` |
| Depth fill | drawn by the app from the bathymetry service's depth surface (layer 3); the DNR's `.../water_lake_bathy_shaded_relief/ImageServer` picture only for 19 lakes with no surface |
| Public water accesses (looked up by lake id and by the lake's bounding box, since ~550 DNR access records carry no lake id) | MN Geospatial Commons | `.../struc_water_access_sites/FeatureServer` |
| Weather (hourly, 7 days + 2 days history for pressure trend) | Open-Meteo | `api.open-meteo.com/v1/forecast` |
| Sun, moon phase, moonrise/set, moon transit | SunCalc (computed on device) | — |
| Basemaps | Esri World Imagery / Topo, OpenStreetMap, CARTO | tiles |
| Species artwork | U.S. Fish & Wildlife Service (Timothy Knepp) and NOAA GLERL, public domain | `img/species/` (see CREDITS.txt) |

All of these are public endpoints that allow browser requests. They are undocumented conveniences of the DNR's own LakeFinder site, so if the DNR changes them the app will need an update (`js/config.js` holds every URL).

## Bite score, briefly

Each hour starts at 50 and is adjusted by:

| Factor | Effect |
|---|---|
| Solunar major period (moon overhead / underfoot, ±1 h) | up to +16 |
| Solunar minor period (moonrise / moonset, ±45 min) | up to +10 |
| New or full moon (±2 days) | up to +8; quarter moons −1 |
| Within 90 min of sunrise / sunset | up to +12 |
| Full night / midday bright sun | −8 / −5 |
| Barometer falling slowly (−1 to −4 hPa per 3 h) | +10 (fast fall +5, rising fast −10, steady high −5) |
| Post-frontal jump (+6 hPa in 24 h) with clear skies | −8 |
| Wind 7–15 mph "chop" | +6 (flat calm −3, 20–28 mph −8, more −15) |
| Overcast / partly cloudy by day | +6 / +2; clear midday −4 |
| Light rain +4; rain −4; heavy rain −10; thunderstorms −20 | |
| Air temperature drop >15 °F vs. yesterday | −10 (−5 for 8–15 °F); warming +3 |
| Season | per-species monthly curve |
| Modeled surface water temperature vs. the species' preferred range | +6 in range, down to −10 when too warm or too cold |
| Spring spawn windows (crappie 55–66 °F, bass 58–68 °F, bluegill 65–75 °F, post-spawn walleye 48–58 °F…) | +3 to +6 while water is rising through the window |
| Fall turnover (deep lake, surface cooling through the 50s) | −6 |
| Water clarity (DNR Secchi depth) | scales the bright-sun penalty and low-light bonus: stronger on clear lakes, weaker on stained ones |
| Lake size | wind chop counts for less on tiny lakes; 15+ mph on big water (5,000+ acres) adds −4 to −10 |

Water temperature is modeled, not measured: 45 days of daily mean air temperature (Open-Meteo) are run through a lagged response whose speed depends on the lake's maximum depth and size (shallow lakes follow the air within days, big deep lakes lag by weeks), floored at freezing. Sunlight uses Open-Meteo's shortwave radiation when available, so sun angle and season are built in. Solunar and moon-phase weights are deliberately modest (max +12 and +6) because the evidence for them is thin.

Species profiles in `js/species.js` multiply each factor (e.g. walleye care more about low light and chop, muskies about moon events, bass about cold fronts, catfish like night and rain). It is guidance, not a guarantee.

## Supabase backend

Project **Fish Nasty** in the "Ryan's Apps" organization (`kmfyzjasrtpgdjcybqtr`, us-east-2). The browser talks to it with the publishable key in `js/config.js`; every table has row-level security, so users only ever see their own rows plus what buddies chose to share.

| Table | What it holds |
|---|---|
| `profiles` | one row per account (display name, email); created by a trigger on sign-up |
| `pins`, `favorites`, `catches`, `reports` | per-user data; `shared = true` rows are visible to accepted buddies |
| `friendships` | invites and buddy links (by email; auto-linked when the invitee signs up) |
| `lakes`, `lake_species_metrics` | all 3,800+ surveyed lakes and their walleye / pike / crappie / largemouth bass size and catch-rate metrics (public read) |
| `refresh_jobs`, `refresh_queue` | progress of the monthly DNR re-scan |

The lake finder and the weekend ranking read `lake_metrics(species)`, a database function that returns one compact document per species (every lake's size and catch-rate numbers joined with its name and coordinates). It is a plain GET with the publishable key, so the service worker caches it for a day and it works offline and without the sign-in library. Favorites use two small `in.(…)` lookups instead.

Photos live in the private `catch-photos` storage bucket (`{user id}/{catch id}.jpg`, resized to 1280 px on the phone before upload).

The Edge Function `refresh-lakes` re-scans LakeFinder in batches of 60 lakes; a pg_cron job (`refresh-lakes-tick`, every 2 minutes) keeps it moving while a job is running and starts a new one when the last finished more than 30 days ago. `?action=status` on the function reports progress.

A GitHub Actions workflow (`.github/workflows/keepalive.yml`) reads one row from the database every Monday and Thursday so the free-tier project never pauses for inactivity. GitHub turns off scheduled workflows in a repository that has had no commits for 60 days; pushing any change (or running the workflow by hand from the Actions tab) switches it back on.

Auth settings to keep correct in the Supabase dashboard (Authentication → URL Configuration): Site URL `https://fishnasty.netlify.app`, redirect URLs `https://fishnasty.netlify.app/**` and `http://localhost:8765/**`. Supabase's built-in mailer is rate-limited (a few emails per hour); add custom SMTP if buddies sign up in bulk.

## Rebuilding the Top 20 rankings

`data/rankings.json` is generated, not live. To refresh it after the DNR posts new surveys (once a year is plenty):

```bash
python3 tools/build_rankings.py
```

It lists every lake with a survey (87 county queries), fetches each lake's survey JSON (about 3,800 requests, 3–5 minutes), keeps surveys from the last 12 years, and ranks:

- **Biggest fish** — share of netted fish at or above 20″ (walleye), 30″ (pike), 11″ (crappie), 15″ (largemouth bass) across the two most recent surveys with length data; at least 40 / 25 / 40 fish measured; lakes over 50 acres.
- **Most fish** — catch per net in the most recent survey using standard gill nets (walleye, pike) or standard trap nets (crappie), or fish per hour of standard electrofishing (largemouth bass); at least 2 nets; lakes over 50 acres.

A normal run refetches every lake so new surveys are included. If a run gets interrupted, `--resume` continues it; `--quick` only re-ranks the previous run's cached metrics without fetching.

## Project layout

```
index.html            app shell
manifest.webmanifest  PWA manifest (name, icons, standalone display)
sw.js                 service worker: offline shell + cached DNR/weather data
serve.command         double-click launcher for the Mac (runs serve.py)
serve.py              local web server with no-cache headers
tools/build_rankings.py  builds data/rankings.json (Top 20 lakes) from DNR surveys
tools/build_state_shade.py  builds data/state-shade.json (the few lakes that need the DNR's own shaded picture)
data/rankings.json    generated Top 20 rankings
css/app.css           styles (dark, mobile-first; side panel on desktop)
js/config.js          endpoints, depth bands, counties, helpers
js/species.js         DNR species codes + species behavior profiles
js/dnr.js             LakeFinder + ArcGIS data access
js/weather.js         Open-Meteo
js/solunar.js         sun / moon / solunar periods
js/forecast.js        bite score model
js/map.js             Leaflet map, DNR depth layers, tap-to-depth
js/depth-core.js      depth math (gray picture to feet, colors, contours, drop-offs), no DOM
js/depth-worker.js    runs depth-core on a background thread for the map tiles
js/ui.js              rendering
js/app.js             state, events, loading, bottom sheet, sync
js/views.js           account, catch log, buddies, lake finder views
js/cloud.js           Supabase client (auth, sync, catches, buddies, lake metrics)
icons/                app icons
```

## Performance notes

- Depth tiles are rendered live by the state ArcGIS server (no CDN), so they are the slowest thing in the app. The app asks for one combined image per tile (contours, outline and depth labels together), at 1× resolution for the shaded fill and 1.5× for lines, and skips requests while a pinch-zoom is in progress. The service worker keeps the last ~600 depth tiles on the device for 30 days, so places you've looked at before draw instantly and work offline.
- DNR survey, stocking and access data are served from the device cache first and refreshed in the background (7-day window); weather is always fetched fresh when online.
- The panel re-renders at most once per animation frame, the sign-in library loads in the background, and the page preconnects to every data host at startup.
- App shell: code and styles are requested with their version in the address (`?v=1.13.0`) and the service worker answers those from the device immediately (re-checking quietly in the background). Only the page itself goes to the network first, and it falls back to the cached copy after 3 seconds so a weak signal at the landing never hangs the app. Bump the version in `js/config.js`, `sw.js` and `index.html` together on every release.
- Statewide lake data loads one species at a time (one request, about 80 KB compressed) and is never written to `localStorage`. The home page only looks up your favorites.
- Weather for a list of lakes (weekend ranking) is fetched in one Open-Meteo request for all of them, plus one for the temperature history, instead of two per lake. Requests for the same spot made at the same moment share one download.
- The bottom sheet moves by `transform` only while a finger is down; its layout-affecting offset is written once on release.
- Typed form values (catch form, pin editor, sign-in) are carried across background re-renders, so a sync finishing or the phone waking up never clears a half-filled form.

## Finer depth detail

The DNR's contours come in 5-ft steps (10 ft on some lakes) and most were traced from paper maps, so there is no finer survey to download. Three things squeeze more out of what exists:

- **1-ft contours** (zoom 15+, on by default). The DNR also publishes a continuous depth raster per lake. Its map service only serves it as a picture, but that picture is a plain gray ramp (white at the surface, about 0.41 ft per gray level, clipped near 105 ft). `FineDepth` in `js/map.js` downloads that picture per tile, turns gray back into feet (the scale is checked once per session against a real depth reading), smooths it, and draws a line every foot with marching squares. Lines are skipped where they would pile up on a steep bank. They are estimates between the surveyed contours, not new soundings.
- **Drop-off shading** (off by default). The same surface, colored by how fast the bottom falls: yellow for a break, red for a sharp drop, drawn above the contour lines.
- **Aerial basemap.** Minnesota's own air photos (MnGeo WMS): statewide flights from 2015 to 2025, selectable by year because water clarity and glare differ between flights, plus a "Sharpest" option that lays county flights on top. With Depth shading switched off, clear lakes show sandbars, weed edges and reefs directly.

- **One color per depth, on every lake.** The DNR serves a ready-made shaded picture of its lakes, and the app used to show it. That picture is missing for 267 mapped lakes (Gull, Cass, Otter Tail, Washington in Meeker County...) and its colors do not mean the same depth from lake to lake. `DepthPixels` in `js/map.js` now paints the fill itself from the gray depth picture the 1-ft contours use: the `fill` color of the depth band in `config.depthBands`, plus soft shading of the bottom's shape. The depth key shows the same colors; tapping a row highlights that depth and dims the rest (it sets the same depth range as the Layers panel). The fill, the 1-ft contours and the drop-off shading share one download and one decode per tile, and all of that work runs on a background thread (`js/depth-worker.js`; the math is in `js/depth-core.js`): download, decode, smoothing, coloring and contour tracing. The page only copies finished pixels onto small canvases (256 pixels, stretched by the browser) and strokes the contour segments, so a screenful of new tiles cannot hold up a pan or a pinch. Browsers that cannot run the worker do the same math on the page, one tile at a time with a pause between them; `?noworker` in the address forces that path for comparison. The band colors are deepened once in `config.js` (`shade`) instead of by a CSS filter on the layer, tiles with no water shrink to a 1-pixel canvas, and the color tiles start loading while the map is still being dragged. Nineteen lakes have the DNR's picture but no depth surface; `tools/build_state_shade.py` (about 10 minutes) lists them in `data/state-shade.json` and `StateShade` shows the DNR's picture inside their outlines only. Another 84 outlines have neither and stay uncolored.

## Public landings

Every public water access the DNR lists (about 3,000) is loaded once, in two small requests kept on the device for a week, and drawn on the map as you browse: small dots from zoom 9, boat badges from zoom 11. Trailer launches are solid amber, carry-in accesses are outlined. Lake chips show only the fish icon and the name; a chip that would sit on a landing slides just clear of it. Tapping a landing shows ramps, docks and trailer parking, with Lake info and Directions. "Public landings" in Layers turns them off; the open lake's own landings always show.

## Structure finder

"Find structure" on a lake's Overview tab (`js/structure.js`) pulls the DNR depth raster for the whole lake in one request, masks it to that lake's outline, and reads the bottom shape:

- **Humps** and **holes** by prominence: how far a high (or low) spot stands clear of everything around it before the bottom rises (or falls) again. The way off a hump is reported as a **saddle**.
- **Points** and **inside turns** from how hard the depth contours bend: along a contour, depth rising to both sides is a point, falling to both sides is a cup.
- **Sharp breaks** and **flats** as connected patches of steep or level bottom.

Markers are kept at least 125 m apart (the more useful kind wins), limited per kind, and held to water people fish. Each one can be saved as a pin. Everything comes from the DNR survey, mostly 5-ft contours, so features too small to bend a contour do not appear. Ranking by species, season and wind is the planned second step.

## Lake labels

Each lake with a DNR page gets one chip on the map: a solid fish icon and the name in a dark see-through pill, and the whole chip is the tap target. The selected lake's chip turns bright blue and is always drawn, even zoomed out or with lake names switched off, so there is no separate selection marker. Lakes without a DNR page show a plain name. The depth colors are deepened once in `config.js` (`shade` on each depth band), and the depth key uses the same values.

## Navigation and the Back button

Every screen change adds one browser-history entry (with a small snapshot of that screen), so the phone's Back button, an edge swipe, and the browser's back/forward buttons retrace your path: weather → lake → home, catch log → profile → home. In-app back arrows step back through the same history rather than stacking new entries, and Back leaves the app only from the first screen. Lakes, the lake finder and the profile keep their own addresses (`#lake/<DOW>`, `#top`, `#profile`) so a reload or a shared link lands on the same screen. Map tools (layers, pin menu, popups) never reopen a panel that was closed with the X.

## Notes and limits

- Depth data is the DNR's bathymetry and is **not for navigation**. Not every lake has a depth map (about 4,500 do); un-mapped lakes still show surveys and stocking.
- Very large lakes (Mille Lacs, Leech, Lake of the Woods) draw contours only once you are zoomed in (zoom 10+), to keep the DNR map server happy.
- The weather forecast is for the lake's location in Central time.
- Offline: after you have opened a lake once, its survey/stocking/weather are cached by the service worker (https or localhost only). Map tiles are not cached.
- Not affiliated with the Minnesota DNR. Always check current fishing regulations.
