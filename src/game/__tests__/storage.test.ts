import { describe, expect, it } from "vitest";
import { generateIslandLayout } from "../islandGen.ts";
import {
  computeDiffPropOverrides,
  decodeSeedHash,
  decodeShareHash,
  encodeSeedHash,
  encodeShareHash,
  parseSaveJson,
  SAVE_SCHEMA_VERSION,
  validateSaveData,
  type VillageSaveData,
} from "../storage.ts";
import { DEFAULT_ISLAND_CONFIG, MAP_SIZE } from "../types.ts";

function makeValidSave(overrides: Partial<VillageSaveData> = {}): VillageSaveData {
  return {
    schemaVersion: SAVE_SCHEMA_VERSION,
    savedAt: "2026-01-01T12:00:00.000Z",
    seed: "MEADOW-42",
    archetype: "classic_cove",
    biome: "meadow",
    timeOfDay: "morning",
    season: "summer",
    autoSeason: false,
    resources: { wood: 40, stone: 20, food: 25, tools: 2, planks: 4, bread: 3 },
    terrainOverrides: [{ gx: 10, gz: 10, terrain: "path" }],
    propOverrides: [{ gx: 11, gz: 11, prop: null }],
    propOverridesMode: "diff",
    buildings: [
      {
        kind: "town_hall",
        gx: 12,
        gz: 12,
        rotation: 0,
        constructed: true,
        buildProgress: 1,
        level: 1,
      },
      {
        kind: "wishing_fountain",
        gx: 11,
        gz: 12,
        rotation: 1,
        constructed: true,
        buildProgress: 1,
        level: 1,
      },
    ],
    villagers: [
      {
        name: "Bram",
        trait: "early_bird",
        job: "builder",
        homeGx: 12,
        homeGz: 12,
      },
    ],
    completedMilestones: ["warm_hearths", "cozy_start"],
    ...overrides,
  };
}

