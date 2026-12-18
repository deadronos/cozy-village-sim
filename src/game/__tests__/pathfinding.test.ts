import { describe, expect, it } from "vitest";
import {
  canTraverseStep,
  computeWalkableComponents,
  findGridPath,
  getReachableComponentsFrom,
  isTileReachableFromComponents,
} from "../pathfinding.ts";
import { MAP_SIZE, TILE_SIZE, type GridTile, type TerrainType } from "../types.ts";
import type { IslandWorld } from "../world.ts";

function createMockWorld(
  configure?: (tiles: GridTile[][]) => void,
  defaultTerrain: TerrainType = "grass",
): IslandWorld {
  const tiles: GridTile[][] = [];
  for (let gz = 0; gz < MAP_SIZE; gz++) {
    const row: GridTile[] = [];
    for (let gx = 0; gx < MAP_SIZE; gx++) {
      row.push({
        gx,
        gz,
        terrain: defaultTerrain,
        elevation: defaultTerrain === "water" ? -0.3 : 0,
        prop: null,
        cropStage: 0,
        buildingId: null,
        hasBridge: false,
        isRiver: false,
        hasSteps: false,
        stepRotation: 0,
        regrowTimer: 0,
      });
    }
    tiles.push(row);
  }
  configure?.(tiles);

  const mockWorld = {
    tiles,
    getTile(gx: number, gz: number): GridTile | null {
      if (gx < 0 || gx >= MAP_SIZE || gz < 0 || gz >= MAP_SIZE) return null;
      return tiles[gz]?.[gx] ?? null;
    },
    gridToWorld(gx: number, gz: number): { x: number; z: number } {
      const half = (MAP_SIZE - 1) / 2;
      return { x: (gx - half) * TILE_SIZE, z: (gz - half) * TILE_SIZE };
    },
  };

  return mockWorld as unknown as IslandWorld;
}

