# Backlog

Status as of September 14, 2026: the full-graph view works — person cards with
portraits, search, selection and a details panel. Built from API data, rendered
with Graphviz geometry plus HTML cards. [Goal and requirements](README.md), [architecture](ARCHITECTURE.md).

## 1. Validate the core UX

- [x] Create a minimal TypeScript + Vite application. **React deferred**: the
      measurement harness needs no framework, and the choice is better made once
      the interface work begins.
- [x] Choose the first renderer: Graphviz geometry, SVG edge layer, HTML cards.
      Measurement retired the Canvas question for the stated target — pan/zoom
      went from 46.9 ms to 16.3 ms per frame at 1497 nodes.
- [x] Display the complete graph, built from API handles rather than the report DOT.
- [x] Add pan/zoom, zoom buttons and “Fit all” via `d3-zoom`. Touch and trackpad
      input are still unchecked.
- [x] Map nodes to the people returned by the API through handles; add search and
      selection highlighting.
- [x] Open a panel for the selected person with portrait, dates, relatives and a
      link to the standard Gramps Web interface.
- [ ] Check long names, multiple partnerships, and the three isolated people
      against the rendered graph rather than against the data.
- [ ] Decide whether React is worth introducing now that the panel and search
      exist as plain DOM.

Done when any of the 154 people can be found, zoomed to, opened in a panel, and followed by a return to the overview. Search and selection keep everyone else on the canvas and do not trigger layout recalculation.

At this stage, assess the chosen renderer's limitations. Compare an alternative using the same data and interactions if a specific problem emerges. Generated SVG is not a mandatory application contract.

## 2. Build the complete graph from API data

- [ ] Define user login and session handling; test with Member and Guest roles. Keep secrets out of the code and build output.
- [ ] Fetch the complete set of people and families; verify record counts, references, and network error handling. Do not present the first page as the entire database.
- [ ] Build the graph using API handles, family nodes, and separate components; preserve all parent-child relationship types.
- [ ] Run layout off the main thread and handle errors and stale results. For Graphviz, choose SVG or JSON output according to the renderer.
- [ ] If Canvas is chosen, adapt positions, sizes, and edge routes to the renderer. Check connections between family nodes, parents, and children; transferring coordinates alone is insufficient.
- [ ] Check unusual names, Cyrillic text, and label dimensions. For SVG, check escaping, sanitization, and actual text elements; for Canvas, check sharpness with zoom/HiDPI and an accessible HTML representation of the selected person.
- [ ] Add data refresh: replace the graph as a whole after loading, preserving the camera position and selected person where possible.
- [ ] Define Explorer's person URLs and build standard Gramps Web links separately using `gramps_id`.

Done when changes made in the standard Gramps Web interface appear after “Refresh,” without manually running a report. All people accessible to the current user are represented; missing or hidden data is not reconstructed from another user's snapshot.

## 3. Validate scale and family structures

- [ ] Compare the new graph's IDs and edges with the API and current report. Document the reason for any differences.
- [ ] Check multiple marriages with children from different couples, an unknown parent, shared ancestors, and biological/adoptive parents.
- [ ] Check a synthetic graph of about 1000 people plus families, with multiple components and realistic labels.
- [ ] Measure cold/warm loading, layout, scene creation, pan/zoom, and search separately; record the browser and device.
- [ ] Check that pan/zoom does not trigger layout recalculation or React updates for all nodes on every frame.
- [ ] Show progress during layout; input, navigation, and cancellation must not freeze because layout is running on the main thread.
- [ ] Check selection and search on phones, keyboard controls, and an accessible person panel.

Done when the complete graph fits into the model and layout without losing nodes, and navigation and search remain usable on the recorded test device. Readability assessment includes real family connections, not only layout time.

## 4. Prepare for family access

- [ ] Add photos to the person panel with permission checks and on-demand loading.
- [ ] Check session expiration, logout, account switching, and access denial: the previous graph and photos must not remain accessible to the next session.
- [ ] Serve the static build over HTTPS; configure `/api/` and the standard Gramps Web address.
- [ ] Check that source family SVG/JSON files and credentials are not included in the public build.
- [ ] Record the tested frontend/backend versions and brief startup instructions.

Done when an invited reader can sign in, see the complete graph permitted by their access, open a person by URL, and use detail panels without an owner account.

## Later, based on actual use

- [ ] Add a minimap if search and the overview are insufficient for orientation.
- [ ] Show more detailed cards when zoomed in; check the effect on density and performance.
- [ ] Highlight the relationship path between two people while retaining all other nodes.
- [ ] Add vector export of the graph that respects the user's permissions. Canvas requires a separate exporter; decide in advance whether the export must exactly reproduce the on-screen edge routes and styling.
- [ ] Add custom editing forms through the Gramps API; change history, recovery, and conflict protection become release requirements for that version.

Explorer development uses the existing Gramps Web installation. These tasks do not require rerunning setup or importing the tree again. The existing Compose configuration, setup, Gramps data, and saved reports remain unchanged in this iteration.
