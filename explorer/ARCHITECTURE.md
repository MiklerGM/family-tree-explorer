# Architecture proposal

Status: discussion and approach validation, September 14, 2026. [Requirements](README.md) define the scope; the [backlog](BACKLOG.md) defines the sequence.

## Data flow

```mermaid
flowchart LR
    API["Gramps Web API"] --> Snapshot["People and families in browser memory"]
    Snapshot --> Graph["Complete graph of people and family junctions"]
    Graph --> Layout["Layout: positions, dimensions, and relationship routes"]
    Layout --> Renderer["Separate renderer: SVG or Canvas"]
    Renderer --> View["Zoom, search, selection"]
    Snapshot --> Details["Person details"]
```

Gramps Web is the source of editable data. The frontend keeps the retrieved objects and viewing state in memory. Data loading, graph construction, layout, and interaction are separate, simple functions/components. Explicit TypeScript types are enough to connect them; a general-purpose engine with plugins is not needed at the start. The implementation uses one renderer. The diagram above separates responsibilities; it does not require implementing both rendering methods or a universal drawing-command format in advance.

## Application components

| Component | Proposed choice | Reason |
|---|---|---|
| Interface | React + TypeScript | Search, details panels, selection state; forms can be added gradually |
| Build | Vite | Static application, development proxy, Worker support |
| Loading | `fetch`, AbortController | A small number of requests and explicit graph refresh |
| State | React hooks; graph and person index in memory | One screen with a selected person and a data snapshot |
| Layout | Graphviz `dot`; `@viz-js/viz` in the browser | Already works with the entire database; directed graphs and family junctions |
| Graph view | First candidate: a separate SVG renderer; alternative: Canvas/Cytoscape.js | The rendering format does not define the data model or require a React component for every node |
| Navigation | For SVG: `d3-zoom`, `d3-selection`; for Cytoscape: its API | Mouse/touch, zoom, and programmatic camera movement |
| Styling | CSS | Simple cards, a panel, and responsive positioning |
| Backend | The existing Gramps Web API | Users, permissions, data, photos |

