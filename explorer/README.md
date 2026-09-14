# Explorer — the complete family graph

Working notes dated September 14, 2026. These documents describe requirements and a proposed architecture; application implementation has not started. The technology choices below can be revised after prototyping.

Project documentation is maintained in English.

Goal: a custom web interface that places the entire tree accessible to the current user on a single canvas. The first version displays data from Gramps Web. Collaborative editing remains a longer-term project goal.

Related documents: [architecture](ARCHITECTURE.md), [backlog](BACKLOG.md).

## Running

The Gramps Web stack must be up (`../setup.sh`); Vite proxies `/api` to it.

```bash
npm install
npm run dev                                    # http://localhost:5173
GRAMPS_PASSWORD=... npm run measure            # browser timings, see below
```

Sign in with the owner account from `../data/credentials.txt`. The token is kept
in memory only; nothing is written to the bundle or the URL.

## Established requirements

- The main screen shows the entire graph, including disconnected components and people without relatives.
- Selecting or searching for a person does not replace the graph with a tree centered on that person. It highlights the person and moves the camera.
- Zooming takes the user from an overview of the database to a readable person card. The target to validate is about 1000 people plus family nodes.
- The first useful version is read-only. Editing continues in the standard Gramps Web interface for now.
- The freedom to develop a custom interface is valuable in its own right.

“The entire graph” means all records the current user is allowed to access. The canvas can extend beyond the screen. Fitting the entire graph into view provides a structural overview; details should become readable when zooming in.

## Proposed initial interface

| Action | Expected behavior |
|---|---|
| Open the application | Load the entire accessible graph and fit it into view |
| Pan / zoom | Support mouse, trackpad, and touch; node positions remain stable |
| Find a person | Search names and alternative names; move to the node while keeping everyone else on the canvas |
| Select a person | Highlight the node and its immediate connections; open a side panel |
| Open a person card | Show the name, known dates, relatives, and accessible photos; use a separate panel on phones |
| Return to the overview | A “Fit all” button, with no data reload |
| Share a link | A URL for the selected person; recipients need their own access |
| Refresh data | Explicitly load a fresh graph and preserve the selection if the person is still accessible |
| Open in Gramps Web | Navigate to the standard person page for details and editing |

Possible improvements after the first prototype: a minimap, layout direction controls, highlighting the path between two people, and exporting the current graph as SVG. Zooming out can reduce card detail while preserving nodes and connections.

## Verified in the current environment

The local Gramps Web instance is available at `http://localhost:8080`. The API was checked on September 14, 2026 using the provided owner account. Access with a restricted reader role still needs to be tested.

| Metric | Result |
|---|---:|
| Gramps / Gramps Web API | 6.0.8 / 3.21.1 |
| People / families in the API | 154 / 59 |
| Nodes in the saved graph | 213: 154 people and 59 families |
| Edges | 209: 101 person → family, 108 family → child |
| Connected components | 4: the main graph and 3 isolated people |
| Family references to missing people in the current API response | 0 |
| Matching ID sets in the API and saved DOT | All 213 match |

Existing research artifacts are available alongside these documents: [original report DOT](../data/graph.dot), [DOT without print-page constraints](../data/graph-full.dot), [SVG](../data/graph.svg), and [PDF](../data/graph.pdf). They contain family information and are local research materials.

The SVG contains actual text for names, but no photos, dates, or interactive links yet. IDs such as `node1` and `node2` are render sequence numbers and are unsuitable for mapping nodes to the API.

### Browser measurements

Measured through `npm run measure` (Playwright, system Chrome, 1600x1000 viewport,
desktop Linux) against the live API. Layout runs in a Worker; `dot` is the engine.

| Stage | Real tree, 213 nodes | Synthetic, 1497 nodes |
|---|---:|---:|
| Fetch people + families | 116 ms | — |
| Build DOT | 5 ms (37 KiB) | 6 ms (197 KiB) |
| WASM init (cold / warm) | 25 ms / 0 ms | 0 ms |
| Layout | 90 ms | 1292 ms |
| Insert SVG | 24 ms (189 KiB) | 171 ms (1355 KiB) |
| DOM elements | 1 514 | 13 382 |
| Pan/zoom per frame | 16.4 ms | 46.9 ms |

What this settles:

- **WASM initialization is not a risk.** 25 ms once, then nothing. It does not
  justify avoiding `@viz-js/viz`, and the prototype does not need a static SVG.
- **Layout dominates at scale but does not block the UI.** 1.3 s for 1497 nodes
  runs in the Worker; input and navigation stay responsive.
- **Pan/zoom is the real SVG limit.** At 213 nodes the 16.4 ms figure is simply
  the animation frame — the work is free. At 1497 nodes it grows to 46.9 ms,
  roughly 21 fps, with 13 382 DOM elements transformed per frame. Usable, not
  smooth. This is the number a Canvas renderer would have to beat, and the first
  concrete argument in that comparison.
- **Layout direction confirmed in the browser.** With the same data and labels,
  `TB` yields a 9.82:1 aspect ratio and `LR` 0.73:1. `LR` is the sensible default;
  `TB` produces a canvas too wide to use as an overview.

Phone behavior, touch input, and HiDPI text sharpness are still unmeasured.

Object counts in Gramps after import do not prove that the AT5 migration is complete. This work concerns browsing the existing database; migration validation remains a separate task.

## Proposed stack

React + TypeScript + Vite for the application; the existing Gramps Web API for data. Layout and rendering are separate concerns. React manages search, detail panels, and the graph container; a separate renderer manages nodes, edges, and the camera.

The initial candidate remains Graphviz + SVG in a dedicated DOM container accessed through a `ref`, with `d3-zoom` for navigation. SVG nodes do not need to be individual React components. The existing SVG is suitable for an initial local experiment; the working graph is built from API data. SVG is the output of a particular renderer, not the application's data model.

Canvas is a viable alternative renderer. Cytoscape.js is worth considering for its built-in events, node selection, and navigation. The choice depends on interactions, presentation, and measurements, not only the number of people. Transferring Graphviz coordinates alone does not preserve edge routes. The comparison and integration boundaries are described in the [architecture](ARCHITECTURE.md).

## Decisions still open for discussion

- Should SVG be the first renderer, or should Canvas/Cytoscape be the starting point as a direction for the pet project in its own right?
- What should a node display: a name; a name and years; or a name, years, and photo?
- Should different parent-child relationship types be distinguishable directly on the graph, or primarily in the person panel?
- Is a minimap needed in the first version after testing search and the overview button?

These questions do not block an initial prototype with names, the complete graph, and search. React and the specific libraries are proposals, not dependencies already chosen by the user.
