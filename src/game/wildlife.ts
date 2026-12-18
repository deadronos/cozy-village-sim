import * as THREE from "three";
import type { Season, TimeOfDay } from "./types.ts";
import type { IslandWorld } from "./world.ts";

interface ButterflyEntity {
  group: THREE.Group;
  wingL: THREE.Mesh;
  wingR: THREE.Mesh;
  anchorX: number;
  anchorY: number;
  anchorZ: number;
  radius: number;
  speed: number;
  phase: number;
  flapSpeed: number;
}

interface SeagullEntity {
  group: THREE.Group;
  wingL: THREE.Group;
  wingR: THREE.Group;
  orbitRadiusX: number;
  orbitRadiusZ: number;
  baseY: number;
  angularSpeed: number;
  phase: number;
  direction: 1 | -1;
}

interface SailboatEntity {
  group: THREE.Group;
  sail: THREE.Mesh;
  pennant: THREE.Mesh;
  cabinGlowMat: THREE.MeshStandardMaterial;
  orbitRadiusX: number;
  orbitRadiusZ: number;
  angularSpeed: number;
  phase: number;
  direction: 1 | -1;
}

const BUTTERFLY_COUNT = 12;
const SEAGULL_COUNT = 5;
const SAILBOAT_COUNT = 2;

const BUTTERFLY_COLORS = [0xffe066, 0xff9ec7, 0x8be2ff, 0xf7b267, 0xd4a5ff] as const;

/**
 * Lightweight, pooled ambient island wildlife compatible with both WebGPU and WebGL2:
 * - Meadow butterflies fluttering over flowers & grass in Spring/Summer
 * - Circling coastal seagulls soaring above the island shoreline
 * - Two gentle distant sailboats cruising the outer ocean
 */
export class WildlifeSystem {
  public readonly group = new THREE.Group();
  private butterflies: ButterflyEntity[] = [];
  private seagulls: SeagullEntity[] = [];
  private sailboats: SailboatEntity[] = [];

  private season: Season = "summer";
  private timeOfDay: TimeOfDay = "morning";
  private butterflyBlend = 1;
  private gullBlend = 1;

  constructor(scene: THREE.Scene, world: IslandWorld) {
    this.group.name = "ambient_wildlife";
    scene.add(this.group);

    this.initButterflies();
    this.initSeagulls();
    this.initSailboats();
    this.refreshForWorld(world);
  }

  private initButterflies(): void {
    const wingGeo = new THREE.PlaneGeometry(0.14, 0.18);
    // Offset so wing pivots cleanly at the butterfly's body centerline
    wingGeo.translate(0.07, 0, 0);
    const wingGeoR = new THREE.PlaneGeometry(0.14, 0.18);
    wingGeoR.translate(-0.07, 0, 0);

    const wingMaterials = BUTTERFLY_COLORS.map(
      (color) =>
        new THREE.MeshBasicMaterial({
          color,
          side: THREE.DoubleSide,
        }),
    );

    for (let i = 0; i < BUTTERFLY_COUNT; i++) {
      const mat = wingMaterials[i % wingMaterials.length]!;
      const group = new THREE.Group();

      const wingL = new THREE.Mesh(wingGeo, mat);
      wingL.rotation.x = -Math.PI / 2;
      const wingR = new THREE.Mesh(wingGeoR, mat);
      wingR.rotation.x = -Math.PI / 2;

      group.add(wingL, wingR);
      this.group.add(group);

      this.butterflies.push({
        group,
        wingL,
        wingR,
        anchorX: 0,
        anchorY: 0.6,
        anchorZ: 0,
        radius: 1.1 + (i % 4) * 0.42,
        speed: 0.65 + (i % 5) * 0.14,
        phase: i * 1.618,
        flapSpeed: 13 + (i % 3) * 2.5,
      });
    }
  }

