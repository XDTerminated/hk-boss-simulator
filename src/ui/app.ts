// Application shell: title → equipment → boss select → fight → results, plus pause, controls and audio.
import { type BossLevel, BOSSES, type BossEntry, LEVELS } from "../bosses/registry";
import { Time } from "../engine/time";
import { AudioSystem, loadVolumes, saveVolumes } from "../engine/audio";
import { ACTIONS, type ActionName, type Bindings, defaultBindings, Input, keyLabel, padLabel } from "../engine/input";
import type { SpriteLibrary } from "../engine/tk2d";
import { Fight, type FightOutcome } from "../game/fight";
import {
  CHARMS, type Loadout, loadLoadout, NAIL_NAMES, notchesUsed, saveLoadout, SPELL_NAMES,
} from "../game/loadout";
import { clear, h } from "./dom";
import { clearBossTitles } from "../render/effects";
import { FxLayer } from "../render/fx";
import { loadCharmArt } from "../hero/charmAssets";
import { Hud } from "./hud";
import { icon } from "./icons";
import { MenuNav, NavHub } from "./nav";

type Screen = "title" | "equipment" | "bosses" | "fight" | "controls" | "audio";

export class App {
  readonly input = new Input();
  readonly audio: AudioSystem;
  loadout: Loadout = loadLoadout();
  private ui: HTMLElement;
  private nav: MenuNav | null = null;
  private fight: Fight | null = null;
  private hud: Hud;
  private boss: BossEntry | null = null;
  /** The difficulty picked on the boss screen: one of Godhome's, or null for the bosses' own rooms. */
  private level = loadLevel();
  private screen: Screen = "title";
  private last = 0;
  private infoEl: HTMLElement;
  showInfo = false;
  /** Set when the pause menu closes: ignore Pause until it has been released. */
  private pauseLatch = false;

  constructor(
    private canvas: HTMLCanvasElement,
    private ctx: CanvasRenderingContext2D,
    private knight: SpriteLibrary,
    private spellLib: SpriteLibrary | null = null,
    private hitFxLib: SpriteLibrary | null = null,
  ) {
    this.ui = document.getElementById("ui")!;
    this.infoEl = document.getElementById("info")!;
    this.audio = new AudioSystem();
    this.hud = new Hud();
    NavHub.install(() => this.input.bindings);
    window.addEventListener("pointerdown", () => this.audio.resume());
    // the browser takes the keyboard away (another window or tab): pause instead of leaving the Knight standing there
    const lostFocus = () => {
      if (this.screen === "fight" && this.fight && !this.nav && !this.fight.debug.paused) this.showPause();
    };
    window.addEventListener("blur", lostFocus);
    document.addEventListener("visibilitychange", () => { if (document.hidden) lostFocus(); });
    window.addEventListener("keydown", (e) => {
      this.audio.resume();
      if (this.screen === "fight" && this.fight && !this.nav) this.fightKey(e);
    });
    requestAnimationFrame((t) => this.loop(t));
  }

  async init() {
    void this.audio.loadBank("/extracted/audio/ui", "ui", 2); // menu sounds first
    void this.audio.loadBank("/extracted/audio/knight", "knight");
    await this.hud.load();
    this.showTitle();
  }

  // ----------------------------------------------------------------- loop

  private loop(t: number) {
    // schedule the next frame first: an exception in one frame must not stop the game for good
    requestAnimationFrame((tt) => this.loop(tt));
    const dt = this.last ? (t - this.last) / 1000 : 1 / 60;
    this.last = t;
    this.resize();
    if (this.fight && this.screen === "fight") {
      this.fight.frame(dt);
      this.hud.draw(this.ctx, this.fight, dt);
      this.fight.drawBlanker(this.ctx);
      this.updateInfo();
      const pause = this.input.actions.pause;
      if (this.pauseLatch && !pause.isPressed) this.pauseLatch = false;
      if (!this.nav && !this.pauseLatch && pause.wasPressed && !this.fight.debug.paused && !this.fight.timeSlowed) this.showPause(); // PauseGameToggle: ignored while TimeSlowed
    } else {
      this.drawMenuBackdrop();
      if (this.infoEl.textContent) this.infoEl.textContent = "";
    }
    const real = Math.min(dt, 0.1);
    this.audio.update(this.fight ? (this.fight.debug.paused ? 0 : Time.deltaTime) : real, real);
  }

