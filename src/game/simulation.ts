import * as THREE from "three";
import type { AssetLibrary } from "./assets.ts";
import type { CozyAudio } from "./audio.ts";
import {
  animateBuildingUpgradeAccents,
  createCarriedResourceMesh,
  syncBuildingUpgradeVisuals,
} from "./decorations.ts";
import { animateLandmarkVisuals } from "./landmarks.ts";
import {
  getTierForMilestoneCount,
  VALID_MILESTONE_IDS,
  VILLAGE_MILESTONES,
  VILLAGE_TIERS,
  type MilestoneDefinition,
  type VillageProgressSnapshot,
  type VillageTierDefinition,
} from "./milestones.ts";
import {
  computeWalkableComponents,
  findGridPath,
  getReachableComponentsFrom,
  getWalkElevation,
  gridPathToWorldWaypoints,
  isTileReachableFromComponents,
  isWalkableTile,
  type PathOptions,
} from "./pathfinding.ts";
import { computeDiffPropOverrides, SAVE_SCHEMA_VERSION, type VillageSaveData } from "./storage.ts";
import {
  BUILDING_DEFS,
  DEFAULT_ISLAND_CONFIG,
  JOB_META,
  MAP_SIZE,
  SEASON_META,
  TRAIT_META,
  type BuildingInstance,
  type BuildingKind,
  type EmoteBubble,
  type FloatingPopup,
  type GridTile,
  type IslandConfig,
  type ResourceBag,
  type ResourcePropType,
  type Season,
  type TerrainType,
  type TimeOfDay,
  type VillagerInstance,
  type VillagerJob,
  type VillagerTraitId,
} from "./types.ts";
import type { IslandWorld } from "./world.ts";

const MAX_UNDO_HISTORY = 20;

type UndoEntry =
  | {
      type: "place_building";
      buildingId: string;
      kind: BuildingKind;
      gx: number;
      gz: number;
      spentCost: Partial<ResourceBag>;
      prevProp: ResourcePropType;
      prevPropWasPlanted: boolean;
      clearedBonus: Partial<ResourceBag>;
    }
  | {
      type: "paint";
      gx: number;
      gz: number;
      paint: "path" | "farm" | "meadow" | "tree";
      prevTerrain: TerrainType;
      prevCropStage: number;
      prevProp: ResourcePropType;
      prevPropWasPlanted: boolean;
    }
  | {
      type: "demolish_building";
      kind: BuildingKind;
      gx: number;
      gz: number;
      rotation: number;
      constructed: boolean;
      buildProgress: number;
      level: number;
      refund: Partial<ResourceBag>;
      worker?: { name: string; trait: VillagerTraitId; job: VillagerJob };
    }
  | {
      type: "demolish_tile";
      gx: number;
      gz: number;
      prevTerrain: TerrainType;
      prevCropStage: number;
      prevProp: ResourcePropType;
      prevPropWasPlanted: boolean;
      label: string;
    };

const VILLAGER_NAMES = [
  "Pip",
  "Bramble",
  "Clover",
  "Rowan",
  "Hazel",
  "Milo",
  "Fern",
  "Otis",
  "Wren",
  "Toby",
  "Juniper",
  "Alder",
  "Maple",
  "Barnaby",
  "Poppy",
  "Cedric",
  "Willow",
  "Lark",
  "Moss",
  "Pippin",
  "Thistle",
  "Acorn",
  "Rosie",
  "Bram",
];

const ALL_TRAITS = Object.keys(TRAIT_META) as VillagerTraitId[];

const CHAT_PAIRS: readonly [string, string][] = [
  ["👋", "😊"],
  ["💬", "😄"],
  ["☕", "🎵"],
  ["✨", "💛"],
];

interface Particle {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  color: number;
  isSmoke: boolean;
  life: number;
  maxLife: number;
}

interface WeatherParticle {
  kind: "firefly" | "fall";
  x: number;
  y: number;
  z: number;
  rotX: number;
  rotY: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
  color: number;
  vx: number;
  vy: number;
  vz: number;
  phase: number;
  baseY: number;
  bobAmp: number;
  bobFreq: number;
  life: number;
  maxLife: number;
  fadeOut: number;
}

const MAX_OPAQUE_PARTICLES = 256;
const MAX_SMOKE_PARTICLES = 128;
const MAX_FIREFLY_PARTICLES = 64;
const POINT_LIGHT_POOL_SIZE = 8;

const CHIMNEY_OFFSETS: Partial<
  Record<BuildingKind, { x: number; y: number; z: number; color: number }>
> = {
  town_hall: { x: 0.42, y: 2.17, z: -0.35, color: 0xf2f4f7 },
  cottage: { x: 0.32, y: 1.77, z: -0.22, color: 0xf2f4f7 },
  smithy: { x: -0.34, y: 2.27, z: -0.36, color: 0xff9f59 },
  bakery: { x: 0.58, y: 1.72, z: -0.24, color: 0xfff3dc },
  tavern: { x: 0.46, y: 2.75, z: -0.36, color: 0xf2f4f7 },
};

const SEASON_CYCLE: readonly Season[] = ["spring", "summer", "autumn", "winter"];

const RESOURCE_KEYS: readonly (keyof ResourceBag)[] = [
  "wood",
  "planks",
  "stone",
  "food",
  "bread",
  "tools",
];

const RESOURCE_ICONS: Record<keyof ResourceBag, string> = {
  wood: "🪵",
  planks: "🪚",
  stone: "🪨",
  food: "🌾",
  bread: "🥐",
  tools: "⚒️",
};

const FESTIVAL_COLORS: readonly number[] = [0xffd166, 0xff8fab, 0x80ed99, 0x72efdd, 0xfbf4e6];
const FESTIVAL_EMOTES: readonly string[] = ["🎉", "🎵", "✨", "🥐", "💛"];

interface ResourceFlowEvent {
  time: number;
  resource: keyof ResourceBag;
  delta: number;
}

export interface WellFedStatus {
  active: boolean;
  source: "bread" | "food" | "none";
  speedBonus: number;
  cozinessBonus: number;
}

function isTreeTile(t: GridTile): boolean {
  return t.prop === "tree_pine" || t.prop === "tree_oak";
}

function isRipeFarmTile(t: GridTile): boolean {
  return t.terrain === "farm" && t.cropStage >= 0.85;
}

function isFarmTile(t: GridTile): boolean {
  return t.terrain === "farm";
}

export class VillageSimulation {
  public static readonly FESTIVAL_COST: Partial<ResourceBag> = {
    bread: 5,
    planks: 2,
    tools: 1,
  };
  public static readonly FESTIVAL_DURATION = 40;

  public resources: ResourceBag = {
    wood: 38,
    stone: 16,
    food: 20,
    tools: 1,
    planks: 2,
    bread: 0,
  };

  public buildings: BuildingInstance[] = [];
  public villagers: VillagerInstance[] = [];
  public speedMultiplier = 1;
  public timeOfDay: TimeOfDay = "morning";
  public season: Season = "summer";
  public autoSeason = false;
  public selectedBuildingId: string | null = null;
  public selectedVillagerId: string | null = null;
  public festivalTimer = 0;
  public wellFedTimer = 0;
  public wellFedSource: "bread" | "food" | "none" = "none";

  public onStateChanged: (() => void) | null = null;
  public onAtmosphereChanged: ((tod: TimeOfDay, season: Season) => void) | null = null;
  public onIslandChanged: (() => void) | null = null;
  public onMilestoneUnlocked:
    | ((event: { milestone: MilestoneDefinition; newTier: VillageTierDefinition | null }) => void)
    | null = null;

  private scene: THREE.Scene;
  private world: IslandWorld;
  private assets: AssetLibrary;
  private audio: CozyAudio;
  private floatingLayer: HTMLElement;

  private nextId = 1;
  private nameIndex = 0;
  private navVersion = 1;
  private simTime = 0;
  private flowEvents: ResourceFlowEvent[] = [];
  private plantedTreeTiles = new Set<string>();
  private mealTimer = 0;
  private mealVillagerIndex = 0;
  private toolWearTimer = 0;
  private festivalParticleTimer = 0;
  private walkableComponents: Int32Array | null = null;
  private walkableComponentsNavVersion = -1;
  private buildingsById = new Map<string, BuildingInstance>();
  private villagersById = new Map<string, VillagerInstance>();
  private growingFarms = new Set<GridTile>();
  private regrowingStumps = new Set<GridTile>();
  private lastUploadedCropStage = new Map<GridTile, number>();
  private claimedTiles = new Map<string, string>();
  private popups: FloatingPopup[] = [];
  private emotes: EmoteBubble[] = [];
  private particles: Particle[] = [];
  private weatherParticles: WeatherParticle[] = [];
  private particleGeo = new THREE.BoxGeometry(0.12, 0.12, 0.12);
  private opaqueParticlePool: THREE.InstancedMesh;
  private smokeParticlePool: THREE.InstancedMesh;
  private fireflyParticlePool: THREE.InstancedMesh;
  private pointLightPool: THREE.PointLight[] = [];
  private lightCandidates: Array<{ b: BuildingInstance; distSq: number }> = [];
  private smokeTimer = 0;
  private housingEmoteTimer = 0;
  private weatherSpawnTimer = 0;
  private seasonCycleTimer = 0;
  private milestoneCheckTimer = 0;
  private completedMilestones = new Set<string>();
  private undoStack: UndoEntry[] = [];

  // Scratch math objects & cached viewport size to avoid per-frame allocations
  private tmpProjVec = new THREE.Vector3();
  private tmpCamForward = new THREE.Vector3();
  private tmpAtmosColor = new THREE.Color();
  private tmpPartPos = new THREE.Vector3();
  private tmpPartScale = new THREE.Vector3();
  private tmpPartEuler = new THREE.Euler();
  private tmpPartQuat = new THREE.Quaternion();
  private tmpPartMat = new THREE.Matrix4();
  private tmpPartColor = new THREE.Color();
  private viewportWidth = window.innerWidth;
  private viewportHeight = window.innerHeight;