describe("storage", () => {
  it("rejects malformed or incompatible save payloads with descriptive errors", () => {
    expect(validateSaveData(null).ok).toBe(false);
    expect(validateSaveData("not-an-object").ok).toBe(false);

    const badVersion = validateSaveData({ ...makeValidSave(), schemaVersion: 99 });
    expect(badVersion.ok).toBe(false);
    if (!badVersion.ok) expect(badVersion.error).toContain("schemaVersion");

    const missingResources = validateSaveData({ ...makeValidSave(), resources: null });
    expect(missingResources.ok).toBe(false);

    const missingBuildings = validateSaveData({ ...makeValidSave(), buildings: "nope" });
    expect(missingBuildings.ok).toBe(false);

    const unknownBuilding = validateSaveData(
      makeValidSave({
        buildings: [
          {
            kind: "space_station" as never,
            gx: 10,
            gz: 10,
            rotation: 0,
            constructed: true,
            buildProgress: 1,
            level: 1,
          },
        ],
      }),
    );
    expect(unknownBuilding.ok).toBe(false);

    const outOfBounds = validateSaveData(
      makeValidSave({
        buildings: [
          {
            kind: "cottage",
            gx: MAP_SIZE + 2,
            gz: 10,
            rotation: 0,
            constructed: true,
            buildProgress: 1,
            level: 1,
          },
        ],
      }),
    );
    expect(outOfBounds.ok).toBe(false);

    expect(parseSaveJson("{invalid json").ok).toBe(false);
  });

  it("applies safe fallbacks and clamping for optional/corrupt fields", () => {
    const res = validateSaveData({
      schemaVersion: SAVE_SCHEMA_VERSION,
      timeOfDay: "midnight",
      season: "monsoon",
      archetype: "volcano",
      biome: "tundra",
      seed: "  custom-7  ",
      resources: { wood: -12, stone: 8.9, food: Number.NaN, tools: 3, planks: 1, bread: 0 },
      buildings: [
        {
          kind: "lighthouse",
          gx: 5,
          gz: 5,
          rotation: 7,
          constructed: true,
          buildProgress: 4.5,
          level: 99,
        },
      ],
      villagers: [
        { name: "", trait: "unknown_trait", job: "builder", homeGx: 5, homeGz: 5 },
        { name: "Invalid", trait: "early_bird", job: "astronaut", homeGx: 5, homeGz: 5 },
      ],
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.timeOfDay).toBe("morning");
    expect(res.data.season).toBe("summer");
    expect(res.data.archetype).toBe(DEFAULT_ISLAND_CONFIG.archetype);
    expect(res.data.biome).toBe(DEFAULT_ISLAND_CONFIG.biome);
    expect(res.data.seed).toBe("CUSTOM-7");
    expect(res.data.resources).toEqual({
      wood: 0,
      stone: 8,
      food: 0,
      tools: 3,
      planks: 1,
      bread: 0,
    });
    expect(res.data.buildings[0]).toMatchObject({
      kind: "lighthouse",
      rotation: 3,
      buildProgress: 1,
      level: 3,
    });
    expect(res.data.villagers).toHaveLength(1);
    expect(res.data.villagers[0]).toMatchObject({ name: "Pip", trait: "early_bird" });
  });

  it("diff-compresses propOverrides against the seed baseline and supports legacy full saves", () => {
    const baseline = generateIslandLayout(DEFAULT_ISLAND_CONFIG);
    const modifiedTiles = baseline.tiles.map((row) => row.map((cell) => ({ ...cell })));

    // Unmodified island produces 0 diff entries
    expect(computeDiffPropOverrides(modifiedTiles, baseline)).toEqual([]);

    // Mutate two land tiles: clear a tree and plant an oak on an empty grass tile
    let clearedCoord: { gx: number; gz: number } | null = null;
    let plantedCoord: { gx: number; gz: number } | null = null;
    for (let gz = 0; gz < MAP_SIZE; gz++) {
      for (let gx = 0; gx < MAP_SIZE; gx++) {
        const t = modifiedTiles[gz]![gx]!;
        if (t.terrain === "water" || t.terrain === "sand") continue;
        if (!clearedCoord && (t.prop === "tree_oak" || t.prop === "tree_pine")) {
          t.prop = null;
          clearedCoord = { gx, gz };
        } else if (!plantedCoord && t.prop === null) {
          t.prop = "tree_oak";
          plantedCoord = { gx, gz };
        }
      }
    }

    expect(clearedCoord).not.toBeNull();
    expect(plantedCoord).not.toBeNull();

    const diff = computeDiffPropOverrides(modifiedTiles, baseline);
    expect(diff).toHaveLength(2);
    expect(diff).toContainEqual({ ...clearedCoord!, prop: null });
    expect(diff).toContainEqual({ ...plantedCoord!, prop: "tree_oak" });

    // Validate both diff saves and legacy v1 saves (without propOverridesMode)
    const diffRes = validateSaveData(
      makeValidSave({ propOverrides: diff, propOverridesMode: "diff" }),
    );
    expect(diffRes.ok).toBe(true);
    if (diffRes.ok) {
      expect(diffRes.data.propOverridesMode).toBe("diff");
      expect(diffRes.data.propOverrides).toEqual(diff);
    }

    const legacyRaw = makeValidSave();
    delete legacyRaw.propOverridesMode;
    const legacyRes = validateSaveData(legacyRaw);
    expect(legacyRes.ok).toBe(true);
    if (legacyRes.ok) {
      expect(legacyRes.data.propOverridesMode).toBeUndefined();
    }
  });

  it("round-trips #village=... share hashes and rejects invalid hashes", () => {
    const save = makeValidSave();
    const hash = encodeShareHash(save);
    expect(hash.startsWith("#village=")).toBe(true);

    const decoded = decodeShareHash(hash);
    expect(decoded).not.toBeNull();
    expect(decoded!.ok).toBe(true);
    if (decoded && decoded.ok) {
      expect(decoded.data.seed).toBe(save.seed);
      expect(decoded.data.propOverridesMode).toBe("diff");
      expect(decoded.data.buildings).toEqual(save.buildings);
      expect(decoded.data.completedMilestones).toEqual(save.completedMilestones);
    }

    expect(decodeShareHash("#other=123")).toBeNull();
    const corrupt = decodeShareHash("#village=%%%not-base64%%%");
    expect(corrupt).not.toBeNull();
    expect(corrupt!.ok).toBe(false);
  });

  it("encodes and parses #seed=... hashes with safe defaults", () => {
    const hash = encodeSeedHash({
      seed: "harbor-7",
      archetype: "river_valley",
      biome: "pine_fjord",
    });
    expect(hash.startsWith("#seed=")).toBe(true);

    const parsed = decodeSeedHash(hash);
    expect(parsed).toEqual({
      seed: "HARBOR-7",
      archetype: "river_valley",
      biome: "pine_fjord",
    });

    const fallback = decodeSeedHash("#seed=cozy-1&archetype=invalid&biome=unknown");
    expect(fallback).toEqual({
      seed: "COZY-1",
      archetype: DEFAULT_ISLAND_CONFIG.archetype,
      biome: DEFAULT_ISLAND_CONFIG.biome,
    });

    expect(decodeSeedHash("#village=abc")).toBeNull();
  });
});
