import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import {
  buildProceduralLandmarkTemplate,
  PROCEDURAL_LANDMARK_KINDS,
  type ProceduralLandmarkKind,
} from "./landmarks.ts";
import { JOB_META, type BuildingKind, type VillagerJob } from "./types.ts";

export type AssetKey =
  | BuildingKind
  | "windmill_base"
  | "windmill_blades"
  | "scaffold"
  | "villager"
  | "tree_pine"
  | "tree_oak"
  | "rock_cluster"
  | "stump"
  | "grass_patch"
  | "wheat_patch"
  | "path_stones";

type GlbAssetKey = Exclude<AssetKey, ProceduralLandmarkKind>;

const ASSET_PATHS: Record<GlbAssetKey, string> = {
  town_hall: "assets/models/town_hall.glb",
  cottage: "assets/models/cottage.glb",
  lumber_hut: "assets/models/lumber_hut.glb",
  farmhouse: "assets/models/farmhouse.glb",
  fishing_dock: "assets/models/fishing_dock.glb",
  smithy: "assets/models/smithy.glb",
  builder_yard: "assets/models/builder_yard.glb",
  well: "assets/models/well.glb",
  windmill: "assets/models/windmill_base.glb",
  windmill_base: "assets/models/windmill_base.glb",
  windmill_blades: "assets/models/windmill_blades.glb",
  bakery: "assets/models/bakery.glb",
  sawmill: "assets/models/sawmill.glb",
  quarry: "assets/models/quarry.glb",
  tavern: "assets/models/tavern.glb",
  bridge: "assets/models/bridge.glb",
  wood_fence: "assets/kit/wood_fence.glb",
  stone_wall: "assets/models/stone_wall.glb",
  lantern: "assets/models/lantern.glb",
  flower_box: "assets/models/flower_box.glb",
  bench: "assets/models/bench.glb",
  scaffold: "assets/models/scaffold.glb",
  villager: "assets/models/villager.glb",
  tree_pine: "assets/kit/tree_pine.glb",
  tree_oak: "assets/kit/tree_oak.glb",
  rock_cluster: "assets/kit/rock_cluster.glb",
  stump: "assets/kit/stump.glb",
  grass_patch: "assets/kit/grass_patch.glb",
  wheat_patch: "assets/kit/wheat_patch.glb",
  path_stones: "assets/kit/path_stones.glb",
};

export class AssetLibrary {
  private templates = new Map<AssetKey, THREE.Group>();
  private loader = new GLTFLoader();

  // Shared cached geometries & materials for villager hats, tools, and tunics
  private hatMaterials = new Map<VillagerJob, THREE.MeshStandardMaterial>();
  private tunicMaterials = new Map<VillagerJob, THREE.MeshStandardMaterial>();
  private sharedWoodMat = new THREE.MeshStandardMaterial({
    color: 0x6d4728,
    roughness: 0.85,
    flatShading: true,
  });
  private sharedIronMat = new THREE.MeshStandardMaterial({
    color: 0x5c6470,
    roughness: 0.4,
    metalness: 0.8,
    flatShading: true,
  });
  private villagerGeos = {
    farmerBrim: new THREE.CylinderGeometry(0.24, 0.25, 0.04, 8),
    farmerCrown: new THREE.CylinderGeometry(0.11, 0.14, 0.11, 8),
    bakerBand: new THREE.CylinderGeometry(0.14, 0.15, 0.1, 8),
    bakerPuff: new THREE.SphereGeometry(0.15, 8, 6),
    hardCap: new THREE.SphereGeometry(0.165, 8, 6, 0, Math.PI * 2, 0, Math.PI * 0.55),
    beanie: new THREE.ConeGeometry(0.15, 0.2, 7),
    axeHandle: new THREE.CylinderGeometry(0.02, 0.02, 0.42, 5),
    axeBlade: new THREE.BoxGeometry(0.14, 0.1, 0.04),
    hammerHandle: new THREE.CylinderGeometry(0.02, 0.02, 0.34, 5),
    hammerHead: new THREE.BoxGeometry(0.15, 0.07, 0.07),
    pickHead: new THREE.BoxGeometry(0.22, 0.07, 0.07),
    peelHandle: new THREE.CylinderGeometry(0.018, 0.018, 0.44, 5),
    peelPaddle: new THREE.BoxGeometry(0.16, 0.16, 0.025),
    fishingRod: new THREE.CylinderGeometry(0.012, 0.018, 0.75, 5),
    hoeHandle: new THREE.CylinderGeometry(0.018, 0.018, 0.5, 5),
    hoeProngs: new THREE.BoxGeometry(0.14, 0.04, 0.04),
  };

  public async loadAll(onProgress?: (loaded: number, total: number) => void): Promise<void> {
    const base = import.meta.env.BASE_URL;
    const entries = Object.entries(ASSET_PATHS) as [AssetKey, string][];

    // Deduplicate fetches by path so aliased keys (e.g. windmill & windmill_base) only load once
    const keysByPath = new Map<string, AssetKey[]>();
    for (const [key, path] of entries) {
      const list = keysByPath.get(path);
      if (list) list.push(key);
      else keysByPath.set(path, [key]);
    }

    const total = keysByPath.size;
    let loaded = 0;
    onProgress?.(0, total);

    await Promise.all(
      Array.from(keysByPath.entries()).map(async ([path, keys]) => {
        const gltf = await this.loader.loadAsync(`${base}${path}`);
        const root = gltf.scene;
        root.traverse((child) => {
          if (child instanceof THREE.Mesh) {
            child.castShadow = true;
            child.receiveShadow = true;
          }
        });
        for (const key of keys) {
          this.templates.set(key, root);
        }
        loaded += 1;
        onProgress?.(loaded, total);
      }),
    );
    // Register procedural landmark templates (no external GLB required)
    for (const landmarkKind of PROCEDURAL_LANDMARK_KINDS) {
      this.templates.set(landmarkKind, buildProceduralLandmarkTemplate(landmarkKind));
    }
  }

