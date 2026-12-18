import { describe, expect, it } from "vitest";
import {
  getNextTier,
  getTierForMilestoneCount,
  VILLAGE_MILESTONES,
  VILLAGE_TIERS,
  type VillageProgressSnapshot,
} from "../milestones.ts";

describe("milestones", () => {
  it("progresses through all village tiers and unlocks landmarks at tiers 1-3", () => {
    expect(getTierForMilestoneCount(0).name).toBe("Tiny Hamlet");
    expect(getTierForMilestoneCount(2).name).toBe("Cozy Village");
    expect(getTierForMilestoneCount(2).unlocksLandmark).toBe("wishing_fountain");
    expect(getTierForMilestoneCount(5).name).toBe("Thriving Settlement");
    expect(getTierForMilestoneCount(5).unlocksLandmark).toBe("bandstand");
    expect(getTierForMilestoneCount(8).name).toBe("Bustling Harbor Town");
    expect(getTierForMilestoneCount(8).unlocksLandmark).toBe("lighthouse");

    expect(getNextTier(0)?.tier).toBe(1);
    expect(getNextTier(VILLAGE_TIERS.length - 1)).toBeNull();
  });

  it("evaluates starter and late-game village progress snapshots accurately", () => {
    const starter: VillageProgressSnapshot = {
      coziness: 18,
      population: 2,
      constructedBuildings: 2,
      buildingCounts: { town_hall: 1, farmhouse: 1 },
      resources: { wood: 38, stone: 16, food: 20, tools: 1, planks: 2, bread: 0 },
    };
    const starterDone = VILLAGE_MILESTONES.filter((m) => m.evaluate(starter).done);
    expect(starterDone).toHaveLength(0);

    const thriving: VillageProgressSnapshot = {
      coziness: 165,
      population: 10,
      constructedBuildings: 14,
      buildingCounts: {
        town_hall: 1,
        cottage: 4,
        farmhouse: 2,
        bakery: 1,
        smithy: 1,
        tavern: 1,
        bridge: 2,
        windmill: 1,
        well: 1,
      },
      resources: { wood: 50, stone: 30, food: 40, tools: 5, planks: 12, bread: 8 },
    };
    const thrivingDone = VILLAGE_MILESTONES.filter((m) => m.evaluate(thriving).done);
    expect(thrivingDone).toHaveLength(VILLAGE_MILESTONES.length);
  });
});