  private initSeagulls(): void {
    const bodyGeo = new THREE.ConeGeometry(0.08, 0.42, 5);
    bodyGeo.rotateX(Math.PI / 2);
    const wingGeo = new THREE.BoxGeometry(0.46, 0.025, 0.14);
    wingGeo.translate(0.23, 0, 0);
    const tipGeo = new THREE.BoxGeometry(0.14, 0.024, 0.1);
    tipGeo.translate(0.5, 0, -0.02);

    const whiteMat = new THREE.MeshStandardMaterial({
      color: 0xfaf8f2,
      roughness: 0.85,
      flatShading: true,
    });
    const tipMat = new THREE.MeshStandardMaterial({
      color: 0x3b4450,
      roughness: 0.85,
      flatShading: true,
    });

    for (let i = 0; i < SEAGULL_COUNT; i++) {
      const group = new THREE.Group();

      const body = new THREE.Mesh(bodyGeo, whiteMat);
      group.add(body);

      const wingL = new THREE.Group();
      wingL.add(new THREE.Mesh(wingGeo, whiteMat), new THREE.Mesh(tipGeo, tipMat));
      group.add(wingL);

      const wingR = new THREE.Group();
      wingR.scale.x = -1;
      wingR.add(new THREE.Mesh(wingGeo, whiteMat), new THREE.Mesh(tipGeo, tipMat));
      group.add(wingR);

      this.group.add(group);

      this.seagulls.push({
        group,
        wingL,
        wingR,
        orbitRadiusX: 14 + (i % 3) * 4.5,
        orbitRadiusZ: 12.5 + ((i + 1) % 3) * 4.2,
        baseY: 7.4 + (i % 4) * 1.15,
        angularSpeed: 0.16 + (i % 3) * 0.035,
        phase: (i / SEAGULL_COUNT) * Math.PI * 2,
        direction: i % 2 === 0 ? 1 : -1,
      });
    }
  }

  private initSailboats(): void {
    const hullMat = new THREE.MeshStandardMaterial({
      color: 0x7c4f2b,
      roughness: 0.86,
      flatShading: true,
    });
    const trimMat = new THREE.MeshStandardMaterial({
      color: 0xf4ead8,
      roughness: 0.82,
      flatShading: true,
    });
    const mastMat = new THREE.MeshStandardMaterial({
      color: 0x5c3a1e,
      roughness: 0.88,
      flatShading: true,
    });
    const sailColors = [0xfcf6e8, 0xf2d9b6] as const;
    const pennantColors = [0xd14b42, 0x3b7aa8] as const;

    const hullGeo = new THREE.BoxGeometry(0.95, 0.36, 2.25);
    const bowGeo = new THREE.ConeGeometry(0.48, 0.72, 4);
    bowGeo.rotateX(Math.PI / 2);
    bowGeo.rotateZ(Math.PI / 4);
    const deckGeo = new THREE.BoxGeometry(0.84, 0.08, 2.05);
    const cabinGeo = new THREE.BoxGeometry(0.56, 0.28, 0.72);
    const mastGeo = new THREE.CylinderGeometry(0.035, 0.048, 2.25, 6);
    const sailGeo = new THREE.ConeGeometry(0.85, 1.85, 3);
    const pennantGeo = new THREE.BoxGeometry(0.03, 0.12, 0.32);

    for (let i = 0; i < SAILBOAT_COUNT; i++) {
      const group = new THREE.Group();

      const hull = new THREE.Mesh(hullGeo, hullMat);
      hull.position.y = 0.08;
      group.add(hull);

      const bow = new THREE.Mesh(bowGeo, hullMat);
      bow.position.set(0, 0.1, 1.44);
      group.add(bow);

      const deck = new THREE.Mesh(deckGeo, trimMat);
      deck.position.y = 0.28;
      group.add(deck);

      const cabinGlowMat = new THREE.MeshStandardMaterial({
        color: 0xf5e3be,
        roughness: 0.5,
        emissive: 0xffc65c,
        emissiveIntensity: 0.1,
        flatShading: true,
      });
      const cabin = new THREE.Mesh(cabinGeo, cabinGlowMat);
      cabin.position.set(0, 0.44, -0.35);
      group.add(cabin);

      const mast = new THREE.Mesh(mastGeo, mastMat);
      mast.position.set(0, 1.38, 0.18);
      group.add(mast);

      const sailMat = new THREE.MeshStandardMaterial({
        color: sailColors[i % sailColors.length]!,
        roughness: 0.85,
        flatShading: true,
      });
      const sail = new THREE.Mesh(sailGeo, sailMat);
      sail.scale.set(0.18, 1.0, 0.92);
      sail.position.set(0.05, 1.42, 0.36);
      group.add(sail);

      const pennantMat = new THREE.MeshStandardMaterial({
        color: pennantColors[i % pennantColors.length]!,
        roughness: 0.78,
        flatShading: true,
      });
      const pennant = new THREE.Mesh(pennantGeo, pennantMat);
      pennant.position.set(0, 2.45, 0.02);
      group.add(pennant);

      group.traverse((child) => {
        if (child instanceof THREE.Mesh) {
          child.castShadow = true;
          child.receiveShadow = true;
        }
      });

      this.group.add(group);

      this.sailboats.push({
        group,
        sail,
        pennant,
        cabinGlowMat,
        orbitRadiusX: i === 0 ? 31 : 37,
        orbitRadiusZ: i === 0 ? 29 : 34,
        angularSpeed: i === 0 ? 0.048 : 0.036,
        phase: i === 0 ? 0.6 : 3.9,
        direction: i === 0 ? 1 : -1,
      });
    }
  }