  private resize() {
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(window.innerWidth * dpr), hh = Math.round(window.innerHeight * dpr);
    if (this.canvas.width !== w || this.canvas.height !== hh) {
      this.canvas.width = w;
      this.canvas.height = hh;
    }
  }

  private drawMenuBackdrop() {
    const c = this.ctx;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.fillStyle = "#000";
    c.fillRect(0, 0, this.canvas.width, this.canvas.height);
  }

  // ------------------------------------------------------------- screens

  private mount(screen: Screen, el: HTMLElement, onBack?: () => void, columns?: number) {
    this.nav?.dispose();
    this.nav = null;
    // the same screen with a value changed: no fade, and it stays scrolled where it was
    const before = this.ui.firstElementChild, same = before?.className.replace(" still", "") === el.className, top = same ? before!.scrollTop : 0;
    clear(this.ui);
    this.screen = screen;
    if (same) el.classList.add("still");
    this.ui.append(el);
    el.scrollTop = top;
    this.ui.hidden = false;
    this.nav = new MenuNav(el, { onBack, columns });
    this.uiSound("ui_change_selection");
  }

  private unmount() {
    this.nav?.dispose();
    this.nav = null;
    clear(this.ui);
    this.ui.hidden = true;
  }

  private uiSound(name: string) {
    this.audio.play(name, { volume: 0.8, ui: true });
  }

  private item(label: string, onClick: () => void, extra: { class?: string; sub?: string } = {}) {
    return h("button", { class: `menu-item ${extra.class ?? ""}`, "data-nav": true, onclick: () => { this.uiSound("ui_button_confirm"); onClick(); } },
      h("span", { class: "pointer left" }), h("span", { class: "label" }, label), extra.sub ? h("span", { class: "sub" }, extra.sub) : null,
      h("span", { class: "pointer right" }));
  }

  /** A button with a list of values: left and right step through them, a click takes the next. */
  private stepper(key: string, label: string, values: readonly string[], at: number, set: (v: number) => void, iconName?: string) {
    const step = (d: number) => {
      set((at + d + values.length) % values.length);
      this.uiSound("ui_change_selection");
    };
    const el = h("button", { class: "equip-stepper", "data-nav": true, "data-adjust": true, "data-key": key, onclick: () => step(1) },
      iconName ? icon(iconName) : null, h("span", { class: "name" }, label), h("span", { class: "value" }, "‹ ", values[at], " ›"));
    el.addEventListener("navleft", () => step(-1));
    el.addEventListener("navright", () => step(1));
    return el;
  }

  private title(text: string) {
    return h("div", { class: "title-block" }, h("h1", {}, text), h("div", { class: "fleur top" }));
  }

  showTitle() {
    this.dropFight();
    this.audio.stopMusic(0.5);
    const el = h("div", { class: "screen title-screen" },
      h("div", { class: "logo" }),
      h("div", { class: "subtitle" }, "Boss Trainer"),
      h("nav", { class: "menu" },
        this.item("Start", () => this.showEquipment()),
        this.item("Controls", () => this.showControls(() => this.showTitle())),
        this.item("Audio", () => this.showAudio(() => this.showTitle())),
      ),
    );
    this.mount("title", el);
  }

  // ---- equipment

