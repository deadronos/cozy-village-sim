import { MAP_SIZE, type GridTile } from "./types.ts";
import type { IslandWorld } from "./world.ts";

export interface GridCoord {
  gx: number;
  gz: number;
}

export interface WorldWaypoint {
  x: number;
  z: number;
}

export interface PathOptions {
  /**
   * When true, stop on an adjacent walkable tile next to the goal (e.g. approaching a building
   * or chopping a tree) rather than walking onto the goal tile itself.
   */
  goalAdjacent?: boolean;
  /**
   * Allow stepping onto the goal tile even if it has a building (e.g. fisherman walking onto dock).
   */
  allowGoalBuilding?: boolean;
}

/**
 * Lowest possible per-tile traversal cost (Cobble Paths / Bridges).
 * Used to keep the A* octile heuristic admissible.
 */
export const MIN_TILE_COST = 0.4;

const DIRS: readonly [number, number, number][] = [
  [1, 0, 1],
  [-1, 0, 1],
  [0, 1, 1],
  [0, -1, 1],
  [1, 1, Math.SQRT2],
  [1, -1, Math.SQRT2],
  [-1, 1, Math.SQRT2],
  [-1, -1, Math.SQRT2],
];

export function getWalkElevation(tile: GridTile): number {
  return tile.hasBridge ? 0.14 : tile.elevation;
}

export function canTraverseStep(
  fromTile: GridTile,
  toTile: GridTile,
  isDiagonal: boolean,
): boolean {
  const elevDiff = Math.abs(getWalkElevation(toTile) - getWalkElevation(fromTile));
  if (elevDiff <= 0.25) return true;
  if (isDiagonal) return false;
  return elevDiff <= 0.55 && (Boolean(fromTile.hasSteps) || Boolean(toTile.hasSteps));
}

/**
 * Returns the traversal cost multiplier for a grid tile, or `Infinity` if impassable.
 * Cobble Paths, Stone Steps, and Bridges are strongly preferred so villagers naturally follow roads.
 */
export function getTileMoveCost(
  tile: GridTile | null,
  isStart: boolean,
  isGoal: boolean,
  allowGoalBuilding: boolean,
): number {
  if (!tile) return Infinity;

  // Wooden bridges over water are strongly preferred just like Cobble Paths!
  if (tile.hasBridge) {
    return MIN_TILE_COST;
  }

  // Water is impassable without a bridge
  if (tile.terrain === "water") {
    return Infinity;
  }

  // Buildings block movement except when exiting the start tile or explicitly entering the goal
  if (tile.buildingId !== null && !isStart && !(isGoal && allowGoalBuilding)) {
    return Infinity;
  }

  let cost: number;
  switch (tile.terrain) {
    case "path":
      cost = MIN_TILE_COST; // Strongly preferred cobble road / stone steps
      break;
    case "grass":
      cost = 1.0;
      break;
    case "meadow":
      cost = 1.05;
      break;
    case "sand":
      cost = 1.15;
      break;
    case "farm":
      cost = 1.35; // Mildly avoid trampling crops unless heading there
      break;
    default:
      cost = 1.0;
  }

  // Villagers weave around dense trees and boulders when walking through forests
  if (tile.prop === "tree_pine" || tile.prop === "tree_oak" || tile.prop === "rock") {
    cost += 0.65;
  }

  return cost;
}

function octileHeuristic(ax: number, az: number, bx: number, bz: number): number {
  const dx = Math.abs(ax - bx);
  const dz = Math.abs(az - bz);
  const diag = Math.min(dx, dz);
  const straight = dx + dz - 2 * diag;
  return (diag * Math.SQRT2 + straight) * MIN_TILE_COST;
}

function coordKey(gx: number, gz: number): number {
  return gz * MAP_SIZE + gx;
}

export function isWalkableTile(tile: GridTile | null): boolean {
  return Number.isFinite(getTileMoveCost(tile, false, false, false));
}

/**
 * Flood-fills walkable tiles into connected component IDs (`-1` for impassable tiles)
 * using the exact same elevation/step and diagonal corner-cutting rules as A*.
 */
