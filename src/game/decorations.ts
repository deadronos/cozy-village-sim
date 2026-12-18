import * as THREE from "three";
import type { BuildingInstance, BuildingKind, ResourceBag, VillagerJob } from "./types.ts";

interface UpgradeAnchorSpec {
  /** Local roof ridge/apex position for the Lv.3 golden finial/weathervane. */
  apex: [number, number, number];
  /** Local position for the Lv.2 banner pole near the front corner. */
  bannerPos: [number, number, number];
  /** Local positions for Lv.2 flower/trim accents near the front facade. */
  planters: readonly [number, number, number][];
  /** Signature pennant color matching the building's cozy role. */
  bannerColor: number;
  /** Secondary trim/blossom accent color. */
  accentColor: number;
}

const UPGRADE_ANCHORS: Partial<Record<BuildingKind, UpgradeAnchorSpec>> = {
  town_hall: {
    apex: [0, 2.75, 0],
    bannerPos: [-0.82, 0.22, 0.78],
    planters: [
      [-0.48, 0.24, 0.78],
      [0.48, 0.24, 0.78],
    ],
    bannerColor: 0xc93b3b,
    accentColor: 0xf4c542,
  },
  cottage: {
    apex: [0, 1.66, 0],
    bannerPos: [0.68, 0.2, 0.62],
    planters: [
      [-0.36, 0.22, 0.64],
      [0.36, 0.22, 0.64],
    ],
    bannerColor: 0xd96b43,
    accentColor: 0xf7a8c4,
  },
  lumber_hut: {
    apex: [-0.12, 1.54, -0.08],
    bannerPos: [0.62, 0.2, 0.56],
    planters: [[-0.42, 0.22, 0.54]],
    bannerColor: 0x3f7d44,
    accentColor: 0xe6b85c,
  },
  farmhouse: {
    apex: [-0.1, 1.72, -0.05],
    bannerPos: [0.66, 0.2, 0.62],
    planters: [
      [-0.42, 0.22, 0.6],
      [0.24, 0.22, 0.6],
    ],
    bannerColor: 0x5c9642,
    accentColor: 0xf6d354,
  },
  fishing_dock: {
    apex: [0, 1.28, -0.24],
    bannerPos: [0.6, 0.12, 0.42],
    planters: [[-0.55, 0.14, 0.36]],
    bannerColor: 0x3a7ca5,
    accentColor: 0x8fd3e8,
  },
  smithy: {
    apex: [0, 1.66, 0],
    bannerPos: [0.8, 0.2, 0.74],
    planters: [[-0.58, 0.22, 0.74]],
    bannerColor: 0xb84a27,
    accentColor: 0xffa63d,
  },
  builder_yard: {
    apex: [0, 1.48, 0],
    bannerPos: [0.74, 0.2, 0.64],
    planters: [[-0.52, 0.22, 0.64]],
    bannerColor: 0xd49b2a,
    accentColor: 0xf5d67b,
  },
  well: {
    apex: [0, 1.56, 0],
    bannerPos: [0.54, 0.12, 0.44],
    planters: [
      [-0.44, 0.14, 0.42],
      [0.44, 0.14, -0.42],
    ],
    bannerColor: 0x4b8bb5,
    accentColor: 0xf2a0c0,
  },
  windmill: {
    apex: [0, 2.52, 0],
    bannerPos: [-0.66, 0.18, 0.56],
    planters: [
      [-0.42, 0.2, 0.62],
      [0.42, 0.2, 0.62],
    ],
    bannerColor: 0xd47a34,
    accentColor: 0xf7d86c,
  },
  bakery: {
    apex: [-0.06, 1.72, -0.06],
    bannerPos: [-0.68, 0.2, 0.64],
    planters: [
      [-0.36, 0.22, 0.62],
      [0.24, 0.22, 0.62],
    ],
    bannerColor: 0xd98a36,
    accentColor: 0xfff0c2,
  },
  sawmill: {
    apex: [0, 1.6, 0],
    bannerPos: [0.78, 0.2, 0.68],
    planters: [[-0.54, 0.22, 0.68]],
    bannerColor: 0x527a3e,
    accentColor: 0xd8a86a,
  },
  quarry: {
    apex: [0, 1.25, -0.1],
    bannerPos: [0.74, 0.16, 0.66],
    planters: [[-0.56, 0.16, 0.64]],
    bannerColor: 0x5b6c85,
    accentColor: 0xdcb45c,
  },
  tavern: {
    apex: [0, 2.52, 0],
    bannerPos: [-0.84, 0.24, 0.84],
    planters: [
      [-0.46, 0.26, 0.78],
      [0.46, 0.26, 0.78],
    ],
    bannerColor: 0xa8323e,
    accentColor: 0xf7c954,
  },
  wishing_fountain: {
    apex: [0, 1.54, 0],
    bannerPos: [0.68, 0.14, 0.56],
    planters: [
      [-0.58, 0.14, 0.58],
      [0.58, 0.14, -0.58],
    ],
    bannerColor: 0x3b8bb8,
    accentColor: 0x8be2ff,
  },
  bandstand: {
    apex: [0, 2.52, 0],
    bannerPos: [-0.74, 0.34, 0.64],
    planters: [
      [-0.56, 0.34, 0.64],
      [0.56, 0.34, 0.64],
    ],
    bannerColor: 0xc45642,
    accentColor: 0xf7d86c,
  },
  lighthouse: {
    apex: [0, 3.66, 0],
    bannerPos: [-0.66, 0.34, 0.56],
    planters: [[0.52, 0.34, 0.52]],
    bannerColor: 0xc9423a,
    accentColor: 0xfff0b8,
  },
};

