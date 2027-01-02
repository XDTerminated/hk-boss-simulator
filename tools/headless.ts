// Shared by the headless tests: the extracted assets are read from public/ (no dev server), and a pad the test holds itself.
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { ACTIONS, type ActionName, PlayerAction } from "../src/engine/input";

(globalThis as { __ASSET_BASE__?: string }).__ASSET_BASE__ = "http://localhost";

/** Assets that were asked for and are not in public/. */
export const missingAssets = new Set<string>();

globalThis.fetch = (async (url: unknown) => {
  const path = decodeURIComponent(new URL(String(url)).pathname), file = fileURLToPath(new URL(`../public${path}`, import.meta.url));
  if (fs.existsSync(file)) return new Response(new Uint8Array(fs.readFileSync(file)));
  missingAssets.add(path.slice(1));
  return new Response("", { status: 404 });
}) as typeof fetch;

/** The part of a canvas context a Fight reads when nothing is drawn. */
export const ctx = { canvas: { width: 1600, height: 900 } } as unknown as CanvasRenderingContext2D;

/** Stands in for src/engine/input.ts Input: the actions in `held` are down. */
export class FakeInput {
  actions = {} as Record<ActionName, PlayerAction>;
  held = new Set<ActionName>();
  moveX = 0;
  moveY = 0;
  enabled = true;
  bindings = {} as never;

  constructor() {
    for (const a of ACTIONS) this.actions[a.name] = new PlayerAction(a.name === "up" || a.name === "down" ? 0.5 : 0.3);
  }

  update() {
    for (const a of ACTIONS) this.actions[a.name].commit(this.held.has(a.name) ? 1 : 0);
    const x = (this.held.has("right") ? 1 : 0) - (this.held.has("left") ? 1 : 0);
    const y = (this.held.has("up") ? 1 : 0) - (this.held.has("down") ? 1 : 0);
    // (InControl's circular dead zone: a diagonal is a unit vector)
    const m = Math.hypot(x, y), k = m ? Math.min(1, Math.max(0, (m - 0.15) / 0.8)) / m : 0;
    this.moveX = x * k;
    this.moveY = y * k;
  }
}
