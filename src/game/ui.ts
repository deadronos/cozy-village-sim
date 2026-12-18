import type { CozyAudio } from "./audio.ts";
import {
  BIOME_SPECS,
  generateIslandLayout,
  generateRandomSeed,
  normalizeSeed,
} from "./islandGen.ts";
import {
  getNextTier,
  VILLAGE_MILESTONES,
  VILLAGE_TIERS,
  type MilestoneDefinition,
  type VillageTierDefinition,
} from "./milestones.ts";
import type { VillageSimulation } from "./simulation.ts";
import {
  clearAutosave,
  deleteSlot,
  encodeSeedHash,
  encodeShareHash,
  loadFromSlot,
  parseSaveJson,
  saveAutosave,
  saveToSlot,
  type ValidationResult,
} from "./storage.ts";
import {
  ARCHETYPE_META,
  BIOME_META,
  BUILDING_DEFS,
  DEFAULT_ISLAND_CONFIG,
  JOB_META,
  MAP_SIZE,
  SEASON_META,
  TRAIT_META,
  type BuildingKind,
  type IslandArchetype,
  type IslandBiome,
  type IslandConfig,
  type Season,
  type TimeOfDay,
  type ToolMode,
} from "./types.ts";

export interface HudCallbacks {
  onToolChange(tool: ToolMode): void;
  onTimeOfDayChange(tod: TimeOfDay): void;
  onSeasonChange(season: Season): void;
  onFocusPosition(x: number, y: number, z: number): void;
  onUndo(): void;
  onNewIsland(config: IslandConfig): void;
  onPhotoModeChange(enabled: boolean): void;
  onTurntableChange(enabled: boolean): void;
  onTiltShiftChange(enabled: boolean): void;
  onCapturePostcard(options: { tiltShift: boolean; postcardFrame: boolean }): void;
}

const BUILD_ORDER: BuildingKind[] = [
  "cottage",
  "lumber_hut",
  "sawmill",
  "farmhouse",
  "bakery",
  "fishing_dock",
  "quarry",
  "smithy",
  "builder_yard",
  "tavern",
  "bridge",
  "well",
  "windmill",
  "wishing_fountain",
  "bandstand",
  "lighthouse",
];

const DECOR_ORDER: BuildingKind[] = ["wood_fence", "stone_wall", "lantern", "flower_box", "bench"];

const SEASON_ORDER: Season[] = ["spring", "summer", "autumn", "winter"];
const ARCHETYPE_ORDER: IslandArchetype[] = [
  "classic_cove",
  "archipelago",
  "river_valley",
  "highland_terrace",
];
const BIOME_ORDER: IslandBiome[] = ["meadow", "pine_fjord", "golden_coast", "blossom_isle"];

function hexCss(hex: number): string {
  return `#${hex.toString(16).padStart(6, "0")}`;
}

export class CozyHud {
  private root: HTMLElement;
  private sim: VillageSimulation;
  private audio: CozyAudio;
  private backend: "WebGPU" | "WebGL2";
  private callbacks: HudCallbacks;

  private activeTab: "build" | "decor" | "paint" = "build";
  private activeTool: ToolMode = { category: "select" };
  private saveModalOpen = false;
  private newIslandModalOpen = false;
  private journalModalOpen = false;
  private audioPopoverOpen = false;
  private unreadMilestones = 0;
  private milestoneToast: { title: string; subtitle: string } | null = null;
  private milestoneToastTimeout: ReturnType<typeof setTimeout> | null = null;
  private draftIsland: IslandConfig = { ...DEFAULT_ISLAND_CONFIG };
  private importDraft = "";
  private importValidation: ValidationResult | null = null;
  private modalFeedback = "";

  public photoMode = false;
  public turntable = false;
  public tiltShift = false;
  public postcardFrame = true;
  private photoToast = "";
  private photoToastTimeout: ReturnType<typeof setTimeout> | null = null;
  private mainHudMounted = false;
  private renderedInspectorKey = "";
  private hoverHintOverride: string | null = null;
  private rosterRows = new Map<string, HTMLElement>();
  private buildCardEls: Array<{ kind: BuildingKind; el: HTMLButtonElement }> = [];

  constructor(
    root: HTMLElement,
    sim: VillageSimulation,
    audio: CozyAudio,
    backend: "WebGPU" | "WebGL2",
    callbacks: HudCallbacks,
  ) {
    this.root = root;
    this.sim = sim;
    this.audio = audio;
    this.backend = backend;
    this.callbacks = callbacks;
    this.render();
  }

  public get isModalOpen(): boolean {
    return this.saveModalOpen || this.newIslandModalOpen || this.journalModalOpen;
  }

  public setTool(tool: ToolMode): void {
    this.activeTool = tool;
    this.hoverHintOverride = null;
    this.callbacks.onToolChange(tool);
    if (this.mainHudMounted && !this.photoMode && !this.isModalOpen) {
      this.syncToolSelection();
    } else {
      this.render();
    }
  }

  public setHoverHint(reason: string | null): void {
    if (this.hoverHintOverride === reason) return;
    this.hoverHintOverride = reason;
    const hintEl = this.root.querySelector<HTMLElement>("[data-hint-bar]");
    if (!hintEl) return;
    if (reason) {
      hintEl.textContent = `⚠️ ${reason}`;
      hintEl.classList.add("hint-bar--warn");
    } else {
      hintEl.textContent = this.getHintText();
      hintEl.classList.remove("hint-bar--warn");
    }
  }

  public openNewIslandModal(): void {
    this.draftIsland = { ...this.sim.getIslandConfig() };
    this.newIslandModalOpen = true;
    this.saveModalOpen = false;
    this.journalModalOpen = false;
    this.audioPopoverOpen = false;
    this.modalFeedback = "";
    this.render();
  }

  public openJournalModal(): void {
    this.journalModalOpen = true;
    this.saveModalOpen = false;
    this.newIslandModalOpen = false;
    this.audioPopoverOpen = false;
    this.unreadMilestones = 0;
    this.modalFeedback = "";
    this.render();
  }

  public closeModal(): void {
    if (!this.isModalOpen && !this.audioPopoverOpen) return;
    this.saveModalOpen = false;
    this.newIslandModalOpen = false;
    this.journalModalOpen = false;
    this.audioPopoverOpen = false;
    this.modalFeedback = "";
    this.render();
  }

  public notifyMilestoneUnlocked(event: {
    milestone: MilestoneDefinition;
    newTier: VillageTierDefinition | null;
  }): void {
    if (!this.journalModalOpen) {
      this.unreadMilestones += 1;
    }
    const landmarkName = event.newTier?.unlocksLandmark
      ? BUILDING_DEFS[event.newTier.unlocksLandmark].name
      : null;
    this.milestoneToast = event.newTier
      ? {
          title: `${event.newTier.icon} ${event.newTier.name} Reached!`,
          subtitle: landmarkName
            ? `${event.milestone.title} · Unlocked ${landmarkName}!`
            : event.milestone.title,
        }
      : {
          title: `🏅 Milestone: ${event.milestone.title}`,
          subtitle: event.milestone.description,
        };
    if (this.milestoneToastTimeout) clearTimeout(this.milestoneToastTimeout);
    this.milestoneToastTimeout = setTimeout(() => {
      this.milestoneToast = null;
      this.syncMilestoneToast();
    }, 5200);
    this.syncMilestoneToast();
    this.syncState();
  }

  private syncMilestoneToast(): void {
    const el = this.root.querySelector<HTMLElement>("[data-milestone-toast]");
    if (!el) return;
    if (!this.milestoneToast) {
      el.classList.remove("visible");
      return;
    }
    const titleEl = el.querySelector<HTMLElement>("[data-toast-title]");
    const subEl = el.querySelector<HTMLElement>("[data-toast-sub]");
    if (titleEl) titleEl.textContent = this.milestoneToast.title;
    if (subEl) subEl.textContent = this.milestoneToast.subtitle;
    el.classList.add("visible");
  }

  public togglePhotoMode(force?: boolean): void {
    const next = force !== undefined ? force : !this.photoMode;
    if (next === this.photoMode) return;
    this.photoMode = next;
    if (this.photoMode) {
      this.saveModalOpen = false;
      this.newIslandModalOpen = false;
      this.journalModalOpen = false;
      this.audioPopoverOpen = false;
      this.sim.selectedBuildingId = null;
      this.sim.selectedVillagerId = null;
    }
    this.callbacks.onPhotoModeChange(this.photoMode);
    this.callbacks.onTiltShiftChange(this.photoMode && this.tiltShift);
    this.render();
  }

  public toggleTurntable(force?: boolean): void {
    const next = force !== undefined ? force : !this.turntable;
    if (next === this.turntable) return;
    this.turntable = next;
    this.callbacks.onTurntableChange(this.turntable);
    this.render();
  }

  public showPhotoToast(message: string): void {
    this.photoToast = message;
    if (this.photoToastTimeout) {
      clearTimeout(this.photoToastTimeout);
    }
    this.photoToastTimeout = setTimeout(() => {
      this.photoToast = "";
      this.photoToastTimeout = null;
      if (this.photoMode) this.render();
    }, 2600);
    if (this.photoMode) this.render();
  }

  /**
   * Formats a per-minute resource flow rate as a compact trend label.
   */
  private formatFlowRate(rate: number): string {
    const rounded = Math.round(rate);
    if (rounded > 0) return `+${rounded}/m`;
    if (rounded < 0) return `${rounded}/m`;
    return "0/m";
  }

  private renderTrendBadgeHtml(resource: string, rate: number): string {
    const rounded = Math.round(rate);
    const cls =
      rounded > 0
        ? "res-trend res-trend--pos"
        : rounded < 0
          ? "res-trend res-trend--neg"
          : "res-trend res-trend--flat";
    const text = rounded === 0 ? "" : this.formatFlowRate(rounded);
    return `<span class="${cls}" data-flow="${resource}">${text}</span>`;
  }

  private getHintText(): string {
    return this.activeTool.category === "build"
      ? `Click to place ${BUILDING_DEFS[this.activeTool.building].name} • R to rotate • Cmd/Ctrl+Z undo • Esc to cancel`
      : this.activeTool.category === "paint"
        ? `Click & drag to paint ${this.activeTool.paint} • Cmd/Ctrl+Z undo • Esc to stop`
        : this.activeTool.category === "demolish"
          ? `Click buildings to remove • Drag to clear paths & props • Cmd/Ctrl+Z undo • Esc to stop`
          : `WASD / Space+drag pan • Right-drag or Q/E orbit • F Town Hall • 1–3 speed • Space pause • X Clear`;
  }