  /**
   * Re-anchors butterflies to lush meadow/grass tiles whenever a new island is generated.
   */
  public refreshForWorld(world: IslandWorld): void {
    const meadowSpots: Array<{ x: number; y: number; z: number }> = [];
    const grassSpots: Array<{ x: number; y: number; z: number }> = [];

    for (const row of world.tiles) {
      for (const tile of row) {
        if (tile.terrain === "meadow") {
          const pos = world.gridToWorld(tile.gx, tile.gz);
          meadowSpots.push({ x: pos.x, y: tile.elevation, z: pos.z });
        } else if (tile.terrain === "grass" && !tile.prop) {
          const pos = world.gridToWorld(tile.gx, tile.gz);
          grassSpots.push({ x: pos.x, y: tile.elevation, z: pos.z });
        }
      }
    }

    const pool = meadowSpots.length >= 4 ? meadowSpots : [...meadowSpots, ...grassSpots];
    for (let i = 0; i < this.butterflies.length; i++) {
      const bf = this.butterflies[i]!;
      const spot =
        pool.length > 0
          ? pool[(i * 7 + 3) % pool.length]!
          : { x: (i - 6) * 1.4, y: 0.2, z: ((i % 3) - 1) * 2.2 };
      bf.anchorX = spot.x;
      bf.anchorY = spot.y + 0.65 + (i % 3) * 0.22;
      bf.anchorZ = spot.z;
    }
  }

  public setAtmosphere(tod: TimeOfDay, season: Season): void {
    this.timeOfDay = tod;
    this.season = season;
  }