  showEquipment() {
    const l = this.loadout;
    const save = () => saveLoadout(l);
    const rerender = (focus?: string) => {
      const idx = this.nav?.index ?? 0;
      this.showEquipment();
      if (focus) {
        const el = this.ui.querySelector<HTMLElement>(`[data-key="${focus}"]`);
        if (el && this.nav) this.nav.select(Array.from(this.ui.querySelectorAll("[data-nav]")).indexOf(el));
      } else this.nav?.select(idx);
    };

    const toggle = (key: string, label: string, get: () => boolean, set: (v: boolean) => void, iconName?: string) =>
      h("button", {
        class: `equip-toggle ${get() ? "on" : "off"}`, "data-nav": true, "data-key": key,
        onclick: () => { set(!get()); save(); this.uiSound("ui_button_confirm"); rerender(key); },
      }, iconName ? icon(iconName) : null, h("span", { class: "name" }, label), h("span", { class: "state" }, get() ? "Equipped" : "—"));

    const stepper = (key: string, label: string, values: string[], get: () => number, set: (v: number) => void, iconFor?: (v: number) => string) =>
      this.stepper(key, label, values, get(), (v) => { set(v); save(); rerender(key); }, iconFor?.(get()));

    const used = notchesUsed(l);
    const over = used > l.notches;
    const charms = CHARMS.map((c) => {
      const on = l.charms.includes(c.id);
      return h("button", {
        class: `charm ${on ? "on" : ""}`, "data-nav": true, "data-row": true, "data-key": `charm${c.id}`,
        title: `${c.name} — ${c.cost} notch${c.cost === 1 ? "" : "es"}`,
        onclick: () => {
          // as in the game: a charm can be equipped only while a notch is free (so at most one charm overcharms)
          if (!on && notchesUsed(l) >= l.notches) {
            this.uiSound("charm_click_in");
            return;
          }
          l.charms = on ? l.charms.filter((x) => x !== c.id) : [...l.charms, c.id];
          l.overcharmed = notchesUsed(l) > l.notches;
          save();
          this.uiSound("charm_click_in");
          rerender(`charm${c.id}`);
        },
      }, icon(`charm_${c.id}`, c.name), h("span", { class: "cost" }, "●".repeat(c.cost)));
    });

    const sel = l.charms.map((id) => CHARMS[id - 1]);
    const el = h("div", { class: "screen equipment" },
      this.title("Equipment"),
      h("div", { class: "equip-grid" },
        h("section", {},
          h("h2", {}, "Abilities"),
          toggle("dash", "Mothwing Cloak", () => l.abilities.mothwingCloak, (v) => (l.abilities.mothwingCloak = v), "ability_mothwing_cloak"),
          toggle("shade", "Shade Cloak", () => l.abilities.shadeCloak, (v) => (l.abilities.shadeCloak = v), "ability_shade_cloak"),
          toggle("claw", "Mantis Claw", () => l.abilities.mantisClaw, (v) => (l.abilities.mantisClaw = v), "ability_mantis_claw"),
          toggle("wings", "Monarch Wings", () => l.abilities.monarchWings, (v) => (l.abilities.monarchWings = v), "ability_monarch_wings"),
          toggle("crystal", "Crystal Heart", () => l.abilities.crystalHeart, (v) => (l.abilities.crystalHeart = v), "ability_crystal_heart"),
          toggle("dreamnail", "Dream Nail", () => l.abilities.dreamNail, (v) => (l.abilities.dreamNail = v), "ability_dream_nail"),
          toggle("isma", "Isma's Tear", () => l.abilities.ismasTear, (v) => (l.abilities.ismasTear = v), "ability_ismas_tear"),
          h("h2", {}, "Nail Arts"),
          toggle("cyclone", "Cyclone Slash", () => l.nailArts.cyclone, (v) => (l.nailArts.cyclone = v), "art_cyclone_slash"),
          toggle("greatslash", "Great Slash", () => l.nailArts.greatSlash, (v) => (l.nailArts.greatSlash = v), "art_great_slash"),
          toggle("dashslash", "Dash Slash", () => l.nailArts.dashSlash, (v) => (l.nailArts.dashSlash = v), "art_dash_slash"),
          h("h2", {}, "Spells"),
          stepper("fireball", "Fireball", [...SPELL_NAMES.fireball], () => l.spells.fireball, (v) => (l.spells.fireball = v as 0 | 1 | 2), (v) => (v === 2 ? "spell_shade_soul" : "spell_vengeful_spirit")),
          stepper("quake", "Dive", [...SPELL_NAMES.quake], () => l.spells.quake, (v) => (l.spells.quake = v as 0 | 1 | 2), (v) => (v === 2 ? "spell_descending_dark" : "spell_desolate_dive")),
          stepper("scream", "Scream", [...SPELL_NAMES.scream], () => l.spells.scream, (v) => (l.spells.scream = v as 0 | 1 | 2), (v) => (v === 2 ? "spell_abyss_shriek" : "spell_howling_wraiths")),
        ),
        h("section", {},
          h("h2", {}, "Nail"),
          stepper("nail", "Nail", NAIL_NAMES, () => l.nailLevel, (v) => (l.nailLevel = v as Loadout["nailLevel"]), (v) => `nail_${v}`),
          h("div", { class: "hint" }, `Damage ${5 + 4 * l.nailLevel}`),
          h("h2", {}, "Vitality"),
          stepper("masks", "Masks", ["5", "6", "7", "8", "9"], () => l.masks - 5, (v) => (l.masks = v + 5)),
          stepper("vessels", "Soul Vessels", ["0", "1", "2", "3"], () => l.soulVessels, (v) => (l.soulVessels = v)),
          stepper("notches", "Charm Notches", ["3", "4", "5", "6", "7", "8", "9", "10", "11"], () => l.notches - 3, (v) => {
            l.notches = v + 3;
            l.overcharmed = notchesUsed(l) > l.notches;
          }),
        ),
        h("section", { class: "charms-section" },
          h("h2", {}, "Charms"),
          h("div", { class: `notches ${over ? "over" : ""}` }, `Notches ${used} / ${l.notches}`, over ? h("span", { class: "overcharmed" }, " — Overcharmed (double damage taken)") : null),
          h("div", { class: "equipped-list" }, sel.length ? sel.map((c) => c.name).join(" · ") : "No charms equipped"),
          h("div", { class: "charm-grid" }, charms),
        ),
      ),
      h("nav", { class: "menu row" },
        this.item("Choose Boss", () => this.showBosses()),
        this.item("Back", () => this.showTitle()),
      ),
    );
    this.mount("equipment", el, () => this.showTitle());
  }