  private getResourceBaseTitles(): Record<
    "wood" | "planks" | "stone" | "food" | "bread" | "tools",
    string
  > {
    const speedBonusPct = Math.round((this.sim.getToolSpeedBonus() - 1) * 100);
    const breadBonusPct = Math.round((this.sim.getBreadSpeedBonus() - 1) * 100);
    const wellFed = this.sim.getWellFedStatus();
    return {
      wood: "Wood (from Lumberjacks)",
      planks: "Planks (from Sawmill — requires 2 Wood)",
      stone: "Stone (from Quarry & Smith mining)",
      food: "Food (Wheat & Fish — baked into Bread or eaten for cozy meals)",
      bread: wellFed.active
        ? wellFed.source === "bread"
          ? `Bread (+${breadBonusPct}% stock speed · Well-Fed on Bread: +12% speed & +6 ✨)`
          : `Bread (+${breadBonusPct}% stock speed · Well-Fed on Food: +5% speed & +2 ✨)`
        : `Bread (from Bakery — +${breadBonusPct}% speed & Coziness, keeps villagers Well-Fed)`,
      tools: `Tools (forged at Smithy from 2 Stone + 1 Wood — +${speedBonusPct}% work speed)`,
    };
  }

  private getCozinessTooltip(): string {
    const seasonMeta = SEASON_META[this.sim.season];
    const wellFed = this.sim.getWellFedStatus();
    const festivalActive = this.sim.isFestivalActive();
    const cozinessParts: string[] = [];
    if (seasonMeta.hearthCozinessBonus > 0) {
      cozinessParts.push(`+${seasonMeta.hearthCozinessBonus} winter hearth per Tavern/Bakery`);
    }
    if (wellFed.active) {
      cozinessParts.push(
        `+${wellFed.cozinessBonus} Well-Fed (${wellFed.source === "bread" ? "Bread" : "Food"})`,
      );
    }
    if (festivalActive) {
      cozinessParts.push("+20 Village Festival");
    }
    return cozinessParts.length > 0
      ? `Village Coziness (${cozinessParts.join(" · ")})`
      : "Village Coziness";
  }

  private computeInspectorKey(): string {
    if (this.sim.selectedBuildingId) {
      const b = this.sim.getBuildingById(this.sim.selectedBuildingId);
      if (!b) return "none";
      return `b:${b.id}:${b.constructed ? 1 : 0}:${b.level}`;
    }
    if (this.sim.selectedVillagerId) {
      const v = this.sim.getVillagerById(this.sim.selectedVillagerId);
      if (!v) return "none";
      return `v:${v.id}`;
    }
    return "none";
  }

  private syncToolSelection(): void {
    const hintEl = this.root.querySelector<HTMLElement>("[data-hint-bar]");
    if (hintEl) {
      if (this.hoverHintOverride) {
        const nextHint = `⚠️ ${this.hoverHintOverride}`;
        if (hintEl.textContent !== nextHint) hintEl.textContent = nextHint;
        hintEl.classList.add("hint-bar--warn");
      } else {
        const nextHint = this.getHintText();
        if (hintEl.textContent !== nextHint) hintEl.textContent = nextHint;
        hintEl.classList.remove("hint-bar--warn");
      }
    }

    for (const { kind, el } of this.buildCardEls) {
      const isActive = this.activeTool.category === "build" && this.activeTool.building === kind;
      el.classList.toggle("active", isActive);
    }

    this.root.querySelectorAll<HTMLElement>("[data-paint]").forEach((el) => {
      const isActive =
        this.activeTool.category === "paint" && this.activeTool.paint === el.dataset["paint"];
      el.classList.toggle("active", isActive);
    });

    const selectBtn = this.root.querySelector<HTMLElement>("[data-select]");
    selectBtn?.classList.toggle("active", this.activeTool.category === "select");

    const demolishBtn = this.root.querySelector<HTMLElement>("[data-demolish]");
    demolishBtn?.classList.toggle("active", this.activeTool.category === "demolish");
  }

  private createRosterRow(v: (typeof this.sim.villagers)[number]): HTMLElement {
    const meta = JOB_META[v.job];
    const trait = TRAIT_META[v.trait];
    const unhoused = this.sim.isVillagerUnhoused(v.id);

    const row = document.createElement("div");
    row.className = "roster-item";
    row.dataset["villager"] = v.id;
    row.title = `${trait.icon} ${trait.label}: ${trait.description}${unhoused ? " · Needs housing (-20% speed)" : ""}`;

    const head = document.createElement("div");
    const strong = document.createElement("strong");
    strong.textContent = `${meta.icon} ${v.name}`;
    head.appendChild(strong);
    head.appendChild(document.createTextNode(` · ${meta.label} `));

    const traitSpan = document.createElement("span");
    traitSpan.className = "roster-trait";
    traitSpan.textContent = trait.icon;
    head.appendChild(traitSpan);

    const warnSpan = document.createElement("span");
    warnSpan.className = "roster-warn";
    warnSpan.dataset["rosterWarn"] = "1";
    warnSpan.title = "Needs housing (-20% speed)";
    warnSpan.textContent = " 🏡?";
    if (!unhoused) warnSpan.style.display = "none";
    head.appendChild(warnSpan);

    const statusDiv = document.createElement("div");
    statusDiv.className = "roster-status";
    statusDiv.textContent = v.statusText;

    row.appendChild(head);
    row.appendChild(statusDiv);
    return row;
  }

  private syncRoster(): void {
    const strip = this.root.querySelector<HTMLElement>("[data-roster-strip]");
    if (!strip) return;

    const villagers = this.sim.villagers;
    strip.style.display = villagers.length > 0 ? "" : "none";

    const titleEl = strip.querySelector<HTMLElement>("[data-roster-title]");
    const nextTitleText = `Villagers (${villagers.length})`;
    if (titleEl && titleEl.textContent !== nextTitleText) {
      titleEl.textContent = nextTitleText;
    }

    const activeIds = new Set<string>();
    for (const v of villagers) {
      activeIds.add(v.id);
    }

    for (const [id, row] of this.rosterRows.entries()) {
      if (!activeIds.has(id)) {
        row.remove();
        this.rosterRows.delete(id);
      }
    }

    for (const v of villagers) {
      let row = this.rosterRows.get(v.id);
      if (!row) {
        row = this.createRosterRow(v);
        strip.appendChild(row);
        this.rosterRows.set(v.id, row);
      } else {
        const trait = TRAIT_META[v.trait];
        const unhoused = this.sim.isVillagerUnhoused(v.id);
        const nextRowTitle = `${trait.icon} ${trait.label}: ${trait.description}${unhoused ? " · Needs housing (-20% speed)" : ""}`;
        if (row.title !== nextRowTitle) {
          row.title = nextRowTitle;
        }
        const warnEl = row.querySelector<HTMLElement>("[data-roster-warn]");
        if (warnEl) {
          warnEl.style.display = unhoused ? "" : "none";
        }
        const statusEl = row.querySelector<HTMLElement>(".roster-status");
        if (statusEl && statusEl.textContent !== v.statusText) {
          statusEl.textContent = v.statusText;
        }
      }
    }
  }

  public syncInspector(): void {
    if (!this.mainHudMounted || this.photoMode) return;
    const slot = this.root.querySelector<HTMLElement>("[data-inspector-slot]");
    if (!slot) return;

    const nextKey = this.computeInspectorKey();
    if (nextKey !== this.renderedInspectorKey) {
      slot.innerHTML = this.renderInspectorHtml();
      this.renderedInspectorKey = nextKey;
      this.bindInspectorEvents(slot);
      return;
    }

    if (nextKey === "none") return;

    const inspEl = slot.querySelector<HTMLElement>("[data-inspector-status]");
    if (this.sim.selectedBuildingId) {
      const b = this.sim.getBuildingById(this.sim.selectedBuildingId);
      if (!b) return;
      const def = BUILDING_DEFS[b.kind];
      const worker = b.workerId ? this.sim.getVillagerById(b.workerId) : null;
      const statusLine = !b.constructed
        ? `Under construction (${Math.floor(b.buildProgress * 100)}%)`
        : worker
          ? `Worker: ${JOB_META[worker.job].icon} ${worker.name} — ${worker.statusText}`
          : def.job
            ? `Needs a Cottage or Tavern for housing (+2 pop)`
            : def.decor || def.walkable
              ? `+${def.coziness} Coziness`
              : `Level ${b.level} · +${def.coziness * b.level} Coziness`;
      if (inspEl && inspEl.textContent !== statusLine) {
        inspEl.textContent = statusLine;
      }

      const upgradeBtn = slot.querySelector<HTMLButtonElement>("[data-upgrade]");
      if (upgradeBtn) {
        const isUpgradable = !def.decor && !def.walkable;
        const canUpgrade =
          isUpgradable &&
          b.constructed &&
          b.level < 3 &&
          this.sim.canAfford(this.sim.getUpgradeCost(b));
        upgradeBtn.disabled = !canUpgrade;
      }

      const festBtn = slot.querySelector<HTMLButtonElement>("[data-festival-btn]");
      if (festBtn) {
        const festivalActive = this.sim.isFestivalActive();
        festBtn.disabled = !this.sim.canHostFestival();
        let nextLabel: string;
        if (festivalActive) {
          nextLabel = `🎉 Festival Active (${Math.ceil(this.sim.festivalTimer)}s)`;
        } else {
          const festCost = this.sim.getFestivalCost();
          const festParts: string[] = [];
          if (festCost.bread) festParts.push(`🥐${festCost.bread}`);
          if (festCost.planks) festParts.push(`🪚${festCost.planks}`);
          if (festCost.wood) festParts.push(`🪵${festCost.wood}`);
          if (festCost.tools) festParts.push(`⚒️${festCost.tools}`);
          nextLabel = `🎉 Host Village Festival (${festParts.join(" ")})`;
        }
        if (festBtn.textContent !== nextLabel) {
          festBtn.textContent = nextLabel;
        }
      }
    } else if (this.sim.selectedVillagerId) {
      const v = this.sim.getVillagerById(this.sim.selectedVillagerId);
      if (!v) return;
      if (inspEl && inspEl.textContent !== v.statusText) {
        inspEl.textContent = v.statusText;
      }
      const warnEl = slot.querySelector<HTMLElement>("[data-housing-warn]");
      if (warnEl) {
        warnEl.style.display = this.sim.isVillagerUnhoused(v.id) ? "" : "none";
      }
    }
  }

