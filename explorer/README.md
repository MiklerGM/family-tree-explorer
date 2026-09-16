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

Sign in with the owner account from `../data/credentials.txt`. The session then
survives reloads and container restarts: the refresh token is kept in
`localStorage`, the access token — which this server issues for 15 minutes — is
renewed before it expires and once more on a 401, and the signing key is pinned
in `.env` rather than generated into a volume. The password itself is never
stored, and neither token reaches the bundle or the page URL. "Sign out" clears
the stored session.

`../setup.sh --reset` recreates the accounts, so it does require signing in
again; a plain restart does not.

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
| Share a link | `#/person/<gramps_id>` in the address bar, updated as you select; recipients need their own access |
| Refresh data | "Refresh" reloads from the API in place, keeping the camera and the selected person |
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
| Fetch people + families | 126 ms | — |
| Build DOT | 4 ms | 5 ms |
| WASM init (cold / warm) | 23 ms / 0 ms | 0 ms |
| Layout | 148 ms | 1498 ms |
| Draw scene | 32 ms | 131 ms |
| DOM elements | 1 118 | 7 796 |
| Pan/zoom per frame | 16.2 ms | 16.3 ms |

What this settles:

- **WASM initialization is not a risk.** 23 ms once, then nothing. It does not
  justify avoiding `@viz-js/viz`, and the prototype does not need a static SVG.
- **Layout dominates at scale but does not block the UI.** 1.5 s for 1497 nodes
  runs in the Worker; input and navigation stay responsive.
- **Pan/zoom is free at the validation target.** 16.3 ms per frame is the
  animation frame itself: the work disappears into it. This is the measurement
  that changed the renderer decision, see below.
- **Layout direction confirmed in the browser.** With identical data and card
  sizes, `TB` yields 11184x1213 (9.22:1) and `LR` 2333x3974 (0.59:1). `LR` is the
  default; `TB` produces a canvas too wide to use as an overview.

Phone behavior, touch input, and HiDPI text sharpness are still unmeasured.

### The renderer question, answered by measurement

The first prototype let Graphviz render the whole SVG. Pan/zoom then cost
**46.9 ms per frame** at 1497 nodes — roughly 21 fps — because every one of
13 382 SVG elements was transformed on each frame. That was the strongest
argument for moving to Canvas.

The current renderer uses Graphviz for **geometry only** (`format: "json"`,
which carries node positions and edge splines), draws edges as one SVG layer,
and draws people as absolutely positioned HTML cards. Pan/zoom writes a single
CSS transform on the wrapper, so its cost no longer scales with the tree:
**16.3 ms per frame at the same 1497 nodes**, with 7 796 DOM elements.

So Canvas is not needed for the stated target, and rich cards — portraits,
themed styling, ordinary CSS and DOM events — come for free. The Canvas option
stays on the table only if the target grows well beyond ~1000 people.

Object counts in Gramps after import do not prove that the AT5 migration is complete. This work concerns browsing the existing database; migration validation remains a separate task.

## Proposed stack

React + TypeScript + Vite for the application; the existing Gramps Web API for data. Layout and rendering are separate concerns. React manages search, detail panels, and the graph container; a separate renderer manages nodes, edges, and the camera.

The implemented renderer takes geometry from Graphviz and draws everything
itself: edges in a single SVG layer, people as HTML cards. This keeps portraits,
theming and DOM events simple while pan/zoom stays a single transform. See the
measurement above for why this replaced full-SVG rendering, and the
[architecture](ARCHITECTURE.md) for the integration boundaries.

Note that Graphviz JSON does carry edge splines, so moving the geometry to
another renderer does not by itself lose the routes — only a naive
positions-only transfer does.

## Decisions still open for discussion

- Should SVG be the first renderer, or should Canvas/Cytoscape be the starting point as a direction for the pet project in its own right?
- What should a node display: a name; a name and years; or a name, years, and photo?
- Should different parent-child relationship types be distinguishable directly on the graph, or primarily in the person panel?
- Is a minimap needed in the first version after testing search and the overview button?

These questions do not block an initial prototype with names, the complete graph, and search. React and the specific libraries are proposals, not dependencies already chosen by the user.