export function computeWalkableComponents(world: IslandWorld): Int32Array {
  const totalCells = MAP_SIZE * MAP_SIZE;
  const components = new Int32Array(totalCells);
  components.fill(-1);

  let nextCompId = 0;
  const queue: number[] = [];

  for (let gz = 0; gz < MAP_SIZE; gz++) {
    for (let gx = 0; gx < MAP_SIZE; gx++) {
      const startKey = coordKey(gx, gz);
      if (components[startKey] !== -1) continue;
      const startTile = world.getTile(gx, gz);
      if (!isWalkableTile(startTile)) continue;

      const compId = nextCompId++;
      components[startKey] = compId;
      queue.length = 0;
      queue.push(startKey);
      let head = 0;

      while (head < queue.length) {
        const currKey = queue[head++]!;
        const cx = currKey % MAP_SIZE;
        const cz = (currKey - cx) / MAP_SIZE;
        const currTile = world.getTile(cx, cz);
        if (!currTile) continue;

        for (const [dx, dz] of DIRS) {
          const nx = cx + dx;
          const nz = cz + dz;
          if (nx < 0 || nx >= MAP_SIZE || nz < 0 || nz >= MAP_SIZE) continue;

          const nKey = coordKey(nx, nz);
          if (components[nKey] !== -1) continue;

          const neighborTile = world.getTile(nx, nz);
          if (!neighborTile || !isWalkableTile(neighborTile)) continue;

          const isDiag = dx !== 0 && dz !== 0;
          if (!canTraverseStep(currTile, neighborTile, isDiag)) continue;

          if (isDiag) {
            const orthoA = world.getTile(cx + dx, cz);
            const orthoB = world.getTile(cx, cz + dz);
            if (!orthoA || !orthoB || !isWalkableTile(orthoA) || !isWalkableTile(orthoB)) continue;
            if (
              !canTraverseStep(currTile, orthoA, false) ||
              !canTraverseStep(currTile, orthoB, false) ||
              !canTraverseStep(neighborTile, orthoA, false) ||
              !canTraverseStep(neighborTile, orthoB, false)
            ) {
              continue;
            }
          }

          components[nKey] = compId;
          queue.push(nKey);
        }
      }
    }
  }

  return components;
}

/**
 * Returns the set of walkable connected-component IDs reachable from `(gx, gz)`.
 * Handles both normal walkable tiles and villagers standing on a building tile (e.g. a Fishing Dock).
 */
export function getReachableComponentsFrom(
  world: IslandWorld,
  components: Int32Array,
  gx: number,
  gz: number,
): Set<number> {
  const result = new Set<number>();
  if (gx < 0 || gx >= MAP_SIZE || gz < 0 || gz >= MAP_SIZE) return result;

  const key = coordKey(gx, gz);
  const direct = components[key]!;
  if (direct >= 0) {
    result.add(direct);
    return result;
  }

  const startTile = world.getTile(gx, gz);
  if (!startTile) return result;

  for (const [dx, dz] of DIRS) {
    const nx = gx + dx;
    const nz = gz + dz;
    if (nx < 0 || nx >= MAP_SIZE || nz < 0 || nz >= MAP_SIZE) continue;
    const compId = components[coordKey(nx, nz)]!;
    if (compId < 0) continue;

    const neighborTile = world.getTile(nx, nz);
    if (!neighborTile) continue;
    const isDiag = dx !== 0 && dz !== 0;
    if (!canTraverseStep(startTile, neighborTile, isDiag)) continue;

    if (isDiag) {
      const orthoA = world.getTile(gx + dx, gz);
      const orthoB = world.getTile(gx, gz + dz);
      if (!orthoA || !orthoB || !isWalkableTile(orthoA) || !isWalkableTile(orthoB)) continue;
      if (
        !canTraverseStep(startTile, orthoA, false) ||
        !canTraverseStep(startTile, orthoB, false)
      ) {
        continue;
      }
    }

    result.add(compId);
  }

  return result;
}

/**
 * Fast O(1) reachability check against cached walkable component IDs, supporting
 * `goalAdjacent` and `allowGoalBuilding` options used by villager task selection.
 */