  /**
   * Lightweight incremental DOM sync for frequent simulation updates (resource deposits,
   * upkeep, season changes, villager status, affordability, inspector & roster).
   */
  public syncState(): void {
    if (this.photoMode || this.isModalOpen) return;
    if (!this.mainHudMounted) {
      this.render();
      return;
    }

    const r = this.sim.resources;
    const flows = this.sim.getResourceFlowRates();
    const baseTitles = this.getResourceBaseTitles();
    const cfg = this.sim.getIslandConfig();

    const seedPill = this.root.querySelector<HTMLElement>("[data-seed-pill]");
    if (seedPill) {
      const nextSeedText = `${ARCHETYPE_META[cfg.archetype].icon} ${cfg.seed}`;
      if (seedPill.textContent !== nextSeedText) seedPill.textContent = nextSeedText;
      const nextSeedTitle = `${ARCHETYPE_META[cfg.archetype].label} · ${BIOME_META[cfg.biome].label} (Click to generate new island)`;
      if (seedPill.title !== nextSeedTitle) seedPill.title = nextSeedTitle;
    }

    for (const key of ["wood", "planks", "stone", "food", "bread", "tools"] as const) {
      const valEl = this.root.querySelector<HTMLElement>(`[data-res-value="${key}"]`);
      const nextVal = String(r[key]);
      if (valEl && valEl.textContent !== nextVal) {
        valEl.textContent = nextVal;
      }

      const rate = Math.round(flows[key]);
      const badgeEl = this.root.querySelector<HTMLElement>(`[data-flow="${key}"]`);
      if (badgeEl) {
        const nextText = rate === 0 ? "" : this.formatFlowRate(rate);
        if (badgeEl.textContent !== nextText) {
          badgeEl.textContent = nextText;
        }
        badgeEl.classList.toggle("res-trend--pos", rate > 0);
        badgeEl.classList.toggle("res-trend--neg", rate < 0);
        badgeEl.classList.toggle("res-trend--flat", rate === 0);
      }

      const itemEl = this.root.querySelector<HTMLElement>(`[data-res-item="${key}"]`);
      if (itemEl) {
        const nextTitle = `${baseTitles[key]} · 60s net flow: ${this.formatFlowRate(rate)}`;
        if (itemEl.title !== nextTitle) {
          itemEl.title = nextTitle;
        }
      }
    }

    const pop = this.sim.villagers.length;
    const maxPop = this.sim.getMaxPopulation();
    const overHousing = this.sim.isOverHousingCapacity();
    const popEl = this.root.querySelector<HTMLElement>("[data-pop-item]");
    if (popEl) {
      const nextPopText = `👥 ${pop}/${maxPop}${overHousing ? " 🏡?" : ""}`;
      if (popEl.textContent !== nextPopText) popEl.textContent = nextPopText;
      popEl.classList.toggle("res-item--warn", overHousing);
      const nextPopTitle = overHousing
        ? "Over housing capacity! Build a Cottage or Tavern — unhoused villagers work 20% slower"
        : "Villagers / Housing capacity";
      if (popEl.title !== nextPopTitle) popEl.title = nextPopTitle;
    }

    const cozinessEl = this.root.querySelector<HTMLElement>("[data-coziness-item]");
    if (cozinessEl) {
      const nextCozy = `✨ ${this.sim.getCoziness()}`;
      if (cozinessEl.textContent !== nextCozy) cozinessEl.textContent = nextCozy;
      const nextCozyTitle = this.getCozinessTooltip();
      if (cozinessEl.title !== nextCozyTitle) cozinessEl.title = nextCozyTitle;
    }

    const festivalActive = this.sim.isFestivalActive();
    const festTimerEl = this.root.querySelector<HTMLElement>("[data-festival-timer]");
    if (festTimerEl) {
      festTimerEl.style.display = festivalActive ? "" : "none";
      if (festivalActive) {
        const nextLabel = `🎉 Festival ${Math.ceil(this.sim.festivalTimer)}s`;
        if (festTimerEl.textContent !== nextLabel) {
          festTimerEl.textContent = nextLabel;
        }
      }
    }

    const season = this.sim.season;
    const seasonMeta = SEASON_META[season];
    const seasonEl = this.root.querySelector<HTMLElement>("[data-season-item]");
    if (seasonEl && seasonEl.dataset["seasonKey"] !== season) {
      seasonEl.dataset["seasonKey"] = season;
      seasonEl.title = `${seasonMeta.label}: ${seasonMeta.effectDetail}`;
      const iconEl = seasonEl.querySelector<HTMLElement>("[data-season-icon]");
      const labelEl = seasonEl.querySelector<HTMLElement>("[data-season-label]");
      if (iconEl) iconEl.textContent = seasonMeta.icon;
      if (labelEl) labelEl.textContent = seasonMeta.effectShort;
    }

    // Top bar control active states
    this.root.querySelectorAll<HTMLElement>("[data-tod]").forEach((el) => {
      el.classList.toggle("active", el.dataset["tod"] === this.sim.timeOfDay);
    });
    this.root.querySelectorAll<HTMLElement>("[data-season]").forEach((el) => {
      el.classList.toggle("active", el.dataset["season"] === season);
    });
    const autoSeasonBtn = this.root.querySelector<HTMLElement>("[data-autoseason]");
    autoSeasonBtn?.classList.toggle("active", this.sim.autoSeason);
    this.root.querySelectorAll<HTMLElement>("[data-speed]").forEach((el) => {
      el.classList.toggle("active", Number(el.dataset["speed"]) === this.sim.speedMultiplier);
    });
    const muteBtn = this.root.querySelector<HTMLElement>("[data-mute]");
    if (muteBtn) {
      const nextMute = this.audio.muted ? "🔇" : "🔊";
      if (muteBtn.textContent !== nextMute) muteBtn.textContent = nextMute;
      muteBtn.setAttribute("aria-label", this.audio.muted ? "Unmute audio" : "Mute audio");
    }
    const audioMenuBtn = this.root.querySelector<HTMLElement>("[data-audio-menu]");
    audioMenuBtn?.classList.toggle("active", this.audioPopoverOpen);
    const audioPopover = this.root.querySelector<HTMLElement>("[data-audio-popover]");
    if (audioPopover) {
      audioPopover.style.display = this.audioPopoverOpen ? "" : "none";
      const ambToggle = audioPopover.querySelector<HTMLElement>("[data-toggle-ambient]");
      if (ambToggle) {
        const ambOn = !this.audio.muted && this.audio.ambientEnabled;
        ambToggle.classList.toggle("active", ambOn);
        ambToggle.textContent = this.audio.ambientEnabled ? "🌊 Ambient: On" : "🌊 Ambient: Off";
      }
      const sfxToggle = audioPopover.querySelector<HTMLElement>("[data-toggle-sfx]");
      if (sfxToggle) {
        const sfxOn = !this.audio.muted && this.audio.sfxEnabled;
        sfxToggle.classList.toggle("active", sfxOn);
        sfxToggle.textContent = this.audio.sfxEnabled ? "🔔 SFX: On" : "🔔 SFX: Off";
      }
      const ambSlider = audioPopover.querySelector<HTMLInputElement>("[data-ambient-vol]");
      if (ambSlider) {
        ambSlider.value = String(Math.round(this.audio.ambientVolume * 100));
        ambSlider.disabled = this.audio.muted || !this.audio.ambientEnabled;
      }
      const sfxSlider = audioPopover.querySelector<HTMLInputElement>("[data-sfx-vol]");
      if (sfxSlider) {
        sfxSlider.value = String(Math.round(this.audio.sfxVolume * 100));
        sfxSlider.disabled = this.audio.muted || !this.audio.sfxEnabled;
      }
    }
    const journalBadge = this.root.querySelector<HTMLElement>("[data-journal-badge]");
    if (journalBadge) {
      journalBadge.style.display = this.unreadMilestones > 0 ? "" : "none";
      journalBadge.textContent = String(this.unreadMilestones);
    }
    const undoBtn = this.root.querySelector<HTMLButtonElement>("[data-undo]");
    if (undoBtn) {
      undoBtn.disabled = !this.sim.canUndo();
    }

    // Build/Decor card affordability & milestone unlock state in place
    for (const { kind, el } of this.buildCardEls) {
      const def = BUILDING_DEFS[kind];
      const unlocked = this.sim.isBuildingUnlocked(kind);
      el.classList.toggle("locked", !unlocked);
      el.classList.toggle("disabled", !unlocked || !this.sim.canAfford(def.cost));
      const costEl = el.querySelector<HTMLElement>(".tool-cost");
      if (costEl) {
        const nextCost = unlocked
          ? this.formatBuildCost(def.cost)
          : `🔒 ${VILLAGE_TIERS[def.unlockTier ?? 1]?.name ?? "Locked"}`;
        if (costEl.textContent !== nextCost) costEl.textContent = nextCost;
      }
    }

    this.syncRoster();
    this.syncInspector();
  }

  /**
   * Periodic refresh hook called from the main loop (delegates to incremental syncState).
   */
  public refreshDynamicText(): void {
    this.syncState();
  }