const woodPoleMat = new THREE.MeshStandardMaterial({
  color: 0x6b472a,
  roughness: 0.85,
  flatShading: true,
});
const planterBoxMat = new THREE.MeshStandardMaterial({
  color: 0x7c5332,
  roughness: 0.88,
  flatShading: true,
});
const foliageMat = new THREE.MeshStandardMaterial({
  color: 0x4c8a3e,
  roughness: 0.9,
  flatShading: true,
});
const goldMat = new THREE.MeshStandardMaterial({
  color: 0xf5c84c,
  roughness: 0.32,
  metalness: 0.75,
  flatShading: true,
});

function createPennantFlag(bannerColor: number, goldTrim: boolean, height = 0.92): THREE.Group {
  const group = new THREE.Group();

  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.028, height, 6), woodPoleMat);
  pole.position.y = height * 0.5;
  pole.castShadow = true;
  group.add(pole);

  const finial = new THREE.Mesh(
    new THREE.OctahedronGeometry(goldTrim ? 0.055 : 0.04, 0),
    goldTrim ? goldMat : woodPoleMat,
  );
  finial.position.y = height + 0.03;
  finial.castShadow = true;
  group.add(finial);

  const flagPivot = new THREE.Group();
  flagPivot.name = "pennant_cloth";
  flagPivot.position.set(0.02, height - 0.14, 0);

  const flagMat = new THREE.MeshStandardMaterial({
    color: bannerColor,
    roughness: 0.78,
    flatShading: true,
  });

  // Tapered cozy pennant made from two overlapping segments
  const clothMain = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.18, 0.025), flagMat);
  clothMain.position.set(0.12, 0, 0);
  clothMain.castShadow = true;
  flagPivot.add(clothMain);

  const clothTip = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.11, 0.022), flagMat);
  clothTip.position.set(0.28, 0.01, 0);
  clothTip.castShadow = true;
  flagPivot.add(clothTip);

  if (goldTrim) {
    const trim = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.032, 0.03), goldMat);
    trim.position.set(0.12, -0.075, 0);
    flagPivot.add(trim);
  }

  group.add(flagPivot);
  return group;
}