  // ---- boss select

  /** The level a boss is fought at: those only Godhome has can't do without, those it hasn't got have none. */
  private levelOf(b: BossEntry): BossLevel | undefined {
    return b.godhome ? this.level ?? (b.godhome === "only" ? 0 : undefined) : undefined;
  }

  showBosses() {
    const place = (b: BossEntry) => {
      const level = this.levelOf(b);
      return level === undefined ? b.area : `Godhome · ${LEVELS[level]}`;
    };
    const hints = [
      "Every boss in the room where you meet it. Those only Godhome has are fought Attuned.",
      "The Hall of Gods' first difficulty.",
      "More health or a harder room, and every hit takes twice the masks.",
      "Ascended, and a single hit ends the fight.",
    ];
    const el = h("div", { class: "screen bosses" },
      this.title("Choose Your Foe"),
      h("div", { class: "difficulty" },
        this.stepper("level", "Difficulty", ["Own Room", ...LEVELS], this.level === null ? 0 : this.level + 1, (v) => {
          this.level = v ? ((v - 1) as BossLevel) : null;
          saveLevel(this.level);
          this.showBosses();
          this.nav?.select(0);
        }),
        h("div", { class: "hint" }, hints[this.level === null ? 0 : this.level + 1]),
      ),
      h("div", { class: "boss-list" },
        BOSSES.map((b) =>
          h("button", { class: "boss-card", "data-nav": true, onclick: () => { this.uiSound("ui_button_confirm"); void this.startFight(b); } },
            h("div", { class: "portrait" }, b.portrait ? h("img", { src: b.portrait, alt: "" }) : icon(`boss_${b.id}`)),
            h("div", { class: "boss-text" }, h("div", { class: "boss-name" }, b.name), h("div", { class: "boss-area" }, place(b)),
              h("div", { class: "boss-desc" }, b.description)),
          ),
        ),
      ),
      h("nav", { class: "menu" }, this.item("Back", () => this.showEquipment())),
    );
    this.mount("bosses", el, () => this.showEquipment());
    this.nav!.select(1); // the first boss, below the difficulty
  }

  // ---- fight

