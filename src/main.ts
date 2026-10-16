import { registerBosses } from "./bosses";
import { SpriteLibrary } from "./engine/tk2d";
import { App } from "./ui/app";
import { loadIconMap } from "./ui/icons";

const canvas = document.getElementById("view") as HTMLCanvasElement;
const ctx = canvas.getContext("2d")!;

async function main() {
  const [knight, spells, hitFx] = await Promise.all([
    SpriteLibrary.load("/extracted/knight"),
    SpriteLibrary.load("/extracted/spells").catch(() => null),
    SpriteLibrary.load("/extracted/effects/hit").catch(() => null),
    loadIconMap(),
  ]);
  registerBosses();
  const app = new App(canvas, ctx, knight, spells, hitFx);
  await app.init();
  if (import.meta.env.DEV) (window as unknown as { app: App }).app = app;
  window.dispatchEvent(new Event("game-ready"));
}

main().catch((err) => {
  const el = document.getElementById("error")!;
  el.hidden = false;
  const msg = err instanceof Error ? err.message : String(err);
  el.textContent = `Failed to start:\n${msg}` +
    (msg.includes("anim.json") ? "\n\nExtract the game assets first — see README.md." : "");
  console.error(err);
});