  public render(): void {
    if (this.photoMode) {
      this.mainHudMounted = false;
      this.rosterRows.clear();
      this.buildCardEls = [];
      this.renderedInspectorKey = "";
      this.renderPhotoModeHud();
      this.bindPhotoModeEvents();
      return;
    }

    const r = this.sim.resources;
    const flows = this.sim.getResourceFlowRates();
    const pop = this.sim.villagers.length;
    const maxPop = this.sim.getMaxPopulation();
    const overHousing = this.sim.isOverHousingCapacity();
    const coziness = this.sim.getCoziness();
    const festivalActive = this.sim.isFestivalActive();
    const tod = this.sim.timeOfDay;
    const season = this.sim.season;
    const seasonMeta = SEASON_META[season];
    const cfg = this.sim.getIslandConfig();

    const baseTitles = this.getResourceBaseTitles();
    const cozinessTooltip = this.getCozinessTooltip();
    const hintText = this.getHintText();

    this.root.innerHTML = `
      <div class="hud-upper">
        <div class="hud-top">
          <div class="glass-bar hud-status-bar">
            <div class="title-pill">
              <span>🏡 Meadowbrook</span>
              <button class="seed-pill" data-open-island="1" data-seed-pill="1" title="${ARCHETYPE_META[cfg.archetype].label} · ${BIOME_META[cfg.biome].label} (Click to generate new island)">${ARCHETYPE_META[cfg.archetype].icon} ${this.escapeHtml(cfg.seed)}</button>
              <span class="backend-badge">${this.backend}</span>
            </div>
            <div class="resource-group">
              <div class="res-item" data-res-item="wood" title="${this.escapeHtml(baseTitles.wood)} · 60s net flow: ${this.formatFlowRate(flows.wood)}">🪵 <span data-res-value="wood">${r.wood}</span>${this.renderTrendBadgeHtml("wood", flows.wood)} <span class="res-label">Wood</span></div>
              <div class="res-item" data-res-item="planks" title="${this.escapeHtml(baseTitles.planks)} · 60s net flow: ${this.formatFlowRate(flows.planks)}">🪚 <span data-res-value="planks">${r.planks}</span>${this.renderTrendBadgeHtml("planks", flows.planks)} <span class="res-label">Planks</span></div>
              <div class="res-item" data-res-item="stone" title="${this.escapeHtml(baseTitles.stone)} · 60s net flow: ${this.formatFlowRate(flows.stone)}">🪨 <span data-res-value="stone">${r.stone}</span>${this.renderTrendBadgeHtml("stone", flows.stone)} <span class="res-label">Stone</span></div>
              <div class="res-item" data-res-item="food" title="${this.escapeHtml(baseTitles.food)} · 60s net flow: ${this.formatFlowRate(flows.food)}">🌾 <span data-res-value="food">${r.food}</span>${this.renderTrendBadgeHtml("food", flows.food)} <span class="res-label">Food</span></div>
              <div class="res-item" data-res-item="bread" title="${this.escapeHtml(baseTitles.bread)} · 60s net flow: ${this.formatFlowRate(flows.bread)}">🥐 <span data-res-value="bread">${r.bread}</span>${this.renderTrendBadgeHtml("bread", flows.bread)} <span class="res-label">Bread</span></div>
              <div class="res-item" data-res-item="tools" title="${this.escapeHtml(baseTitles.tools)} · 60s net flow: ${this.formatFlowRate(flows.tools)}">⚒️ <span data-res-value="tools">${r.tools}</span>${this.renderTrendBadgeHtml("tools", flows.tools)} <span class="res-label">Tools</span></div>
              <div class="res-item ${overHousing ? "res-item--warn" : ""}" data-pop-item="1" title="${overHousing ? "Over housing capacity! Build a Cottage or Tavern — unhoused villagers work 20% slower" : "Villagers / Housing capacity"}">👥 ${pop}/${maxPop}${overHousing ? " 🏡?" : ""}</div>
              <div class="res-item" data-coziness-item="1" title="${this.escapeHtml(cozinessTooltip)}">✨ ${coziness}</div>
              <div class="res-item res-item--festival" data-festival-timer="1" style="${festivalActive ? "" : "display:none;"}" title="Village Festival active! +20 Coziness and +25% villager speed">🎉 Festival ${Math.ceil(this.sim.festivalTimer)}s</div>
              <div class="res-item res-item--season" data-season-item="1" data-season-key="${season}" title="${seasonMeta.label}: ${seasonMeta.effectDetail}"><span data-season-icon="1">${seasonMeta.icon}</span> <span class="res-label" data-season-label="1">${seasonMeta.effectShort}</span></div>
            </div>
          </div>

          <div class="glass-bar controls-group">
            <button class="icon-btn ${tod === "morning" ? "active" : ""}" data-tod="morning" title="Morning sun" aria-label="Morning sun">☀️</button>
            <button class="icon-btn ${tod === "golden" ? "active" : ""}" data-tod="golden" title="Golden hour" aria-label="Golden hour">🌅</button>
            <button class="icon-btn ${tod === "dusk" ? "active" : ""}" data-tod="dusk" title="Cozy dusk & nightlife" aria-label="Cozy dusk and nightlife">🌙</button>
            <span class="controls-sep">|</span>
            ${SEASON_ORDER.map(
              (s) =>
                `<button class="icon-btn ${season === s ? "active" : ""}" data-season="${s}" title="${SEASON_META[s].label} — ${SEASON_META[s].effectDetail}" aria-label="${SEASON_META[s].label} season">${SEASON_META[s].icon}</button>`,
            ).join("")}
            <button class="icon-btn ${this.sim.autoSeason ? "active" : ""}" data-autoseason="1" title="Auto-cycle seasons" aria-label="Toggle automatic season cycling">🔄</button>
            <span class="controls-sep">|</span>
            <button class="icon-btn ${this.sim.speedMultiplier === 0 ? "active" : ""}" data-speed="0" title="Pause (0 / Space)" aria-label="Pause simulation">⏸</button>
            <button class="icon-btn ${this.sim.speedMultiplier === 1 ? "active" : ""}" data-speed="1" title="Normal speed (1)" aria-label="Normal speed (1x)">1x</button>
            <button class="icon-btn ${this.sim.speedMultiplier === 2 ? "active" : ""}" data-speed="2" title="Fast speed (2)" aria-label="Fast speed (2x)">2x</button>
            <button class="icon-btn ${this.sim.speedMultiplier === 3 ? "active" : ""}" data-speed="3" title="Turbo speed (3)" aria-label="Turbo speed (3x)">3x</button>
            <span class="controls-sep">|</span>
            <button class="icon-btn" data-undo="1" title="Undo last action (Cmd/Ctrl+Z)" aria-label="Undo last action" ${this.sim.canUndo() ? "" : "disabled"}>↩️</button>
            <button class="icon-btn" data-mute="1" title="Mute / unmute all audio" aria-label="${this.audio.muted ? "Unmute audio" : "Mute audio"}">${this.audio.muted ? "🔇" : "🔊"}</button>
            <button class="icon-btn ${this.audioPopoverOpen ? "active" : ""}" data-audio-menu="1" title="Ambient & SFX audio controls" aria-label="Ambient and SFX audio controls">🎚️</button>
            <button class="icon-btn icon-btn--badged ${this.journalModalOpen ? "active" : ""}" data-open-journal="1" title="Village Milestones & Landmarks Journal" aria-label="Open Village Milestones Journal">📖<span class="nav-badge" data-journal-badge="1" style="${this.unreadMilestones > 0 ? "" : "display:none;"}">${this.unreadMilestones}</span></button>
            <button class="icon-btn ${this.photoMode ? "active" : ""}" data-photo-mode="1" title="Photo Mode & Diorama Postcards (H)" aria-label="Toggle Photo Mode">📷</button>
            <button class="icon-btn ${this.newIslandModalOpen ? "active" : ""}" data-open-island="1" title="New Island & Map Seed Generator" aria-label="Open New Island and Map Seed generator">🗺️</button>
            <button class="icon-btn ${this.saveModalOpen ? "active" : ""}" data-open-save="1" title="Save, Load & Share JSON" aria-label="Open Save, Load, and Share menu">💾</button>
          </div>
        </div>

        <div class="roster-strip" data-roster-strip="1" style="${pop > 0 ? "" : "display:none;"}">
          <div class="roster-title" data-roster-title="1">Villagers (${pop})</div>
        </div>
      </div>

      ${this.renderAudioPopoverHtml()}

      <div class="milestone-toast ${this.milestoneToast ? "visible" : ""}" data-milestone-toast="1" role="status" aria-live="polite">
        <div class="milestone-toast-title" data-toast-title="1">${this.milestoneToast ? this.escapeHtml(this.milestoneToast.title) : ""}</div>
        <div class="milestone-toast-sub" data-toast-sub="1">${this.milestoneToast ? this.escapeHtml(this.milestoneToast.subtitle) : ""}</div>
      </div>

      <div data-inspector-slot="1">${this.renderInspectorHtml()}</div>
      ${this.saveModalOpen ? this.renderSaveModalHtml() : ""}
      ${this.newIslandModalOpen ? this.renderNewIslandModalHtml() : ""}
      ${this.journalModalOpen ? this.renderJournalModalHtml() : ""}

      <div class="hud-bottom-wrap">
        <div class="hint-bar ${this.hoverHintOverride ? "hint-bar--warn" : ""}" data-hint-bar="1">${this.hoverHintOverride ? `⚠️ ${this.escapeHtml(this.hoverHintOverride)}` : hintText}</div>
        <div class="toolbar-container">
          <div class="toolbar-tabs">
            <button class="tab-btn ${this.activeTab === "build" ? "active" : ""}" data-tab="build">🏗️ Buildings</button>
            <button class="tab-btn ${this.activeTab === "decor" ? "active" : ""}" data-tab="decor">🪴 Decor</button>
            <button class="tab-btn ${this.activeTab === "paint" ? "active" : ""}" data-tab="paint">🎨 Paint & Nature</button>
            <button class="tab-btn ${this.activeTool.category === "select" ? "active" : ""}" data-select="1">👆 Inspect</button>
            <button class="tab-btn ${this.activeTool.category === "demolish" ? "active" : ""}" data-demolish="1">🧹 Clear</button>
          </div>
          <div class="tool-cards">
            ${
              this.activeTab === "build"
                ? this.renderBuildCards(BUILD_ORDER)
                : this.activeTab === "decor"
                  ? this.renderBuildCards(DECOR_ORDER)
                  : this.renderPaintCards()
            }
          </div>
        </div>
      </div>
    `;

    this.mainHudMounted = true;
    this.rosterRows.clear();
    this.syncRoster();
    this.renderedInspectorKey = this.computeInspectorKey();

    if (this.newIslandModalOpen) {
      this.drawSeedPreviewCanvas();
    }
    this.bindEvents();
  }

  private formatBuildCost(cost: (typeof BUILDING_DEFS)[BuildingKind]["cost"]): string {
    const costParts: string[] = [];
    if (cost.wood) costParts.push(`🪵${cost.wood}`);
    if (cost.planks) costParts.push(`🪚${cost.planks}`);
    if (cost.stone) costParts.push(`🪨${cost.stone}`);
    if (cost.tools) costParts.push(`⚒️${cost.tools}`);
    return costParts.join(" ") || "Free";
  }

  private renderBuildCards(list: BuildingKind[]): string {
    return list
      .map((kind) => {
        const def = BUILDING_DEFS[kind];
        const unlocked = this.sim.isBuildingUnlocked(kind);
        const affordable = unlocked && this.sim.canAfford(def.cost);
        const isActive = this.activeTool.category === "build" && this.activeTool.building === kind;
        const costText = unlocked
          ? this.formatBuildCost(def.cost)
          : `🔒 ${VILLAGE_TIERS[def.unlockTier ?? 1]?.name ?? "Locked"}`;
        return `
          <button class="tool-card ${isActive ? "active" : ""} ${affordable ? "" : "disabled"} ${unlocked ? "" : "locked"}" data-build="${kind}" title="${this.escapeHtml(def.description)}">
            <span class="tool-icon">${def.icon}</span>
            <span class="tool-name">${def.name}</span>
            <span class="tool-cost">${costText}</span>
          </button>
        `;
      })
      .join("");
  }