export function isTileReachableFromComponents(
  world: IslandWorld,
  components: Int32Array,
  startComps: Set<number>,
  goalGx: number,
  goalGz: number,
  options: PathOptions = {},
): boolean {
  if (startComps.size === 0) return false;
  if (goalGx < 0 || goalGx >= MAP_SIZE || goalGz < 0 || goalGz >= MAP_SIZE) return false;

  const goalTile = world.getTile(goalGx, goalGz);
  if (!goalTile) return false;

  if (options.goalAdjacent) {
    for (const [dx, dz] of DIRS) {
      const nx = goalGx + dx;
      const nz = goalGz + dz;
      if (nx < 0 || nx >= MAP_SIZE || nz < 0 || nz >= MAP_SIZE) continue;
      const t = world.getTile(nx, nz);
      if (!t || t.terrain === "water" || t.buildingId !== null) continue;
      const isDiag = dx !== 0 && dz !== 0;
      if (!canTraverseStep(t, goalTile, isDiag)) continue;
      if (startComps.has(components[coordKey(nx, nz)]!)) return true;
    }
    return false;
  }

  if (options.allowGoalBuilding && goalTile.buildingId !== null) {
    const directComp = components[coordKey(goalGx, goalGz)]!;
    if (directComp >= 0 && startComps.has(directComp)) return true;
    for (const [dx, dz] of DIRS) {
      const nx = goalGx + dx;
      const nz = goalGz + dz;
      if (nx < 0 || nx >= MAP_SIZE || nz < 0 || nz >= MAP_SIZE) continue;
      const compId = components[coordKey(nx, nz)]!;
      if (!startComps.has(compId)) continue;
      const t = world.getTile(nx, nz);
      if (!t) continue;
      const isDiag = dx !== 0 && dz !== 0;
      if (!canTraverseStep(t, goalTile, isDiag)) continue;
      if (isDiag) {
        const orthoA = world.getTile(nx - dx, nz);
        const orthoB = world.getTile(nx, nz - dz);
        if (!orthoA || !orthoB || !isWalkableTile(orthoA) || !isWalkableTile(orthoB)) continue;
        if (!canTraverseStep(t, orthoA, false) || !canTraverseStep(t, orthoB, false)) continue;
      }
      return true;
    }
    return false;
  }

  return startComps.has(components[coordKey(goalGx, goalGz)]!);
}

/**
 * Computes an optimal elevation-aware A* grid path from `(startGx, startGz)` to `(goalGx, goalGz)`.
 * Returns an array of grid coordinates (excluding the start tile) or `null` if unreachable.
 */