describe("pathfinding", () => {
  it("traverses wooden bridges across water and blocks water without a bridge", () => {
    const worldNoBridge = createMockWorld((tiles) => {
      // Vertical river separating x < 10 from x > 10
      for (let gz = 0; gz < MAP_SIZE; gz++) {
        tiles[gz]![10]!.terrain = "water";
        tiles[gz]![10]!.elevation = -0.3;
      }
    });

    expect(findGridPath(worldNoBridge, 8, 10, 12, 10)).toBeNull();

    const worldWithBridge = createMockWorld((tiles) => {
      for (let gz = 0; gz < MAP_SIZE; gz++) {
        tiles[gz]![10]!.terrain = "water";
        tiles[gz]![10]!.elevation = -0.3;
      }
      tiles[10]![10]!.hasBridge = true;
    });

    const path = findGridPath(worldWithBridge, 8, 10, 12, 10);
    expect(path).not.toBeNull();
    expect(path!.some((step) => step.gx === 10 && step.gz === 10)).toBe(true);
    expect(path![path!.length - 1]).toEqual({ gx: 12, gz: 10 });
  });

  it("enforces stone steps for elevation transitions above 0.25 and blocks diagonal step climbing", () => {
    const cliffWorld = createMockWorld((tiles) => {
      // Elevated plateau for gx >= 10
      for (let gz = 0; gz < MAP_SIZE; gz++) {
        for (let gx = 10; gx < MAP_SIZE; gx++) {
          tiles[gz]![gx]!.elevation = 0.45;
        }
      }
    });

    // Without stone steps, cliff is unreachable
    expect(findGridPath(cliffWorld, 8, 10, 12, 10)).toBeNull();
    expect(canTraverseStep(cliffWorld.getTile(9, 10)!, cliffWorld.getTile(10, 10)!, false)).toBe(
      false,
    );

    // Add stone steps at (10, 10)
    cliffWorld.getTile(10, 10)!.hasSteps = true;
    cliffWorld.getTile(10, 10)!.terrain = "path";

    // Cardinal transition onto steps is allowed, diagonal is still forbidden
    expect(canTraverseStep(cliffWorld.getTile(9, 10)!, cliffWorld.getTile(10, 10)!, false)).toBe(
      true,
    );
    expect(canTraverseStep(cliffWorld.getTile(9, 9)!, cliffWorld.getTile(10, 10)!, true)).toBe(
      false,
    );

    const path = findGridPath(cliffWorld, 8, 8, 12, 12);
    expect(path).not.toBeNull();
    // Must funnel cardinally through (9,10) -> (10,10)
    const stepIdx = path!.findIndex((p) => p.gx === 10 && p.gz === 10);
    expect(stepIdx).toBeGreaterThan(0);
    expect(path![stepIdx - 1]).toEqual({ gx: 9, gz: 10 });
  });

  it("prevents diagonal corner-cutting past water and buildings", () => {
    const world = createMockWorld((tiles) => {
      // Diagonal pinch: (10,10) is start, (11,11) is goal, (11,10) is water, (10,11) is a building
      tiles[10]![11]!.terrain = "water";
      tiles[10]![11]!.elevation = -0.3;
      tiles[11]![10]!.buildingId = "b_blocker";
    });

    const path = findGridPath(world, 10, 10, 11, 11);
    expect(path).not.toBeNull();
    // Must not step directly from (10,10) to (11,11) in 1 move
    expect(path!.length).toBeGreaterThan(1);
    expect(path![0]).not.toEqual({ gx: 11, gz: 11 });
  });

  it("returns null for out-of-bounds or walled-off unreachable goals", () => {
    const world = createMockWorld((tiles) => {
      // Surround (12, 12) with water
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dz === 0) continue;
          tiles[12 + dz]![12 + dx]!.terrain = "water";
          tiles[12 + dz]![12 + dx]!.elevation = -0.3;
        }
      }
    });

    expect(findGridPath(world, 5, 5, 12, 12)).toBeNull();
    expect(findGridPath(world, 5, 5, -1, 5)).toBeNull();
    expect(findGridPath(world, 5, 5, MAP_SIZE, 5)).toBeNull();
  });

  it("computes walkable connected components and supports goalAdjacent & allowGoalBuilding", () => {
    const world = createMockWorld((tiles) => {
      // Split map into West (gx < 10) and East (gx > 10) islands
      for (let gz = 0; gz < MAP_SIZE; gz++) {
        tiles[gz]![10]!.terrain = "water";
        tiles[gz]![10]!.elevation = -0.3;
      }
      // Place a building on West island at (6, 6) and East island at (15, 15)
      tiles[6]![6]!.buildingId = "b_west";
      tiles[15]![15]!.buildingId = "b_east";
    });

    const components = computeWalkableComponents(world);
    const westComps = getReachableComponentsFrom(world, components, 4, 4);
    expect(westComps.size).toBe(1);

    // Same island tile is reachable; east island tile is not
    expect(isTileReachableFromComponents(world, components, westComps, 7, 7)).toBe(true);
    expect(isTileReachableFromComponents(world, components, westComps, 14, 14)).toBe(false);

    // Building tile itself isn't directly walkable, but is reachable with goalAdjacent or allowGoalBuilding
    expect(isTileReachableFromComponents(world, components, westComps, 6, 6)).toBe(false);
    expect(
      isTileReachableFromComponents(world, components, westComps, 6, 6, { goalAdjacent: true }),
    ).toBe(true);
    expect(
      isTileReachableFromComponents(world, components, westComps, 6, 6, {
        allowGoalBuilding: true,
      }),
    ).toBe(true);

    // East island building remains unreachable even with goalAdjacent / allowGoalBuilding
    expect(
      isTileReachableFromComponents(world, components, westComps, 15, 15, { goalAdjacent: true }),
    ).toBe(false);
    expect(
      isTileReachableFromComponents(world, components, westComps, 15, 15, {
        allowGoalBuilding: true,
      }),
    ).toBe(false);

    // Villager standing on a building tile can still resolve adjacent walkable components
    const fromBuilding = getReachableComponentsFrom(world, components, 6, 6);
    expect(fromBuilding.size).toBe(1);
    expect(isTileReachableFromComponents(world, components, fromBuilding, 4, 4)).toBe(true);
  });
});
