// Icons extracted from the game (public/extracted/ui/icons/<name>.png), with a text fallback.
import { h } from "./dom";

let iconMap: Record<string, string> = {};

/** Optional name → file mapping written by tools/export_ui.py. */
export async function loadIconMap() {
  try {
    const res = await fetch("/extracted/ui/icons.json");
    if (res.ok) iconMap = await res.json();
  } catch {
    /* no map: use conventional names */
  }
}

export function iconUrl(name: string) {
  return iconMap[name] ? `/extracted/ui/${iconMap[name]}` : `/extracted/ui/icons/${name}.png`;
}

export function icon(name: string, alt = "") {
  const img = h("img", { class: "icon", src: iconUrl(name), alt, draggable: "false" });
  img.addEventListener("error", () => {
    const span = h("span", { class: "icon icon-missing" }, alt ? alt.split(/\s+/).map((w) => w[0]).join("").slice(0, 3) : "");
    img.replaceWith(span);
  }, { once: true });
  return img;
}
