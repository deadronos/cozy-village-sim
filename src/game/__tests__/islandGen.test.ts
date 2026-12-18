import { describe, expect, it } from "vitest";
import { generateIslandLayout, normalizeSeed, type IslandGenerationResult } from "../islandGen.ts";
import { computeWalkableComponents, getReachableComponentsFrom } from "../pathfinding.ts";
import {
  MAP_SIZE,
  type GridTile,
  type IslandArchetype,
  type IslandBiome,
  type IslandConfig,
} from "../types.ts";
import type { IslandWorld } from "../world.ts";

const ALL_ARCHETYPES: IslandArchetype[] = [
  "classic_cove",
  "archipelago",
  "river_valley",
  "highland_terrace",
];

const ALL_BIOMES: IslandBiome[] = ["meadow", "pine_fjord", "golden_coast", "blossom_isle"];

function layoutToMockWorld(layout: IslandGenerationResult): IslandWorld {
  const tiles: GridTile[][] = layout.tiles.map((row) =>
    row.map((cell) => ({
      gx: cell.gx,
      gz: cell.gz,
      terrain: cell.terrain,
      elevation: cell.elevation,
      prop: cell.prop,
      cropStage: 0,
      buildingId: null,
      hasBridge: false,
      isRiver: cell.isRiver,
      hasSteps: cell.hasSteps,
      stepRotation: cell.stepRotation,
      regrowTimer: 0,
    })),
  );

  for (const bridge of layout.starterBridges) {
    const t = tiles[bridge.gz]?.[bridge.gx];
    if (t) t.hasBridge = true;
  }

  return {
    tiles,
    getTile(gx: number, gz: number): GridTile | null {
      if (gx < 0 || gx >= MAP_SIZE || gz < 0 || gz >= MAP_SIZE) return null;
      return tiles[gz]?.[gx] ?? null;
    },
  } as unknown as IslandWorld;
}

describe("islandGen", () => {
  it("normalizes seeds consistently", () => {
    expect(normalizeSeed("  cozy   42  ")).toBe("COZY-42");
    expect(normalizeSeed("a".repeat(40))).toHaveLength(24);
    expect(normalizeSeed("   ")).toBe("MEADOW-42");
  });

  it("generates identical layouts deterministically for the same seed, archetype, and biome", () => {
    const config: IslandConfig = {
      seed: "HARBOR-99",
      archetype: "archipelago",
      biome: "blossom_isle",
    };
    const first = generateIslandLayout(config);
    const second = generateIslandLayout({ ...config });

    expect(first.townCenter).toEqual(second.townCenter);
    expect(first.starterBridges).toEqual(second.starterBridges);
    expect(first.starterFarms).toEqual(second.starterFarms);
    expect(first.tiles).toEqual(second.tiles);
  });

  it("produces distinct layouts for different seeds", () => {
    const a = generateIslandLayout({
      seed: "ALPHA-1",
      archetype: "classic_cove",
      biome: "meadow",
    });
    const b = generateIslandLayout({
      seed: "OMEGA-9",
      archetype: "classic_cove",
      biome: "meadow",
    });

    let diffCount = 0;
    for (let gz = 0; gz < MAP_SIZE; gz++) {
      for (let gx = 0; gx < MAP_SIZE; gx++) {
        const ta = a.tiles[gz]![gx]!;
        const tb = b.tiles[gz]![gx]!;
        if (ta.terrain !== tb.terrain || ta.prop !== tb.prop) {
          diffCount++;
        }
      }
    }
    expect(diffCount).toBeGreaterThan(20);
  });

  it.each(ALL_ARCHETYPES)(
    "generates valid townCenter, connected starter bridges, and reachable starter farms for archetype %s",
    (archetype) => {
      for (const biome of ALL_BIOMES) {
        const layout = generateIslandLayout({
          seed: `TEST-${archetype.toUpperCase()}`,
          archetype,
          biome,
        });

        expect(layout.tiles.length).toBe(MAP_SIZE);
        expect(layout.tiles[0]!.length).toBe(MAP_SIZE);

        // Valid townCenter on buildable non-water, non-sand land
        const { gx: tcx, gz: tcz } = layout.townCenter;
        expect(tcx).toBeGreaterThanOrEqual(2);
        expect(tcx).toBeLessThan(MAP_SIZE - 2);
        expect(tcz).toBeGreaterThanOrEqual(2);
        expect(tcz).toBeLessThan(MAP_SIZE - 2);

        const tcTile = layout.tiles[tcz]![tcx]!;
        expect(tcTile.terrain).not.toBe("water");
        expect(tcTile.terrain).not.toBe("sand");
        expect(tcTile.prop).toBeNull();

        // Starter bridges must sit over water tiles
        for (const br of layout.starterBridges) {
          const tile = layout.tiles[br.gz]?.[br.gx];
          expect(tile).toBeDefined();
          expect(tile!.terrain).toBe("water");
        }

        // Archipelago & River Valley should provide starter bridges
        if (archetype === "archipelago" || archetype === "river_valley") {
          expect(layout.starterBridges.length).toBeGreaterThan(0);
        }

        // Every starter farm and starter bridge must be walkable/reachable from townCenter
        const world = layoutToMockWorld(layout);
        const comps = computeWalkableComponents(world);
        const tcComps = getReachableComponentsFrom(world, comps, tcx, tcz);
        expect(tcComps.size).toBeGreaterThan(0);

        expect(layout.starterFarms.length).toBeGreaterThan(0);
        for (const farm of layout.starterFarms) {
          const farmTile = layout.tiles[farm.gz]![farm.gx]!;
          expect(farmTile.terrain).not.toBe("water");
          expect(farmTile.terrain).not.toBe("sand");
          expect(farmTile.prop).toBeNull();
          const farmComp = comps[farm.gz * MAP_SIZE + farm.gx]!;
          expect(tcComps.has(farmComp)).toBe(true);
        }

        for (const br of layout.starterBridges) {
          const brComp = comps[br.gz * MAP_SIZE + br.gx]!;
          expect(tcComps.has(brComp)).toBe(true);
        }
      }
    },
  );
});