  async startFight(boss: BossEntry) {
    this.boss = boss;
    this.dropFight(); // restart / retry: the old fight stops and goes quiet immediately, not after loading
    this.unmount();
    this.screen = "fight";
    const loading = h("div", { class: "screen loading" }, h("div", { class: "loading-text" }, "Loading…"));
    this.ui.append(loading);
    this.ui.hidden = false;
    const fx = new FxLayer(this.hitFxLib);
    let arena, charmArt;
    try {
      arena = await boss.build({ audio: this.audio, knight: this.knight, level: this.levelOf(boss) });
      [charmArt] = await Promise.all([loadCharmArt(this.loadout.charms, this.loadout.abilities), fx.loadCrack()]);
    } catch (e) {
      console.error(e);
      clear(this.ui);
      this.ui.append(h("div", { class: "screen" }, this.title("Failed to load"), h("p", { class: "error-text" }, String(e))));
      this.nav = new MenuNav(this.ui, { onBack: () => this.showBosses() });
      return;
    }
    clear(this.ui);
    this.ui.hidden = true;
    this.input.enabled = true;
    this.input.resume();
    // a fresh audio session per fight: everything the previous fight left playing (Gruz's buzz, loops) is cut
    this.audio.beginSession();
    const fight = new Fight(this.ctx, arena, this.input, this.knight, this.audio, this.loadout, this.spellLib, fx, charmArt);
    fight.debug.hitboxes = this.showInfo;
    fight.debug.timeScale = this.gameSpeed;
    fight.onEnd = (o) => this.showResults(o);
    this.fight = fight;
    this.hud.reset(fight);
  }

  /** Leave the current fight: silence every sound it started. */
  private dropFight() {
    this.fight?.dispose();
    this.fight = null;
    this.audio.endSession(0.25);
    this.audio.stopMusic(0.5); // also cancels music still waiting for its clip to download
    clearBossTitles();
    this.input.reset();
  }

  private fightKey(e: KeyboardEvent) {
    const b = this.input.bindings;
    // (pause is polled from the game's input in loop(), so gamepad and mouse bindings work too)
    if (b.pause.keys.includes(e.code)) e.preventDefault();
    if (e.code === "F1") {
      e.preventDefault();
      this.showInfo = !this.showInfo;
      if (this.fight) this.fight.debug.hitboxes = this.showInfo;
    }
  }

  /** Game Speed (pause menu): kept across retries. */
  private gameSpeed = 1;

  private showPause() {
    const f = this.fight;
    if (!f || f.ended || (f.hero.disablePause && !f.debug.paused)) return;
    f.debug.paused = true;
    f.shake.cancel(); // SetPausedState: StopCameraShake
    this.input.enabled = false;
    this.audio.setPaused(true);
    // (a boss title on screen stays: it runs on scaled game time, so it freezes with the fight)
    const resume = () => {
      this.unmount();
      this.screen = "fight";
      f.debug.paused = false;
      f.hero.unpaused = true;
      this.input.enabled = true;
      this.input.resume();
      this.pauseLatch = true; // the key that closed the menu may still be held
      this.audio.setPaused(false);
    };
    const speeds = [1, 0.5, 0.25];
    const el = h("div", { class: "screen pause" },
      this.title("Paused"),
      h("nav", { class: "menu" },
        this.item("Resume", resume),
        this.item("Restart Fight", () => { this.boss && void this.startFight(this.boss); }),
        this.item(`Game Speed: ${f.debug.timeScale}×`, () => {
          this.gameSpeed = f.debug.timeScale = speeds[(speeds.indexOf(f.debug.timeScale) + 1) % speeds.length];
          this.showPauseAgain();
        }),
        this.item(`Hitboxes: ${f.debug.hitboxes ? "On" : "Off"}`, () => {
          f.debug.hitboxes = !f.debug.hitboxes;
          this.showInfo = f.debug.hitboxes;
          this.showPauseAgain();
        }),
        this.item("Controls", () => this.showControls(() => this.showPauseAgain())),
        this.item("Equipment", () => { this.dropFight(); this.showEquipment(); }),
        this.item("Quit to Title", () => { this.dropFight(); this.showTitle(); }),
      ),
    );
    this.mount("fight", el, resume);
  }