  public update(dt: number, elapsed: number): void {
    const blend = 1 - Math.exp(-dt * 2.8);

    // Butterflies appear in Spring & Summer during Morning / Golden Hour
    const wantButterflies =
      (this.season === "spring" || this.season === "summer") && this.timeOfDay !== "dusk" ? 1 : 0;
    this.butterflyBlend = THREE.MathUtils.lerp(this.butterflyBlend, wantButterflies, blend);

    const showButterflies = this.butterflyBlend > 0.03;
    for (const bf of this.butterflies) {
      bf.group.visible = showButterflies;
      if (!showButterflies) continue;

      const t = elapsed * bf.speed + bf.phase;
      const nx = bf.anchorX + Math.sin(t) * bf.radius;
      const nz = bf.anchorZ + Math.sin(t * 2) * bf.radius * 0.55;
      const ny = bf.anchorY + Math.sin(t * 2.7 + bf.phase) * 0.24;

      const dx = Math.cos(t) * bf.radius * bf.speed;
      const dz = Math.cos(t * 2) * 2 * bf.radius * 0.55 * bf.speed;

      bf.group.position.set(nx, ny, nz);
      bf.group.rotation.y = Math.atan2(dx, dz);
      bf.group.scale.setScalar(this.butterflyBlend);

      const flap = Math.sin(elapsed * bf.flapSpeed + bf.phase) * 0.95;
      bf.wingL.rotation.y = flap;
      bf.wingR.rotation.y = -flap;
    }

    // Seagulls soar primarily during daytime; settle down at dusk
    const wantGulls = this.timeOfDay === "dusk" ? 0.25 : 1;
    this.gullBlend = THREE.MathUtils.lerp(this.gullBlend, wantGulls, blend);
    for (const gull of this.seagulls) {
      const angle = elapsed * gull.angularSpeed * gull.direction + gull.phase;
      const x = Math.cos(angle) * gull.orbitRadiusX;
      const z = Math.sin(angle) * gull.orbitRadiusZ;
      const y = gull.baseY + Math.sin(elapsed * 0.7 + gull.phase) * 0.65;

      const vx = -Math.sin(angle) * gull.orbitRadiusX * gull.direction;
      const vz = Math.cos(angle) * gull.orbitRadiusZ * gull.direction;

      gull.group.position.set(x, y, z);
      gull.group.rotation.y = Math.atan2(vx, vz);
      // Gentle banking tilt into the circular orbit
      gull.group.rotation.z = -0.18 * gull.direction;
      gull.group.scale.setScalar(0.85 * this.gullBlend + 0.15);

      // Alternate graceful gliding and slow wingbeats
      const glideCycle = Math.sin(elapsed * 0.55 + gull.phase);
      const flapAmp = glideCycle > 0.15 ? 0.55 : 0.1;
      const flap = Math.sin(elapsed * 5.8 + gull.phase) * flapAmp + 0.12;
      gull.wingL.rotation.z = flap;
      gull.wingR.rotation.z = -flap;
    }

    // Distant sailboats cruising the outer ocean
    const cabinGlowTarget =
      this.timeOfDay === "dusk" ? 1.15 : this.timeOfDay === "golden" ? 0.35 : 0.05;
    for (const boat of this.sailboats) {
      const angle = elapsed * boat.angularSpeed * boat.direction + boat.phase;
      const x = Math.cos(angle) * boat.orbitRadiusX;
      const z = Math.sin(angle) * boat.orbitRadiusZ;
      const bobY = -0.34 + Math.sin(elapsed * 1.45 + boat.phase) * 0.07;

      const vx = -Math.sin(angle) * boat.orbitRadiusX * boat.direction;
      const vz = Math.cos(angle) * boat.orbitRadiusZ * boat.direction;

      boat.group.position.set(x, bobY, z);
      boat.group.rotation.y = Math.atan2(vx, vz);
      boat.group.rotation.z = Math.sin(elapsed * 1.1 + boat.phase) * 0.065;
      boat.group.rotation.x = Math.cos(elapsed * 1.35 + boat.phase) * 0.035;

      boat.sail.rotation.y = Math.sin(elapsed * 0.8 + boat.phase) * 0.12;
      boat.pennant.rotation.y = Math.sin(elapsed * 4.2 + boat.phase) * 0.25;
      boat.cabinGlowMat.emissiveIntensity = THREE.MathUtils.lerp(
        boat.cabinGlowMat.emissiveIntensity,
        cabinGlowTarget,
        blend,
      );
    }
  }
}