  private renderAudioPopoverHtml(): string {
    const ambOn = !this.audio.muted && this.audio.ambientEnabled;
    const sfxOn = !this.audio.muted && this.audio.sfxEnabled;
    const ambPct = Math.round(this.audio.ambientVolume * 100);
    const sfxPct = Math.round(this.audio.sfxVolume * 100);
    return `
      <div class="audio-popover" data-audio-popover="1" style="${this.audioPopoverOpen ? "" : "display:none;"}">
        <div class="audio-popover-title">🎚️ Audio Mix</div>
        <div class="audio-row">
          <button class="audio-toggle-btn ${ambOn ? "active" : ""}" data-toggle-ambient="1">${this.audio.ambientEnabled ? "🌊 Ambient: On" : "🌊 Ambient: Off"}</button>
          <input class="audio-slider" type="range" min="0" max="100" value="${ambPct}" data-ambient-vol="1" aria-label="Ambient volume" ${this.audio.muted || !this.audio.ambientEnabled ? "disabled" : ""} />
        </div>
        <div class="audio-row">
          <button class="audio-toggle-btn ${sfxOn ? "active" : ""}" data-toggle-sfx="1">${this.audio.sfxEnabled ? "🔔 SFX: On" : "🔔 SFX: Off"}</button>
          <input class="audio-slider" type="range" min="0" max="100" value="${sfxPct}" data-sfx-vol="1" aria-label="SFX volume" ${this.audio.muted || !this.audio.sfxEnabled ? "disabled" : ""} />
        </div>
      </div>
    `;
  }

  private renderJournalModalHtml(): string {
    const snap = this.sim.getProgressSnapshot();
    const completed = this.sim.getCompletedMilestones();
    const tier = this.sim.getVillageTier();
    const nextTier = getNextTier(tier.tier);
    const completedCount = completed.size;
    const totalCount = VILLAGE_MILESTONES.length;

    const tierProgressPct = nextTier
      ? Math.min(
          100,
          Math.round(
            ((completedCount - tier.minMilestones) /
              Math.max(1, nextTier.minMilestones - tier.minMilestones)) *
              100,
          ),
        )
      : 100;

    const landmarksHtml = VILLAGE_TIERS.filter((t) => t.unlocksLandmark)
      .map((t) => {
        const kind = t.unlocksLandmark!;
        const def = BUILDING_DEFS[kind];
        const unlocked = tier.tier >= t.tier;
        return `
          <div class="journal-landmark ${unlocked ? "unlocked" : ""}">
            <span class="journal-landmark-icon">${def.icon}</span>
            <div class="journal-landmark-info">
              <div class="journal-landmark-name">${def.name}</div>
              <div class="journal-landmark-status">${unlocked ? "✅ Unlocked in Buildings" : `🔒 ${t.name} (${t.minMilestones} milestones)`}</div>
            </div>
          </div>
        `;
      })
      .join("");

    const milestonesHtml = VILLAGE_MILESTONES.map((m) => {
      const done = completed.has(m.id);
      const evalRes = m.evaluate(snap);
      const current = done ? evalRes.target : evalRes.current;
      const pct = Math.min(100, Math.round((current / Math.max(1, evalRes.target)) * 100));
      return `
        <div class="milestone-row ${done ? "done" : ""}">
          <div class="milestone-icon">${done ? "✅" : m.icon}</div>
          <div class="milestone-body">
            <div class="milestone-head">
              <span class="milestone-title">${this.escapeHtml(m.title)}</span>
              <span class="milestone-count">${current} / ${evalRes.target}</span>
            </div>
            <div class="milestone-desc">${this.escapeHtml(m.description)}</div>
            <div class="milestone-bar"><div class="milestone-bar-fill" style="width:${pct}%;"></div></div>
          </div>
        </div>
      `;
    }).join("");

    return `
      <div class="modal-backdrop" data-modal-backdrop="1">
        <div class="modal-card modal-card--journal">
          <div class="modal-header">
            <div class="modal-title">📖 Village Journal & Milestones</div>
            <button class="inspector-close" data-close-journal="1" aria-label="Close journal">✕</button>
          </div>

          <div class="journal-tier-banner">
            <div class="journal-tier-icon">${tier.icon}</div>
            <div class="journal-tier-meta">
              <div class="journal-tier-name">${tier.name} <span class="journal-tier-pill">Tier ${tier.tier} · ${completedCount}/${totalCount}</span></div>
              <div class="journal-tier-sub">${this.escapeHtml(tier.subtitle)}</div>
              <div class="milestone-bar" style="margin-top:6px;"><div class="milestone-bar-fill" style="width:${tierProgressPct}%;"></div></div>
              <div class="journal-tier-next">
                ${
                  nextTier
                    ? `Next Tier: <strong>${nextTier.icon} ${nextTier.name}</strong> (${completedCount}/${nextTier.minMilestones} milestones)`
                    : "🎉 Highest Village Tier reached — all landmarks unlocked!"
                }
              </div>
            </div>
          </div>

          <div class="modal-section">
            <div class="modal-section-title">Unlockable Landmarks</div>
            <div class="journal-landmarks-grid">${landmarksHtml}</div>
          </div>

          <div class="modal-section">
            <div class="modal-section-title">Cozy Milestones</div>
            <div class="milestone-list">${milestonesHtml}</div>
          </div>
        </div>
      </div>
    `;
  }

  private renderPaintCards(): string {
    const paints: {
      id: "path" | "farm" | "meadow" | "tree";
      icon: string;
      name: string;
      sub: string;
    }[] = [
      { id: "path", icon: "🪨", name: "Cobble Path", sub: "Preferred · +45% spd" },
      { id: "farm", icon: "🌾", name: "Farmfield", sub: "Grows wheat" },
      { id: "meadow", icon: "🌼", name: "Meadow", sub: "+1 Coziness" },
      { id: "tree", icon: "🌲", name: "Plant Tree", sub: "Forest regrowth" },
    ];
    return paints
      .map((p) => {
        const isActive = this.activeTool.category === "paint" && this.activeTool.paint === p.id;
        return `
          <button class="tool-card ${isActive ? "active" : ""}" data-paint="${p.id}">
            <span class="tool-icon">${p.icon}</span>
            <span class="tool-name">${p.name}</span>
            <span class="tool-cost">${p.sub}</span>
          </button>
        `;
      })
      .join("");
  }

  private renderInspectorHtml(): string {
    if (this.sim.selectedBuildingId) {
      const b = this.sim.getBuildingById(this.sim.selectedBuildingId);
      if (!b) return "";
      const def = BUILDING_DEFS[b.kind];
      const worker = b.workerId ? this.sim.getVillagerById(b.workerId) : null;
      const isUpgradable = !def.decor && !def.walkable;
      const upCost = this.sim.getUpgradeCost(b);
      const canUpgrade = isUpgradable && b.constructed && b.level < 3 && this.sim.canAfford(upCost);

      const upParts: string[] = [];
      if (upCost.wood) upParts.push(`🪵${upCost.wood}`);
      if (upCost.planks) upParts.push(`🪚${upCost.planks}`);
      if (upCost.stone) upParts.push(`🪨${upCost.stone}`);
      if (upCost.tools) upParts.push(`⚒️${upCost.tools}`);

      const statusLine = !b.constructed
        ? `Under construction (${Math.floor(b.buildProgress * 100)}%)`
        : worker
          ? `Worker: ${JOB_META[worker.job].icon} ${worker.name} — ${worker.statusText}`
          : def.job
            ? `Needs a Cottage or Tavern for housing (+2 pop)`
            : def.decor || def.walkable
              ? `+${def.coziness} Coziness`
              : `Level ${b.level} · +${def.coziness * b.level} Coziness`;

      const isFestivalVenue = b.constructed && (b.kind === "town_hall" || b.kind === "tavern");
      const festCost = this.sim.getFestivalCost();
      const festParts: string[] = [];
      if (festCost.bread) festParts.push(`🥐${festCost.bread}`);
      if (festCost.planks) festParts.push(`🪚${festCost.planks}`);
      if (festCost.wood) festParts.push(`🪵${festCost.wood}`);
      if (festCost.tools) festParts.push(`⚒️${festCost.tools}`);
      const canHostFestival = this.sim.canHostFestival();
      const festivalActive = this.sim.isFestivalActive();

      const refund = this.sim.getDemolishRefund(b);
      const refundParts: string[] = [];
      if (refund.wood) refundParts.push(`🪵${refund.wood}`);
      if (refund.planks) refundParts.push(`🪚${refund.planks}`);
      if (refund.stone) refundParts.push(`🪨${refund.stone}`);
      if (refund.food) refundParts.push(`🌾${refund.food}`);
      if (refund.bread) refundParts.push(`🥐${refund.bread}`);
      if (refund.tools) refundParts.push(`⚒️${refund.tools}`);
      const removeTitle =
        refundParts.length > 0
          ? `Demolish building (refunds ${refundParts.join(" ")})`
          : "Demolish building";

      return `
        <div class="inspector-card">
          <div class="inspector-header">
            <div class="inspector-title">${def.icon} ${def.name} ${isUpgradable ? `<span style="font-size:11px;color:var(--accent-gold)">Lv.${b.level}</span>` : ""}</div>
            <button class="icon-btn" data-close-inspector="1" aria-label="Close inspector">✕</button>
          </div>
          <div class="inspector-desc">${def.description}</div>
          <div class="inspector-desc" data-inspector-status="1" style="color:var(--text-cream)">${statusLine}</div>
          ${
            isFestivalVenue
              ? `<button class="btn-festival" data-host-festival="${b.id}" data-festival-btn="1" ${canHostFestival ? "" : "disabled"} title="Spend surplus goods for a 40s Village Festival (+20 ✨ Coziness & +25% speed)">${
                  festivalActive
                    ? `🎉 Festival Active (${Math.ceil(this.sim.festivalTimer)}s)`
                    : `🎉 Host Village Festival (${festParts.join(" ")})`
                }</button>`
              : ""
          }
          <div class="inspector-actions">
            ${
              isUpgradable
                ? b.level < 3 && b.constructed
                  ? `<button class="btn-primary" data-upgrade="${b.id}" ${canUpgrade ? "" : "disabled"}>Upgrade (${upParts.join(" ")})</button>`
                  : `<button class="btn-primary" disabled>${b.constructed ? "Max Level ✨" : "Building..."}</button>`
                : ""
            }
            ${b.kind !== "town_hall" ? `<button class="btn-danger" data-remove-building="${b.id}" title="${this.escapeHtml(removeTitle)}">Remove</button>` : ""}
          </div>
        </div>
      `;
    }

    if (this.sim.selectedVillagerId) {
      const v = this.sim.getVillagerById(this.sim.selectedVillagerId);
      if (!v) return "";
      const meta = JOB_META[v.job];
      const trait = TRAIT_META[v.trait];
      const unhoused = this.sim.isVillagerUnhoused(v.id);
      return `
        <div class="inspector-card">
          <div class="inspector-header">
            <div class="inspector-title">${meta.icon} ${v.name}</div>
            <button class="icon-btn" data-close-inspector="1" aria-label="Close inspector">✕</button>
          </div>
          <div class="inspector-desc">Role: <strong>${meta.label}</strong></div>
          <div class="trait-badge" title="${trait.description}">
            <span>${trait.icon} <strong>${trait.label}</strong></span>
            <span class="trait-desc">${trait.description}</span>
          </div>
          <div class="housing-warn-badge" data-housing-warn="1" style="${unhoused ? "" : "display:none;"}">🏡 Needs housing — -20% walk & work speed until a Cottage or Tavern is built.</div>
          <div class="inspector-desc" data-inspector-status="1" style="color:var(--text-cream)">${v.statusText}</div>
        </div>
      `;
    }

    return "";
  }