  private showPauseAgain() {
    const idx = this.nav?.index ?? 0;
    if (this.fight) this.fight.debug.paused = false;
    this.showPause();
    this.nav?.select(idx);
  }

  private showResults(o: FightOutcome) {
    this.input.enabled = false;
    // the fight stops updating behind the results screen: stop its loops (Gruz's buzz, footsteps…)
    this.audio.stopSessionLoops(0.3);
    const won = o.result === "victory", level = this.boss ? this.levelOf(this.boss) : undefined;
    const t = `${Math.floor(o.time / 60)}:${(o.time % 60).toFixed(2).padStart(5, "0")}`;
    const el = h("div", { class: `screen results ${won ? "won" : "lost"}` },
      this.title(won ? `${this.boss?.name ?? "Boss"} Defeated` : "Defeated"),
      h("div", { class: "stats" },
        h("div", {}, h("span", {}, "Time"), h("b", {}, t)),
        h("div", {}, h("span", {}, "Hits taken"), h("b", {}, String(o.hitsTaken))),
        level === undefined ? null : h("div", {}, h("span", {}, "Difficulty"), h("b", {}, LEVELS[level])),
      ),
      h("nav", { class: "menu" },
        this.item(won ? "Fight Again" : "Retry", () => this.boss && void this.startFight(this.boss)),
        this.item("Change Equipment", () => { this.dropFight(); this.showEquipment(); }),
        this.item("Choose Another Boss", () => { this.dropFight(); this.showBosses(); }),
        this.item("Quit to Title", () => { this.dropFight(); this.showTitle(); }),
      ),
    );
    // let the final moment render behind the results panel, then freeze the fight (it keeps rendering, not simulating)
    const fight = this.fight;
    setTimeout(() => {
      if (this.fight !== fight) return; // left already
      if (fight) fight.debug.paused = true;
      this.audio.stopSessionLoops(0.3);
      this.mount("fight", el, () => { this.dropFight(); this.showBosses(); });
    }, won ? 1200 : 300);
  }

  // ---- controls

  showControls(back: () => void) {
    const b = this.input.bindings;
    const rows = ACTIONS.map((a) => {
      const keyBtn = h("button", { class: "bind", "data-nav": true, "data-row": true, onclick: () => this.capture(a.name, "key", back) },
        b[a.name].keys.map(keyLabel).join(" / ") || "—");
      const padBtn = h("button", { class: "bind", "data-nav": true, "data-row": true, onclick: () => this.capture(a.name, "pad", back) },
        b[a.name].pad.map(padLabel).join(" / ") || "—");
      return h("div", { class: "bind-row" }, h("span", { class: "bind-name" }, a.label), keyBtn, padBtn);
    });
    const el = h("div", { class: "screen controls" },
      this.title("Controls"),
      h("div", { class: "bind-table" },
        h("div", { class: "bind-row head" }, h("span", {}, ""), h("span", {}, "Keyboard / Mouse"), h("span", {}, "Gamepad")),
        rows,
      ),
      h("p", { class: "hint" }, "Select a binding and press the new key or button. Esc cancels."),
      h("nav", { class: "menu row" },
        this.item("Reset Defaults", () => { this.input.setBindings(defaultBindings()); this.showControls(back); }),
        this.item("Back", back),
      ),
    );
    this.mount(this.screen, el, back);
  }