function createMiniPlanter(blossomColor: number): THREE.Group {
  const group = new THREE.Group();

  const box = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.12, 0.16), planterBoxMat);
  box.position.y = 0.06;
  box.castShadow = true;
  box.receiveShadow = true;
  group.add(box);

  const bush = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.08, 0.13), foliageMat);
  bush.position.y = 0.14;
  group.add(bush);

  const bloomMat = new THREE.MeshStandardMaterial({
    color: blossomColor,
    roughness: 0.72,
    flatShading: true,
  });
  const offsets = [-0.09, 0.0, 0.09] as const;
  for (let i = 0; i < offsets.length; i++) {
    const bloom = new THREE.Mesh(new THREE.DodecahedronGeometry(0.042, 0), bloomMat);
    bloom.position.set(offsets[i]!, 0.2 + (i === 1 ? 0.02 : 0), (i - 1) * 0.015);
    group.add(bloom);
  }

  return group;
}

function createGoldenWeathervane(): THREE.Group {
  const group = new THREE.Group();

  // Base pedestal
  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.08, 0.08, 6), goldMat);
  base.position.y = 0.04;
  base.castShadow = true;
  group.add(base);

  // Spire mast
  const spire = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.024, 0.44, 6), goldMat);
  spire.position.y = 0.26;
  spire.castShadow = true;
  group.add(spire);

  // Gleaming orb finial
  const orb = new THREE.Mesh(new THREE.OctahedronGeometry(0.06, 0), goldMat);
  orb.position.y = 0.5;
  orb.castShadow = true;
  group.add(orb);

  // Rotating weathervane arrow crossbar
  const vanePivot = new THREE.Group();
  vanePivot.name = "weathervane_arrow";
  vanePivot.position.y = 0.36;

  const shaft = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.026, 0.026), goldMat);
  shaft.castShadow = true;
  vanePivot.add(shaft);

  const arrowHead = new THREE.Mesh(new THREE.ConeGeometry(0.055, 0.11, 4), goldMat);
  arrowHead.rotation.z = -Math.PI / 2;
  arrowHead.position.x = 0.24;
  vanePivot.add(arrowHead);

  const tailFin = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.09, 0.018), goldMat);
  tailFin.position.x = -0.19;
  vanePivot.add(tailFin);

  group.add(vanePivot);
  return group;
}

/**
 * Attaches or updates procedural Lv.2 and Lv.3 upgrade visual accents on a constructed building.
 * Safe to call repeatedly on upgrade, completion, or save-game load.
 */
export function syncBuildingUpgradeVisuals(b: BuildingInstance): void {
  const existing = b.mesh.getObjectByName("upgrade_accents");
  if (existing) {
    b.mesh.remove(existing);
  }
  if (!b.constructed || b.level <= 1) return;

  const spec = UPGRADE_ANCHORS[b.kind];
  if (!spec) return;

  const accents = new THREE.Group();
  accents.name = "upgrade_accents";

  // Lv.2+: Cozy pennant banner & front blossom planter boxes
  const mainFlag = createPennantFlag(spec.bannerColor, b.level >= 3, b.level >= 3 ? 1.04 : 0.88);
  mainFlag.position.set(...spec.bannerPos);
  accents.add(mainFlag);

  for (const pos of spec.planters) {
    const planter = createMiniPlanter(spec.accentColor);
    planter.position.set(...pos);
    accents.add(planter);
  }

  // Lv.3: Gleaming golden roof weathervane/finial + opposite companion pennant
  if (b.level >= 3) {
    const vane = createGoldenWeathervane();
    vane.position.set(...spec.apex);
    accents.add(vane);

    const mirrorFlag = createPennantFlag(spec.accentColor, true, 0.82);
    mirrorFlag.position.set(-spec.bannerPos[0], spec.bannerPos[1], spec.bannerPos[2]);
    mirrorFlag.rotation.y = Math.PI;
    accents.add(mirrorFlag);
  }

  b.mesh.add(accents);
}