  private renderSaveModalHtml(): string {
    const slotRows = [1, 2, 3]
      .map((slot) => {
        const res = loadFromSlot(slot);
        const info =
          res && res.ok
            ? `${ARCHETYPE_META[res.summary.archetype].icon} ${this.escapeHtml(res.summary.seed)} · ${SEASON_META[res.summary.season].icon} ${res.summary.buildingCount} bldgs · ${res.summary.villagerCount} villagers`
            : "Empty slot";
        return `
          <div class="slot-row">
            <div class="slot-info">
              <strong>Slot ${slot}</strong>
              <span class="slot-meta">${info}</span>
            </div>
            <div class="slot-btns">
              <button class="icon-btn" data-slot-save="${slot}">Save</button>
              <button class="icon-btn" data-slot-load="${slot}" ${res && res.ok ? "" : "disabled"}>Load</button>
              ${res && res.ok ? `<button class="icon-btn" data-slot-del="${slot}" title="Clear slot" aria-label="Clear save slot ${slot}">🗑</button>` : ""}
            </div>
          </div>
        `;
      })
      .join("");

    let previewHtml = "";
    if (this.importValidation) {
      if (this.importValidation.ok) {
        const s = this.importValidation.summary;
        previewHtml = `
          <div class="preview-box preview-box--ok">
            ✅ Ready to load: <strong>${s.buildingCount}</strong> buildings, <strong>${s.villagerCount}</strong> villagers, ${ARCHETYPE_META[s.archetype].icon} ${this.escapeHtml(s.seed)} (${BIOME_META[s.biome].label}), ${SEASON_META[s.season].icon} ${SEASON_META[s.season].label}
            (🪵${s.resources.wood} 🪚${s.resources.planks} 🪨${s.resources.stone} 🌾${s.resources.food} 🥐${s.resources.bread})
          </div>
        `;
      } else {
        previewHtml = `<div class="preview-box preview-box--err">⚠️ ${this.importValidation.error}</div>`;
      }
    }

    return `
      <div class="modal-backdrop" data-modal-backdrop="1">
        <div class="modal-card">
          <div class="inspector-header">
            <div class="inspector-title">💾 Save, Load & Share Village</div>
            <button class="icon-btn" data-close-save="1" aria-label="Close Save and Load modal">✕</button>
          </div>

          ${this.modalFeedback ? `<div class="toast-msg">${this.modalFeedback}</div>` : ""}

          <div class="modal-section">
            <div class="modal-section-title">Local Save Slots (Auto-save enabled)</div>
            ${slotRows}
            <div class="modal-actions-row" style="justify-content:flex-end;margin-top:4px;">
              <button class="icon-btn" data-open-island="1">🗺️ New Island & Seed...</button>
              <button class="btn-danger" data-new-village="1">🌱 Reset Current Island</button>
            </div>
          </div>

          <div class="modal-section">
            <div class="modal-section-title">Export & One-Click Share</div>
            <div class="modal-actions-row">
              <button class="btn-primary" data-copy-json="1">📋 Copy JSON</button>
              <button class="icon-btn" data-download-json="1">⬇️ Download .json</button>
              <button class="icon-btn" data-copy-link="1">🔗 Share Link</button>
            </div>
          </div>

          <div class="modal-section">
            <div class="modal-section-title">Import from JSON Text or File</div>
            <textarea class="import-textarea" data-import-text="1" placeholder="Paste Meadowbrook JSON here, or drop a .json file...">${this.escapeHtml(this.importDraft)}</textarea>
            <div class="modal-actions-row">
              <label class="icon-btn" style="display:inline-flex;align-items:center;gap:4px;">
                📂 Choose .json
                <input type="file" accept=".json,application/json" data-import-file="1" style="display:none;" />
              </label>
              <button class="btn-primary" data-confirm-import="1" ${this.importValidation?.ok ? "" : "disabled"}>Load Previewed Village</button>
            </div>
            ${previewHtml}
          </div>
        </div>
      </div>
    `;
  }

  private renderNewIslandModalHtml(): string {
    const archCards = ARCHETYPE_ORDER.map((arch) => {
      const meta = ARCHETYPE_META[arch];
      const active = this.draftIsland.archetype === arch;
      return `
        <button class="arch-card ${active ? "active" : ""}" data-arch="${arch}">
          <div class="arch-card-head"><span>${meta.icon}</span><strong>${meta.label}</strong></div>
          <div class="arch-card-desc">${meta.description}</div>
        </button>
      `;
    }).join("");

    const biomePills = BIOME_ORDER.map((biome) => {
      const meta = BIOME_META[biome];
      const active = this.draftIsland.biome === biome;
      return `
        <button class="biome-pill ${active ? "active" : ""}" data-biome="${biome}" title="${meta.description}">
          <span class="biome-swatch" style="background:${meta.swatch};"></span>
          <span>${meta.icon} ${meta.label}</span>
        </button>
      `;
    }).join("");

    const draftArch = ARCHETYPE_META[this.draftIsland.archetype];
    const draftBiome = BIOME_META[this.draftIsland.biome];

    return `
      <div class="modal-backdrop" data-modal-backdrop="1">
        <div class="modal-card modal-card--wide">
          <div class="inspector-header">
            <div class="inspector-title">🗺️ New Island & Map Seed</div>
            <button class="icon-btn" data-close-island="1" aria-label="Close New Island modal">✕</button>
          </div>

          ${this.modalFeedback ? `<div class="toast-msg">${this.modalFeedback}</div>` : ""}

          <div class="modal-section">
            <div class="modal-section-title">Map Seed (Shareable with friends)</div>
            <div class="seed-row">
              <input
                type="text"
                class="seed-input"
                data-seed-input="1"
                maxlength="24"
                value="${this.escapeHtml(this.draftIsland.seed)}"
                placeholder="e.g. MEADOW-42"
              />
              <button class="icon-btn" data-seed-random="1" title="Generate random cozy seed">🎲 Random</button>
              <button class="icon-btn" data-seed-copy-link="1" title="Copy shareable seed URL">🔗 Copy Seed Link</button>
            </div>
          </div>

          <div class="modal-section">
            <div class="modal-section-title">Island Archetype & Live Preview</div>
            <div class="island-grid">
              <div class="seed-preview-wrap">
                <canvas width="144" height="144" class="seed-preview-canvas" data-seed-preview="1"></canvas>
                <div class="seed-preview-meta" data-seed-meta="1">
                  ${draftArch.icon} ${draftArch.label} · ${draftBiome.icon} ${draftBiome.label}
                </div>
                <div class="seed-preview-legend">★ Town Square · Brown: Bridges/Steps</div>
              </div>
              <div class="archetype-grid">
                ${archCards}
              </div>
            </div>
          </div>

          <div class="modal-section">
            <div class="modal-section-title">Biome Palette</div>
            <div class="biome-row">
              ${biomePills}
            </div>
          </div>

          <div class="modal-actions-row" style="justify-content:flex-end;padding-top:4px;">
            <button class="icon-btn" data-close-island="1">Cancel</button>
            <button class="btn-primary" style="flex:0 0 auto;padding:8px 16px;" data-generate-island="1">✨ Generate & Start Village</button>
          </div>
        </div>
      </div>
    `;
  }