  private capture(action: ActionName, kind: "key" | "pad", back: () => void) {
    const idx = this.nav?.index ?? 0;
    const overlay = h("div", { class: "capture" }, h("div", {}, kind === "key" ? "Press a key or mouse button…" : "Press a gamepad button…"), h("small", {}, "Esc to cancel"));
    this.ui.append(overlay);
    const done = () => {
      overlay.remove();
      NavHub.capture = null;
      NavHub.padCapture = null;
      this.showControls(back);
      this.nav?.select(idx);
    };
    const assign = (apply: (b: Bindings) => void) => {
      const b: Bindings = structuredClone(this.input.bindings);
      apply(b);
      this.input.setBindings(b);
      this.uiSound("ui_button_confirm");
      done();
    };
    const onKey = (code: string) => {
      if (code.startsWith("Mouse")) NavHub.swallowMouseUp = true;
      if (code === "Escape" && action !== "pause") return done();
      if (kind !== "key") {
        if (code.startsWith("Mouse")) NavHub.capture = onKey; // keep waiting for a gamepad button
        else done();
        return;
      }
      assign((b) => {
        // a key can only drive one action: remove it elsewhere
        for (const a of ACTIONS) b[a.name].keys = b[a.name].keys.filter((k) => k !== code);
        b[action].keys = [code];
      });
    };
    NavHub.capture = onKey;
    if (kind === "pad") {
      NavHub.padCapture = (btn) => assign((b) => {
        for (const a of ACTIONS) b[a.name].pad = b[a.name].pad.filter((x) => x !== btn);
        b[action].pad = [btn];
      });
    }
  }

  // ---- audio

  showAudio(back: () => void) {
    const v = loadVolumes();
    const stepper = (label: string, key: "master" | "sfx" | "music") => {
      const el = h("button", { class: "equip-stepper", "data-nav": true, "data-adjust": true },
        h("span", { class: "name" }, label), h("span", { class: "value" }, "‹ ", String(Math.round(v[key] * 10)), " ›"));
      const set = (d: number) => {
        v[key] = Math.min(1, Math.max(0, Math.round((v[key] + d) * 10) / 10));
        this.audio.setVolumes(v);
        saveVolumes(v);
        const idx = this.nav?.index ?? 0;
        this.showAudio(back);
        this.nav?.select(idx);
        this.uiSound("ui_change_selection");
      };
      el.addEventListener("navleft", () => set(-0.1));
      el.addEventListener("navright", () => set(0.1));
      el.addEventListener("click", () => set(v[key] >= 1 ? -1 : 0.1));
      return el;
    };
    const el = h("div", { class: "screen audio" },
      this.title("Audio"),
      h("div", { class: "audio-list" }, stepper("Master Volume", "master"), stepper("Sound Volume", "sfx"), stepper("Music Volume", "music")),
      h("nav", { class: "menu" }, this.item("Back", back)),
    );
    this.mount(this.screen, el, back);
  }

  // ---- debug readout

  private updateInfo() {
    const f = this.fight;
    if (!f || !this.showInfo) {
      this.infoEl.textContent = "";
      return;
    }
    const hero = f.hero;
    const c = hero.cState;
    const d = hero.debugInfo();
    const flags = Object.entries(c).filter(([, val]) => val === true).map(([k]) => k);
    const fmt = (n: number) => (n >= 0 ? " " : "") + n.toFixed(2);
    this.infoEl.textContent = [
      `state     ${hero.hero_state}`,
      `anim      ${hero.animCtrl.animator.currentClip?.name ?? "-"} [${hero.animCtrl.animator.previousFrame}]`,
      `pos       ${fmt(hero.body.x)} ${fmt(hero.body.y)}`,
      `vel       ${fmt(hero.body.vx)} ${fmt(hero.body.vy)}`,
      `hp ${hero.playerData.health}+${hero.playerData.healthBlue}  soul ${hero.playerData.MPCharge}+${hero.playerData.MPReserve}`,
      `dash cd   ${d.dashCooldown.toFixed(2)}  shade cd ${d.shadowDashCooldown.toFixed(2)}`,
      ...f.enemies.filter((e) => e.health).map((e) => `${e.name}: ${e.health!.hp} hp`),
      "",
      ...flags.map((fl) => `  ${fl}`),
      "",
      `${f.stats().fps.toFixed(0)} fps · F1 hides`,
    ].join("\n");
  }
}

const LEVEL_KEY = "hkbt.level";

function loadLevel(): BossLevel | null {
  const v = localStorage.getItem(LEVEL_KEY);
  return v === "0" || v === "1" || v === "2" ? (Number(v) as BossLevel) : null;
}

function saveLevel(v: BossLevel | null) {
  if (v === null) localStorage.removeItem(LEVEL_KEY);
  else localStorage.setItem(LEVEL_KEY, String(v));
}

export { type Screen };
