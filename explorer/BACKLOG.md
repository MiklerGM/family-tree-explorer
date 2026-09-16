# Backlog

Status as of September 16, 2026: the viewer is usable — full graph on a time
axis, cards with portraits, search, blood-relative highlighting, relationship
naming, a person panel with a life timeline and photographs, and a session that
survives reloads. What remains is mostly about handing it to other people:
their own URLs, refreshing without a reload, roles other than owner, phones,
and deployment. [Goal and requirements](README.md), [architecture](ARCHITECTURE.md).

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
- [x] Check long names, multiple partnerships, and the three isolated people
      against the rendered graph. Long Russian names drove the two-line card;
      half-siblings and second families drove the blood-relative walk.
- [ ] Decide whether React is worth introducing now that the panel and search
      exist as plain DOM.

Done when any of the 154 people can be found, zoomed to, opened in a panel, and followed by a return to the overview. Search and selection keep everyone else on the canvas and do not trigger layout recalculation.

At this stage, assess the chosen renderer's limitations. Compare an alternative using the same data and interactions if a specific problem emerges. Generated SVG is not a mandatory application contract.

## 2. Build the complete graph from API data

- [x] Define user login and session handling. The refresh token is stored, the
      access token renewed before expiry and on a 401, and the signing key
      pinned so restarts do not sign people out.
- [ ] Test with Member and Guest roles. Everything so far has run as owner.
- [x] Fetch the complete set; the client compares X-Total-Count with the body
      length and refuses a truncated answer rather than drawing a partial tree.
- [x] Build the graph from API handles, with family junctions, isolated people
      and every parent-child relationship type.
- [x] Run layout in a Worker with stale results discarded; Graphviz returns
      JSON geometry and the application draws the scene.
- [x] Names reach the layout engine escaped, and reach the page through
      textContent rather than as markup, so there is nothing to sanitise.
- [ ] Add data refresh: replace the graph as a whole after loading, preserving
      the camera position and selected person where possible.
- [ ] Define Explorer's own person URLs. Links out to Gramps Web exist for
      people, events and media.

Done when changes made in the standard Gramps Web interface appear after “Refresh,” without manually running a report. All people accessible to the current user are represented; missing or hidden data is not reconstructed from another user's snapshot.

## 3. Validate scale and family structures

- [ ] Compare the new graph's IDs and edges with the API and current report. Document the reason for any differences.
- [ ] Check multiple marriages with children from different couples, an unknown parent, shared ancestors, and biological/adoptive parents.
- [x] Synthetic graph of 1000 people plus families with realistic labels.
- [x] Measure loading, layout, scene creation and pan/zoom separately;
      `npm run measure`, recorded in the requirements.
- [x] Pan/zoom writes one transform and never re-runs layout.
- [ ] Show progress during layout; input, navigation, and cancellation must not freeze because layout is running on the main thread.
- [ ] Check selection and search on phones, keyboard controls, and an accessible person panel.

Done when the complete graph fits into the model and layout without losing nodes, and navigation and search remain usable on the recorded test device. Readability assessment includes real family connections, not only layout time.

## 4. Prepare for family access

- [x] Photos in the panel, lazily loaded, including those attached to events
      rather than to people; full size on click.
- [ ] Check session expiration, logout, account switching, and access denial: the previous graph and photos must not remain accessible to the next session.
- [ ] Serve the static build over HTTPS; configure `/api/` and the standard Gramps Web address.
- [x] Family data and credentials stay out of the build; `data/` is ignored in
      full and the password is never stored.
- [ ] Record the tested frontend/backend versions and brief startup instructions.

Done when an invited reader can sign in, see the complete graph permitted by their access, open a person by URL, and use detail panels without an owner account.

Done since: relationship naming between any two people, a data-problems panel,
a movable reading year marking who was alive, a life timeline per person, and
surname zones for overview navigation.

## Later, based on actual use

- [ ] Add a minimap if search and the overview are insufficient for orientation.
- [ ] Show more detailed cards when zoomed in; check the effect on density and performance.
- [ ] Add vector export of the graph that respects the user's permissions. Canvas requires a separate exporter; decide in advance whether the export must exactly reproduce the on-screen edge routes and styling.
- [ ] Add custom editing forms through the Gramps API; change history, recovery, and conflict protection become release requirements for that version.

Explorer development uses the existing Gramps Web installation. These tasks do not require rerunning setup or importing the tree again. The existing Compose configuration, setup, Gramps data, and saved reports remain unchanged in this iteration.