/**
 * Gently animates Lv.2/Lv.3 pennants and Lv.3 golden weathervanes in the breeze.
 */
export function animateBuildingUpgradeAccents(b: BuildingInstance, elapsed: number): void {
  if (!b.constructed || b.level <= 1) return;
  const accents = b.mesh.getObjectByName("upgrade_accents");
  if (!accents) return;

  const phase = b.gx * 1.13 + b.gz * 0.77;
  accents.traverse((child) => {
    if (child.name === "pennant_cloth") {
      child.rotation.y = Math.sin(elapsed * 3.4 + phase) * 0.18;
    } else if (child.name === "weathervane_arrow") {
      child.rotation.y = Math.sin(elapsed * 0.65 + phase) * 0.45;
    }
  });
}

// Shared materials for villager carried goods
const carryMaterials = {
  bark: new THREE.MeshStandardMaterial({ color: 0x6f4728, roughness: 0.9, flatShading: true }),
  woodEnd: new THREE.MeshStandardMaterial({ color: 0xc99c66, roughness: 0.85, flatShading: true }),
  twine: new THREE.MeshStandardMaterial({ color: 0xdcc38a, roughness: 0.9, flatShading: true }),
  plank: new THREE.MeshStandardMaterial({ color: 0xd8a86a, roughness: 0.82, flatShading: true }),
  stone: new THREE.MeshStandardMaterial({ color: 0x8d959e, roughness: 0.92, flatShading: true }),
  stoneLight: new THREE.MeshStandardMaterial({
    color: 0xaab2ba,
    roughness: 0.9,
    flatShading: true,
  }),
  wheat: new THREE.MeshStandardMaterial({ color: 0xf0c248, roughness: 0.84, flatShading: true }),
  fish: new THREE.MeshStandardMaterial({
    color: 0x6baed6,
    roughness: 0.4,
    metalness: 0.2,
    flatShading: true,
  }),
  fishFin: new THREE.MeshStandardMaterial({ color: 0x3b7aa8, roughness: 0.55, flatShading: true }),
  bread: new THREE.MeshStandardMaterial({ color: 0xd48b3b, roughness: 0.78, flatShading: true }),
  breadScore: new THREE.MeshStandardMaterial({
    color: 0xf4cf84,
    roughness: 0.8,
    flatShading: true,
  }),
  iron: new THREE.MeshStandardMaterial({
    color: 0x5c6470,
    roughness: 0.35,
    metalness: 0.8,
    flatShading: true,
  }),
  crate: new THREE.MeshStandardMaterial({ color: 0x9b6b3e, roughness: 0.86, flatShading: true }),
};

/**
 * Builds a cute low-poly carried resource prop held in front of a returning villager.
 */
