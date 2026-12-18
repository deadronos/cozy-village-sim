import type { BuildingKind, ResourceBag } from "./types.ts";

export interface VillageProgressSnapshot {
  coziness: number;
  population: number;
  constructedBuildings: number;
  buildingCounts: Partial<Record<BuildingKind, number>>;
  resources: ResourceBag;
}

export interface MilestoneDefinition {
  id: string;
  title: string;
  icon: string;
  description: string;
  /** Returns `{ current, target, done }` for UI progress display and unlock checks. */
  evaluate(snap: VillageProgressSnapshot): { current: number; target: number; done: boolean };
}

export interface VillageTierDefinition {
  tier: number;
  name: string;
  icon: string;
  minMilestones: number;
  subtitle: string;
  unlocksLandmark?: BuildingKind;
}

export const VILLAGE_TIERS: readonly VillageTierDefinition[] = [
  {
    tier: 0,
    name: "Tiny Hamlet",
    icon: "🏕️",
    minMilestones: 0,
    subtitle: "A quiet cluster of cottages taking root by the cove.",
  },
  {
    tier: 1,
    name: "Cozy Village",
    icon: "🏡",
    minMilestones: 2,
    subtitle: "Warm hearths and cobble paths bring neighbors together.",
    unlocksLandmark: "wishing_fountain",
  },
  {
    tier: 2,
    name: "Thriving Settlement",
    icon: "🌾",
    minMilestones: 5,
    subtitle: "Busy workshops, golden harvests, and lively evening squares.",
    unlocksLandmark: "bandstand",
  },
  {
    tier: 3,
    name: "Bustling Harbor Town",
    icon: "⛵",
    minMilestones: 8,
    subtitle: "A celebrated island haven shining across the sea.",
    unlocksLandmark: "lighthouse",
  },
];

export const VILLAGE_MILESTONES: readonly MilestoneDefinition[] = [
  {
    id: "warm_hearths",
    title: "Warm Hearths",
    icon: "🏡",
    description: "Welcome at least 5 villagers to your island.",
    evaluate(snap) {
      return { current: Math.min(snap.population, 5), target: 5, done: snap.population >= 5 };
    },
  },
  {
    id: "cozy_start",
    title: "A Cozy Start",
    icon: "✨",
    description: "Reach 45 Village Coziness.",
    evaluate(snap) {
      return { current: Math.min(snap.coziness, 45), target: 45, done: snap.coziness >= 45 };
    },
  },
  {
    id: "spanning_waters",
    title: "Spanning the Waters",
    icon: "🌉",
    description: "Build at least 1 Wooden Bridge across the water.",
    evaluate(snap) {
      const count = snap.buildingCounts.bridge ?? 0;
      return { current: Math.min(count, 1), target: 1, done: count >= 1 };
    },
  },
  {
    id: "fresh_bread",
    title: "Fresh from the Oven",
    icon: "🥐",
    description: "Construct a Bakery and stockpile 4 Bread.",
    evaluate(snap) {
      const hasBakery = (snap.buildingCounts.bakery ?? 0) >= 1;
      const bread = Math.min(snap.resources.bread, 4);
      return {
        current: hasBakery ? bread : 0,
        target: 4,
        done: hasBakery && snap.resources.bread >= 4,
      };
    },
  },
  {
    id: "iron_and_anvil",
    title: "Iron & Anvil",
    icon: "⚒️",
    description: "Construct a Smithy and stockpile 3 Tools.",
    evaluate(snap) {
      const hasSmithy = (snap.buildingCounts.smithy ?? 0) >= 1;
      const tools = Math.min(snap.resources.tools, 3);
      return {
        current: hasSmithy ? tools : 0,
        target: 3,
        done: hasSmithy && snap.resources.tools >= 3,
      };
    },
  },
  {
    id: "growing_community",
    title: "Growing Community",
    icon: "👥",
    description: "Grow your population to 8 villagers.",
    evaluate(snap) {
      return { current: Math.min(snap.population, 8), target: 8, done: snap.population >= 8 };
    },
  },
  {
    id: "master_planners",
    title: "Master Planners",
    icon: "🏗️",
    description: "Have 10 constructed buildings across the island.",
    evaluate(snap) {
      return {
        current: Math.min(snap.constructedBuildings, 10),
        target: 10,
        done: snap.constructedBuildings >= 10,
      };
    },
  },
  {
    id: "evening_cheer",
    title: "Evening Cheer",
    icon: "🍺",
    description: "Construct a Cozy Tavern for dusk gatherings.",
    evaluate(snap) {
      const count = snap.buildingCounts.tavern ?? 0;
      return { current: Math.min(count, 1), target: 1, done: count >= 1 };
    },
  },
  {
    id: "cozy_haven",
    title: "Heart of Meadowbrook",
    icon: "🌟",
    description: "Reach 100 Village Coziness.",
    evaluate(snap) {
      return { current: Math.min(snap.coziness, 100), target: 100, done: snap.coziness >= 100 };
    },
  },
  {
    id: "harbor_jewel",
    title: "Jewel of the Sea",
    icon: "👑",
    description: "Reach 150 Village Coziness with 12+ buildings.",
    evaluate(snap) {
      const done = snap.coziness >= 150 && snap.constructedBuildings >= 12;
      return {
        current: done ? 150 : Math.min(snap.coziness, 149),
        target: 150,
        done,
      };
    },
  },
];

export const VALID_MILESTONE_IDS = new Set<string>(VILLAGE_MILESTONES.map((m) => m.id));

export function getTierForMilestoneCount(completedCount: number): VillageTierDefinition {
  let active = VILLAGE_TIERS[0]!;
  for (const tier of VILLAGE_TIERS) {
    if (completedCount >= tier.minMilestones) {
      active = tier;
    }
  }
  return active;
}

export function getNextTier(currentTier: number): VillageTierDefinition | null {
  return VILLAGE_TIERS.find((t) => t.tier === currentTier + 1) ?? null;
}