  private drawSeedPreviewCanvas(): void {
    const canvas = this.root.querySelector<HTMLCanvasElement>("[data-seed-preview]");
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const layout = generateIslandLayout(this.draftIsland);
    const spec = BIOME_SPECS[layout.config.biome];
    const palette = spec.terrainPalette.summer;
    const water = spec.waterPalette.summer;
    const cell = canvas.width / MAP_SIZE;

    ctx.fillStyle = hexCss(water.deep);
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    for (let gz = 0; gz < MAP_SIZE; gz++) {
      for (let gx = 0; gx < MAP_SIZE; gx++) {
        const t = layout.tiles[gz]![gx]!;
        const x = gx * cell;
        const y = gz * cell;

        if (t.terrain === "water") {
          if (t.isRiver) {
            ctx.fillStyle = hexCss(water.river);
            ctx.fillRect(x, y, cell, cell);
          } else {
            // Subtle shallow ring near coast
            const hasLand = [
              layout.tiles[gz]?.[gx - 1],
              layout.tiles[gz]?.[gx + 1],
              layout.tiles[gz - 1]?.[gx],
              layout.tiles[gz + 1]?.[gx],
            ].some((n) => n && n.terrain !== "water");
            if (hasLand) {
              ctx.fillStyle = hexCss(water.shallow);
              ctx.fillRect(x, y, cell, cell);
            }
          }
          continue;
        }

        if (t.terrain === "sand") {
          ctx.fillStyle = hexCss(palette.sand);
        } else if (t.terrain === "meadow") {
          ctx.fillStyle = hexCss(palette.meadow);
        } else {
          ctx.fillStyle = hexCss(palette.grass);
        }
        ctx.fillRect(x, y, cell, cell);

        // Elevation shading on Highland Terrace
        if (t.elevation >= 0.8) {
          ctx.fillStyle = "rgba(255, 255, 255, 0.24)";
          ctx.fillRect(x, y, cell, cell);
        } else if (t.elevation >= 0.4) {
          ctx.fillStyle = "rgba(255, 255, 255, 0.12)";
          ctx.fillRect(x, y, cell, cell);
        }

        if (t.hasSteps) {
          ctx.fillStyle = "#c9bfb0";
          ctx.fillRect(x + 0.5, y + 0.5, cell - 1, cell - 1);
        } else if (t.prop === "tree_oak" || t.prop === "tree_pine") {
          ctx.fillStyle =
            t.prop === "tree_oak"
              ? hexCss(spec.oakColors.summer[0] ?? 0x4f943d)
              : hexCss(spec.pineColors.summer[0] ?? 0x2e6a39);
          ctx.beginPath();
          ctx.arc(x + cell * 0.5, y + cell * 0.5, cell * 0.34, 0, Math.PI * 2);
          ctx.fill();
        } else if (t.prop === "rock") {
          ctx.fillStyle = "#6e737b";
          ctx.fillRect(x + 1.5, y + 1.5, cell - 3, cell - 3);
        }
      }
    }

    // Highlight starter bridges
    ctx.fillStyle = "#9b6b3c";
    for (const br of layout.starterBridges) {
      ctx.fillRect(br.gx * cell + 0.5, br.gz * cell + 0.5, cell - 1, cell - 1);
    }

    // Highlight starter farmfields
    ctx.fillStyle = "#eab949";
    for (const f of layout.starterFarms) {
      ctx.fillRect(f.gx * cell + 1, f.gz * cell + 1, cell - 2, cell - 2);
    }

    // Highlight Town Hall center
    const tcX = (layout.townCenter.gx + 0.5) * cell;
    const tcY = (layout.townCenter.gz + 0.5) * cell;
    ctx.fillStyle = "#ffe574";
    ctx.strokeStyle = "#2b1d10";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(tcX, tcY, cell * 0.75, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    const metaEl = this.root.querySelector<HTMLElement>("[data-seed-meta]");
    if (metaEl) {
      const a = ARCHETYPE_META[layout.config.archetype];
      const b = BIOME_META[layout.config.biome];
      metaEl.textContent = `${a.icon} ${a.label} · ${b.icon} ${b.label} (${layout.config.seed})`;
    }
  }

  private escapeHtml(str: string): string {
    return str
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  private bindInspectorEvents(slot: HTMLElement): void {
    const closeBtn = slot.querySelector<HTMLElement>("[data-close-inspector]");
    closeBtn?.addEventListener("click", () => {
      this.sim.selectedBuildingId = null;
      this.sim.selectedVillagerId = null;
      this.syncInspector();
    });

    const hostFestivalBtn = slot.querySelector<HTMLElement>("[data-host-festival]");
    hostFestivalBtn?.addEventListener("click", () => {
      const id = hostFestivalBtn.dataset["hostFestival"];
      this.sim.hostVillageFestival(id);
    });

    const upgradeBtn = slot.querySelector<HTMLElement>("[data-upgrade]");
    upgradeBtn?.addEventListener("click", () => {
      const id = upgradeBtn.dataset["upgrade"];
      if (id) this.sim.upgradeBuilding(id);
    });

    const removeBtn = slot.querySelector<HTMLElement>("[data-remove-building]");
    removeBtn?.addEventListener("click", () => {
      const id = removeBtn.dataset["removeBuilding"];
      const b = id ? this.sim.getBuildingById(id) : undefined;
      if (b) this.sim.demolishAt(b.gx, b.gz);
    });
  }

  private bindEvents(): void {
    this.root.querySelectorAll<HTMLElement>("[data-tab]").forEach((el) => {
      el.addEventListener("click", () => {
        this.activeTab = el.dataset["tab"] as "build" | "decor" | "paint";
        this.render();
      });
    });

    this.buildCardEls = [];
    this.root.querySelectorAll<HTMLButtonElement>("[data-build]").forEach((el) => {
      const building = el.dataset["build"] as BuildingKind;
      this.buildCardEls.push({ kind: building, el });
      el.addEventListener("click", () => {
        if (!this.sim.isBuildingUnlocked(building)) {
          const reqTier = BUILDING_DEFS[building].unlockTier ?? 1;
          const tierName = VILLAGE_TIERS[reqTier]?.name ?? `Tier ${reqTier}`;
          this.setHoverHint(`Unlocks at ${tierName} — open 📖 Village Journal to view milestones`);
          return;
        }
        this.setTool({ category: "build", building });
      });
    });

    this.root.querySelectorAll<HTMLElement>("[data-paint]").forEach((el) => {
      el.addEventListener("click", () => {
        const paint = el.dataset["paint"] as "path" | "farm" | "meadow" | "tree";
        this.setTool({ category: "paint", paint });
      });
    });

    const selectBtn = this.root.querySelector<HTMLElement>("[data-select]");
    selectBtn?.addEventListener("click", () => this.setTool({ category: "select" }));

    const demolishBtn = this.root.querySelector<HTMLElement>("[data-demolish]");
    demolishBtn?.addEventListener("click", () => this.setTool({ category: "demolish" }));

    this.root.querySelectorAll<HTMLElement>("[data-tod]").forEach((el) => {
      el.addEventListener("click", () => {
        const tod = el.dataset["tod"] as TimeOfDay;
        this.callbacks.onTimeOfDayChange(tod);
        this.syncState();
      });
    });

    this.root.querySelectorAll<HTMLElement>("[data-season]").forEach((el) => {
      el.addEventListener("click", () => {
        const s = el.dataset["season"] as Season;
        this.callbacks.onSeasonChange(s);
        this.syncState();
      });
    });

    const autoSeasonBtn = this.root.querySelector<HTMLElement>("[data-autoseason]");
    autoSeasonBtn?.addEventListener("click", () => {
      this.sim.autoSeason = !this.sim.autoSeason;
      this.syncState();
    });

    this.root.querySelectorAll<HTMLElement>("[data-speed]").forEach((el) => {
      el.addEventListener("click", () => {
        this.sim.speedMultiplier = Number(el.dataset["speed"]);
        this.syncState();
      });
    });

    const undoBtn = this.root.querySelector<HTMLElement>("[data-undo]");
    undoBtn?.addEventListener("click", () => {
      this.callbacks.onUndo();
    });

    const muteBtn = this.root.querySelector<HTMLElement>("[data-mute]");
    muteBtn?.addEventListener("click", () => {
      this.audio.muted = !this.audio.muted;
      this.syncState();
    });

    const audioMenuBtn = this.root.querySelector<HTMLElement>("[data-audio-menu]");
    audioMenuBtn?.addEventListener("click", () => {
      this.audioPopoverOpen = !this.audioPopoverOpen;
      this.syncState();
    });

    const toggleAmbBtn = this.root.querySelector<HTMLElement>("[data-toggle-ambient]");
    toggleAmbBtn?.addEventListener("click", () => {
      this.audio.ambientEnabled = !this.audio.ambientEnabled;
      if (this.audio.ambientEnabled && this.audio.muted) {
        this.audio.muted = false;
      }
      this.syncState();
    });

    const toggleSfxBtn = this.root.querySelector<HTMLElement>("[data-toggle-sfx]");
    toggleSfxBtn?.addEventListener("click", () => {
      this.audio.sfxEnabled = !this.audio.sfxEnabled;
      if (this.audio.sfxEnabled && this.audio.muted) {
        this.audio.muted = false;
      }
      this.syncState();
    });

    const ambVolSlider = this.root.querySelector<HTMLInputElement>("[data-ambient-vol]");
    ambVolSlider?.addEventListener("input", () => {
      this.audio.ambientVolume = Number(ambVolSlider.value) / 100;
    });

    const sfxVolSlider = this.root.querySelector<HTMLInputElement>("[data-sfx-vol]");
    sfxVolSlider?.addEventListener("input", () => {
      this.audio.sfxVolume = Number(sfxVolSlider.value) / 100;
    });

    const openJournalBtn = this.root.querySelector<HTMLElement>("[data-open-journal]");
    openJournalBtn?.addEventListener("click", () => {
      if (this.journalModalOpen) {
        this.closeModal();
      } else {
        this.openJournalModal();
      }
    });

    const photoModeBtn = this.root.querySelector<HTMLElement>("[data-photo-mode]");
    photoModeBtn?.addEventListener("click", () => {
      this.togglePhotoMode();
    });

    this.root.querySelectorAll<HTMLElement>("[data-open-island]").forEach((el) => {
      el.addEventListener("click", () => {
        if (this.newIslandModalOpen) {
          this.closeModal();
        } else {
          this.openNewIslandModal();
        }
      });
    });

    const openSaveBtn = this.root.querySelector<HTMLElement>("[data-open-save]");
    openSaveBtn?.addEventListener("click", () => {
      this.saveModalOpen = !this.saveModalOpen;
      this.newIslandModalOpen = false;
      this.journalModalOpen = false;
      this.audioPopoverOpen = false;
      this.modalFeedback = "";
      this.render();
    });

    // Event delegation on roster strip so dynamically patched villager rows keep working & preserve scroll
    const rosterStrip = this.root.querySelector<HTMLElement>("[data-roster-strip]");
    rosterStrip?.addEventListener("click", (ev) => {
      const item = (ev.target as HTMLElement | null)?.closest<HTMLElement>("[data-villager]");
      if (!item) return;
      const id = item.dataset["villager"] ?? null;
      this.sim.selectedVillagerId = id;
      this.sim.selectedBuildingId = null;
      const v = id ? this.sim.getVillagerById(id) : undefined;
      if (v) {
        const vElev = (v.mesh.userData["baseY"] as number | undefined) ?? v.mesh.position.y;
        this.callbacks.onFocusPosition(v.x, vElev, v.z);
      }
      this.syncInspector();
    });

    const inspectorSlot = this.root.querySelector<HTMLElement>("[data-inspector-slot]");
    if (inspectorSlot) {
      this.bindInspectorEvents(inspectorSlot);
    }

    // Shared backdrop close handler
    if (this.isModalOpen) {
      const backdrop = this.root.querySelector<HTMLElement>("[data-modal-backdrop]");
      backdrop?.addEventListener("click", (ev) => {
        if (ev.target === backdrop) this.closeModal();
      });
    }

    if (this.journalModalOpen) {
      this.root
        .querySelector<HTMLElement>("[data-close-journal]")
        ?.addEventListener("click", () => this.closeModal());
    }

    // Save/Load modal events
    if (this.saveModalOpen) {
      this.root
        .querySelector<HTMLElement>("[data-close-save]")
        ?.addEventListener("click", () => this.closeModal());

      this.root.querySelectorAll<HTMLElement>("[data-slot-save]").forEach((el) => {
        el.addEventListener("click", () => {
          const slot = Number(el.dataset["slotSave"]);
          saveToSlot(slot, this.sim.exportSaveData());
          this.modalFeedback = `Saved village to Slot ${slot}!`;
          this.render();
        });
      });

      this.root.querySelectorAll<HTMLElement>("[data-slot-load]").forEach((el) => {
        el.addEventListener("click", () => {
          const slot = Number(el.dataset["slotLoad"]);
          const res = loadFromSlot(slot);
          if (res && res.ok) {
            this.sim.loadSaveData(res.data);
            saveAutosave(res.data);
            this.modalFeedback = `Loaded Slot ${slot}!`;
            this.render();
          }
        });
      });

      this.root.querySelectorAll<HTMLElement>("[data-slot-del]").forEach((el) => {
        el.addEventListener("click", () => {
          const slot = Number(el.dataset["slotDel"]);
          deleteSlot(slot);
          this.modalFeedback = `Cleared Slot ${slot}.`;
          this.render();
        });
      });

      this.root.querySelector<HTMLElement>("[data-new-village]")?.addEventListener("click", () => {
        clearAutosave();
        this.sim.resetToStarterVillage();
        this.modalFeedback = "Reset current island to starter village!";
        this.render();
      });

      this.root.querySelector<HTMLElement>("[data-copy-json]")?.addEventListener("click", () => {
        const json = JSON.stringify(this.sim.exportSaveData(), null, 2);
        void navigator.clipboard?.writeText(json);
        this.modalFeedback = "Copied village JSON to clipboard!";
        this.render();
      });

      this.root
        .querySelector<HTMLElement>("[data-download-json]")
        ?.addEventListener("click", () => {
          const json = JSON.stringify(this.sim.exportSaveData(), null, 2);
          const blob = new Blob([json], { type: "application/json" });
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = `meadowbrook-${new Date().toISOString().slice(0, 10)}.json`;
          a.click();
          URL.revokeObjectURL(url);
          this.modalFeedback = "Downloaded village .json file!";
          this.render();
        });

      this.root.querySelector<HTMLElement>("[data-copy-link]")?.addEventListener("click", () => {
        const hash = encodeShareHash(this.sim.exportSaveData());
        const shareUrl = `${window.location.origin}${window.location.pathname}${hash}`;
        void navigator.clipboard?.writeText(shareUrl);
        this.modalFeedback = "Copied one-click share link to clipboard!";
        this.render();
      });

      const textarea = this.root.querySelector<HTMLTextAreaElement>("[data-import-text]");
      if (textarea) {
        textarea.addEventListener("input", () => {
          this.importDraft = textarea.value;
          this.importValidation = this.importDraft.trim() ? parseSaveJson(this.importDraft) : null;
          const pos = textarea.selectionStart;
          this.render();
          const nextTa = this.root.querySelector<HTMLTextAreaElement>("[data-import-text]");
          if (nextTa) {
            nextTa.focus();
            nextTa.setSelectionRange(pos, pos);
          }
        });

        textarea.addEventListener("dragover", (ev) => {
          ev.preventDefault();
        });
        textarea.addEventListener("drop", (ev) => {
          ev.preventDefault();
          const file = ev.dataTransfer?.files[0];
          if (!file) return;
          void file.text().then((txt) => {
            this.importDraft = txt;
            this.importValidation = parseSaveJson(txt);
            this.render();
          });
        });
      }

      const fileInput = this.root.querySelector<HTMLInputElement>("[data-import-file]");
      fileInput?.addEventListener("change", () => {
        const file = fileInput.files?.[0];
        if (!file) return;
        void file.text().then((txt) => {
          this.importDraft = txt;
          this.importValidation = parseSaveJson(txt);
          this.render();
        });
      });

      this.root
        .querySelector<HTMLElement>("[data-confirm-import]")
        ?.addEventListener("click", () => {
          if (this.importValidation?.ok) {
            this.sim.loadSaveData(this.importValidation.data);
            saveAutosave(this.importValidation.data);
            this.importDraft = "";
            this.importValidation = null;
            this.saveModalOpen = false;
            this.render();
          }
        });
    }

    // New Island / Seed modal events
    if (this.newIslandModalOpen) {
      this.root
        .querySelectorAll<HTMLElement>("[data-close-island]")
        .forEach((el) => el.addEventListener("click", () => this.closeModal()));

      const seedInput = this.root.querySelector<HTMLInputElement>("[data-seed-input]");
      seedInput?.addEventListener("input", () => {
        this.draftIsland.seed = seedInput.value;
        this.drawSeedPreviewCanvas();
      });

      this.root.querySelector<HTMLElement>("[data-seed-random]")?.addEventListener("click", () => {
        this.draftIsland.seed = generateRandomSeed(
          this.draftIsland.archetype,
          this.draftIsland.biome,
        );
        this.modalFeedback = "";
        this.render();
      });

      this.root
        .querySelector<HTMLElement>("[data-seed-copy-link]")
        ?.addEventListener("click", () => {
          const normalized: IslandConfig = {
            ...this.draftIsland,
            seed: normalizeSeed(this.draftIsland.seed),
          };
          const shareUrl = `${window.location.origin}${window.location.pathname}${encodeSeedHash(normalized)}`;
          void navigator.clipboard?.writeText(shareUrl);
          this.modalFeedback = `Copied seed link for ${normalized.seed}!`;
          this.render();
        });

      this.root.querySelectorAll<HTMLElement>("[data-arch]").forEach((el) => {
        el.addEventListener("click", () => {
          this.draftIsland.archetype = el.dataset["arch"] as IslandArchetype;
          this.render();
        });
      });

      this.root.querySelectorAll<HTMLElement>("[data-biome]").forEach((el) => {
        el.addEventListener("click", () => {
          this.draftIsland.biome = el.dataset["biome"] as IslandBiome;
          this.render();
        });
      });

      this.root
        .querySelector<HTMLElement>("[data-generate-island]")
        ?.addEventListener("click", () => {
          const finalConfig: IslandConfig = {
            seed: normalizeSeed(this.draftIsland.seed),
            archetype: this.draftIsland.archetype,
            biome: this.draftIsland.biome,
          };
          clearAutosave();
          this.newIslandModalOpen = false;
          this.modalFeedback = "";
          this.callbacks.onNewIsland(finalConfig);
          this.render();
        });
    }
  }

  private renderPhotoModeHud(): void {
    const tod = this.sim.timeOfDay;
    this.root.innerHTML = `
      <div class="photo-mode-spacer"></div>
      <div class="photo-dock-wrap">
        ${this.photoToast ? `<div class="toast-msg photo-toast">${this.escapeHtml(this.photoToast)}</div>` : ""}
        <div class="hint-bar">Drag to orbit low diorama angles • WASD pan • Scroll zoom • T turntable • H exit</div>
        <div class="glass-bar photo-dock">
          <button class="btn-primary photo-snap-btn" data-capture-postcard="1" title="Save diorama postcard as PNG">📸 Save Postcard PNG</button>
          <button class="icon-btn ${this.postcardFrame ? "active" : ""}" data-toggle-frame="1" title="Include warm postcard border & seed stamp">🖼️ Frame</button>
          <button class="icon-btn ${this.tiltShift ? "active" : ""}" data-toggle-tiltshift="1" title="Toggle subtle miniature tilt-shift blur">🎞️ Tilt-Shift</button>
          <button class="icon-btn ${this.turntable ? "active" : ""}" data-toggle-turntable="1" title="Gentle slow camera orbit around village (T)">🌀 Turntable</button>
          <span style="opacity:0.25">|</span>
          <button class="icon-btn ${tod === "morning" ? "active" : ""}" data-tod="morning" title="Morning sun" aria-label="Morning sun">☀️</button>
          <button class="icon-btn ${tod === "golden" ? "active" : ""}" data-tod="golden" title="Golden hour" aria-label="Golden hour">🌅</button>
          <button class="icon-btn ${tod === "dusk" ? "active" : ""}" data-tod="dusk" title="Cozy dusk" aria-label="Cozy dusk">🌙</button>
          <button class="icon-btn" data-mute="1" title="Toggle cozy audio & ambient soundscape" aria-label="${this.audio.muted ? "Unmute audio" : "Mute audio"}">${this.audio.muted ? "🔇" : "🔊"}</button>
          <button class="icon-btn" data-photo-mode="1" title="Exit Photo Mode (H / Esc)">✕ Exit</button>
        </div>
      </div>
    `;
  }

  private bindPhotoModeEvents(): void {
    this.root
      .querySelector<HTMLElement>("[data-capture-postcard]")
      ?.addEventListener("click", () => {
        this.callbacks.onCapturePostcard({
          tiltShift: this.tiltShift,
          postcardFrame: this.postcardFrame,
        });
      });

    this.root.querySelector<HTMLElement>("[data-toggle-frame]")?.addEventListener("click", () => {
      this.postcardFrame = !this.postcardFrame;
      this.render();
    });

    this.root
      .querySelector<HTMLElement>("[data-toggle-tiltshift]")
      ?.addEventListener("click", () => {
        this.tiltShift = !this.tiltShift;
        this.callbacks.onTiltShiftChange(this.tiltShift);
        this.render();
      });

    this.root
      .querySelector<HTMLElement>("[data-toggle-turntable]")
      ?.addEventListener("click", () => {
        this.toggleTurntable();
      });

    this.root.querySelectorAll<HTMLElement>("[data-tod]").forEach((el) => {
      el.addEventListener("click", () => {
        const tod = el.dataset["tod"] as TimeOfDay;
        this.callbacks.onTimeOfDayChange(tod);
        this.render();
      });
    });

    this.root.querySelector<HTMLElement>("[data-mute]")?.addEventListener("click", () => {
      this.audio.muted = !this.audio.muted;
      this.render();
    });

    this.root.querySelector<HTMLElement>("[data-photo-mode]")?.addEventListener("click", () => {
      this.togglePhotoMode(false);
    });
  }
}