export function createCarriedResourceMesh(
  resource: keyof ResourceBag,
  job: VillagerJob,
): THREE.Group {
  const group = new THREE.Group();
  group.name = "carried_resource";
  // Hold neatly in front of torso (+Z is forward for villagers)
  group.position.set(0, 0.34, 0.22);

  if (resource === "wood") {
    // Cozy bundle of 3 timber logs tied with twine
    const logGeo = new THREE.CylinderGeometry(0.048, 0.048, 0.34, 6);
    logGeo.rotateZ(Math.PI / 2);
    const positions: readonly [number, number, number][] = [
      [0, -0.025, -0.035],
      [0, -0.025, 0.035],
      [0, 0.04, 0],
    ];
    for (const [x, y, z] of positions) {
      const log = new THREE.Mesh(logGeo, carryMaterials.bark);
      log.position.set(x, y, z);
      log.castShadow = true;
      group.add(log);
    }
    const band = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.14, 0.15), carryMaterials.twine);
    group.add(band);
    return group;
  }

  if (resource === "planks") {
    // Neat stack of 3 sawn timber planks
    for (let i = 0; i < 3; i++) {
      const plank = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.036, 0.14), carryMaterials.plank);
      plank.position.y = (i - 1) * 0.044;
      plank.rotation.y = (i - 1) * 0.06;
      plank.castShadow = true;
      group.add(plank);
    }
    return group;
  }

  if (resource === "stone") {
    // Faceted cobblestone / ore block cluster
    const mainRock = new THREE.Mesh(new THREE.DodecahedronGeometry(0.11, 0), carryMaterials.stone);
    mainRock.scale.set(1.15, 0.85, 1.0);
    mainRock.castShadow = true;
    group.add(mainRock);

    const sideRock = new THREE.Mesh(
      new THREE.DodecahedronGeometry(0.068, 0),
      carryMaterials.stoneLight,
    );
    sideRock.position.set(0.075, 0.03, 0.03);
    sideRock.castShadow = true;
    group.add(sideRock);
    return group;
  }

  if (resource === "food" && job === "fisherman") {
    // Stylized silver-blue catch
    const body = new THREE.Mesh(new THREE.SphereGeometry(0.085, 7, 6), carryMaterials.fish);
    body.scale.set(1.65, 0.85, 0.65);
    body.castShadow = true;
    group.add(body);

    const tail = new THREE.Mesh(new THREE.ConeGeometry(0.065, 0.11, 4), carryMaterials.fishFin);
    tail.rotation.z = Math.PI / 2;
    tail.position.x = -0.15;
    group.add(tail);

    const dorsal = new THREE.Mesh(new THREE.ConeGeometry(0.035, 0.07, 4), carryMaterials.fishFin);
    dorsal.position.set(0, 0.08, 0);
    group.add(dorsal);
    return group;
  }

  if (resource === "food") {
    // Golden tied wheat sheaf bundle
    const sheaf = new THREE.Mesh(
      new THREE.CylinderGeometry(0.085, 0.06, 0.28, 7),
      carryMaterials.wheat,
    );
    sheaf.rotation.z = Math.PI / 2;
    sheaf.castShadow = true;
    group.add(sheaf);

    const fan = new THREE.Mesh(new THREE.ConeGeometry(0.1, 0.13, 7), carryMaterials.wheat);
    fan.rotation.z = -Math.PI / 2;
    fan.position.x = 0.15;
    group.add(fan);

    const tie = new THREE.Mesh(
      new THREE.CylinderGeometry(0.072, 0.072, 0.04, 7),
      carryMaterials.twine,
    );
    tie.rotation.z = Math.PI / 2;
    group.add(tie);
    return group;
  }

  if (resource === "bread") {
    // Warm golden artisan bread loaf with crust scores
    const loaf = new THREE.Mesh(new THREE.SphereGeometry(0.095, 8, 6), carryMaterials.bread);
    loaf.scale.set(1.55, 0.85, 1.0);
    loaf.castShadow = true;
    group.add(loaf);

    for (const ox of [-0.05, 0.0, 0.05] as const) {
      const score = new THREE.Mesh(
        new THREE.BoxGeometry(0.022, 0.02, 0.11),
        carryMaterials.breadScore,
      );
      score.position.set(ox, 0.072, 0);
      score.rotation.y = 0.35;
      group.add(score);
    }
    return group;
  }

  // tools: neat wooden tool crate with forged iron hammer resting on top
  const crate = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.13, 0.16), carryMaterials.crate);
  crate.castShadow = true;
  group.add(crate);

  const handle = new THREE.Mesh(
    new THREE.CylinderGeometry(0.016, 0.016, 0.22, 5),
    carryMaterials.bark,
  );
  handle.rotation.z = Math.PI / 2;
  handle.position.set(-0.02, 0.085, 0);
  group.add(handle);

  const head = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.07, 0.07), carryMaterials.iron);
  head.position.set(0.07, 0.085, 0);
  head.castShadow = true;
  group.add(head);

  return group;
}