  constructor(
    scene: THREE.Scene,
    world: IslandWorld,
    assets: AssetLibrary,
    audio: CozyAudio,
    floatingLayer: HTMLElement,
  ) {
    this.scene = scene;
    this.world = world;
    this.assets = assets;
    this.audio = audio;
    this.floatingLayer = floatingLayer;

    // Pooled InstancedMeshes for particles & seasonal weather (no per-particle material leaks)
    this.opaqueParticlePool = this.createParticleInstancedMesh(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.85,
        flatShading: true,
      }),
      MAX_OPAQUE_PARTICLES,
    );
    this.smokeParticlePool = this.createParticleInstancedMesh(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.9,
        flatShading: true,
        transparent: true,
        opacity: 0.65,
        depthWrite: false,
      }),
      MAX_SMOKE_PARTICLES,
    );
    this.fireflyParticlePool = this.createParticleInstancedMesh(
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.95,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
      MAX_FIREFLY_PARTICLES,
    );

    // Fixed PointLight pool dynamically assigned to nearest light-emitting buildings
    for (let i = 0; i < POINT_LIGHT_POOL_SIZE; i++) {
      const light = new THREE.PointLight(0xffc66e, 0, 8.5, 1.8);
      light.visible = false;
      this.scene.add(light);
      this.pointLightPool.push(light);
    }

    window.addEventListener("resize", () => {
      this.viewportWidth = window.innerWidth;
      this.viewportHeight = window.innerHeight;
    });

    this.setupStarterVillage();
    this.evaluateMilestones(true);
  }

  private createParticleInstancedMesh(
    material: THREE.Material,
    capacity: number,
  ): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(this.particleGeo, material, capacity);
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.count = 0;
    mesh.visible = false;
    // Initialize instanceColor up front before WebGPU pipeline compilation
    mesh.setColorAt(0, this.tmpPartColor.setHex(0xffffff));
    if (mesh.instanceColor) {
      mesh.instanceColor.needsUpdate = true;
    }
    this.scene.add(mesh);
    return mesh;
  }

  public getBuildingById(id: string): BuildingInstance | undefined {
    return this.buildingsById.get(id);
  }

  public getVillagerById(id: string): VillagerInstance | undefined {
    return this.villagersById.get(id);
  }

  private trackFarmTile(tile: GridTile): void {
    if (tile.terrain === "farm" && tile.cropStage < 1) {
      this.growingFarms.add(tile);
    } else {
      this.growingFarms.delete(tile);
    }
  }

  private uploadCropVisual(tile: GridTile, force = false): void {
    const prev = this.lastUploadedCropStage.get(tile);
    if (
      force ||
      prev === undefined ||
      tile.cropStage >= 1 ||
      Math.abs(tile.cropStage - prev) >= 0.03
    ) {
      this.world.updateCropVisual(tile);
      this.lastUploadedCropStage.set(tile, tile.cropStage);
    }
  }

  public getIslandConfig(): IslandConfig {
    return this.world.config;
  }

  private setupStarterVillage(): void {
    const { townCenter, starterBridges, starterFarms } = this.world.layout;
    const cx = townCenter.gx;
    const cz = townCenter.gz;
    const centerElev = this.world.getTile(cx, cz)?.elevation ?? 0;

    // Paint cozy cobblestone square around Town Hall
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dz === 0) continue;
        const t = this.world.getTile(cx + dx, cz + dz);
        if (
          t &&
          t.terrain !== "water" &&
          t.terrain !== "sand" &&
          !t.hasSteps &&
          Math.abs(t.elevation - centerElev) <= 0.05
        ) {
          this.world.setTileTerrain(cx + dx, cz + dz, "path");
        }
      }
    }

    // Place starter Town Hall (already constructed)
    this.spawnBuilding("town_hall", cx, cz, 0, true);

    // Place starter wooden bridges for Archipelago and River Valley layouts
    for (const br of starterBridges) {
      this.spawnBuilding("bridge", br.gx, br.gz, br.rotation, true);
    }

    // Place starter farmfields nearby so players see wheat right away
    starterFarms.forEach((f, idx) => {
      this.world.setTileTerrain(f.gx, f.gz, "farm");
      const t = this.world.getTile(f.gx, f.gz);
      if (t) {
        if (idx === 0) {
          t.cropStage = 0.85;
          this.uploadCropVisual(t, true);
        } else {
          this.lastUploadedCropStage.set(t, t.cropStage);
        }
        this.trackFarmTile(t);
      }
    });

    this.syncWaterPilings();
  }

  private syncWaterPilings(): void {
    const pilings: Array<{ x: number; z: number }> = [];
    for (const b of this.buildings) {
      if (b.kind !== "fishing_dock" && b.kind !== "bridge") continue;
      const center = this.world.gridToWorld(b.gx, b.gz);
      const angle = b.rotation * (Math.PI / 2);
      const cosA = Math.cos(angle);
      const sinA = Math.sin(angle);
      const offsets =
        b.kind === "fishing_dock"
          ? ([
              [-0.65, -0.55],
              [0.65, -0.55],
              [-0.65, 0.55],
              [0.65, 0.55],
            ] as const)
          : ([
              [-0.82, -0.54],
              [0.82, -0.54],
              [-0.82, 0.54],
              [0.82, 0.54],
            ] as const);
      for (const [lx, lz] of offsets) {
        pilings.push({
          x: center.x + lx * cosA + lz * sinA,
          z: center.z - lx * sinA + lz * cosA,
        });
      }
    }
    this.world.updateWaterField(pilings);
  }

  public getMaxPopulation(): number {
    let cap = 0;
    for (const b of this.buildings) {
      if (!b.constructed) continue;
      const def = BUILDING_DEFS[b.kind];
      if (def.housing) {
        cap += def.housing + (b.level - 1);
      }
    }
    return cap;
  }

  public isOverHousingCapacity(): boolean {
    return this.villagers.length > this.getMaxPopulation();
  }

  public isVillagerUnhoused(villagerId: string): boolean {
    const maxPop = this.getMaxPopulation();
    if (this.villagers.length <= maxPop) return false;
    const idx = this.villagers.findIndex((v) => v.id === villagerId);
    return idx >= maxPop;
  }

  public getCoziness(): number {
    let score = 0;
    const hearthBonus = SEASON_META[this.season].hearthCozinessBonus;
    for (const b of this.buildings) {
      if (!b.constructed) continue;
      score += BUILDING_DEFS[b.kind].coziness * b.level;
      if (hearthBonus > 0 && (b.kind === "tavern" || b.kind === "bakery")) {
        score += hearthBonus;
      }
    }
    // Bonus for painted meadows & chatty villagers
    for (let gz = 0; gz < MAP_SIZE; gz++) {
      for (let gx = 0; gx < MAP_SIZE; gx++) {
        const t = this.world.getTile(gx, gz);
        if (t?.terrain === "meadow") score += 1;
      }
    }
    for (const v of this.villagers) {
      if (v.trait === "chatty") score += 2;
    }
    // Warm fresh bread adds cozy village morale
    score += Math.min(this.resources.bread, 10);
    // Well-Fed & Village Festival morale bonuses
    score += this.getWellFedStatus().cozinessBonus;
    if (this.isFestivalActive()) {
      score += 20;
    }
    return score;
  }

  public getToolSpeedBonus(): number {
    return 1 + Math.min(this.resources.tools, 10) * 0.12;
  }

  public getBreadSpeedBonus(): number {
    return 1 + Math.min(this.resources.bread, 10) * 0.03;
  }

  public getWellFedStatus(): WellFedStatus {
    if (this.wellFedTimer > 0 && this.wellFedSource === "bread") {
      return { active: true, source: "bread", speedBonus: 0.12, cozinessBonus: 6 };
    }
    if (this.wellFedTimer > 0 && this.wellFedSource === "food") {
      return { active: true, source: "food", speedBonus: 0.05, cozinessBonus: 2 };
    }
    return { active: false, source: "none", speedBonus: 0, cozinessBonus: 0 };
  }

  public getWellFedSpeedBonus(): number {
    return 1 + this.getWellFedStatus().speedBonus;
  }

  public isFestivalActive(): boolean {
    return this.festivalTimer > 0;
  }

  public getFestivalSpeedBonus(): number {
    return this.festivalTimer > 0 ? 1.25 : 1.0;
  }

  public getFestivalCost(): Partial<ResourceBag> {
    return VillageSimulation.FESTIVAL_COST;
  }

  public canHostFestival(): boolean {
    if (this.festivalTimer > 0) return false;
    const hasVenue = this.buildings.some(
      (b) => b.constructed && (b.kind === "town_hall" || b.kind === "tavern"),
    );
    return hasVenue && this.canAfford(VillageSimulation.FESTIVAL_COST);
  }

  public hostVillageFestival(venueBuildingId?: string): boolean {
    if (!this.canHostFestival()) return false;

    this.spend(VillageSimulation.FESTIVAL_COST);
    this.festivalTimer = VillageSimulation.FESTIVAL_DURATION;
    this.festivalParticleTimer = 0;

    const requestedVenue = venueBuildingId ? this.buildingsById.get(venueBuildingId) : undefined;
    const venue =
      (requestedVenue?.constructed ? requestedVenue : undefined) ??
      this.buildings.find((b) => b.kind === "tavern" && b.constructed) ??
      this.buildings.find((b) => b.kind === "town_hall" && b.constructed);

    if (venue) {
      for (const color of FESTIVAL_COLORS) {
        this.spawnParticles(
          venue.mesh.position.x + (Math.random() - 0.5) * 1.4,
          venue.mesh.position.y + 1.5,
          venue.mesh.position.z + (Math.random() - 0.5) * 1.4,
          color,
          6,
        );
      }
      this.spawnPopup(
        venue.mesh.position.x,
        venue.mesh.position.y + 2.3,
        venue.mesh.position.z,
        "🎉 Village Festival! +20 ✨ & +25% Speed",
        "#ffe484",
      );
    }

    for (const v of this.villagers) {
      const icon = FESTIVAL_EMOTES[Math.floor(Math.random() * FESTIVAL_EMOTES.length)]!;
      this.spawnEmote({
        villagerId: v.id,
        x: v.x + v.sepX,
        y: v.mesh.position.y + 1.45,
        z: v.z + v.sepZ,
        icon,
        duration: 2.8,
      });
    }

    this.audio.playComplete();
    this.onStateChanged?.();
    return true;
  }

  private recordResourceFlow(resource: keyof ResourceBag, delta: number): void {
    if (delta === 0) return;
    this.flowEvents.push({ time: this.simTime, resource, delta });
    this.pruneFlowEvents();
  }

  private pruneFlowEvents(): void {
    const cutoff = this.simTime - 60;
    let firstValid = 0;
    while (firstValid < this.flowEvents.length && this.flowEvents[firstValid]!.time < cutoff) {
      firstValid++;
    }
    if (firstValid > 0) {
      this.flowEvents.splice(0, firstValid);
    }
  }

  public getResourceFlowRates(): ResourceBag {
    this.pruneFlowEvents();
    const totals: ResourceBag = {
      wood: 0,
      stone: 0,
      food: 0,
      tools: 0,
      planks: 0,
      bread: 0,
    };
    for (const ev of this.flowEvents) {
      totals[ev.resource] += ev.delta;
    }
    return totals;
  }

  private produceResource(resource: keyof ResourceBag, amount: number): void {
    if (amount <= 0) return;
    this.resources[resource] += amount;
    this.recordResourceFlow(resource, amount);
  }

  private consumeEconomyResource(resource: keyof ResourceBag, amount: number): void {
    if (amount <= 0) return;
    const actual = Math.min(this.resources[resource], amount);
    if (actual <= 0) return;
    this.resources[resource] -= actual;
    this.recordResourceFlow(resource, -actual);
  }

  public canAfford(cost: Partial<ResourceBag>): boolean {
    return (
      (cost.wood ?? 0) <= this.resources.wood &&
      (cost.stone ?? 0) <= this.resources.stone &&
      (cost.food ?? 0) <= this.resources.food &&
      (cost.tools ?? 0) <= this.resources.tools &&
      (cost.planks ?? 0) <= this.resources.planks &&
      (cost.bread ?? 0) <= this.resources.bread
    );
  }

  private spend(cost: Partial<ResourceBag>): void {
    this.resources.wood -= cost.wood ?? 0;
    this.resources.stone -= cost.stone ?? 0;
    this.resources.food -= cost.food ?? 0;
    this.resources.tools -= cost.tools ?? 0;
    this.resources.planks -= cost.planks ?? 0;
    this.resources.bread -= cost.bread ?? 0;
  }

  public getProgressSnapshot(): VillageProgressSnapshot {
    const buildingCounts: Partial<Record<BuildingKind, number>> = {};
    let constructedBuildings = 0;
    for (const b of this.buildings) {
      if (!b.constructed) continue;
      constructedBuildings += 1;
      buildingCounts[b.kind] = (buildingCounts[b.kind] ?? 0) + 1;
    }
    return {
      coziness: this.getCoziness(),
      population: this.villagers.length,
      constructedBuildings,
      buildingCounts,
      resources: { ...this.resources },
    };
  }

  public getCompletedMilestones(): ReadonlySet<string> {
    return this.completedMilestones;
  }

  public getVillageTier(): VillageTierDefinition {
    return getTierForMilestoneCount(this.completedMilestones.size);
  }

  public isBuildingUnlocked(kind: BuildingKind): boolean {
    const reqTier = BUILDING_DEFS[kind].unlockTier;
    if (reqTier === undefined) return true;
    return this.getVillageTier().tier >= reqTier;
  }

  public evaluateMilestones(silent = false): void {
    const snap = this.getProgressSnapshot();
    const prevTier = this.getVillageTier().tier;
    const newlyUnlocked: MilestoneDefinition[] = [];

    for (const m of VILLAGE_MILESTONES) {
      if (this.completedMilestones.has(m.id)) continue;
      if (m.evaluate(snap).done) {
        this.completedMilestones.add(m.id);
        newlyUnlocked.push(m);
      }
    }

    if (newlyUnlocked.length === 0) return;

    const nextTierDef = this.getVillageTier();
    const leveledUp = nextTierDef.tier > prevTier;

    if (!silent) {
      this.audio.playMilestone();
      for (let i = 0; i < newlyUnlocked.length; i++) {
        const milestone = newlyUnlocked[i]!;
        const isLast = i === newlyUnlocked.length - 1;
        this.onMilestoneUnlocked?.({
          milestone,
          newTier: isLast && leveledUp ? nextTierDef : null,
        });
      }
      this.onStateChanged?.();
    }
  }

  public canPlaceBuilding(
    kind: BuildingKind,
    gx: number,
    gz: number,
  ): { ok: boolean; reason?: string } {
    const tile = this.world.getTile(gx, gz);
    if (!tile) return { ok: false, reason: "Out of bounds" };
    if (tile.buildingId) return { ok: false, reason: "Tile occupied" };
    if (tile.hasSteps) return { ok: false, reason: "Cannot build on stone steps" };

    const def = BUILDING_DEFS[kind];
    if (def.unlockTier !== undefined && !this.isBuildingUnlocked(kind)) {
      const reqTierName = VILLAGE_TIERS[def.unlockTier]?.name ?? `Tier ${def.unlockTier}`;
      return { ok: false, reason: `Unlocks at ${reqTierName}` };
    }
    if (def.unique && this.buildings.some((b) => b.kind === kind)) {
      return { ok: false, reason: "Already built" };
    }

    if (def.waterOnly) {
      if (tile.terrain !== "water") {
        return { ok: false, reason: "Must be placed over water" };
      }
    } else if (def.shoreOnly) {
      if (tile.terrain !== "sand" || !this.world.isAdjacentToWater(gx, gz)) {
        return { ok: false, reason: "Must be placed on sandy shoreline" };
      }
    } else {
      if (tile.terrain === "water" || tile.terrain === "sand") {
        return { ok: false, reason: "Needs grassy inland tile" };
      }
    }

    if (!this.canAfford(def.cost)) {
      return { ok: false, reason: "Not enough resources" };
    }
    return { ok: true };
  }

  public placeBuilding(kind: BuildingKind, gx: number, gz: number, rotation: number): boolean {
    const check = this.canPlaceBuilding(kind, gx, gz);
    if (!check.ok) return false;

    const def = BUILDING_DEFS[kind];
    this.spend(def.cost);

    // Clear any tree/rock on the tile (refund wood only for naturally grown trees, not freshly planted ones)
    const tile = this.world.getTile(gx, gz);
    const tileKey = this.tileKey(gx, gz);
    const prevProp: ResourcePropType = tile?.prop ?? null;
    const prevPropWasPlanted = this.plantedTreeTiles.has(tileKey);
    const clearedBonus: Partial<ResourceBag> = {};
    if (tile?.prop === "tree_pine" || tile?.prop === "tree_oak") {
      if (!prevPropWasPlanted) {
        this.resources.wood += 2;
        clearedBonus.wood = 2;
      }
      this.plantedTreeTiles.delete(tileKey);
      this.world.setTileProp(gx, gz, null);
    } else if (tile?.prop === "rock") {
      this.resources.stone += 2;
      clearedBonus.stone = 2;
      this.world.setTileProp(gx, gz, null);
    } else if (tile?.prop === "stump") {
      this.plantedTreeTiles.delete(tileKey);
      this.regrowingStumps.delete(tile);
      this.world.setTileProp(gx, gz, null);
    }

    const finalRot = def.shoreOnly ? this.world.getWaterFacingRotation(gx, gz) : rotation;
    this.releaseTileClaimAt(gx, gz);
    const inst = this.spawnBuilding(kind, gx, gz, finalRot, def.buildTime === 0);
    this.pushUndo({
      type: "place_building",
      buildingId: inst.id,
      kind,
      gx,
      gz,
      spentCost: { ...def.cost },
      prevProp,
      prevPropWasPlanted,
      clearedBonus,
    });
    if (kind === "bridge" || kind === "fishing_dock") {
      this.syncWaterPilings();
    }
    this.navVersion++;
    this.audio.playPlace();
    if (def.buildTime === 0) {
      this.evaluateMilestones();
    }
    this.onStateChanged?.();
    return true;
  }

  private spawnBuilding(
    kind: BuildingKind,
    gx: number,
    gz: number,
    rotation: number,
    constructed: boolean,
    skipAutoAssign = false,
  ): BuildingInstance {
    const id = `b_${this.nextId++}`;
    const tile = this.world.getTile(gx, gz);
    const pos = this.world.gridToWorld(gx, gz);
    const y = kind === "bridge" ? -0.2 : (tile?.elevation ?? 0);

    const { mesh, bladesMesh } = this.createBuildingVisual(kind, constructed);
    mesh.position.set(pos.x, y, pos.z);
    mesh.rotation.y = rotation * (Math.PI / 2);
    mesh.userData = { buildingId: id };
    this.scene.add(mesh);

    const inst: BuildingInstance = {
      id,
      kind,
      gx,
      gz,
      rotation,
      constructed,
      buildProgress: constructed ? 1 : 0,
      level: 1,
      mesh,
      bladesMesh,
      workerId: null,
      popAnim: 0,
    };

    this.applyAtmosphereToBuilding(inst, true);

    if (tile) {
      tile.buildingId = id;
      if (kind === "bridge" && constructed) {
        tile.hasBridge = true;
      }
    }
    this.buildings.push(inst);
    this.buildingsById.set(id, inst);

    if (constructed && !skipAutoAssign) {
      this.tryAssignWorker(inst);
    }
    return inst;
  }

  private updatePooledPointLights(dt: number, camera: THREE.Camera): void {
    const blend = 1 - Math.exp(-dt * 3.4);

    if (this.timeOfDay === "morning") {
      for (const light of this.pointLightPool) {
        if (!light.visible) continue;
        if (light.intensity > 0.005) {
          light.intensity = THREE.MathUtils.lerp(light.intensity, 0, blend);
        } else {
          light.intensity = 0;
          light.visible = false;
        }
      }
      return;
    }

    // Focus point where camera is looking on the y=0 island plane
    camera.getWorldDirection(this.tmpCamForward);
    let focusX = camera.position.x;
    let focusZ = camera.position.z;
    if (this.tmpCamForward.y < -0.05) {
      const t = -camera.position.y / this.tmpCamForward.y;
      focusX = camera.position.x + this.tmpCamForward.x * t;
      focusZ = camera.position.z + this.tmpCamForward.z * t;
    }

    const candidates = this.lightCandidates;
    candidates.length = 0;
    for (const b of this.buildings) {
      if (!b.constructed) continue;
      if (
        b.kind !== "lantern" &&
        b.kind !== "tavern" &&
        b.kind !== "town_hall" &&
        b.kind !== "bandstand" &&
        b.kind !== "lighthouse"
      ) {
        continue;
      }
      const dx = b.mesh.position.x - focusX;
      const dz = b.mesh.position.z - focusZ;
      candidates.push({ b, distSq: dx * dx + dz * dz });
    }
    candidates.sort((a, b) => a.distSq - b.distSq);

    const activeCount = Math.min(POINT_LIGHT_POOL_SIZE, candidates.length);
    for (let i = 0; i < POINT_LIGHT_POOL_SIZE; i++) {
      const light = this.pointLightPool[i]!;
      if (i >= activeCount) {
        light.intensity = 0;
        light.visible = false;
        continue;
      }
      const b = candidates[i]!.b;
      const isLantern = b.kind === "lantern";
      if (isLantern) {
        const angle = b.rotation * (Math.PI / 2);
        const lx = 0.25 * Math.cos(angle);
        const lz = -0.25 * Math.sin(angle);
        light.position.set(b.mesh.position.x + lx, b.mesh.position.y + 1.1, b.mesh.position.z + lz);
        light.color.setHex(0xffc66e);
        light.distance = 7.5;
      } else if (b.kind === "lighthouse") {
        light.position.set(b.mesh.position.x, b.mesh.position.y + 2.95, b.mesh.position.z);
        light.color.setHex(0xffe08a);
        light.distance = 13.0;
      } else {
        light.position.set(b.mesh.position.x, b.mesh.position.y + 1.5, b.mesh.position.z);
        light.color.setHex(0xffb357);
        light.distance = 9.0;
      }
      const target = this.getTargetBuildingLightIntensity(b);
      if (Math.abs(light.intensity - target) > 0.004) {
        light.intensity = THREE.MathUtils.lerp(light.intensity, target, blend);
      } else {
        light.intensity = target;
      }
      light.visible = light.intensity > 0.004;
    }
  }

  public setTimeOfDay(tod: TimeOfDay): void {
    this.timeOfDay = tod;
    for (const b of this.buildings) {
      this.applyAtmosphereToBuilding(b, false);
    }
    this.onAtmosphereChanged?.(this.timeOfDay, this.season);
  }

  public setSeason(season: Season): void {
    this.season = season;
    this.world.setSeason(season);
    for (const b of this.buildings) {
      this.applyAtmosphereToBuilding(b, false);
    }
    this.onAtmosphereChanged?.(this.timeOfDay, this.season);
    this.onStateChanged?.();
  }

  private getTargetBuildingLightIntensity(b: BuildingInstance): number {
    if (this.timeOfDay === "dusk") return b.kind === "lantern" ? 2.6 : 2.0;
    if (this.timeOfDay === "golden") return 0.45;
    return 0.0;
  }

  private getTargetGlowEmissive(): number {
    if (this.timeOfDay === "dusk") return 2.6;
    if (this.timeOfDay === "golden") return 1.3;
    return 0.65;
  }

  private applyAtmosphereToBuilding(b: BuildingInstance, immediate = true): void {
    const isWinter = this.season === "winter";
    const targetEmissive = this.getTargetGlowEmissive();

    b.mesh.traverse((child) => {
      if (!(child instanceof THREE.Mesh)) return;
      const mat = child.material as THREE.MeshStandardMaterial;
      if (!mat) return;
      const matName = (mat.name || "").toLowerCase();
      const meshName = child.name.toLowerCase();

      // Brighter warm windows, lanterns, and forge hearths at Dusk
      if (
        matName.includes("window_glow") ||
        matName.includes("lantern_glow") ||
        matName.includes("forge_glow") ||
        meshName.includes("win_pane") ||
        meshName.includes("lantern_glass")
      ) {
        if (!child.userData["glowCloned"]) {
          child.material = mat.clone();
          child.userData["glowCloned"] = true;
        }
        const m = child.material as THREE.MeshStandardMaterial;
        child.userData["targetEmissive"] = targetEmissive;
        if (immediate) {
          m.emissiveIntensity = targetEmissive;
        }
      }

      // Frosted snow-capped roofs in Winter
      if (
        meshName.includes("roof_body") ||
        meshName.includes("cap_roof") ||
        meshName.includes("cupola_roof")
      ) {
        if (!child.userData["roofOrigColor"]) {
          child.material = mat.clone();
          child.userData["roofOrigColor"] = (
            child.material as THREE.MeshStandardMaterial
          ).color.getHex();
        }
        const m = child.material as THREE.MeshStandardMaterial;
        const targetColor = new THREE.Color(child.userData["roofOrigColor"] as number);
        if (isWinter) {
          targetColor.lerp(new THREE.Color(0xeef5fa), 0.62);
        }
        child.userData["targetRoofColor"] = targetColor.getHex();
        if (immediate) {
          m.color.copy(targetColor);
        }
      }
    });
  }

  private updateBuildingAtmosphereTransitions(dt: number): void {
    const blend = 1 - Math.exp(-dt * 3.4);
    const tmpColor = this.tmpAtmosColor;
    for (const b of this.buildings) {
      b.mesh.traverse((child) => {
        if (!(child instanceof THREE.Mesh)) return;
        const m = child.material as THREE.MeshStandardMaterial;
        if (!m) return;

        const targetEmissive = child.userData["targetEmissive"] as number | undefined;
        if (targetEmissive !== undefined) {
          if (Math.abs(m.emissiveIntensity - targetEmissive) > 0.004) {
            m.emissiveIntensity = THREE.MathUtils.lerp(m.emissiveIntensity, targetEmissive, blend);
          } else {
            m.emissiveIntensity = targetEmissive;
          }
        }

        const targetRoofHex = child.userData["targetRoofColor"] as number | undefined;
        if (targetRoofHex !== undefined) {
          tmpColor.setHex(targetRoofHex);
          const dr = m.color.r - tmpColor.r;
          const dg = m.color.g - tmpColor.g;
          const db = m.color.b - tmpColor.b;
          if (dr * dr + dg * dg + db * db > 0.00002) {
            m.color.lerp(tmpColor, blend);
          } else {
            m.color.copy(tmpColor);
          }
        }
      });
    }
  }

  private createBuildingVisual(
    kind: BuildingKind,
    constructed: boolean,
  ): { mesh: THREE.Group; bladesMesh?: THREE.Object3D } {
    if (!constructed) {
      return { mesh: this.assets.clone("scaffold") };
    }
    if (kind === "windmill") {
      const base = this.assets.clone("windmill_base");
      const blades = this.assets.clone("windmill_blades");
      // Hub sits at (0, 1.72, 0.56) in Y-up Three.js coordinates
      blades.position.set(0, 1.72, 0.58);
      base.add(blades);
      return { mesh: base, bladesMesh: blades };
    }
    return { mesh: this.assets.clone(kind) };
  }

  public completeBuilding(b: BuildingInstance): void {
    if (b.constructed) return;
    b.constructed = true;
    b.buildProgress = 1;
    b.popAnim = 0.01;

    const pos = b.mesh.position.clone();
    const rotY = b.mesh.rotation.y;
    this.scene.remove(b.mesh);

    const { mesh, bladesMesh } = this.createBuildingVisual(b.kind, true);
    mesh.position.copy(pos);
    mesh.rotation.y = rotY;
    mesh.userData = { buildingId: b.id };
    this.scene.add(mesh);
    b.mesh = mesh;
    b.bladesMesh = bladesMesh;
    if (b.kind === "bridge") {
      const tile = this.world.getTile(b.gx, b.gz);
      if (tile) tile.hasBridge = true;
    }
    if (b.kind === "bridge" || b.kind === "fishing_dock") {
      this.syncWaterPilings();
    }
    this.applyAtmosphereToBuilding(b, true);
    syncBuildingUpgradeVisuals(b);

    this.spawnParticles(pos.x, pos.y + 0.7, pos.z, 0xf6d56a, 10);
    this.spawnPopup(pos.x, pos.y + 1.8, pos.z, `${BUILDING_DEFS[b.kind].name} built!`, "#ffe484");
    this.audio.playComplete();

    // Assign worker to this building AND check if any other constructed buildings were waiting on housing
    this.tryAssignWorker(b);
    for (const other of this.buildings) {
      if (other.constructed && !other.workerId) {
        this.tryAssignWorker(other);
      }
    }
    this.evaluateMilestones();
    this.onStateChanged?.();
  }

  public getUpgradeCostForLevel(level: number): Partial<ResourceBag> {
    return {
      wood: 4 * level,
      planks: level >= 1 ? 2 * level : 0,
      stone: 3 * level,
      tools: level >= 2 ? 1 : 0,
    };
  }

  public getUpgradeCost(b: BuildingInstance): Partial<ResourceBag> {
    return this.getUpgradeCostForLevel(b.level);
  }

  public getDemolishRefund(b: BuildingInstance): Partial<ResourceBag> {
    const def = BUILDING_DEFS[b.kind];
    const totalSpent: ResourceBag = {
      wood: def.cost.wood ?? 0,
      planks: def.cost.planks ?? 0,
      stone: def.cost.stone ?? 0,
      food: def.cost.food ?? 0,
      bread: def.cost.bread ?? 0,
      tools: def.cost.tools ?? 0,
    };

    for (let lvl = 1; lvl < b.level; lvl++) {
      const up = this.getUpgradeCostForLevel(lvl);
      totalSpent.wood += up.wood ?? 0;
      totalSpent.planks += up.planks ?? 0;
      totalSpent.stone += up.stone ?? 0;
      totalSpent.food += up.food ?? 0;
      totalSpent.bread += up.bread ?? 0;
      totalSpent.tools += up.tools ?? 0;
    }

    const refund: Partial<ResourceBag> = {};
    for (const key of RESOURCE_KEYS) {
      const spent = totalSpent[key];
      if (spent <= 0) continue;
      const amt = key === "tools" ? Math.max(1, Math.floor(spent * 0.5)) : Math.floor(spent * 0.5);
      if (amt > 0) refund[key] = amt;
    }
    return refund;
  }

  public upgradeBuilding(buildingId: string): boolean {
    const b = this.buildingsById.get(buildingId);
    if (!b || !b.constructed || b.level >= 3) return false;
    const def = BUILDING_DEFS[b.kind];
    if (def.decor || def.walkable) return false;

    const cost = this.getUpgradeCost(b);
    if (!this.canAfford(cost)) return false;

    this.spend(cost);
    b.level += 1;
    b.popAnim = 0.01;
    syncBuildingUpgradeVisuals(b);
    this.spawnParticles(
      b.mesh.position.x,
      b.mesh.position.y + 1.0,
      b.mesh.position.z,
      0xffd166,
      12,
    );
    this.spawnPopup(
      b.mesh.position.x,
      b.mesh.position.y + 2.0,
      b.mesh.position.z,
      `Upgraded Lv.${b.level}!`,
      "#9ef0a4",
    );
    this.audio.playComplete();
    // Re-check unassigned workers in case Cottage upgraded housing
    for (const other of this.buildings) {
      if (other.constructed && !other.workerId) {
        this.tryAssignWorker(other);
      }
    }
    this.evaluateMilestones();
    this.onStateChanged?.();
    return true;
  }

  public demolishAt(gx: number, gz: number, options?: { allowBuildings?: boolean }): boolean {
    const tile = this.world.getTile(gx, gz);
    if (!tile) return false;

    if (tile.buildingId) {
      if (options?.allowBuildings === false) return false;
      const idx = this.buildings.findIndex((b) => b.id === tile.buildingId);
      if (idx === -1) return false;
      const b = this.buildings[idx]!;
      if (b.kind === "town_hall") return false; // Protect Town Hall

      let savedWorker: { name: string; trait: VillagerTraitId; job: VillagerJob } | undefined;
      if (b.workerId) {
        const w = this.villagersById.get(b.workerId);
        if (w) {
          savedWorker = { name: w.name, trait: w.trait, job: w.job };
        }
      }

      this.scene.remove(b.mesh);
      tile.buildingId = null;
      tile.hasBridge = false;
      this.buildings.splice(idx, 1);
      this.buildingsById.delete(b.id);

      // Remove associated villager
      if (b.workerId) {
        this.releaseVillagerClaim(b.workerId);
        const vIdx = this.villagers.findIndex((v) => v.id === b.workerId);
        if (vIdx !== -1) {
          this.scene.remove(this.villagers[vIdx]!.mesh);
          this.villagers.splice(vIdx, 1);
        }
        this.villagersById.delete(b.workerId);
        if (this.selectedVillagerId === b.workerId) this.selectedVillagerId = null;
      }
      if (this.selectedBuildingId === b.id) this.selectedBuildingId = null;
      this.releaseTileClaimAt(gx, gz);

      // Partial cozy refund (50% of all spent build & upgrade resources, min 1 for single-tool costs)
      const def = BUILDING_DEFS[b.kind];
      const refund = this.getDemolishRefund(b);
      const refundParts: string[] = [];
      for (const key of RESOURCE_KEYS) {
        const amt = refund[key] ?? 0;
        if (amt > 0) {
          this.resources[key] += amt;
          refundParts.push(`+${amt} ${RESOURCE_ICONS[key]}`);
        }
      }
      this.pushUndo({
        type: "demolish_building",
        kind: b.kind,
        gx,
        gz,
        rotation: b.rotation,
        constructed: b.constructed,
        buildProgress: b.buildProgress,
        level: b.level,
        refund,
        worker: savedWorker,
      });
      const pos = this.world.gridToWorld(gx, gz);
      if (refundParts.length > 0) {
        this.spawnPopup(
          pos.x,
          tile.elevation + 1.35,
          pos.z,
          `Refund: ${refundParts.join(" ")}`,
          "#b8f5a8",
        );
      }
      if (def.housing && this.isOverHousingCapacity()) {
        this.spawnPopup(
          pos.x,
          tile.elevation + 1.85,
          pos.z,
          "Housing low! Build a Cottage 🏡",
          "#ffd166",
        );
      }
      if (b.kind === "bridge" || b.kind === "fishing_dock") {
        this.syncWaterPilings();
      }
      this.navVersion++;
      this.audio.playDemolish();
      this.onStateChanged?.();
      return true;
    }

    if (tile.prop) {
      const tileKey = this.tileKey(gx, gz);
      const prevProp = tile.prop;
      const prevPropWasPlanted = this.plantedTreeTiles.has(tileKey);
      const label =
        prevProp === "rock" ? "clear rock" : prevProp === "stump" ? "clear stump" : "clear tree";
      this.pushUndo({
        type: "demolish_tile",
        gx,
        gz,
        prevTerrain: tile.terrain,
        prevCropStage: tile.cropStage,
        prevProp,
        prevPropWasPlanted,
        label,
      });
      this.plantedTreeTiles.delete(tileKey);
      this.regrowingStumps.delete(tile);
      this.world.setTileProp(gx, gz, null);
      this.releaseTileClaimAt(gx, gz);
      this.navVersion++;
      this.audio.playDemolish();
      this.onStateChanged?.();
      return true;
    }

    if (
      !tile.hasSteps &&
      (tile.terrain === "path" || tile.terrain === "farm" || tile.terrain === "meadow")
    ) {
      const prevTerrain = tile.terrain;
      const prevCropStage = tile.cropStage;
      this.pushUndo({
        type: "demolish_tile",
        gx,
        gz,
        prevTerrain,
        prevCropStage,
        prevProp: null,
        prevPropWasPlanted: false,
        label: `clear ${prevTerrain}`,
      });
      this.growingFarms.delete(tile);
      this.lastUploadedCropStage.delete(tile);
      this.world.setTileTerrain(gx, gz, "grass");
      this.releaseTileClaimAt(gx, gz);
      this.navVersion++;
      this.audio.playDemolish();
      this.onStateChanged?.();
      return true;
    }
    return false;
  }

  public paintAt(gx: number, gz: number, paint: "path" | "farm" | "meadow" | "tree"): boolean {
    const tile = this.world.getTile(gx, gz);
    if (
      !tile ||
      tile.terrain === "water" ||
      tile.terrain === "sand" ||
      tile.buildingId ||
      tile.hasSteps
    ) {
      return false;
    }

    const tileKey = this.tileKey(gx, gz);
    const prevTerrain = tile.terrain;
    const prevCropStage = tile.cropStage;
    const prevProp = tile.prop;
    const prevPropWasPlanted = this.plantedTreeTiles.has(tileKey);

    if (paint === "tree") {
      if (tile.prop) return false;
      if (tile.terrain !== "grass" && tile.terrain !== "meadow") {
        this.growingFarms.delete(tile);
        this.lastUploadedCropStage.delete(tile);
        this.world.setTileTerrain(gx, gz, "grass");
      }
      this.world.setTileProp(gx, gz, Math.random() < 0.5 ? "tree_pine" : "tree_oak");
      this.plantedTreeTiles.add(tileKey);
      this.pushUndo({
        type: "paint",
        gx,
        gz,
        paint,
        prevTerrain,
        prevCropStage,
        prevProp,
        prevPropWasPlanted,
      });
      this.navVersion++;
      this.audio.playPaint();
      this.onStateChanged?.();
      return true;
    }

    if (tile.terrain === paint) return false;
    if (tile.prop) {
      this.plantedTreeTiles.delete(tileKey);
      this.regrowingStumps.delete(tile);
      this.world.setTileProp(gx, gz, null);
    }
    this.releaseTileClaimAt(gx, gz);
    this.world.setTileTerrain(gx, gz, paint);
    if (paint === "farm") {
      this.lastUploadedCropStage.set(tile, tile.cropStage);
      this.trackFarmTile(tile);
    } else {
      this.growingFarms.delete(tile);
      this.lastUploadedCropStage.delete(tile);
    }
    this.pushUndo({
      type: "paint",
      gx,
      gz,
      paint,
      prevTerrain,
      prevCropStage,
      prevProp,
      prevPropWasPlanted,
    });
    this.navVersion++;
    this.audio.playPaint();
    this.onStateChanged?.();
    return true;
  }

  private pushUndo(entry: UndoEntry): void {
    this.undoStack.push(entry);
    if (this.undoStack.length > MAX_UNDO_HISTORY) {
      this.undoStack.shift();
    }
  }

  public canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  public getUndoCount(): number {
    return this.undoStack.length;
  }

  public undoLastAction(): { ok: boolean; label?: string } {
    while (this.undoStack.length > 0) {
      const entry = this.undoStack.pop()!;
      const result = this.applyUndoEntry(entry);
      if (result.ok) {
        this.onStateChanged?.();
        return result;
      }
    }
    this.onStateChanged?.();
    return { ok: false };
  }

  private applyUndoEntry(entry: UndoEntry): { ok: boolean; label?: string } {
    const tile = this.world.getTile(entry.gx, entry.gz);
    if (!tile) return { ok: false };
    const pos = this.world.gridToWorld(entry.gx, entry.gz);
    const tileKey = this.tileKey(entry.gx, entry.gz);

    if (entry.type === "place_building") {
      const b = this.buildingsById.get(entry.buildingId);
      if (!b || tile.buildingId !== entry.buildingId) return { ok: false };

      this.scene.remove(b.mesh);
      tile.buildingId = null;
      tile.hasBridge = false;
      const idx = this.buildings.indexOf(b);
      if (idx !== -1) this.buildings.splice(idx, 1);
      this.buildingsById.delete(b.id);

      if (b.workerId) {
        this.releaseVillagerClaim(b.workerId);
        const vIdx = this.villagers.findIndex((v) => v.id === b.workerId);
        if (vIdx !== -1) {
          this.scene.remove(this.villagers[vIdx]!.mesh);
          this.villagers.splice(vIdx, 1);
        }
        this.villagersById.delete(b.workerId);
        if (this.selectedVillagerId === b.workerId) this.selectedVillagerId = null;
      }
      if (this.selectedBuildingId === b.id) this.selectedBuildingId = null;
      this.releaseTileClaimAt(entry.gx, entry.gz);

      for (const key of RESOURCE_KEYS) {
        const spent = entry.spentCost[key] ?? 0;
        const bonus = entry.clearedBonus[key] ?? 0;
        this.resources[key] = Math.max(0, this.resources[key] + spent - bonus);
      }

      if (entry.prevProp) {
        this.world.setTileProp(entry.gx, entry.gz, entry.prevProp);
        if (entry.prevPropWasPlanted) {
          this.plantedTreeTiles.add(tileKey);
        }
        if (entry.prevProp === "stump") {
          this.regrowingStumps.add(tile);
        }
      }

      if (entry.kind === "bridge" || entry.kind === "fishing_dock") {
        this.syncWaterPilings();
      }
      this.navVersion++;
      this.audio.playDemolish();
      const label = BUILDING_DEFS[entry.kind].name;
      this.spawnPopup(pos.x, tile.elevation + 1.4, pos.z, `↩️ Undid ${label}`, "#ffe484");
      return { ok: true, label };
    }

    if (entry.type === "paint" || entry.type === "demolish_tile") {
      if (tile.buildingId || tile.hasSteps) return { ok: false };

      if (tile.terrain !== entry.prevTerrain) {
        this.world.setTileTerrain(entry.gx, entry.gz, entry.prevTerrain);
      }
      if (entry.prevTerrain === "farm") {
        tile.cropStage = entry.prevCropStage;
        this.uploadCropVisual(tile, true);
        this.trackFarmTile(tile);
      } else {
        this.growingFarms.delete(tile);
        this.lastUploadedCropStage.delete(tile);
      }

      if (tile.prop !== entry.prevProp) {
        this.plantedTreeTiles.delete(tileKey);
        this.regrowingStumps.delete(tile);
        this.world.setTileProp(entry.gx, entry.gz, entry.prevProp);
      }
      if (entry.prevProp && entry.prevPropWasPlanted) {
        this.plantedTreeTiles.add(tileKey);
      }
      if (entry.prevProp === "stump") {
        this.regrowingStumps.add(tile);
      }

      this.releaseTileClaimAt(entry.gx, entry.gz);
      this.navVersion++;
      this.audio.playPaint();
      const label = entry.type === "paint" ? `paint ${entry.paint}` : entry.label;
      this.spawnPopup(pos.x, tile.elevation + 1.2, pos.z, `↩️ Undid ${label}`, "#ffe484");
      return { ok: true, label };
    }

    if (entry.type === "demolish_building") {
      if (tile.buildingId || tile.hasSteps) return { ok: false };
      if (tile.prop) {
        this.plantedTreeTiles.delete(tileKey);
        this.regrowingStumps.delete(tile);
        this.world.setTileProp(entry.gx, entry.gz, null);
      }

      for (const key of RESOURCE_KEYS) {
        const refunded = entry.refund[key] ?? 0;
        if (refunded > 0) {
          this.resources[key] = Math.max(0, this.resources[key] - refunded);
        }
      }

      const inst = this.spawnBuilding(
        entry.kind,
        entry.gx,
        entry.gz,
        entry.rotation,
        entry.constructed,
        true,
      );
      inst.buildProgress = entry.buildProgress;
      inst.level = entry.level;
      syncBuildingUpgradeVisuals(inst);

      if (entry.constructed && entry.worker) {
        const id = `v_${this.nextId++}`;
        const { group, toolMesh } = this.assets.createVillagerMesh(entry.worker.job);
        const spawnTile = this.findWalkableAdjacentTile(inst.gx, inst.gz) ?? {
          gx: inst.gx,
          gz: inst.gz,
        };
        const spawnPos = this.world.gridToWorld(spawnTile.gx, spawnTile.gz);
        const tileElev = this.world.getTile(spawnTile.gx, spawnTile.gz)?.elevation ?? 0;
        group.position.set(spawnPos.x, tileElev, spawnPos.z);
        group.userData = { villagerId: id, baseY: tileElev };
        this.scene.add(group);

        const villager: VillagerInstance = {
          id,
          name: entry.worker.name,
          trait: entry.worker.trait,
          job: entry.worker.job,
          homeBuildingId: inst.id,
          x: spawnPos.x,
          z: spawnPos.z,
          targetX: spawnPos.x,
          targetZ: spawnPos.z,
          path: [],
          pathNavVersion: this.navVersion,
          state: "idle",
          taskKind: "work",
          socialHubId: null,
          pathBlocked: false,
          sepX: 0,
          sepZ: 0,
          statusText: `Ready as ${JOB_META[entry.worker.job].label}`,
          workTimer: 0,
          targetTile: null,
          targetBuildingId: null,
          carrying: null,
          carryingAmount: 0,
          mesh: group,
          toolMesh,
          carryMesh: null,
          lastCarryKey: null,
          walkPhase: Math.random() * 6.28,
          chatCooldown: 5 + Math.random() * 6,
          waitEmoteTimer: 3 + Math.random() * 4,
        };
        inst.workerId = id;
        this.villagers.push(villager);
        this.villagersById.set(id, villager);
      } else if (entry.constructed) {
        this.tryAssignWorker(inst);
      }

      if (entry.kind === "bridge" || entry.kind === "fishing_dock") {
        this.syncWaterPilings();
      }
      this.navVersion++;
      this.audio.playPlace();
      const label = `remove ${BUILDING_DEFS[entry.kind].name}`;
      this.spawnPopup(
        pos.x,
        tile.elevation + 1.5,
        pos.z,
        `↩️ Restored ${BUILDING_DEFS[entry.kind].name}`,
        "#ffe484",
      );
      return { ok: true, label };
    }

    return { ok: false };
  }

  private pickVillagerName(): string {
    const activeNames = new Set(this.villagers.map((v) => v.name));
    for (let i = 0; i < VILLAGER_NAMES.length; i++) {
      const candidate = VILLAGER_NAMES[(this.nameIndex + i) % VILLAGER_NAMES.length]!;
      if (!activeNames.has(candidate)) {
        this.nameIndex = (this.nameIndex + i + 1) % VILLAGER_NAMES.length;
        return candidate;
      }
    }
    const fallback = VILLAGER_NAMES[this.nameIndex % VILLAGER_NAMES.length]!;
    this.nameIndex++;
    return fallback;
  }

  private pickVillagerTrait(job: VillagerJob): VillagerTraitId {
    const jobSynergy = ALL_TRAITS.filter((t) => {
      const preferred = TRAIT_META[t].preferredJobs;
      return !preferred || preferred.includes(job);
    });
    const pool = Math.random() < 0.72 && jobSynergy.length > 0 ? jobSynergy : ALL_TRAITS;
    return pool[Math.floor(Math.random() * pool.length)]!;
  }

  private getVillagerWorkSpeed(v: VillagerInstance): number {
    let mult = 1.0;
    if (v.trait === "early_bird") {
      if (this.timeOfDay === "morning") mult *= 1.25;
      else if (this.timeOfDay === "golden") mult *= 1.1;
    } else if (v.trait === "keen_builder" && v.job === "builder") {
      mult *= 1.3;
    } else if (v.trait === "lumber_pro" && v.job === "lumberjack") {
      mult *= 1.15;
    } else if (v.trait === "master_smith" && v.job === "smith") {
      mult *= 1.25;
    }
    return mult;
  }

  private tryAssignWorker(b: BuildingInstance): void {
    const def = BUILDING_DEFS[b.kind];
    if (!def.job || b.workerId) return;
    if (this.villagers.length >= this.getMaxPopulation()) return;

    const id = `v_${this.nextId++}`;
    const name = this.pickVillagerName();
    const trait = this.pickVillagerTrait(def.job);
    const traitMeta = TRAIT_META[trait];

    const { group, toolMesh } = this.assets.createVillagerMesh(def.job);
    const spawnTile = this.findWalkableAdjacentTile(b.gx, b.gz) ?? { gx: b.gx, gz: b.gz };
    const spawnPos = this.world.gridToWorld(spawnTile.gx, spawnTile.gz);
    const tileElev = this.world.getTile(spawnTile.gx, spawnTile.gz)?.elevation ?? 0;
    group.position.set(spawnPos.x, tileElev, spawnPos.z);
    group.userData = { villagerId: id };
    this.scene.add(group);

    const villager: VillagerInstance = {
      id,
      name,
      trait,
      job: def.job,
      homeBuildingId: b.id,
      x: spawnPos.x,
      z: spawnPos.z,
      targetX: spawnPos.x,
      targetZ: spawnPos.z,
      path: [],
      pathNavVersion: this.navVersion,
      state: "idle",
      taskKind: "work",
      socialHubId: null,
      pathBlocked: false,
      sepX: 0,
      sepZ: 0,
      statusText: `Ready as ${JOB_META[def.job].label}`,
      workTimer: 0,
      targetTile: null,
      targetBuildingId: null,
      carrying: null,
      carryingAmount: 0,
      mesh: group,
      toolMesh,
      carryMesh: null,
      lastCarryKey: null,
      walkPhase: Math.random() * 6.28,
      chatCooldown: 4 + Math.random() * 6,
      waitEmoteTimer: 3 + Math.random() * 4,
    };

    b.workerId = id;
    this.villagers.push(villager);
    this.villagersById.set(id, villager);
    const homePos = this.world.gridToWorld(b.gx, b.gz);
    const homeElev = this.world.getTile(b.gx, b.gz)?.elevation ?? 0;
    this.spawnPopup(
      homePos.x,
      homeElev + 1.6,
      homePos.z,
      `${JOB_META[def.job].icon} ${name} (${traitMeta.icon} ${traitMeta.label}) joined!`,
      "#b8f2ff",
    );
    this.spawnEmote({
      villagerId: id,
      x: spawnPos.x,
      y: tileElev + 1.35,
      z: spawnPos.z,
      icon: "👋",
      duration: 2.2,
    });
  }

  private findWalkableAdjacentTile(gx: number, gz: number): { gx: number; gz: number } | null {
    const homeTile = this.world.getTile(gx, gz);
    const homeElev = homeTile?.elevation ?? 0;
    const dirs: readonly [number, number][] = [
      [0, 1],
      [1, 0],
      [0, -1],
      [-1, 0],
      [1, 1],
      [-1, 1],
      [1, -1],
      [-1, -1],
    ];
    let fallback: { gx: number; gz: number } | null = null;
    for (const [dx, dz] of dirs) {
      const t = this.world.getTile(gx + dx, gz + dz);
      if (!t || t.terrain === "water" || t.buildingId !== null) continue;
      if (Math.abs(t.elevation - homeElev) > 0.25 && !t.hasSteps) continue;
      if (t.terrain === "path") return { gx: t.gx, gz: t.gz };
      if (!fallback) fallback = { gx: t.gx, gz: t.gz };
    }
    return fallback;
  }

  private getWalkableComponents(): Int32Array {
    if (!this.walkableComponents || this.walkableComponentsNavVersion !== this.navVersion) {
      this.walkableComponents = computeWalkableComponents(this.world);
      this.walkableComponentsNavVersion = this.navVersion;
    }
    return this.walkableComponents;
  }

  private getVillagerReachableComponents(v: VillagerInstance): Set<number> {
    const grid = this.world.worldToGrid(v.x, v.z);
    if (!grid) return new Set<number>();
    return getReachableComponentsFrom(this.world, this.getWalkableComponents(), grid.gx, grid.gz);
  }

  private tileKey(gx: number, gz: number): string {
    return `${gx},${gz}`;
  }

  private claimTile(gx: number, gz: number, villagerId: string): void {
    this.releaseVillagerClaim(villagerId);
    this.claimedTiles.set(this.tileKey(gx, gz), villagerId);
  }

  private releaseVillagerClaim(villagerId: string): void {
    for (const [key, owner] of this.claimedTiles.entries()) {
      if (owner === villagerId) {
        this.claimedTiles.delete(key);
      }
    }
  }

  private releaseTileClaimAt(gx: number, gz: number): void {
    this.claimedTiles.delete(this.tileKey(gx, gz));
  }

  private isTileClaimedByOther(gx: number, gz: number, villagerId: string): boolean {
    const owner = this.claimedTiles.get(this.tileKey(gx, gz));
    return owner !== undefined && owner !== villagerId;
  }

  private setVillagerDestination(
    v: VillagerInstance,
    goalGx: number,
    goalGz: number,
    options: PathOptions = {},
    finalOffset?: { x: number; z: number },
  ): boolean {
    const startGrid = this.world.worldToGrid(v.x, v.z);

    if (startGrid) {
      const gridPath = findGridPath(
        this.world,
        startGrid.gx,
        startGrid.gz,
        goalGx,
        goalGz,
        options,
      );
      if (gridPath !== null) {
        const waypoints = gridPathToWorldWaypoints(this.world, gridPath, finalOffset);
        v.path = waypoints;
        v.pathNavVersion = this.navVersion;
        v.pathBlocked = false;
        const last = waypoints[waypoints.length - 1];
        v.targetX = last ? last.x : v.x;
        v.targetZ = last ? last.z : v.z;
        return true;
      }
    }

    // Unreachable: never fall back to a straight-line water/cliff-crossing waypoint
    v.path = [];
    v.pathNavVersion = this.navVersion;
    v.pathBlocked = true;
    v.targetX = v.x;
    v.targetZ = v.z;
    return false;
  }

  private rerouteVillager(v: VillagerInstance, home: BuildingInstance): void {
    v.pathNavVersion = this.navVersion;
    if (v.state === "returning") {
      const ok = this.setVillagerDestination(v, home.gx, home.gz, {
        goalAdjacent: home.kind !== "fishing_dock",
        allowGoalBuilding: home.kind === "fishing_dock",
      });
      if (!ok) {
        v.statusText = "Needs a bridge or steps to get home!";
      }
      return;
    }
    if (v.state === "moving") {
      if (v.taskKind === "social") {
        const hub = v.socialHubId ? this.buildingsById.get(v.socialHubId) : undefined;
        if (
          hub &&
          hub.constructed &&
          this.setVillagerDestination(v, hub.gx, hub.gz, { goalAdjacent: true })
        ) {
          return;
        }
        v.taskKind = "work";
        v.socialHubId = null;
        v.pathBlocked = false;
        v.state = "idle";
        return;
      }
      if (v.targetBuildingId) {
        const site = this.buildingsById.get(v.targetBuildingId);
        if (
          site &&
          !site.constructed &&
          this.setVillagerDestination(v, site.gx, site.gz, { goalAdjacent: true })
        ) {
          return;
        }
        v.targetBuildingId = null;
        v.pathBlocked = false;
        v.state = "idle";
        return;
      }
      if (v.targetTile) {
        const tile = this.world.getTile(v.targetTile.gx, v.targetTile.gz);
        const isPropTarget =
          tile?.prop === "tree_pine" || tile?.prop === "tree_oak" || tile?.prop === "rock";
        const ok = this.setVillagerDestination(v, v.targetTile.gx, v.targetTile.gz, {
          goalAdjacent: isPropTarget,
        });
        if (!ok) {
          this.releaseVillagerClaim(v.id);
          v.targetTile = null;
          v.pathBlocked = false;
          v.state = "idle";
        }
        return;
      }
      const targetGrid = this.world.worldToGrid(v.targetX, v.targetZ);
      if (
        !targetGrid ||
        !this.setVillagerDestination(v, targetGrid.gx, targetGrid.gz, {
          allowGoalBuilding: v.job === "fisherman",
        })
      ) {
        v.pathBlocked = false;
        v.state = "idle";
      }
    }
  }

  public update(dt: number, elapsed: number, camera: THREE.Camera): void {
    const simDt = dt * this.speedMultiplier;

    // Animate buildings (pop-in & windmill blades)
    for (const b of this.buildings) {
      if (b.popAnim > 0 && b.popAnim < 1) {
        b.popAnim = Math.min(1, b.popAnim + dt * 3.8);
        // Elastic bounce scale
        const t = b.popAnim;
        const s = 1 + Math.sin(t * Math.PI) * 0.16;
        b.mesh.scale.set(s, 0.75 + t * 0.25 + Math.sin(t * Math.PI) * 0.12, s);
        if (b.popAnim >= 1) b.mesh.scale.set(1, 1, 1);
      }
      if (b.bladesMesh && b.constructed) {
        b.bladesMesh.rotation.z -= simDt * 1.1;
      }
      animateBuildingUpgradeAccents(b, elapsed);
      animateLandmarkVisuals(b, elapsed, this.timeOfDay);
    }

    if (simDt > 0) {
      this.milestoneCheckTimer += dt;
      if (this.milestoneCheckTimer >= 1.2) {
        this.milestoneCheckTimer = 0;
        this.evaluateMilestones();
      }
    }

    this.updateBuildingAtmosphereTransitions(dt);
    this.updatePooledPointLights(dt, camera);

    // Gentle chimney smoke from cottages, town hall, smithy, bakery & tavern (rotated with building)
    this.smokeTimer += simDt;
    if (this.smokeTimer > 0.65) {
      this.smokeTimer = 0;
      for (const b of this.buildings) {
        if (!b.constructed) continue;
        const chimney = CHIMNEY_OFFSETS[b.kind];
        if (!chimney) continue;
        const angle = b.rotation * (Math.PI / 2);
        const cosA = Math.cos(angle);
        const sinA = Math.sin(angle);
        const wx = b.mesh.position.x + chimney.x * cosA + chimney.z * sinA;
        const wy = b.mesh.position.y + chimney.y;
        const wz = b.mesh.position.z - chimney.x * sinA + chimney.z * cosA;
        this.spawnParticles(wx, wy, wz, chimney.color, 1, true);
      }
    }

    // Optional slow automatic season cycle
    if (this.autoSeason && simDt > 0) {
      this.seasonCycleTimer += simDt;
      if (this.seasonCycleTimer >= 65) {
        this.seasonCycleTimer = 0;
        const idx = SEASON_CYCLE.indexOf(this.season);
        const nextSeason = SEASON_CYCLE[(idx + 1) % SEASON_CYCLE.length]!;
        this.setSeason(nextSeason);
      }
    }

    // Grow farmfields & regrow stumps into saplings over time
    if (simDt > 0) {
      this.simTime += simDt;
      this.updateUpkeepAndFestival(simDt);

      const cropGrowthMult = SEASON_META[this.season].cropGrowthMult;
      for (const tile of this.growingFarms) {
        if (tile.terrain !== "farm" || tile.cropStage >= 1) {
          this.growingFarms.delete(tile);
          continue;
        }
        tile.cropStage = Math.min(1, tile.cropStage + simDt * 0.055 * cropGrowthMult);
        this.uploadCropVisual(tile);
        if (tile.cropStage >= 1) {
          this.growingFarms.delete(tile);
        }
      }
      for (const tile of this.regrowingStumps) {
        if (tile.prop !== "stump") {
          this.regrowingStumps.delete(tile);
          continue;
        }
        tile.regrowTimer += simDt;
        if (tile.regrowTimer > 28) {
          tile.regrowTimer = 0;
          this.regrowingStumps.delete(tile);
          this.world.setTileProp(tile.gx, tile.gz, Math.random() < 0.5 ? "tree_pine" : "tree_oak");
        }
      }

      // Update all autonomous villagers
      for (const v of this.villagers) {
        this.updateVillager(v, simDt, elapsed);
      }

      // Subtle local separation so villagers sharing paths or the Tavern don't stack
      this.updateVillagerSeparation(simDt);

      // Cozy villager-to-villager chats & housing-needed emote bubbles
      this.updateVillagerChats(simDt);
      this.updateHousingWaitEmotes(simDt);
    }

    // Update pooled particles, seasonal weather, floating popups & cozy emote bubbles
    this.updateParticles(dt);
    this.updateWeatherParticles(dt, elapsed);
    this.syncParticlePools(elapsed);
    this.updatePopups(dt, camera);
    this.updateEmotes(dt, camera);
  }

  private updateUpkeepAndFestival(simDt: number): void {
    let stateDirty = false;

    // 1. Well-Fed buff countdown & cozy periodic meal upkeep (non-punishing)
    if (this.wellFedTimer > 0) {
      this.wellFedTimer = Math.max(0, this.wellFedTimer - simDt);
      if (this.wellFedTimer === 0 && this.wellFedSource !== "none") {
        this.wellFedSource = "none";
        stateDirty = true;
      }
    }

    if (this.villagers.length > 0) {
      const mealInterval = 30 / Math.max(1, this.villagers.length);
      this.mealTimer += simDt;
      if (this.mealTimer >= mealInterval) {
        this.mealTimer -= mealInterval;
        const diner = this.villagers[this.mealVillagerIndex % this.villagers.length]!;
        this.mealVillagerIndex = (this.mealVillagerIndex + 1) % this.villagers.length;

        if (this.resources.bread >= 1) {
          this.consumeEconomyResource("bread", 1);
          this.wellFedTimer = 38;
          this.wellFedSource = "bread";
          stateDirty = true;
          this.spawnEmote({
            villagerId: diner.id,
            x: diner.x + diner.sepX,
            y: diner.mesh.position.y + 1.4,
            z: diner.z + diner.sepZ,
            icon: "🥐",
            duration: 1.8,
          });
        } else if (this.resources.food >= 1) {
          this.consumeEconomyResource("food", 1);
          this.wellFedTimer = 35;
          this.wellFedSource = "food";
          stateDirty = true;
        }
      }
    }

    // 2. Light cozy tool maintenance sink (only active once village has a Smithy or surplus tools)
    const hasSmithy = this.buildings.some((b) => b.kind === "smithy" && b.constructed);
    const canWearTools =
      this.villagers.length >= 2 &&
      ((hasSmithy && this.resources.tools >= 1) || this.resources.tools >= 2);
    if (canWearTools) {
      const wearInterval = Math.max(28, 64 - this.villagers.length * 3);
      this.toolWearTimer += simDt;
      if (this.toolWearTimer >= wearInterval) {
        this.toolWearTimer -= wearInterval;
        this.consumeEconomyResource("tools", 1);
        stateDirty = true;
      }
    } else {
      this.toolWearTimer = 0;
    }

    // 3. Village Festival countdown & festive confetti/emotes
    if (this.festivalTimer > 0) {
      this.festivalTimer = Math.max(0, this.festivalTimer - simDt);
      this.festivalParticleTimer += simDt;
      if (this.festivalParticleTimer >= 0.75) {
        this.festivalParticleTimer = 0;
        const anchors = this.buildings.filter(
          (b) =>
            b.constructed && (b.kind === "town_hall" || b.kind === "tavern" || b.kind === "well"),
        );
        const anchor = anchors[Math.floor(Math.random() * anchors.length)];
        if (anchor) {
          const color = FESTIVAL_COLORS[Math.floor(Math.random() * FESTIVAL_COLORS.length)]!;
          this.spawnParticles(
            anchor.mesh.position.x + (Math.random() - 0.5) * 2.4,
            anchor.mesh.position.y + 1.6 + Math.random() * 0.5,
            anchor.mesh.position.z + (Math.random() - 0.5) * 2.4,
            color,
            4,
          );
        }
        if (this.villagers.length > 0 && Math.random() < 0.45) {
          const v = this.villagers[Math.floor(Math.random() * this.villagers.length)]!;
          const icon = FESTIVAL_EMOTES[Math.floor(Math.random() * FESTIVAL_EMOTES.length)]!;
          this.spawnEmote({
            villagerId: v.id,
            x: v.x + v.sepX,
            y: v.mesh.position.y + 1.4,
            z: v.z + v.sepZ,
            icon,
            duration: 2.0,
          });
        }
      }
      if (this.festivalTimer === 0) {
        const hall = this.buildings.find((b) => b.kind === "town_hall");
        if (hall) {
          this.spawnPopup(
            hall.mesh.position.x,
            hall.mesh.position.y + 2.1,
            hall.mesh.position.z,
            "Festival winds down — warm memories remain ✨",
            "#ffe484",
          );
        }
        stateDirty = true;
      }
    }

    if (stateDirty) {
      this.onStateChanged?.();
    }
  }

  private updateWeatherParticles(dt: number, elapsed: number): void {
    const isFireflyWeather = this.season === "summer" && this.timeOfDay === "dusk";
    const wantsWeather =
      this.season === "winter" ||
      this.season === "autumn" ||
      this.season === "spring" ||
      isFireflyWeather;

    if (wantsWeather) {
      this.weatherSpawnTimer += dt;
      const interval = this.season === "winter" ? 0.08 : this.season === "autumn" ? 0.16 : 0.22;
      const maxCount = this.season === "winter" ? 90 : 48;
      if (this.weatherSpawnTimer >= interval && this.weatherParticles.length < maxCount) {
        this.weatherSpawnTimer = 0;
        const isFirefly = isFireflyWeather;
        const color =
          this.season === "winter"
            ? 0xf4f9ff
            : this.season === "autumn"
              ? Math.random() < 0.5
                ? 0xe07b28
                : 0xc94a24
              : this.season === "spring"
                ? Math.random() < 0.5
                  ? 0xf9b8d0
                  : 0xffe4ec
                : 0xffe97a;
        const s = this.season === "winter" ? 0.75 : isFirefly ? 0.52 : 0.85;
        const sx = (Math.random() - 0.5) * 34;
        const sz = (Math.random() - 0.5) * 34;
        const spawnGrid = this.world.worldToGrid(sx, sz);
        const groundY = spawnGrid
          ? (this.world.getTile(spawnGrid.gx, spawnGrid.gz)?.elevation ?? 0)
          : 0;
        const baseY = isFirefly ? groundY + 1.05 + Math.random() * 0.85 : 11 + Math.random() * 4;
        this.weatherParticles.push({
          kind: isFirefly ? "firefly" : "fall",
          x: sx,
          y: baseY,
          z: sz,
          rotX: 0,
          rotY: Math.random() * Math.PI * 2,
          scaleX: s,
          scaleY: isFirefly ? s : s * 0.45,
          scaleZ: s,
          color,
          vx: isFirefly ? (Math.random() - 0.5) * 0.42 : 0.4 + Math.random() * 0.6,
          vy: isFirefly ? 0 : -(0.9 + Math.random() * 0.7),
          vz: isFirefly ? (Math.random() - 0.5) * 0.42 : 0.2 + Math.random() * 0.4,
          phase: Math.random() * 6.28,
          baseY,
          bobAmp: isFirefly ? 0.22 + Math.random() * 0.14 : 0,
          bobFreq: isFirefly ? 1.5 + Math.random() * 0.9 : 0,
          life: 0,
          maxLife: isFirefly ? 5.5 + Math.random() * 4.5 : 18,
          fadeOut: 1,
        });
      }
    }

    for (let i = this.weatherParticles.length - 1; i >= 0; i--) {
      const wp = this.weatherParticles[i]!;
      wp.life += dt;

      const matchesCurrentWeather =
        wantsWeather &&
        ((wp.kind === "firefly" && isFireflyWeather) || (wp.kind === "fall" && !isFireflyWeather));
      if (!matchesCurrentWeather) {
        wp.fadeOut = Math.max(0, wp.fadeOut - dt * 1.6);
      }

      if (wp.kind === "firefly") {
        // Gentle horizontal wandering + sinusoidal vertical hover around y = 0.8..2.2 above ground
        wp.x += (wp.vx + Math.sin(elapsed * 1.3 + wp.phase) * 0.35) * dt;
        wp.z += (wp.vz + Math.cos(elapsed * 1.1 + wp.phase) * 0.3) * dt;
        wp.y = wp.baseY + Math.sin(elapsed * wp.bobFreq + wp.phase) * wp.bobAmp;
        wp.rotY += dt * 1.2;

        if (wp.life >= wp.maxLife || wp.fadeOut <= 0.01) {
          this.weatherParticles.splice(i, 1);
        }
      } else {
        wp.x += (wp.vx + Math.sin(elapsed * 1.8 + wp.phase) * 0.35) * dt;
        wp.y += wp.vy * dt;
        wp.z += (wp.vz + Math.cos(elapsed * 1.5 + wp.phase) * 0.25) * dt;
        wp.rotY += dt * 1.4;
        wp.rotX += dt * 0.8;

        if (wp.y < -0.15 || wp.fadeOut <= 0.01) {
          this.weatherParticles.splice(i, 1);
        }
      }
    }
  }

  private updateVillagerChats(dt: number): void {
    for (const v of this.villagers) {
      if (v.chatCooldown > 0) v.chatCooldown -= dt;
    }

    for (let i = 0; i < this.villagers.length; i++) {
      const a = this.villagers[i]!;
      if (a.chatCooldown > 0) continue;
      for (let j = i + 1; j < this.villagers.length; j++) {
        const b = this.villagers[j]!;
        if (b.chatCooldown > 0) continue;
        const dist = Math.hypot(a.x - b.x, a.z - b.z);
        if (dist < 2.2) {
          const pair = CHAT_PAIRS[Math.floor(Math.random() * CHAT_PAIRS.length)]!;
          this.spawnEmote({
            villagerId: a.id,
            x: a.x,
            y: a.mesh.position.y + 1.35,
            z: a.z,
            icon: pair[0],
            duration: 2.3,
          });
          this.spawnEmote({
            villagerId: b.id,
            x: b.x,
            y: b.mesh.position.y + 1.35,
            z: b.z,
            icon: pair[1],
            duration: 2.6,
          });
          a.chatCooldown = a.trait === "chatty" ? 8 + Math.random() * 5 : 15 + Math.random() * 9;
          b.chatCooldown = b.trait === "chatty" ? 8 + Math.random() * 5 : 15 + Math.random() * 9;
          break;
        }
      }
    }
  }

  private updateHousingWaitEmotes(dt: number): void {
    this.housingEmoteTimer -= dt;
    if (this.housingEmoteTimer > 0) return;
    this.housingEmoteTimer = 8.5;

    const maxPop = this.getMaxPopulation();
    if (this.villagers.length < maxPop) return;

    for (const b of this.buildings) {
      if (!b.constructed || b.workerId) continue;
      const def = BUILDING_DEFS[b.kind];
      if (!def.job) continue;
      this.spawnEmote({
        buildingId: b.id,
        x: b.mesh.position.x,
        y: b.mesh.position.y + 2.05,
        z: b.mesh.position.z,
        icon: "🏡?",
        variant: "wait",
        duration: 3.2,
      });
    }

    // If housing was demolished leaving excess villagers, gently remind the player
    if (this.villagers.length > maxPop) {
      for (let i = maxPop; i < this.villagers.length; i++) {
        const v = this.villagers[i]!;
        this.spawnEmote({
          villagerId: v.id,
          x: v.x + v.sepX,
          y: v.mesh.position.y + 1.4,
          z: v.z + v.sepZ,
          icon: "🏡?",
          variant: "wait",
          duration: 3.0,
        });
      }
    }
  }

  private updateVillagerSeparation(dt: number): void {
    const count = this.villagers.length;
    if (count === 0) return;

    const separationRadius = 0.74;
    const maxOffset = 0.44;
    const pushX = new Float64Array(count);
    const pushZ = new Float64Array(count);

    for (let i = 0; i < count; i++) {
      const a = this.villagers[i]!;
      const ax = a.x + a.sepX;
      const az = a.z + a.sepZ;
      for (let j = i + 1; j < count; j++) {
        const b = this.villagers[j]!;
        const bx = b.x + b.sepX;
        const bz = b.z + b.sepZ;
        let dx = ax - bx;
        let dz = az - bz;
        let dist = Math.hypot(dx, dz);
        if (dist >= separationRadius) continue;

        if (dist < 0.001) {
          // Deterministic spread angle when two villagers share identical coordinates
          const angle = ((i * 7 + j * 13) % 12) * ((Math.PI * 2) / 12);
          dx = Math.cos(angle);
          dz = Math.sin(angle);
          dist = 0.001;
        }
        const strength = ((separationRadius - dist) / separationRadius) * 0.42;
        const nx = dx / dist;
        const nz = dz / dist;
        pushX[i]! += nx * strength;
        pushZ[i]! += nz * strength;
        pushX[j]! -= nx * strength;
        pushZ[j]! -= nz * strength;
      }
    }

    const blend = 1 - Math.exp(-dt * 8.5);
    for (let i = 0; i < count; i++) {
      const v = this.villagers[i]!;
      let targetX = pushX[i]!;
      let targetZ = pushZ[i]!;
      const len = Math.hypot(targetX, targetZ);
      if (len > maxOffset) {
        const scale = maxOffset / len;
        targetX *= scale;
        targetZ *= scale;
      }

      // Ensure the separation offset never pushes a villager into water, buildings, or off cliffs
      if (Math.abs(targetX) > 0.001 || Math.abs(targetZ) > 0.001) {
        const currGrid = this.world.worldToGrid(v.x, v.z);
        const currTile = currGrid ? this.world.getTile(currGrid.gx, currGrid.gz) : null;
        const candGrid = this.world.worldToGrid(v.x + targetX, v.z + targetZ);
        const candTile = candGrid ? this.world.getTile(candGrid.gx, candGrid.gz) : null;
        const sameTile =
          currGrid !== null &&
          candGrid !== null &&
          currGrid.gx === candGrid.gx &&
          currGrid.gz === candGrid.gz;
        const validNeighbor =
          !sameTile &&
          currTile !== null &&
          candTile !== null &&
          isWalkableTile(candTile) &&
          Math.abs(getWalkElevation(candTile) - getWalkElevation(currTile)) <= 0.25;
        if (!sameTile && !validNeighbor) {
          targetX = 0;
          targetZ = 0;
        }
      }

      v.sepX = THREE.MathUtils.lerp(v.sepX, targetX, blend);
      v.sepZ = THREE.MathUtils.lerp(v.sepZ, targetZ, blend);
      v.mesh.position.x = v.x + v.sepX;
      v.mesh.position.z = v.z + v.sepZ;
    }
  }

  private syncVillagerCarryVisual(v: VillagerInstance): void {
    const shouldShow = v.state === "returning" && v.carrying !== null;
    const key = shouldShow && v.carrying ? `${v.carrying}:${v.job}` : null;

    if (key === v.lastCarryKey) return;
    v.lastCarryKey = key;

    if (v.carryMesh) {
      v.mesh.remove(v.carryMesh);
      v.carryMesh = null;
    }

    if (shouldShow && v.carrying) {
      const prop = createCarriedResourceMesh(v.carrying, v.job);
      v.mesh.add(prop);
      v.carryMesh = prop;
    }
  }

  private updateVillager(v: VillagerInstance, dt: number, elapsed: number): void {
    const home = this.buildingsById.get(v.homeBuildingId);
    if (!home) return;

    this.syncVillagerCarryVisual(v);

    const toolBoost = this.getToolSpeedBonus();
    const breadBoost = this.getBreadSpeedBonus();
    const wellFedBoost = this.getWellFedSpeedBonus();
    const festivalBoost = this.getFestivalSpeedBonus();
    const workTraitBoost = this.getVillagerWorkSpeed(v);
    const unhousedMult = this.isVillagerUnhoused(v.id) ? 0.8 : 1.0;
    const seasonWalkMult = SEASON_META[this.season].walkSpeedMult;
    const homeLevel = home.level;

    if (v.state === "idle") {
      this.pickTaskForVillager(v, home, dt);
      return;
    }

    if (v.state === "socializing") {
      const currGrid = this.world.worldToGrid(v.x, v.z);
      const currTile = currGrid ? this.world.getTile(currGrid.gx, currGrid.gz) : null;
      const baseElevation = currTile?.hasBridge
        ? 0.14
        : currTile?.hasSteps
          ? currTile.elevation + 0.22
          : (currTile?.elevation ?? 0);
      v.mesh.userData["baseY"] = baseElevation;
      v.mesh.position.set(
        v.x + v.sepX,
        baseElevation + Math.abs(Math.sin(elapsed * 3.2 + v.walkPhase)) * 0.025,
        v.z + v.sepZ,
      );
      if (v.toolMesh) {
        v.toolMesh.rotation.x = 0;
      }

      v.workTimer -= dt;
      if (v.workTimer <= 0) {
        v.taskKind = "work";
        v.socialHubId = null;
        v.state = "idle";
      }
      return;
    }

    if (v.state === "moving" || v.state === "returning") {
      // Recompute A* path if roads or buildings changed while walking
      if (v.pathNavVersion !== this.navVersion) {
        this.rerouteVillager(v, home);
      }

      // Faster walking on cobblestone paths, bridges, Bread morale & Fast Walker trait!
      const currGrid = this.world.worldToGrid(v.x, v.z);
      const currTile = currGrid ? this.world.getTile(currGrid.gx, currGrid.gz) : null;
      const targetBaseElev = currTile?.hasBridge
        ? 0.14
        : currTile?.hasSteps
          ? currTile.elevation + 0.22
          : (currTile?.elevation ?? 0);
      const prevBaseY = (v.mesh.userData["baseY"] as number | undefined) ?? targetBaseElev;
      const baseElevation = THREE.MathUtils.lerp(prevBaseY, targetBaseElev, Math.min(1, dt * 14));
      v.mesh.userData["baseY"] = baseElevation;

      // If a returning villager is cut off from home (e.g. demolished bridge), wait safely instead of crossing water
      if (v.pathBlocked) {
        v.mesh.position.set(v.x + v.sepX, baseElevation, v.z + v.sepZ);
        if (v.state === "returning") {
          v.statusText = "Needs a bridge or steps to get home!";
          this.tickWaitEmote(v, dt, "🌉?");
        } else {
          this.releaseVillagerClaim(v.id);
          v.targetTile = null;
          v.targetBuildingId = null;
          v.socialHubId = null;
          v.taskKind = "work";
          v.pathBlocked = false;
          v.state = "idle";
        }
        return;
      }

      const onRoad = currTile?.terrain === "path" || Boolean(currTile?.hasBridge);
      const pathBoost = onRoad ? 1.45 : 1.0;
      const traitWalkBoost = v.trait === "fast_walker" ? 1.25 : 1.0;
      const speed =
        2.4 *
        pathBoost *
        traitWalkBoost *
        breadBoost *
        wellFedBoost *
        festivalBoost *
        seasonWalkMult *
        unhousedMult *
        (0.9 + toolBoost * 0.1);

      const nextWp = v.path[0];
      const goalX = nextWp ? nextWp.x : v.targetX;
      const goalZ = nextWp ? nextWp.z : v.targetZ;
      const dx = goalX - v.x;
      const dz = goalZ - v.z;
      const dist = Math.hypot(dx, dz);

      if (dist < 0.18) {
        v.x = goalX;
        v.z = goalZ;
        if (v.path.length > 0) {
          v.path.shift();
        }
        if (v.path.length > 0) {
          return;
        }

        // Reached final destination
        if (v.state === "moving") {
          if (v.taskKind === "social") {
            v.state = "socializing";
            v.workTimer = 2.6 + Math.random() * 1.4;
            if (v.toolMesh) v.toolMesh.rotation.x = 0;
            const hub = v.socialHubId ? this.buildingsById.get(v.socialHubId) : undefined;
            this.spawnEmote({
              villagerId: v.id,
              x: v.x + v.sepX,
              y: baseElevation + 1.4,
              z: v.z + v.sepZ,
              icon: hub?.kind === "tavern" ? "🍺" : "🎵",
              duration: 2.2,
            });
          } else {
            v.state = "working";
            v.workTimer =
              this.getWorkDuration(v.job) /
              (toolBoost *
                breadBoost *
                wellFedBoost *
                festivalBoost *
                workTraitBoost *
                unhousedMult);
          }
        } else {
          // Arrived home -> deposit carried resources
          if (v.carrying && v.carryingAmount > 0) {
            this.produceResource(v.carrying, v.carryingAmount);
            const icon =
              v.carrying === "wood"
                ? "🪵"
                : v.carrying === "stone"
                  ? "🪨"
                  : v.carrying === "planks"
                    ? "🪚"
                    : v.carrying === "bread"
                      ? "🥐"
                      : v.carrying === "food"
                        ? v.job === "fisherman"
                          ? "🐟"
                          : "🌾"
                        : "⚒️";
            this.spawnPopup(
              v.x,
              baseElevation + 1.3,
              v.z,
              `+${v.carryingAmount} ${icon}`,
              v.carrying === "tools" || v.carrying === "bread" ? "#ffd166" : "#b8f5a8",
            );
            this.spawnEmote({
              villagerId: v.id,
              x: v.x + v.sepX,
              y: baseElevation + 1.45,
              z: v.z + v.sepZ,
              icon: v.carrying === "tools" ? "⚒️" : v.carrying === "bread" ? "🥐" : "✨",
              duration: 1.8,
            });
            this.audio.playHarvest();
            v.carrying = null;
            v.carryingAmount = 0;
            this.onStateChanged?.();
          }
          v.state = "idle";
          this.syncVillagerCarryVisual(v);
        }
      } else {
        const step = Math.min(dist, speed * dt);
        v.x += (dx / dist) * step;
        v.z += (dz / dist) * step;
        v.walkPhase += dt * 11 * pathBoost * traitWalkBoost;
        v.mesh.rotation.y = Math.atan2(dx, dz);
        v.mesh.position.set(
          v.x + v.sepX,
          baseElevation + Math.abs(Math.sin(v.walkPhase)) * 0.09,
          v.z + v.sepZ,
        );
      }
      return;
    }

    if (v.state === "working") {
      // Cute tool-swing animation while working
      const currGrid = this.world.worldToGrid(v.x, v.z);
      const currTile = currGrid ? this.world.getTile(currGrid.gx, currGrid.gz) : null;
      const baseElevation = currTile?.hasBridge
        ? 0.14
        : currTile?.hasSteps
          ? currTile.elevation + 0.22
          : (currTile?.elevation ?? 0);
      v.mesh.userData["baseY"] = baseElevation;
      v.mesh.position.set(
        v.x + v.sepX,
        baseElevation + Math.abs(Math.sin(elapsed * 8)) * 0.05,
        v.z + v.sepZ,
      );
      if (v.toolMesh) {
        v.toolMesh.rotation.x = Math.sin(elapsed * 12) * 0.65;
      }

      if (v.job === "builder" && v.targetBuildingId) {
        const site = this.buildingsById.get(v.targetBuildingId);
        if (!site || site.constructed) {
          v.targetBuildingId = null;
          v.state = "idle";
          return;
        }
        const def = BUILDING_DEFS[site.kind];
        site.buildProgress +=
          (dt *
            toolBoost *
            wellFedBoost *
            festivalBoost *
            workTraitBoost *
            unhousedMult *
            (1 + (homeLevel - 1) * 0.35)) /
          Math.max(def.buildTime, 1);
        v.statusText = `Building ${def.name} (${Math.min(99, Math.floor(site.buildProgress * 100))}%)`;
        if (Math.random() < dt * 4) {
          this.spawnParticles(
            site.mesh.position.x,
            site.mesh.position.y + 0.7,
            site.mesh.position.z,
            0xdcb47a,
            2,
          );
        }
        if (site.buildProgress >= 1) {
          this.completeBuilding(site);
          this.spawnEmote({
            villagerId: v.id,
            x: v.x + v.sepX,
            y: baseElevation + 1.45,
            z: v.z + v.sepZ,
            icon: "🎉",
            duration: 2.4,
          });
          v.targetBuildingId = null;
          v.state = "idle";
        }
        return;
      }

      v.workTimer -= dt;
      if (v.job === "smith" && Math.random() < dt * 5) {
        this.spawnParticles(v.x, baseElevation + 0.6, v.z, 0xff8c2b, 2);
      }
      if (v.workTimer <= 0) {
        if (v.toolMesh) v.toolMesh.rotation.x = 0;
        this.finishWorkAction(v, home);
      }
    }
  }

  private getWorkDuration(job: VillagerJob): number {
    switch (job) {
      case "lumberjack":
        return 3.2;
      case "farmer":
        return 2.8;
      case "fisherman":
        return 3.8;
      case "smith":
        return 4.5;
      case "builder":
        return 2.0;
      case "baker":
        return 3.6;
      case "sawyer":
        return 3.4;
      case "miner":
        return 3.8;
    }
  }

  private pickNearestReachableHub(
    v: VillagerInstance,
    components: Int32Array,
    startComps: Set<number>,
  ): BuildingInstance | null {
    const priorities: readonly BuildingKind[] = ["tavern", "cottage", "town_hall"];
    for (const kind of priorities) {
      let best: BuildingInstance | null = null;
      let bestDist = Infinity;
      for (const b of this.buildings) {
        if (!b.constructed || b.kind !== kind) continue;
        if (
          !isTileReachableFromComponents(this.world, components, startComps, b.gx, b.gz, {
            goalAdjacent: true,
          })
        ) {
          continue;
        }
        const pos = this.world.gridToWorld(b.gx, b.gz);
        const dist = Math.hypot(pos.x - v.x, pos.z - v.z);
        if (dist < bestDist) {
          bestDist = dist;
          best = b;
        }
      }
      if (best) return best;
    }
    return null;
  }

  private pickTaskForVillager(v: VillagerInstance, home: BuildingInstance, dt: number): void {
    this.releaseVillagerClaim(v.id);
    v.taskKind = "work";
    v.socialHubId = null;
    v.pathBlocked = false;

    const components = this.getWalkableComponents();
    const startComps = this.getVillagerReachableComponents(v);

    // Cozy Dusk Nightlife: villagers occasionally stroll toward a reachable Tavern, Cottage, or Town Hall
    if (this.timeOfDay === "dusk" && !v.carrying && Math.random() < 0.32) {
      const socialHub = this.pickNearestReachableHub(v, components, startComps);
      if (
        socialHub &&
        this.setVillagerDestination(v, socialHub.gx, socialHub.gz, { goalAdjacent: true })
      ) {
        v.targetBuildingId = null;
        v.targetTile = null;
        v.taskKind = "social";
        v.socialHubId = socialHub.id;
        v.state = "moving";
        v.statusText =
          socialHub.kind === "tavern"
            ? "Unwinding at the Cozy Tavern"
            : socialHub.kind === "cottage"
              ? "Strolling home for the evening"
              : "Evening stroll in the town square";
        this.spawnEmote({
          villagerId: v.id,
          x: v.x + v.sepX,
          y: v.mesh.position.y + 1.35,
          z: v.z + v.sepZ,
          icon: socialHub.kind === "tavern" ? "🍺" : "🏮",
          duration: 2.2,
        });
        return;
      }
    }

    if (v.job === "builder") {
      const unconstructed = this.buildings.filter((b) => !b.constructed);
      if (unconstructed.length > 0) {
        const reachableSites = unconstructed.filter((b) =>
          isTileReachableFromComponents(this.world, components, startComps, b.gx, b.gz, {
            goalAdjacent: true,
          }),
        );

        if (reachableSites.length > 0) {
          // Pick nearest reachable site, preferring sites with fewer already-assigned builders
          let bestSite: BuildingInstance | null = null;
          let bestAssigned = Infinity;
          let bestDist = Infinity;
          for (const site of reachableSites) {
            let assigned = 0;
            for (const other of this.villagers) {
              if (
                other.id !== v.id &&
                other.job === "builder" &&
                other.targetBuildingId === site.id &&
                (other.state === "moving" || other.state === "working")
              ) {
                assigned++;
              }
            }
            const sitePos = this.world.gridToWorld(site.gx, site.gz);
            const dist = Math.hypot(sitePos.x - v.x, sitePos.z - v.z);
            if (assigned < bestAssigned || (assigned === bestAssigned && dist < bestDist)) {
              bestAssigned = assigned;
              bestDist = dist;
              bestSite = site;
            }
          }

          if (
            bestSite &&
            this.setVillagerDestination(v, bestSite.gx, bestSite.gz, { goalAdjacent: true })
          ) {
            v.targetBuildingId = bestSite.id;
            v.targetTile = null;
            v.state = "moving";
            v.statusText = `Heading to build ${BUILDING_DEFS[bestSite.kind].name}`;
            return;
          }
        }

        // Valid build sites exist on the map, but none are reachable from this builder's component
        v.targetBuildingId = null;
        v.targetTile = null;
        v.statusText = "Build site unreachable — build a bridge!";
        this.tickWaitEmote(v, dt, "🌉?");
        return;
      }

      // Cozy patrol on nearby reachable walkable tiles (preferring paths)
      const patrolTile = this.pickPatrolTile(home.gx, home.gz, components, startComps);
      if (patrolTile && this.setVillagerDestination(v, patrolTile.gx, patrolTile.gz)) {
        v.targetBuildingId = null;
        v.targetTile = patrolTile;
        v.state = "moving";
        v.workTimer = 1.5;
        v.statusText = "Inspecting village structures";
      } else {
        v.statusText = "Keeping watch over the village";
      }
      return;
    }

    if (v.job === "lumberjack") {
      const treeTile = this.findNearestTile(home.gx, home.gz, isTreeTile, {
        components,
        startComps,
        pathOptions: { goalAdjacent: true },
        excludeClaimedByOtherFor: v.id,
      });
      if (
        treeTile &&
        this.setVillagerDestination(v, treeTile.gx, treeTile.gz, { goalAdjacent: true })
      ) {
        this.claimTile(treeTile.gx, treeTile.gz, v.id);
        v.targetTile = { gx: treeTile.gx, gz: treeTile.gz };
        v.targetBuildingId = null;
        v.state = "moving";
        v.statusText = "Walking to chop timber";
      } else if (this.hasMatchingTile(isTreeTile)) {
        const anyReachableTree = this.findNearestTile(home.gx, home.gz, isTreeTile, {
          components,
          startComps,
          pathOptions: { goalAdjacent: true },
        });
        if (anyReachableTree) {
          v.statusText = "Waiting for an available tree";
        } else {
          v.statusText = "Trees unreachable — build a bridge!";
          this.tickWaitEmote(v, dt, "🌉?");
        }
      } else {
        v.statusText = "Waiting for trees (paint Trees!)";
        this.tickWaitEmote(v, dt, "🌲?");
      }
      return;
    }

    if (v.job === "farmer") {
      // Prefer nearest reachable unclaimed ripe farmfield, else tend unclaimed growing ones
      const farmTile =
        this.findNearestTile(home.gx, home.gz, isRipeFarmTile, {
          components,
          startComps,
          excludeClaimedByOtherFor: v.id,
        }) ??
        this.findNearestTile(home.gx, home.gz, isFarmTile, {
          components,
          startComps,
          excludeClaimedByOtherFor: v.id,
        });
      if (farmTile && this.setVillagerDestination(v, farmTile.gx, farmTile.gz)) {
        this.claimTile(farmTile.gx, farmTile.gz, v.id);
        v.targetTile = { gx: farmTile.gx, gz: farmTile.gz };
        v.targetBuildingId = null;
        v.state = "moving";
        v.statusText =
          farmTile.cropStage >= 0.85 ? "Heading to harvest wheat" : "Tending farmfields";
      } else if (this.hasMatchingTile(isFarmTile)) {
        const anyReachableFarm = this.findNearestTile(home.gx, home.gz, isFarmTile, {
          components,
          startComps,
        });
        if (anyReachableFarm) {
          v.statusText = "Waiting for an available farmfield";
        } else {
          v.statusText = "Farms unreachable — build a bridge!";
          this.tickWaitEmote(v, dt, "🌉?");
        }
      } else {
        v.statusText = "Needs painted Farmfields nearby!";
        this.tickWaitEmote(v, dt, "🌾?");
      }
      return;
    }

    if (v.job === "fisherman") {
      // Walk onto the fishing dock pier
      v.targetTile = null;
      v.targetBuildingId = null;
      if (
        this.setVillagerDestination(
          v,
          home.gx,
          home.gz,
          { allowGoalBuilding: true },
          { x: 0.25, z: 0.25 },
        )
      ) {
        v.state = "moving";
        v.statusText = "Casting line off the dock";
      } else {
        v.statusText = "Fishing dock unreachable — build a bridge!";
        this.tickWaitEmote(v, dt, "🌉?");
      }
      return;
    }

    if (v.job === "smith") {
      const rockTile = this.findNearestTile(home.gx, home.gz, (t) => t.prop === "rock", {
        components,
        startComps,
        pathOptions: { goalAdjacent: true },
      });
      const canForge = this.resources.stone >= 2 && this.resources.wood >= 1;

      if (!canForge) {
        // Prioritize mining reachable rocks when forging inputs aren't ready
        if (
          rockTile &&
          this.setVillagerDestination(v, rockTile.gx, rockTile.gz, { goalAdjacent: true })
        ) {
          v.targetTile = { gx: rockTile.gx, gz: rockTile.gz };
          v.targetBuildingId = null;
          v.state = "moving";
          v.statusText = "Mining stone & iron ore";
        } else if (this.resources.stone < 2) {
          v.targetTile = null;
          v.targetBuildingId = null;
          v.statusText = "Waiting for Stone (needs 2 🪨)";
          this.tickWaitEmote(v, dt, "🪨?");
        } else {
          v.targetTile = null;
          v.targetBuildingId = null;
          v.statusText = "Waiting for Wood (needs 1 🪵)";
          this.tickWaitEmote(v, dt, "🪵?");
        }
        return;
      }

      if (
        rockTile &&
        Math.random() < 0.38 &&
        this.setVillagerDestination(v, rockTile.gx, rockTile.gz, { goalAdjacent: true })
      ) {
        v.targetTile = { gx: rockTile.gx, gz: rockTile.gz };
        v.targetBuildingId = null;
        v.state = "moving";
        v.statusText = "Mining stone & iron ore";
      } else {
        v.targetTile = null;
        v.targetBuildingId = null;
        if (this.setVillagerDestination(v, home.gx, home.gz, { goalAdjacent: true })) {
          v.state = "moving";
          v.statusText = "Forging tools at the anvil";
        } else {
          v.statusText = "Smithy unreachable — build a bridge!";
          this.tickWaitEmote(v, dt, "🌉?");
        }
      }
      return;
    }

    if (v.job === "baker") {
      v.targetTile = null;
      v.targetBuildingId = null;
      if (this.resources.food < 2) {
        v.statusText = "Waiting for Food (needs 2 🌾)";
        this.tickWaitEmote(v, dt, "🌾?");
        return;
      }
      if (this.setVillagerDestination(v, home.gx, home.gz, { goalAdjacent: true })) {
        v.state = "moving";
        v.statusText = "Baking warm loaves";
      } else {
        v.statusText = "Bakery unreachable — build a bridge!";
        this.tickWaitEmote(v, dt, "🌉?");
      }
      return;
    }

    if (v.job === "sawyer") {
      v.targetTile = null;
      v.targetBuildingId = null;
      if (this.resources.wood < 2) {
        v.statusText = "Waiting for Wood (needs 2 🪵)";
        this.tickWaitEmote(v, dt, "🪵?");
        return;
      }
      if (this.setVillagerDestination(v, home.gx, home.gz, { goalAdjacent: true })) {
        v.state = "moving";
        v.statusText = "Sawing timber into planks";
      } else {
        v.statusText = "Sawmill unreachable — build a bridge!";
        this.tickWaitEmote(v, dt, "🌉?");
      }
      return;
    }

    if (v.job === "miner") {
      v.targetTile = null;
      v.targetBuildingId = null;
      if (this.setVillagerDestination(v, home.gx, home.gz, { goalAdjacent: true })) {
        v.state = "moving";
        v.statusText = "Quarrying fresh stone blocks";
      } else {
        v.statusText = "Quarry unreachable — build a bridge!";
        this.tickWaitEmote(v, dt, "🌉?");
      }
    }
  }

  private pickPatrolTile(
    homeGx: number,
    homeGz: number,
    components: Int32Array,
    startComps: Set<number>,
  ): { gx: number; gz: number } | null {
    const homeElev = this.world.getTile(homeGx, homeGz)?.elevation ?? 0;
    const candidates: { gx: number; gz: number; isPath: boolean }[] = [];
    for (let dz = -3; dz <= 3; dz++) {
      for (let dx = -3; dx <= 3; dx++) {
        if (dx === 0 && dz === 0) continue;
        const gx = homeGx + dx;
        const gz = homeGz + dz;
        const t = this.world.getTile(gx, gz);
        if (!t || t.terrain === "water" || t.buildingId !== null) continue;
        if (Math.abs(t.elevation - homeElev) > 0.25 && !t.hasSteps) continue;
        if (!isTileReachableFromComponents(this.world, components, startComps, gx, gz)) continue;
        candidates.push({ gx: t.gx, gz: t.gz, isPath: t.terrain === "path" });
      }
    }
    const paths = candidates.filter((c) => c.isPath);
    const pool = paths.length > 0 && Math.random() < 0.7 ? paths : candidates;
    if (pool.length === 0) return null;
    const chosen = pool[Math.floor(Math.random() * pool.length)]!;
    return { gx: chosen.gx, gz: chosen.gz };
  }

  private tickWaitEmote(v: VillagerInstance, dt: number, icon: string): void {
    v.waitEmoteTimer -= dt;
    if (v.waitEmoteTimer <= 0) {
      v.waitEmoteTimer = 9 + Math.random() * 4;
      this.spawnEmote({
        villagerId: v.id,
        x: v.x,
        y: v.mesh.position.y + 1.35,
        z: v.z,
        icon,
        variant: "wait",
        duration: 3.0,
      });
    }
  }

  private finishWorkAction(v: VillagerInstance, home: BuildingInstance): void {
    const bonus = home.level;
    const vElev = v.mesh.position.y;
    this.releaseVillagerClaim(v.id);

    if (v.job === "lumberjack" && v.targetTile) {
      const tile = this.world.getTile(v.targetTile.gx, v.targetTile.gz);
      v.targetTile = null;
      if (tile && (tile.prop === "tree_pine" || tile.prop === "tree_oak")) {
        this.plantedTreeTiles.delete(this.tileKey(tile.gx, tile.gz));
        this.world.setTileProp(tile.gx, tile.gz, "stump");
        tile.regrowTimer = 0;
        this.regrowingStumps.add(tile);
        this.navVersion++;
        this.spawnParticles(v.x, vElev + 0.7, v.z, 0x8f6138, 6);
        v.carrying = "wood";
        v.carryingAmount = 2 + bonus + (v.trait === "lumber_pro" ? 1 : 0);
      }
      this.setVillagerDestination(v, home.gx, home.gz, { goalAdjacent: true });
      v.state = "returning";
      v.statusText = v.pathBlocked
        ? "Needs a bridge or steps to get home!"
        : "Carrying timber home";
      return;
    }

    if (v.job === "farmer" && v.targetTile) {
      const tile = this.world.getTile(v.targetTile.gx, v.targetTile.gz);
      v.targetTile = null;
      if (tile && tile.terrain === "farm") {
        if (tile.cropStage >= 0.85) {
          tile.cropStage = 0.15;
          this.uploadCropVisual(tile, true);
          this.growingFarms.add(tile);
          const hasWindmill = this.buildings.some(
            (b) =>
              b.kind === "windmill" &&
              b.constructed &&
              Math.hypot(b.gx - tile.gx, b.gz - tile.gz) <= 5.5,
          );
          const greenThumbBonus = v.trait === "green_thumb" ? 1 : 0;
          const seasonHarvestBonus = SEASON_META[this.season].harvestBonus;
          v.carrying = "food";
          v.carryingAmount =
            (2 + bonus + greenThumbBonus + seasonHarvestBonus) * (hasWindmill ? 2 : 1);
          this.spawnParticles(v.x, vElev + 0.5, v.z, 0xf2cf52, 6);
          this.setVillagerDestination(v, home.gx, home.gz, { goalAdjacent: true });
          v.state = "returning";
          v.statusText = v.pathBlocked
            ? "Needs a bridge or steps to get home!"
            : "Delivering golden wheat";
          return;
        }
        // Tending speeds up growth (Green Thumb nurtures even faster!)
        tile.cropStage = Math.min(1, tile.cropStage + (v.trait === "green_thumb" ? 0.7 : 0.45));
        this.uploadCropVisual(tile, true);
        this.trackFarmTile(tile);
      }
      v.state = "idle";
      return;
    }

    if (v.job === "fisherman") {
      v.carrying = "food";
      v.carryingAmount = 2 + bonus + (v.trait === "lucky_angler" ? 1 : 0);
      if (v.trait === "lucky_angler" && Math.random() < 0.3) {
        const luckyWood = Math.random() < 0.5;
        if (luckyWood) this.produceResource("wood", 1);
        else this.produceResource("stone", 1);
        this.spawnPopup(v.x, vElev + 1.5, v.z, luckyWood ? "🍀 +1 🪵" : "🍀 +1 🪨", "#a8f0c6");
      }
      this.spawnParticles(v.x, vElev + 0.4, v.z, 0x7fd4ff, 6);
      this.setVillagerDestination(
        v,
        home.gx,
        home.gz,
        { allowGoalBuilding: true },
        { x: -0.25, z: -0.25 },
      );
      v.state = "returning";
      v.statusText = "Reeling in fresh fish";
      return;
    }

    if (v.job === "smith") {
      const isMaster = v.trait === "master_smith";
      if (v.targetTile) {
        v.targetTile = null;
        v.carrying = "stone";
        v.carryingAmount = 2 + bonus + (isMaster && Math.random() < 0.35 ? 1 : 0);
        v.statusText = "Hauling ore to the Smithy";
        this.setVillagerDestination(v, home.gx, home.gz, { goalAdjacent: true });
        v.state = "returning";
        return;
      }
      if (this.resources.stone >= 2 && this.resources.wood >= 1) {
        this.consumeEconomyResource("stone", 2);
        this.consumeEconomyResource("wood", 1);
        v.carrying = "tools";
        v.carryingAmount = 1 + (isMaster && Math.random() < 0.35 ? 1 : 0);
        v.statusText = "Finished forging cozy tools!";
        this.onStateChanged?.();
        this.setVillagerDestination(v, home.gx, home.gz, { goalAdjacent: true });
        v.state = "returning";
        return;
      }
      v.state = "idle";
      v.statusText =
        this.resources.stone < 2
          ? "Waiting for Stone (needs 2 🪨)"
          : "Waiting for Wood (needs 1 🪵)";
      return;
    }

    if (v.job === "baker") {
      if (this.resources.food >= 2) {
        this.consumeEconomyResource("food", 2);
        v.carrying = "bread";
        v.carryingAmount = 2 + bonus;
        this.onStateChanged?.();
        this.spawnParticles(v.x, vElev + 0.7, v.z, 0xf7d288, 5);
        this.setVillagerDestination(v, home.gx, home.gz, { goalAdjacent: true });
        v.state = "returning";
        v.statusText = "Fresh bread from the oven!";
        return;
      }
      v.state = "idle";
      v.statusText = "Waiting for Food (needs 2 🌾)";
      return;
    }

    if (v.job === "sawyer") {
      if (this.resources.wood >= 2) {
        this.consumeEconomyResource("wood", 2);
        v.carrying = "planks";
        v.carryingAmount = 2 + bonus;
        this.onStateChanged?.();
        this.spawnParticles(v.x, vElev + 0.6, v.z, 0xd8a86a, 5);
        this.setVillagerDestination(v, home.gx, home.gz, { goalAdjacent: true });
        v.state = "returning";
        v.statusText = "Stacking finished planks";
        return;
      }
      v.state = "idle";
      v.statusText = "Waiting for Wood (needs 2 🪵)";
      return;
    }

    if (v.job === "miner") {
      v.carrying = "stone";
      v.carryingAmount = 3 + bonus;
      this.spawnParticles(v.x, vElev + 0.6, v.z, 0x9aa0a8, 6);
      this.setVillagerDestination(v, home.gx, home.gz, { goalAdjacent: true });
      v.state = "returning";
      v.statusText = "Hauling quarried stone";
      return;
    }

    v.state = "idle";
  }

  private hasMatchingTile(pred: (tile: GridTile) => boolean): boolean {
    for (let gz = 0; gz < MAP_SIZE; gz++) {
      for (let gx = 0; gx < MAP_SIZE; gx++) {
        const t = this.world.getTile(gx, gz);
        if (t && pred(t)) return true;
      }
    }
    return false;
  }

  private findNearestTile(
    fromGx: number,
    fromGz: number,
    pred: (tile: GridTile) => boolean,
    filter?: {
      components?: Int32Array;
      startComps?: Set<number>;
      pathOptions?: PathOptions;
      excludeClaimedByOtherFor?: string;
    },
  ): GridTile | null {
    let best: GridTile | null = null;
    let bestDist = Infinity;
    for (let gz = 0; gz < MAP_SIZE; gz++) {
      for (let gx = 0; gx < MAP_SIZE; gx++) {
        const t = this.world.getTile(gx, gz);
        if (!t || !pred(t)) continue;
        if (
          filter?.excludeClaimedByOtherFor &&
          this.isTileClaimedByOther(gx, gz, filter.excludeClaimedByOtherFor)
        ) {
          continue;
        }
        if (
          filter?.components &&
          filter.startComps &&
          !isTileReachableFromComponents(
            this.world,
            filter.components,
            filter.startComps,
            gx,
            gz,
            filter.pathOptions,
          )
        ) {
          continue;
        }
        const d = Math.hypot(gx - fromGx, gz - fromGz);
        if (d < bestDist) {
          bestDist = d;
          best = t;
        }
      }
    }
    return best;
  }

  private spawnParticles(
    x: number,
    y: number,
    z: number,
    color: number,
    count: number,
    isSmoke = false,
  ): void {
    const maxParticles = MAX_OPAQUE_PARTICLES + MAX_SMOKE_PARTICLES;
    for (let i = 0; i < count; i++) {
      if (this.particles.length >= maxParticles) break;
      this.particles.push({
        x,
        y,
        z,
        vx: (Math.random() - 0.5) * (isSmoke ? 0.4 : 2.2),
        vy: isSmoke ? 0.8 + Math.random() * 0.4 : 1.8 + Math.random() * 1.5,
        vz: (Math.random() - 0.5) * (isSmoke ? 0.4 : 2.2),
        color,
        isSmoke,
        life: 0,
        maxLife: isSmoke ? 1.8 : 0.75,
      });
    }
  }

  private updateParticles(dt: number): void {
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i]!;
      p.life += dt;
      if (p.life >= p.maxLife) {
        this.particles.splice(i, 1);
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      if (!p.isSmoke) {
        p.vy -= 5.2 * dt; // Gravity for chips/sparks/confetti
      }
    }
  }

  private syncParticlePools(elapsed: number): void {
    let opaqueCount = 0;
    let smokeCount = 0;
    let fireflyCount = 0;

    const pos = this.tmpPartPos;
    const scale = this.tmpPartScale;
    const euler = this.tmpPartEuler;
    const quat = this.tmpPartQuat;
    const mat = this.tmpPartMat;
    const col = this.tmpPartColor;

    // 1. Pack burst particles (chips/sparks/confetti -> opaque pool, chimney smoke -> smoke pool)
    quat.identity();
    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i]!;
      const s = Math.max(0.05, 1 - p.life / p.maxLife);
      pos.set(p.x, p.y, p.z);
      scale.set(s, s, s);
      mat.compose(pos, quat, scale);
      col.setHex(p.color);

      if (p.isSmoke) {
        if (smokeCount < MAX_SMOKE_PARTICLES) {
          this.smokeParticlePool.setMatrixAt(smokeCount, mat);
          this.smokeParticlePool.setColorAt(smokeCount, col);
          smokeCount++;
        }
      } else if (opaqueCount < MAX_OPAQUE_PARTICLES) {
        this.opaqueParticlePool.setMatrixAt(opaqueCount, mat);
        this.opaqueParticlePool.setColorAt(opaqueCount, col);
        opaqueCount++;
      }
    }

    // 2. Pack seasonal weather particles (snow/leaves/petals -> opaque pool, fireflies -> additive pool)
    for (let i = 0; i < this.weatherParticles.length; i++) {
      const wp = this.weatherParticles[i]!;
      if (wp.kind === "firefly") {
        if (fireflyCount >= MAX_FIREFLY_PARTICLES) continue;
        const fadeIn = Math.min(1, wp.life / 1.0);
        const lifeFadeOut = Math.min(1, Math.max(0, (wp.maxLife - wp.life) / 1.2));
        const twinkle = 0.68 + 0.32 * Math.sin(elapsed * 3.6 + wp.phase);
        const alpha = fadeIn * lifeFadeOut * wp.fadeOut;
        const sizeMult = 0.4 + 0.6 * alpha;

        pos.set(wp.x, wp.y, wp.z);
        euler.set(0, wp.rotY, 0);
        quat.setFromEuler(euler);
        scale.set(wp.scaleX * sizeMult, wp.scaleY * sizeMult, wp.scaleZ * sizeMult);
        mat.compose(pos, quat, scale);

        // Additive blending: scaling RGB by twinkle * alpha smoothly fades & twinkles on WebGPU + WebGL2
        col.setHex(wp.color).multiplyScalar(twinkle * alpha);
        this.fireflyParticlePool.setMatrixAt(fireflyCount, mat);
        this.fireflyParticlePool.setColorAt(fireflyCount, col);
        fireflyCount++;
      } else {
        if (opaqueCount >= MAX_OPAQUE_PARTICLES) continue;
        // Smooth shrink/fade-out as falling snow/leaves/petals approach the ground
        const groundFade = THREE.MathUtils.clamp((wp.y + 0.15) / 1.35, 0, 1);
        const fade = groundFade * wp.fadeOut;
        const sizeMult = Math.max(0.02, fade);

        pos.set(wp.x, wp.y, wp.z);
        euler.set(wp.rotX, wp.rotY, 0);
        quat.setFromEuler(euler);
        scale.set(wp.scaleX * sizeMult, wp.scaleY * sizeMult, wp.scaleZ * sizeMult);
        mat.compose(pos, quat, scale);
        col.setHex(wp.color);

        this.opaqueParticlePool.setMatrixAt(opaqueCount, mat);
        this.opaqueParticlePool.setColorAt(opaqueCount, col);
        opaqueCount++;
      }
    }

    this.finalizeParticlePool(this.opaqueParticlePool, opaqueCount);
    this.finalizeParticlePool(this.smokeParticlePool, smokeCount);
    this.finalizeParticlePool(this.fireflyParticlePool, fireflyCount);
  }

  private finalizeParticlePool(pool: THREE.InstancedMesh, count: number): void {
    pool.count = count;
    pool.visible = count > 0;
    if (count > 0) {
      pool.instanceMatrix.needsUpdate = true;
      if (pool.instanceColor) {
        pool.instanceColor.needsUpdate = true;
      }
    }
  }

  public spawnPopup(x: number, y: number, z: number, text: string, color: string): void {
    const el = document.createElement("div");
    el.className = "floating-popup";
    el.textContent = text;
    el.style.color = color;
    this.floatingLayer.appendChild(el);
    this.popups.push({ x, y, z, text, color, life: 0, maxLife: 1.5, el });
  }

  private updatePopups(dt: number, camera: THREE.Camera): void {
    const v = this.tmpProjVec;
    const vw = this.viewportWidth;
    const vh = this.viewportHeight;
    for (let i = this.popups.length - 1; i >= 0; i--) {
      const p = this.popups[i]!;
      p.life += dt;
      if (p.life >= p.maxLife) {
        p.el.remove();
        this.popups.splice(i, 1);
        continue;
      }
      p.y += dt * 0.85;
      v.set(p.x, p.y, p.z).project(camera);
      const sx = (v.x * 0.5 + 0.5) * vw;
      const sy = (-v.y * 0.5 + 0.5) * vh;
      p.el.style.transform = `translate(${sx}px, ${sy}px) translate(-50%, -50%)`;
      p.el.style.opacity = `${Math.max(0, 1 - p.life / p.maxLife)}`;
    }
  }

  public spawnEmote(opts: {
    villagerId?: string;
    buildingId?: string;
    x: number;
    y: number;
    z: number;
    icon: string;
    variant?: "normal" | "wait";
    duration?: number;
  }): void {
    // Avoid overlapping emotes on the same villager or building
    for (let i = this.emotes.length - 1; i >= 0; i--) {
      const existing = this.emotes[i]!;
      const sameOwner =
        (opts.villagerId && existing.villagerId === opts.villagerId) ||
        (opts.buildingId && existing.buildingId === opts.buildingId);
      if (sameOwner) {
        existing.el.remove();
        this.emotes.splice(i, 1);
      }
    }

    const el = document.createElement("div");
    el.className = opts.variant === "wait" ? "emote-bubble emote-bubble--wait" : "emote-bubble";
    el.textContent = opts.icon;
    this.floatingLayer.appendChild(el);

    this.emotes.push({
      villagerId: opts.villagerId,
      buildingId: opts.buildingId,
      x: opts.x,
      y: opts.y,
      z: opts.z,
      icon: opts.icon,
      life: 0,
      maxLife: opts.duration ?? 2.2,
      el,
    });
  }

  private updateEmotes(dt: number, camera: THREE.Camera): void {
    const v = this.tmpProjVec;
    const vw = this.viewportWidth;
    const vh = this.viewportHeight;
    for (let i = this.emotes.length - 1; i >= 0; i--) {
      const e = this.emotes[i]!;
      e.life += dt;
      if (e.life >= e.maxLife) {
        e.el.remove();
        this.emotes.splice(i, 1);
        continue;
      }

      if (e.villagerId) {
        const owner = this.villagersById.get(e.villagerId);
        if (!owner) {
          e.el.remove();
          this.emotes.splice(i, 1);
          continue;
        }
        e.x = owner.x + owner.sepX;
        e.y = owner.mesh.position.y + 1.4;
        e.z = owner.z + owner.sepZ;
      } else if (e.buildingId) {
        const b = this.buildingsById.get(e.buildingId);
        if (!b || b.workerId) {
          e.el.remove();
          this.emotes.splice(i, 1);
          continue;
        }
      }

      const bob = Math.sin(e.life * 4.5) * 0.06;
      v.set(e.x, e.y + bob, e.z).project(camera);
      if (v.z > 1) {
        e.el.style.opacity = "0";
        continue;
      }

      const sx = (v.x * 0.5 + 0.5) * vw;
      const sy = (-v.y * 0.5 + 0.5) * vh;
      const popIn = Math.min(1, e.life / 0.16);
      const scale = 0.75 + popIn * 0.25;
      const fadeOut = Math.min(1, (e.maxLife - e.life) / 0.4);
      e.el.style.transform = `translate(${sx}px, ${sy}px) translate(-50%, -100%) scale(${scale.toFixed(2)})`;
      e.el.style.opacity = `${Math.max(0, Math.min(popIn, fadeOut))}`;
    }
  }

  public exportSaveData(): VillageSaveData {
    const terrainOverrides: VillageSaveData["terrainOverrides"] = [];

    for (let gz = 0; gz < MAP_SIZE; gz++) {
      for (let gx = 0; gx < MAP_SIZE; gx++) {
        const t = this.world.getTile(gx, gz);
        if (!t || t.terrain === "water" || t.terrain === "sand") continue;
        if (t.terrain !== "grass" && !t.hasSteps) {
          terrainOverrides.push({
            gx,
            gz,
            terrain: t.terrain,
            cropStage: t.terrain === "farm" ? Number(t.cropStage.toFixed(2)) : undefined,
          });
        }
      }
    }

    const propOverrides = computeDiffPropOverrides(this.world.tiles, this.world.layout);

    const buildings: VillageSaveData["buildings"] = this.buildings.map((b) => ({
      kind: b.kind,
      gx: b.gx,
      gz: b.gz,
      rotation: b.rotation,
      constructed: b.constructed,
      buildProgress: Number(b.buildProgress.toFixed(2)),
      level: b.level,
    }));

    const villagers: VillageSaveData["villagers"] = [];
    for (const v of this.villagers) {
      const home = this.buildingsById.get(v.homeBuildingId);
      if (!home) continue;
      villagers.push({
        name: v.name,
        trait: v.trait,
        job: v.job,
        homeGx: home.gx,
        homeGz: home.gz,
      });
    }

    return {
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: new Date().toISOString(),
      seed: this.world.config.seed,
      archetype: this.world.config.archetype,
      biome: this.world.config.biome,
      timeOfDay: this.timeOfDay,
      season: this.season,
      autoSeason: this.autoSeason,
      resources: { ...this.resources },
      terrainOverrides,
      propOverrides,
      propOverridesMode: "diff",
      buildings,
      villagers,
      completedMilestones: Array.from(this.completedMilestones),
    };
  }

  private clearAllEntities(): void {
    for (const b of this.buildings) {
      this.scene.remove(b.mesh);
    }
    this.buildings = [];
    this.buildingsById.clear();
    for (const v of this.villagers) {
      this.scene.remove(v.mesh);
    }
    this.villagers = [];
    this.villagersById.clear();
    for (const e of this.emotes) {
      e.el.remove();
    }
    this.emotes = [];
    for (const p of this.popups) {
      p.el.remove();
    }
    this.popups = [];
    this.particles = [];
    this.weatherParticles = [];
    this.finalizeParticlePool(this.opaqueParticlePool, 0);
    this.finalizeParticlePool(this.smokeParticlePool, 0);
    this.finalizeParticlePool(this.fireflyParticlePool, 0);
    for (const light of this.pointLightPool) {
      light.intensity = 0;
      light.visible = false;
    }
    this.growingFarms.clear();
    this.regrowingStumps.clear();
    this.lastUploadedCropStage.clear();
    this.claimedTiles.clear();
    this.plantedTreeTiles.clear();
    this.flowEvents = [];
    this.simTime = 0;
    this.festivalTimer = 0;
    this.festivalParticleTimer = 0;
    this.wellFedTimer = 0;
    this.wellFedSource = "none";
    this.mealTimer = 0;
    this.mealVillagerIndex = 0;
    this.toolWearTimer = 0;
    this.walkableComponents = null;
    this.walkableComponentsNavVersion = -1;
    this.selectedBuildingId = null;
    this.selectedVillagerId = null;
    this.completedMilestones.clear();
    this.milestoneCheckTimer = 0;
    this.undoStack = [];
  }

  public startNewIsland(config: IslandConfig): void {
    this.clearAllEntities();
    this.world.generateIsland(config);
    this.resources = { wood: 38, stone: 16, food: 20, tools: 1, planks: 2, bread: 0 };
    this.timeOfDay = "morning";
    this.season = "summer";
    this.autoSeason = false;
    this.world.setSeason(this.season);
    this.setupStarterVillage();
    this.evaluateMilestones(true);
    this.navVersion++;
    this.onIslandChanged?.();
    this.onAtmosphereChanged?.(this.timeOfDay, this.season);
    this.onStateChanged?.();
  }

  public resetToStarterVillage(): void {
    this.startNewIsland(this.world.config);
  }

  public loadSaveData(data: VillageSaveData): void {
    this.clearAllEntities();
    this.world.generateIsland({
      seed: data.seed ?? DEFAULT_ISLAND_CONFIG.seed,
      archetype: data.archetype ?? DEFAULT_ISLAND_CONFIG.archetype,
      biome: data.biome ?? DEFAULT_ISLAND_CONFIG.biome,
    });

    this.resources = { ...data.resources };
    this.timeOfDay = data.timeOfDay;
    this.season = data.season;
    this.autoSeason = data.autoSeason;
    this.world.setSeason(this.season);

    // Reset all land tiles to plain grass before applying saved overrides.
    // For diff-compressed saves, keep the deterministic seed baseline props and apply only diffs;
    // for legacy v1 full saves, clear baseline props first when propOverrides is non-empty.
    const isDiffPropMode = data.propOverridesMode === "diff";
    for (let gz = 0; gz < MAP_SIZE; gz++) {
      for (let gx = 0; gx < MAP_SIZE; gx++) {
        const t = this.world.getTile(gx, gz);
        if (!t || t.terrain === "water" || t.terrain === "sand" || t.hasSteps) continue;
        if (t.terrain !== "grass") {
          this.world.setTileTerrain(gx, gz, "grass");
        }
        if (!isDiffPropMode && data.propOverrides.length > 0 && t.prop !== null) {
          this.world.setTileProp(gx, gz, null);
        }
      }
    }

    for (const ov of data.terrainOverrides) {
      const t = this.world.getTile(ov.gx, ov.gz);
      if (!t || t.terrain === "water" || t.terrain === "sand" || t.hasSteps) continue;
      this.world.setTileTerrain(ov.gx, ov.gz, ov.terrain);
      if (ov.terrain === "farm") {
        if (typeof ov.cropStage === "number") {
          t.cropStage = ov.cropStage;
          this.uploadCropVisual(t, true);
        } else {
          this.lastUploadedCropStage.set(t, t.cropStage);
        }
        this.trackFarmTile(t);
      }
    }

    for (const po of data.propOverrides) {
      const t = this.world.getTile(po.gx, po.gz);
      if (!t || t.terrain === "water") continue;
      this.world.setTileProp(po.gx, po.gz, po.prop);
      if (po.prop === "stump") {
        this.regrowingStumps.add(t);
      }
    }

    const buildingByCoord = new Map<string, BuildingInstance>();
    for (const sb of data.buildings) {
      const inst = this.spawnBuilding(sb.kind, sb.gx, sb.gz, sb.rotation, sb.constructed, true);
      inst.buildProgress = sb.buildProgress;
      inst.level = sb.level;
      syncBuildingUpgradeVisuals(inst);
      buildingByCoord.set(`${sb.gx},${sb.gz}`, inst);
    }

    // Restore saved villagers with their exact names & traits
    for (const sv of data.villagers) {
      const home = buildingByCoord.get(`${sv.homeGx},${sv.homeGz}`);
      if (!home || !home.constructed || home.workerId) continue;
      const id = `v_${this.nextId++}`;
      const { group, toolMesh } = this.assets.createVillagerMesh(sv.job);
      const spawnTile = this.findWalkableAdjacentTile(home.gx, home.gz) ?? {
        gx: home.gx,
        gz: home.gz,
      };
      const spawnPos = this.world.gridToWorld(spawnTile.gx, spawnTile.gz);
      const tileElev = this.world.getTile(spawnTile.gx, spawnTile.gz)?.elevation ?? 0;
      group.position.set(spawnPos.x, tileElev, spawnPos.z);
      group.userData = { villagerId: id };
      this.scene.add(group);

      const villager: VillagerInstance = {
        id,
        name: sv.name,
        trait: sv.trait,
        job: sv.job,
        homeBuildingId: home.id,
        x: spawnPos.x,
        z: spawnPos.z,
        targetX: spawnPos.x,
        targetZ: spawnPos.z,
        path: [],
        pathNavVersion: this.navVersion,
        state: "idle",
        taskKind: "work",
        socialHubId: null,
        pathBlocked: false,
        sepX: 0,
        sepZ: 0,
        statusText: `Ready as ${JOB_META[sv.job].label}`,
        workTimer: 0,
        targetTile: null,
        targetBuildingId: null,
        carrying: null,
        carryingAmount: 0,
        mesh: group,
        toolMesh,
        carryMesh: null,
        lastCarryKey: null,
        walkPhase: Math.random() * 6.28,
        chatCooldown: 5 + Math.random() * 6,
        waitEmoteTimer: 3 + Math.random() * 4,
      };
      home.workerId = id;
      this.villagers.push(villager);
      this.villagersById.set(id, villager);
    }

    // Fill any constructed workplaces that still need a worker and have housing
    for (const b of this.buildings) {
      if (b.constructed && !b.workerId) {
        this.tryAssignWorker(b);
      }
    }

    if (data.completedMilestones) {
      for (const id of data.completedMilestones) {
        if (VALID_MILESTONE_IDS.has(id)) {
          this.completedMilestones.add(id);
        }
      }
    }
    this.evaluateMilestones(true);

    this.syncWaterPilings();
    this.navVersion++;
    this.onIslandChanged?.();
    this.onAtmosphereChanged?.(this.timeOfDay, this.season);
    this.onStateChanged?.();
  }
}