  public clone(key: AssetKey): THREE.Group {
    let tpl = this.templates.get(key);
    if (!tpl && PROCEDURAL_LANDMARK_KINDS.has(key as ProceduralLandmarkKind)) {
      tpl = buildProceduralLandmarkTemplate(key as ProceduralLandmarkKind);
      this.templates.set(key, tpl);
    }
    if (!tpl) {
      throw new Error(`Asset not loaded: ${key}`);
    }
    return tpl.clone(true);
  }

  private getHatMaterial(job: VillagerJob): THREE.MeshStandardMaterial {
    let mat = this.hatMaterials.get(job);
    if (!mat) {
      mat = new THREE.MeshStandardMaterial({
        color: JOB_META[job].hatColor,
        roughness: 0.85,
        flatShading: true,
      });
      this.hatMaterials.set(job, mat);
    }
    return mat;
  }

  private getTunicMaterial(
    job: VillagerJob,
    baseMat: THREE.MeshStandardMaterial,
  ): THREE.MeshStandardMaterial {
    let mat = this.tunicMaterials.get(job);
    if (!mat) {
      mat = baseMat.clone();
      mat.color.setHex(JOB_META[job].tunicColor);
      this.tunicMaterials.set(job, mat);
    }
    return mat;
  }

  /**
   * Builds a job-styled villager from the Blender villager.glb plus a cozy job hat & tool.
   */
  public createVillagerMesh(job: VillagerJob): {
    group: THREE.Group;
    toolMesh: THREE.Object3D;
  } {
    const group = new THREE.Group();
    const body = this.clone("villager");

    // Tint tunic material per job using shared cached material
    body.traverse((child) => {
      if (child instanceof THREE.Mesh && child.name.toLowerCase().includes("tunic")) {
        child.material = this.getTunicMaterial(job, child.material as THREE.MeshStandardMaterial);
      }
    });
    group.add(body);

    // Job-specific hat (shared cached geometry & material)
    const hatMat = this.getHatMaterial(job);
    const geos = this.villagerGeos;
    if (job === "farmer") {
      // Wide straw hat
      const brim = new THREE.Mesh(geos.farmerBrim, hatMat);
      brim.position.set(0, 0.65, 0);
      brim.castShadow = true;
      const crown = new THREE.Mesh(geos.farmerCrown, hatMat);
      crown.position.set(0, 0.71, 0);
      crown.castShadow = true;
      group.add(brim, crown);
    } else if (job === "baker") {
      // Puffy white chef toque
      const band = new THREE.Mesh(geos.bakerBand, hatMat);
      band.position.set(0, 0.66, 0);
      band.castShadow = true;
      const puff = new THREE.Mesh(geos.bakerPuff, hatMat);
      puff.position.set(0, 0.77, 0);
      puff.castShadow = true;
      group.add(band, puff);
    } else if (job === "builder" || job === "miner") {
      // Rounded hard-cap
      const cap = new THREE.Mesh(geos.hardCap, hatMat);
      cap.position.set(0, 0.56, 0);
      cap.castShadow = true;
      group.add(cap);
    } else {
      // Cozy beanie / cap
      const cap = new THREE.Mesh(geos.beanie, hatMat);
      cap.position.set(0, 0.72, 0);
      cap.castShadow = true;
      group.add(cap);
    }

    // Job-specific handheld tool (shared cached geometry & material)
    const toolPivot = new THREE.Group();
    toolPivot.position.set(0.2, 0.32, 0.06);
    const woodMat = this.sharedWoodMat;
    const ironMat = this.sharedIronMat;

    if (job === "lumberjack" || job === "sawyer") {
      const handle = new THREE.Mesh(geos.axeHandle, woodMat);
      handle.position.y = 0.12;
      const blade = new THREE.Mesh(geos.axeBlade, ironMat);
      blade.position.set(0.05, 0.28, 0);
      toolPivot.add(handle, blade);
    } else if (job === "builder" || job === "smith" || job === "miner") {
      const handle = new THREE.Mesh(geos.hammerHandle, woodMat);
      handle.position.y = 0.1;
      const head = new THREE.Mesh(job === "miner" ? geos.pickHead : geos.hammerHead, ironMat);
      head.position.set(0, 0.26, 0);
      toolPivot.add(handle, head);
    } else if (job === "baker") {
      // Wooden baker's peel paddle
      const handle = new THREE.Mesh(geos.peelHandle, woodMat);
      handle.position.y = 0.14;
      const paddle = new THREE.Mesh(geos.peelPaddle, woodMat);
      paddle.position.set(0, 0.36, 0);
      toolPivot.add(handle, paddle);
    } else if (job === "fisherman") {
      const rod = new THREE.Mesh(geos.fishingRod, woodMat);
      rod.position.set(0, 0.28, 0.22);
      rod.rotation.x = 0.65;
      toolPivot.add(rod);
    } else {
      // Farmer's pitchfork / hoe
      const handle = new THREE.Mesh(geos.hoeHandle, woodMat);
      handle.position.y = 0.15;
      const prongs = new THREE.Mesh(geos.hoeProngs, ironMat);
      prongs.position.set(0, 0.38, 0);
      toolPivot.add(handle, prongs);
    }

    group.add(toolPivot);
    return { group, toolMesh: toolPivot };
  }
}
