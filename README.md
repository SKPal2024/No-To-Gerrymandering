# No To Gerrymandering — West Bengal delimitation lab

A research simulation that draws new **Assembly (AC)** and **Lok Sabha (PC)** constituencies for West Bengal by neutral, published rules on Census 2011 population, and compares them with the 2008 delimitation now in force.

| | Today (2008 delimitation) | Simulated |
|---|---|---|
| Assembly constituencies | 294 | **441** (+50%), drawn from 7,157 small units |
| Lok Sabha constituencies | 42 | **63** (+50%), exactly 7 new ACs each |

> **This is not an official delimitation.** Each random seed gives one map that follows the rules. The point is to show what rule-following maps look like, so that any single map, including an official one, can be compared with them.

---
## A Snapshot of This Web
![alt text](image-3.png)
---
## Contents

1. [Quick start](#1-quick-start)
2. [Project layout](#2-project-layout)
3. [Data: what is used, where it is, where it came from](#3-data)
4. [How the maps are drawn](#4-how-the-maps-are-drawn)
5. [Rebuilding the data](#5-rebuilding-the-data)
6. [Results with the default settings](#6-results-with-the-default-settings)
7. [Known limits](#7-known-limits)
8. [Sources and licences](#8-sources-and-licences)

---

## 1. Quick start

Requires **Node.js 18 or later** (developed on Node 24). There is no Python: the whole project is plain JavaScript.

```
npm install
npm start      # http://localhost:8080             -> Delimitation lab (web/index.html)
               # http://localhost:8080/classic.html -> Classic tool (regroups the 294 ACs of 2008)
npm test       # engine checks + a full 441 -> 63 delimitation with checks (about 10 s)
```

The built data is already in `web/data/`, so `npm start` works without rebuilding anything. A full run in the browser takes about 8 seconds. It runs in a Web Worker, so the page stays usable.

### What you can do in the lab

- **Generate** both maps, only the ACs, or only the PCs from the current ACs. You can change the seed, seat counts, tolerances and penalties.
- **Views**: Assembly, Lok Sabha, 2008 map. **Colour by** seat, district, population deviation, SC/ST reservation or unit density. **Overlay** the 2008 lines and district lines.
- **Seats tab**: a sortable, filterable table with population, deviation, SC%/ST%, reservation, Polsby–Popper compactness, and the 2008 seat each new seat mostly comes from. Click a row to zoom to it.
- **Districts tab**: seats per district (2008 vs new), average AC, deviation range, the tolerance actually used, and SC/ST seats.
- **Data tab**: unit counts and how town population was placed.
- **Find a place**: any Gram Panchayat, ward or town.
- **Export**: ACs and PCs as GeoJSON; AC table, PC table, and unit → AC → PC as CSV; run metadata as JSON.
- **Copy reproducible link**: encodes every setting. The same link with the same data and engine version gives the same map.

---

## 2. Project layout

```
README.md, package.json
web/                         the app (static files, served by scripts/serve.mjs)
  index.html                 Delimitation lab (441 ACs -> 63 PCs)
  classic.html               Classic tool (2008 ACs -> Lok Sabha seats, with ensembles)
  js/recom.js                ReCom engine (spanning trees, bisection, Markov chain)
  js/delimit.js              Two-level delimitation: districts, ACs, reservation, PCs
  js/delimit-worker.js       Runs delimit.js in a Web Worker
  js/delimit-app.js          Lab UI
  js/metrics.js              Compactness, Hungarian matching, reservation, ensemble statistics
  js/app.js, js/worker.js    Classic tool UI and worker
  data/                      Built data loaded by the browser (see section 3.3)
  vendor/                    d3, topojson-client
scripts/                     Node build, test and helper scripts (see section 5)
WB_AC_datasets/              Project datasets: 2008 ACs (see section 3.1)
WB_census_data/              Project datasets: Census 2011 (see section 3.1)
WB_dist_wise_census/         District-wise Census workbooks (not used, see section 3.4)
data/raw/                    Downloaded source files (see section 3.1)
data/processed/              Intermediate build outputs (see section 3.2)
```

---

## 3. Data

### 3.1 Raw inputs
![alt text](image.png)
![alt text](image-1.png)

"latest" means the file is a snapshot of the day it was downloaded. Rebuilding with  newer download can change the crossing counts and the located town points and assemblies.

### 3.2 Intermediate files (`data/processed/`, rebuildable)

![alt text](image-2.png)

### 3.3 Data loaded by the browser (`web/data/`)

| File | Contents | Used by |
|---|---|---|
| `units.topojson` (2.2 MB) | Unit polygons for drawing (simplified, WGS84) | Lab |
| `units_graph.json` (1 MB) | Per unit: name, type, district, block, 2008 AC, population, SC, ST, area, centroid; plus neighbour edges `[u, v, border m, crossings, virtual]` | Lab, worker, `test_delimit.mjs` |
| `units_report.json`, `units_manifest.json` | Data-quality summary; transport-crossing summary | Lab (Data tab) |
| `wb_ac.topojson`, `wb_ac_analysis.topojson`, `wb_graph.json`, `manifest.json` | 2008 ACs: drawing layer, analysis layer, graph, build manifest with source hashes | Classic tool; 2008 comparison in the lab; `test_engine.mjs` |

### 3.4 Files in the folder that no script reads

| File(s) | Note |
|---|---|
| `WB_dist_wise_census/*.xlsx` (19 district PCA workbooks) | Not used |
| `WB_census_data/wb_census2011_religion.csv` | Not used, on purpose (see section 4.4) |
| `WB_census_data/wb_census2011_SC_by_individual_caste.xlsx`, `..._ST_by_individual_tribe.xlsx`, `..._SC_district_appendix.xlsx`, `..._ST_district_appendix.xlsx` | Not used, on purpose |
| `WB_census_data/wb_census2001_pca_matched_to_2011_places.csv` | Not used |
| `WB_AC_datasets/wb_ac_boundaries.geojson`, `wb_ac_electors_2026.csv`, `WB_assembly_constituencies_data.xlsx` | Not used (the shapefile and the PDF are used instead) |
| Party, candidate and turnout columns of `wb_ac_master.csv` | Never read |
| `data/raw/census/*.tab` (SHRUG keys) | Not read by the current scripts; the source behind the population columns of `wb_ac_master.csv` |
| `data/raw/pc/india_pc_2019.*` | Not used; 2008 PCs come from the AC master table |
| `data/raw/osm/query.overpassql` | Old Overpass query, no longer used |

---

## 4. How the maps are drawn

### 4.1 Assembly constituencies (default 441)

1. **Seats per district.** The 441 seats are shared among the 23 districts in proportion to Census 2011 population (largest remainder, at least 1 each). The 2002–08 Delimitation Commission also allotted seats to districts first.
2. **Drawing.** Inside each district, ACs are drawn from whole units with ReCom (section 4.3):
   - every AC is **contiguous** and lies **wholly inside one district**;
   - every AC is within **±tolerance (default 10%) of its district's average AC**;
   - Gram Panchayats and wards are **never split**. A soft penalty (default 1.0) keeps CD blocks and towns together where population allows.
   - If a district has no plan within tolerance, its tolerance alone is widened in steps of 2.5 points, up to ±25%. This is reported in the Districts tab and the metadata. It does not happen with the defaults.
3. **Reservation** (Art. 332; Delimitation Act 2002, s.9(1)(c),(d)). The SC total is round(441 × SC share) = **104**; the ST total is **26**. Each is shared among districts by their SC/ST population, then given to the ACs with the highest SC/ST share in each district.
4. **Numbering** runs district by district from north to south.

### 4.2 Lok Sabha constituencies (default 63)

1. The new ACs are the building blocks; **an AC is never split** between PCs (s.9(1)(b)).
2. **Exactly 7 ACs per PC** when the numbers divide evenly (a count constraint inside the tree cuts). Otherwise sizes may vary.
3. PC population within **±tolerance (default 10%) of the state average**. A soft district-boundary penalty (default 0.5) prefers following district lines.
4. **Reservation** (Art. 330): **15 SC, 4 ST**. ST seats go where the ST share is highest. SC seats go where the SC share is highest, spread so that they don't border each other where avoidable.

### 4.3 The engine: ReCom with random spanning trees

`web/js/recom.js` (engine version 2.1.0) implements ReCom (DeFord, Duchin & Solomon 2021).

**Splitting a region.** Draw a random spanning tree over the region's units, then remove one tree edge. Removing any edge of a tree leaves exactly two connected pieces, so every seat is contiguous by construction. Only edges that leave both pieces within the population tolerance are allowed. For PCs, both pieces must also hold the right number of ACs.

**Spanning trees** (Advanced settings → *Spanning trees*):

- **Kruskal, random-weight minimum spanning tree (default).** Each edge gets weight `random() + penalty`; Kruskal with union–find builds the minimum tree. A penalty of 1 or more puts an edge after every unpenalised one, so a block- or district-crossing edge is used only when the region cannot be connected otherwise. This is fast, not uniform, and favours compact maps.
- **Wilson, loop-erased random walks.** Each edge has conductance `exp(−2 × penalty)`. Random walks from each unit to the growing tree, with loops erased, give a tree whose probability is proportional to the product of its edge conductances. With no penalties this samples spanning trees exactly uniformly. It is slower, and its preference against crossing lines is softer.

**Edge penalties**: crossing a district line (PC level, default 0.5), crossing a CD block or town line (AC level, default 1.0), and optionally a border with no road, rail or ferry crossing (off by default).

**Steps:**

1. **Initial plan** by recursive bisection with backtracking: a region holding *K* seats is split into ⌊K/2⌋ and ⌈K/2⌉ seats until each piece is one seat. Penalties are not applied at this stage.
2. **Markov chain:** repeatedly pick a random border between two seats, merge the two seats, draw a new tree with penalties, and cut it into two balanced seats. Every plan in the chain stays within tolerance ("strict" mode). The defaults are 30 steps per seat for ACs and 2,000 steps for PCs.

**Reproducibility:** all randomness comes from a seeded generator (mulberry32). The same data, settings, seed and engine version always give the same map.

`web/js/delimit.js` runs the two levels (district allocation, per-district ACs, reservation, AC graph, PCs). `web/js/delimit-worker.js` runs it off the main thread.

### 4.4 What the engine can and cannot see

- ✔ Unit boundaries and shared-border lengths
- ✔ Census 2011 population of each unit
- ✔ District and CD block of each unit
- ✔ Whether a road, railway or ferry crosses a border (optional)
- ✘ Party, vote, candidate, result, religion or caste data

SC/ST counts are used only **after** the boundaries are fixed, to choose reserved seats. The 2008 map is used only for comparison.

---

## 5. Rebuilding the data

```
npm run build:data        # 2008 AC layer, census and electors per AC, AC graph, crossings (classic tool; needed below)
npm run fetch:boundaries  # download and extract GP / village / ward / town boundaries (~2.5 min, ~70 MB)
npm run build:units       # build the delimitation units and the browser graph (~6 min)
```

The OSM extract must be downloaded by hand first (section 3.1).

`build:data` runs:

| Step | Script | Output |
|---|---|---|
| Electors PDF to text, then to a table | `pdftext.mjs`, `parse_electors.mjs` | `data/raw/electors/electors.txt`, `data/processed/electors_2026.csv` |
| Population per 2008 AC | `build_census.mjs` | `data/processed/census_ac.csv` |
| 2008 AC geometry (UTM 45N, topology cleaned) | `build_geo.mjs` | `data/processed/wb_ac_*.topojson`, `web/data/wb_ac.topojson` |
| AC graph, cleaning audit, manifest | `build_data.mjs` | `web/data/wb_graph.json`, `wb_ac_analysis.topojson`, `manifest.json` |
| Road / rail / ferry crossings per AC border | `build_connectivity.mjs` | crossings in `wb_graph.json` |

`build:units` runs:

| Step | Script | Output |
|---|---|---|
| OSM place names (to locate towns) | `extract_osm_places.mjs` | `osm_places.json` |
| Unit polygons. Priority: Kolkata wards > AMRUT wards > town boundaries (1 km cells) > Gram Panchayats; uncovered gaps become 1 km cells; cleaned with mapshaper | `build_units.mjs` | `units_geom.json`, `units_inner.json` |
| Census population per unit: villages and Census Towns by point (big Census Towns spread over their area); statutory towns by Census ward or spread over their boundary or an OSM-located circle | `build_unit_pop.mjs` | `units_attr.json`, `units_pop_report.json` |
| Merge empty slivers; adjacency (≥ 20 m shared border); link islands and enclaves to their district | `build_unit_graph.mjs` | `units_analysis.topojson`, `units_graph_full.json`, `web/data/units.topojson` |
| Road / rail / ferry crossings per unit border | `build_connectivity.mjs <topology> <graph> <manifest>` | crossings in the graph |
| Compact browser graph and data-quality report | `build_unit_web.mjs` | `web/data/units_graph.json`, `units_report.json` |

The build scripts need a large heap (`--max-old-space-size`, already set in the npm scripts).

Other scripts: `serve.mjs` (static server), `test_engine.mjs` and `test_delimit.mjs` (`npm test`), and `check_page.mjs` (headless Chrome check and screenshot; needs Chrome installed and Node 22+).

---

## 6. Results with the default settings

Seed 1:

- 441 ACs, every one within ±10% of its district average. Against the state average they range from −15% to +21%. Kalimpong is the extreme: one seat for 251,239 people, against a state average of 206,870.
- 63 PCs of exactly 7 ACs each. The worst deviation is ±6.4% from the state average; the 2008 PCs on Census 2011 reach +37%. 28 PCs cross a district line.
- Reserved: ACs 104 SC / 26 ST; PCs 15 SC / 4 ST.

Data coverage: 91,229,845 of 91,276,115 people (99.95%) are placed in units; 46,270 could not be.

---

## 7. Known limits

- **Census 2011** is the latest published Census. A real delimitation would use the next one.
- **Town population.** 21 towns (9.8 M people, including Kolkata) use Census ward figures. Other statutory towns (11.3 M) are spread evenly over their mapped boundary, or over a circle of their Census area around their OpenStreetMap point. Four small towns (125 k: Kaliaganj, Cooper's Camp, Barrackpur Cantonment, Tarakeswar) could not be located and are spread over their 2008 AC.
- **Boundaries** come from different sources (Bhuvan GPs, AMRUT and Living Atlas wards) and were cleaned to fit together. Gaps the GP layer does not cover are 1 km cells.
- **Districts** follow `wb_ac_master.csv`. Kolkata wards 101–144 (Behala, Jadavpur, Garden Reach and others) belong to South 24 Parganas there, so the KOLKATA district is the old core city.
- **Former enclaves** (chhits) in Cooch Behar have no 2011 Census population. They are linked to their neighbours so that every district stays connected.
- **Comparison with 2008** assigns each unit to the 2008 AC containing its centre.
- **Transport crossings** count only tertiary-and-above roads, railways and ferries. At village scale about half the borders (10,118 of 19,636) look uncrossed, so the barrier option is off by default.
- **Sampling.** ReCom does not sample all valid maps uniformly. An unusual map is a warning sign, not proof.
- The **classic tool** (`classic.html`) still regroups the 294 ACs of 2008 into Lok Sabha seats, with ensemble statistics. See the notes on that page.

---

## 8. Sources and licences

- **Population, SC, ST:** Census of India 2011, Primary Census Abstract.
- **Gram Panchayat polygons** (ISRO Bhuvan), **Census 2011 village points**, **AMRUT ward and town boundaries** (MoHUA) and **Kolkata wards** (Esri India Living Atlas): via [ramSeraph/indian_admin_boundaries](https://github.com/ramSeraph/indian_admin_boundaries) (CC0; originally from DataMeet and government portals).
- **2008 AC boundaries:** India_AC shapefile from [DataMeet](https://github.com/datameet/maps).
- **AC population key:** SHRUG v2.2 (CC BY-NC-SA 4.0; Asher, Lunt, Matsuura & Novosad 2021), through the `WB_AC_datasets` master file.
- **Electors:** Chief Electoral Officer, West Bengal, 2026 roll summary (classic tool only).
- **Roads, railways, ferries, place names:** © OpenStreetMap contributors, licensed under the ODbL. Extract from [download.openstreetmap.fr](https://download.openstreetmap.fr/) (OpenStreetMap France).
- **Method:** DeFord, D., Duchin, M. & Solomon, J. (2021). *Recombination: A family of Markov chains for redistricting.* Harvard Data Science Review.
- **Software:** d3, topojson-client, mapshaper, hyparquet, osm-pbf-parser-node, pdf.js.
