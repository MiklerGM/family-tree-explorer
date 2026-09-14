// Graphviz runs here so that WASM initialisation and layout never block input.
// Initialisation is async and happens once; renderString itself is synchronous.
import { instance } from "@viz-js/viz";

export interface LayoutRequest { id: number; dot: string }
export interface LayoutResponse {
  id: number;
  svg?: string;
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
    res = { id, svg: viz.renderString(dot, { format: "svg" }), initMs: t1 - t0, layoutMs: performance.now() - t1 };
  } catch (err) {
    res = { id, error: String(err), initMs: t1 - t0, layoutMs: performance.now() - t1 };
  }
  self.postMessage(res);
};
