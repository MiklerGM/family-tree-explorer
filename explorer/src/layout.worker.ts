// Graphviz runs here so that WASM initialisation and layout never block input.
// It returns geometry only — positions and edge splines. Nodes are drawn by the
// application, which is what makes rich cards and page theming possible.
import { instance } from "@viz-js/viz";

export interface LayoutRequest { id: number; dot: string }

export interface GvNode { name: string; pos?: string; width?: string; height?: string }
export interface GvDrawOp { op: string; points?: [number, number][] }
export interface GvEdge { tail: number; head: number; style?: string; _draw_?: GvDrawOp[] }
export interface GvGraph { bb: string; objects?: GvNode[]; edges?: GvEdge[] }

export interface LayoutResponse {
  id: number;
  graph?: GvGraph;
  error?: string;
  initMs: number;
  layoutMs: number;
}

let viz: Awaited<ReturnType<typeof instance>> | null = null;

self.onmessage = async (e: MessageEvent<LayoutRequest>) => {
  const { id, dot } = e.data;
  const t0 = performance.now();
  if (!viz) viz = await instance();
  const t1 = performance.now();
  let res: LayoutResponse;
  try {
    const graph = JSON.parse(viz.renderString(dot, { format: "json" })) as GvGraph;
    res = { id, graph, initMs: t1 - t0, layoutMs: performance.now() - t1 };
  } catch (err) {
    res = { id, error: String(err), initMs: t1 - t0, layoutMs: performance.now() - t1 };
  }
  self.postMessage(res);
};