[Vite](https://vite.dev/guide/), [Viz API](https://viz-js.com/api/), and [d3-zoom](https://d3js.org/d3-zoom) document the required technical capabilities. Naming these libraries does not imply that they have been benchmarked in the browser.

## Implemented renderer

Graphviz runs in a Worker and returns `format: "json"` — node positions, sizes
and edge splines. The application draws edges into one SVG layer and each person
as an absolutely positioned HTML card carrying a portrait, name and years.
Pan/zoom writes one CSS transform on the wrapper element.

This was chosen on measurement, not preference: rendering the full Graphviz SVG
cost 46.9 ms per frame while panning at 1497 nodes, against 16.3 ms for the
current approach. The numbers and the reasoning are in the
[requirements](README.md). Node boxes are declared to Graphviz at the exact pixel
size of the card, so reserved space matches what is drawn.

Below a zoom threshold the cards drop portraits and text and become plain
coloured marks. The structure stays readable at overview scale and the browser
stops laying out text nobody can read.

The DOT output from the native report is useful for the prototype, but it is not the application's data model: it lacks the complete set of facts, API handles, and all distinctions between types of parenthood. The working frontend builds its view from the JSON API.

## Graph and identifiers

- One person corresponds to one node in the complete graph, even when they appear in several branches or have several partnerships.
- A family is a separate junction node. Edges run from its parents/partners to the family and from the family to its children. A family record alone does not imply a registered marriage.
- All people visible to the user are added independently of edges. Otherwise, isolated people and disconnected components would be lost.
- `handle` is the object key for the API and internal references within the current tree. The entity type is part of the node key: for example, `person:<handle>` / `family:<handle>`. Persisted view settings are also scoped to the tree; handles are not guaranteed to remain unchanged after an arbitrary reimport.
- `gramps_id` is used for display and links to the standard interface. First and last names are not keys.
- In the current SVG, the `<title>` element contains `gramps_id`. This is an acceptable temporary bridge to the API; the working renderer uses its own keys based on handles. Sequential `nodeN` values are not stored as identifiers.
- The `frel` / `mrel` fields in `child_ref_list` are preserved in the view: the type of parenthood applies to each parent individually. Do not convert all relationships to biological ones or silently choose only one parental family.

Graphviz calculates coordinates and routes. The application adapter supplies family semantics, labels, and edge styles. Relationships must not be removed automatically to produce a more convenient tree.

## API contract

The following requests were successfully verified against the local API 3.21.1:

```text
GET /api/people/?keys=handle,gramps_id,primary_name,family_list,parent_family_list,profile&profile=self
GET /api/families/?keys=handle,gramps_id,father_handle,mother_handle,child_ref_list,type
```

Without the `page` parameter, the current server returned all 154 people and 59 families; `X-Total-Count` matched the response lengths. `profile=self` includes the display name, gender, birth, and death. Searching name variants will also require `alternate_names`. Detailed events and media are loaded when the person details panel opens.

If pagination is introduced, all pages must be loaded before constructing the complete graph. Loading only the first page does not meet the requirements.

Two GET requests do not provide an atomic database snapshot. For the first version, combine their results into a new UI state after loading completes, validate references, and clearly show errors or incomplete data. `object_counts` and the database schema version do not prove the absence of concurrent changes. If the results are inconsistent, offer a reload; do not invent missing people. Do not recover objects hidden by permissions from an old SVG or through another account.

The standard person link has the form `/person/<gramps_id>`, with the identifier URL-encoded. Custom links and API requests may use the handle. The exact prefix of the standard interface is set by the deployment configuration. [GrampsjsObjectLink](https://github.com/gramps-project/gramps-web/blob/master/src/components/GrampsjsObjectLink.js).

Before implementation, check the contract against `/api/swagger-ui` for the installed version. The requests verified today do not guarantee the same behavior in an arbitrary future `latest`. [API documentation](https://www.grampsweb.org/development/backend/api/).

## Layout and renderer

Graphviz can produce both SVG and JSON containing geometry. Generating SVG is not a prerequisite for using its layout. The JSON includes positions, dimensions, and route descriptions; moving to another renderer requires aligning units, coordinate origins, card dimensions, and edge routes. [Graphviz JSON](https://graphviz.org/docs/outputs/json/).

Browser-based Graphviz uses `@viz-js/viz` in a Worker: `renderString` for SVG, or JSON output for the selected adapter. WASM initialization is asynchronous; rendering itself is synchronous. An outdated Worker response must not replace a newer one. Layout runs when the data or layout settings change; moving the camera and selecting a person do not trigger it. [Viz API](https://viz-js.com/api/), [Vite Workers](https://vite.dev/guide/features.html#web-workers).

Layout settings belong to the view. The on-screen graph does not need the print-page constraints `size` and `ratio=fill`. All people, families, and disconnected components are preserved regardless of the selected direction and styling.

## Separating the graph view from React

React creates the container through a `ref`, the search interface, and the person panel. The renderer is created when the container mounts and destroyed when it unmounts, including its event handlers. This applies equally to SVG and Canvas. Passing the selected person's ID to React is a regular event; the camera position and each frame of movement remain inside the renderer. [Integrating an external widget with React](https://react.dev/reference/react/useEffect#controlling-a-non-react-widget).

SVG nodes do not have to become JSX components. With this approach, pan/zoom changes a group's transform while preserving the original Graphviz transform; React does not recreate the SVG DOM on every frame. A large DOM still has a cost, which must be measured. Canvas can also be wrapped in React components for individual shapes, so choosing Canvas alone does not determine the cost of React updates.

## SVG and Canvas: choosing for Explorer

| Criterion | Separate SVG renderer | Canvas through Cytoscape.js |
|---|---|---|
| Using the current report | Preserves nodes and calculated routes | Requires data/coordinates and adapting routes to another renderer |
| Nodes and events | DOM, CSS, delegated clicks | Graph elements, styles, and events provided by the library |
| Zooming | The browser draws vector elements | The renderer redraws the scene for the current zoom and pixel density |
| Text | Native selection and search may be available | Search, copying, and an accessible representation are provided through the application's HTML interface |
| Export | SVG is already a vector document | PNG/JPEG are supported by the library; vector export is designed separately |
| Main cost | DOM and drawing a large number of elements | Drawing text, images, and lines; Canvas does not guarantee faster rendering for every graph |

SVG remains the first candidate for the current viewing use case: it preserves Graphviz's output, and the target size alone does not prove that Canvas is necessary. If Canvas is chosen, Cytoscape.js is recommended for its built-in navigation and element selection. In both cases, the detailed person panel and accessible search remain ordinary HTML/React. Limits related to scene size, labels, and images are checked on the target devices. [Cytoscape.js](https://js.cytoscape.org/), [Canvas optimization](https://developer.mozilla.org/en-US/docs/Web/API/Canvas_API/Tutorial/Optimizing_canvas).

The `Graphviz JSON → Cytoscape preset` approach transfers node positions but does not automatically preserve Graphviz splines. Cytoscape has its own edge-drawing rules. The inspected source of the `cytoscape.js-elk` adapter transfers node positions but does not transfer ELK edge sections; its `new ELK()` also does not configure a Worker. If Canvas is chosen, the quality of family relationship routes and layout execution off the main thread must be verified separately, rather than considered solved by installing the plugin. [ELK adapter source](https://github.com/cytoscape/cytoscape.js-elk/blob/master/src/layout.js).

Both approaches treat labels as text. Inserted SVG requires correct escaping and sanitization of active content. Canvas requires checks for text sharpness, Cyrillic characters, and zooming; the person's name must be available to copy in the details panel. Adding HTML overlays above every Canvas node would increase the DOM again, so complex forms should initially live in the selected person's panel.

## Access and deployment

For trusted relatives who need to view all information, Gramps provides the **Member** role: read access, including private data. **Guest** can read non-private data. The first version must work with the appropriate role, rather than simply hiding write buttons in an owner's interface. [Gramps Web roles](https://www.grampsweb.org/install_setup/users/).

The user session is obtained through the Gramps API; passwords and tokens are not included in the frontend bundle, Vite environment variables, or URLs. The `../data/credentials.txt` file is used only for local installation checks. The specific method for storing and refreshing the browser session must be decided when implementing login; the current prototype is not a complete authentication solution.

Verified login: `POST /api/token/` with `username` / `password`. Subsequent requests use a Bearer access token; the standard frontend refreshes it through `POST /api/token/refresh/` with a Bearer refresh token. These are session-management operations: the view-only version does not modify people, families, or other tree objects. [Standard API client](https://github.com/gramps-project/gramps-web/blob/master/src/api.js).

For development, Vite proxies `/api/` to the local Gramps Web instance. For deployment, the static build and API are available under one origin through the existing reverse proxy. A separate BFF is not needed for the GET requests described here. The standard interface retains a separate address. Choose the specific proxy configuration after the addresses have been determined.

Family SVG/JSON files are not placed in public static assets. The working graph is built from API data available to the current user. On logout or user change, clear the graph, person details, and request results; an old response must not restore the previous session. Photos follow the same permissions.

## Alternatives and verification limits

| Alternative | When it is more useful |
|---|---|
| React Flow + ELK.js | Complex React cards and editing relationships on the graph are needed; the additional work on node dimensions, ports, and edge routes is justified |
| Custom SVG renderer using Graphviz coordinates | The generated SVG limits styling, but the layout quality is satisfactory |

React Flow does not calculate graph layout itself. Its official ELK example transfers calculated positions; edge routes and genealogical constraints require separate verification. [React Flow layout](https://reactflow.dev/learn/layouting/layouting), [ELK example](https://reactflow.dev/examples/layout/elkjs).

The validation target is around 1000 **people plus families**, with all components and relationships preserved. Measure API loading, WASM/layout, scene creation, pan/zoom, search, and opening person details separately. A native `dot` run does not establish browser performance. Alongside the current tree, examples are needed for remarriages, a shared ancestor, adoptive parents, long names, and disconnected components. When comparing renderers, use the same data, card dimensions, and label content; the comparison applies to the implementations tested and does not establish that one format is superior in general.