export function findGridPath(
  world: IslandWorld,
  startGx: number,
  startGz: number,
  goalGx: number,
  goalGz: number,
  options: PathOptions = {},
): GridCoord[] | null {
  const { goalAdjacent = false, allowGoalBuilding = false } = options;

  if (
    startGx < 0 ||
    startGx >= MAP_SIZE ||
    startGz < 0 ||
    startGz >= MAP_SIZE ||
    goalGx < 0 ||
    goalGx >= MAP_SIZE ||
    goalGz < 0 ||
    goalGz >= MAP_SIZE
  ) {
    return null;
  }

  const goalTileRef = world.getTile(goalGx, goalGz);

  const isGoalReached = (gx: number, gz: number): boolean => {
    if (goalAdjacent) {
      const dx = Math.abs(gx - goalGx);
      const dz = Math.abs(gz - goalGz);
      // Any cardinal or diagonal neighbor next to the goal (and not the goal building itself)
      if (dx <= 1 && dz <= 1 && !(dx === 0 && dz === 0)) {
        const t = world.getTile(gx, gz);
        if (!t || t.terrain === "water" || t.buildingId !== null) return false;
        if (!goalTileRef) return true;
        return canTraverseStep(t, goalTileRef, dx !== 0 && dz !== 0);
      }
      return false;
    }
    return gx === goalGx && gz === goalGz;
  };

  if (isGoalReached(startGx, startGz)) {
    return [];
  }

  const totalCells = MAP_SIZE * MAP_SIZE;
  const gScore = new Float64Array(totalCells);
  gScore.fill(Infinity);
  const fScore = new Float64Array(totalCells);
  fScore.fill(Infinity);
  const cameFrom = new Int32Array(totalCells);
  cameFrom.fill(-1);
  const closed = new Uint8Array(totalCells);
  const inOpen = new Uint8Array(totalCells);

  const startKey = coordKey(startGx, startGz);
  gScore[startKey] = 0;
  fScore[startKey] = octileHeuristic(startGx, startGz, goalGx, goalGz);

  // Small binary min-heap over grid cell keys (max 576 cells on 24x24 map)
  const openHeap: number[] = [startKey];
  inOpen[startKey] = 1;

  const heapPush = (key: number): void => {
    openHeap.push(key);
    let idx = openHeap.length - 1;
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      const pKey = openHeap[parent]!;
      if (fScore[key]! < fScore[pKey]!) {
        openHeap[idx] = pKey;
        openHeap[parent] = key;
        idx = parent;
      } else {
        break;
      }
    }
  };

  const heapPop = (): number => {
    const top = openHeap[0]!;
    const last = openHeap.pop()!;
    if (openHeap.length > 0) {
      openHeap[0] = last;
      let idx = 0;
      const len = openHeap.length;
      while (true) {
        const left = idx * 2 + 1;
        const right = left + 1;
        let smallest = idx;
        if (left < len && fScore[openHeap[left]!]! < fScore[openHeap[smallest]!]!) {
          smallest = left;
        }
        if (right < len && fScore[openHeap[right]!]! < fScore[openHeap[smallest]!]!) {
          smallest = right;
        }
        if (smallest !== idx) {
          const tmp = openHeap[idx]!;
          openHeap[idx] = openHeap[smallest]!;
          openHeap[smallest] = tmp;
          idx = smallest;
        } else {
          break;
        }
      }
    }
    return top;
  };

  while (openHeap.length > 0) {
    const currKey = heapPop();
    if (closed[currKey] === 1) continue;
    closed[currKey] = 1;

    const cx = currKey % MAP_SIZE;
    const cz = (currKey - cx) / MAP_SIZE;

    if (isGoalReached(cx, cz)) {
      const path: GridCoord[] = [];
      let k = currKey;
      while (k !== -1 && k !== startKey) {
        const gx = k % MAP_SIZE;
        const gz = (k - gx) / MAP_SIZE;
        path.push({ gx, gz });
        k = cameFrom[k]!;
      }
      path.reverse();
      return path;
    }

    const currTile = world.getTile(cx, cz);
    if (!currTile) continue;
    const currG = gScore[currKey]!;

    for (const [dx, dz, stepDist] of DIRS) {
      const nx = cx + dx;
      const nz = cz + dz;
      if (nx < 0 || nx >= MAP_SIZE || nz < 0 || nz >= MAP_SIZE) continue;

      const nKey = coordKey(nx, nz);
      if (closed[nKey] === 1) continue;

      const isGoalTile = nx === goalGx && nz === goalGz;
      const neighborTile = world.getTile(nx, nz);
      const moveCost = getTileMoveCost(neighborTile, false, isGoalTile, allowGoalBuilding);
      if (!neighborTile || !Number.isFinite(moveCost)) continue;

      const isDiag = dx !== 0 && dz !== 0;
      if (!canTraverseStep(currTile, neighborTile, isDiag)) continue;

      // Prevent diagonal corner-cutting past buildings, water, or terrace cliffs
      if (isDiag) {
        const orthoA = world.getTile(cx + dx, cz);
        const orthoB = world.getTile(cx, cz + dz);
        const costA = getTileMoveCost(
          orthoA,
          cx + dx === startGx && cz === startGz,
          cx + dx === goalGx && cz === goalGz,
          allowGoalBuilding,
        );
        const costB = getTileMoveCost(
          orthoB,
          cx === startGx && cz + dz === startGz,
          cx === goalGx && cz + dz === goalGz,
          allowGoalBuilding,
        );
        if (!orthoA || !orthoB || !Number.isFinite(costA) || !Number.isFinite(costB)) continue;
        if (
          !canTraverseStep(currTile, orthoA, false) ||
          !canTraverseStep(currTile, orthoB, false)
        ) {
          continue;
        }
      }

      const tentativeG = currG + moveCost * stepDist;
      if (tentativeG < gScore[nKey]!) {
        cameFrom[nKey] = currKey;
        gScore[nKey] = tentativeG;
        fScore[nKey] = tentativeG + octileHeuristic(nx, nz, goalGx, goalGz);
        heapPush(nKey);
        inOpen[nKey] = 1;
      }
    }
  }

  return null;
}

/**
 * Converts a grid path into world-space waypoints for smooth villager navigation.
 */
export function gridPathToWorldWaypoints(
  world: IslandWorld,
  gridPath: GridCoord[],
  finalOffset?: { x: number; z: number },
): WorldWaypoint[] {
  const waypoints = gridPath.map(({ gx, gz }) => {
    const pos = world.gridToWorld(gx, gz);
    return { x: pos.x, z: pos.z };
  });

  if (finalOffset && waypoints.length > 0) {
    const last = waypoints[waypoints.length - 1]!;
    last.x += finalOffset.x;
    last.z += finalOffset.z;
  }

  return waypoints;
}
