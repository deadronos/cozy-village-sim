import * as THREE from "three";
import type { BuildingInstance, TimeOfDay } from "./types.ts";

export type ProceduralLandmarkKind = "wishing_fountain" | "bandstand" | "lighthouse";

export const PROCEDURAL_LANDMARK_KINDS = new Set<ProceduralLandmarkKind>([
  "wishing_fountain",
  "bandstand",
  "lighthouse",
]);

function makeMat(
  color: number,
  options: {
    roughness?: number;
    metalness?: number;
    emissive?: number;
    emissiveIntensity?: number;
    transparent?: boolean;
    opacity?: number;
    name?: string;
    side?: THREE.Side;
    depthWrite?: boolean;
  } = {},
): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    color,
    roughness: options.roughness ?? 0.88,
    metalness: options.metalness ?? 0.04,
    flatShading: true,
    transparent: options.transparent ?? false,
    opacity: options.opacity ?? 1,
    side: options.side ?? THREE.FrontSide,
    depthWrite: options.depthWrite ?? true,
  });
  if (options.emissive !== undefined) {
    mat.emissive.setHex(options.emissive);
    mat.emissiveIntensity = options.emissiveIntensity ?? 0.6;
  }
  if (options.name) {
    mat.name = options.name;
  }
  return mat;
}

/**
 * Procedural low-poly Wishing Fountain: octagonal stone basin, shimmering turquoise water,
 * tiered central pedestal, golden finial, and gentle animated water droplets.
 */
export function buildWishingFountainTemplate(): THREE.Group {
  const root = new THREE.Group();

  const stoneMat = makeMat(0xb6bcc2, { roughness: 0.92 });
  const stoneTrimMat = makeMat(0xd2d6da, { roughness: 0.88 });
  const waterMat = makeMat(0x52c7d8, {
    roughness: 0.25,
    metalness: 0.1,
    transparent: true,
    opacity: 0.86,
  });
  const goldMat = makeMat(0xf4c542, { roughness: 0.35, metalness: 0.72 });
  const splashMat = makeMat(0xdbf7ff, {
    roughness: 0.2,
    transparent: true,
    opacity: 0.85,
  });

  // Base cobblestone plinth
  const plinth = new THREE.Mesh(new THREE.CylinderGeometry(0.84, 0.9, 0.14, 8), stoneMat);
  plinth.position.y = 0.07;
  root.add(plinth);

  // Outer basin walls (8 faceted segments around the octagon)
  const rimRing = new THREE.Mesh(new THREE.CylinderGeometry(0.76, 0.72, 0.34, 8), stoneTrimMat);
  rimRing.position.y = 0.3;
  root.add(rimRing);

  // Water surface inside basin
  const waterDisc = new THREE.Mesh(new THREE.CylinderGeometry(0.64, 0.64, 0.06, 8), waterMat);
  waterDisc.position.y = 0.45;
  waterDisc.name = "fountain_water";
  root.add(waterDisc);

  // Central tiered stone column
  const colLower = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.24, 0.62, 8), stoneMat);
  colLower.position.y = 0.62;
  root.add(colLower);

  const upperBowl = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.18, 0.18, 8), stoneTrimMat);
  upperBowl.position.y = 0.96;
  root.add(upperBowl);

  const upperWater = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.05, 8), waterMat);
  upperWater.position.y = 1.04;
  root.add(upperWater);

  const colTop = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.12, 0.32, 6), stoneMat);
  colTop.position.y = 1.2;
  root.add(colTop);

  const finial = new THREE.Mesh(new THREE.OctahedronGeometry(0.11, 0), goldMat);
  finial.position.y = 1.44;
  root.add(finial);

  // Animated water-jet droplets around the upper spout
  const dropletGeo = new THREE.DodecahedronGeometry(0.048, 0);
  for (let i = 0; i < 6; i++) {
    const angle = (i / 6) * Math.PI * 2;
    const drop = new THREE.Mesh(dropletGeo, splashMat);
    drop.name = `fountain_droplet_${i}`;
    drop.position.set(Math.cos(angle) * 0.22, 1.15, Math.sin(angle) * 0.22);
    drop.userData["angle"] = angle;
    drop.userData["phase"] = i * 1.05;
    root.add(drop);
  }

  // Little gold wishing coins sparkling on the basin rim
  const coinGeo = new THREE.CylinderGeometry(0.032, 0.032, 0.015, 6);
  for (const [cx, cz] of [
    [0.45, 0.2],
    [-0.38, 0.32],
    [0.12, -0.44],
  ] as const) {
    const coin = new THREE.Mesh(coinGeo, goldMat);
    coin.position.set(cx, 0.49, cz);
    root.add(coin);
  }

  root.traverse((child) => {
    if (child instanceof THREE.Mesh) {
      child.castShadow = true;
      child.receiveShadow = true;
    }
  });
  return root;
}

/**
 * Procedural low-poly Village Bandstand: raised octagonal timber pavilion, turned posts,
 * railings, warm hanging dusk lanterns, and a cozy terracotta pagoda roof.
 */
export function buildBandstandTemplate(): THREE.Group {
  const root = new THREE.Group();

  const stoneBaseMat = makeMat(0x8e959c, { roughness: 0.92 });
  const timberMat = makeMat(0x8c5c34, { roughness: 0.86 });
  const deckMat = makeMat(0xb98552, { roughness: 0.84 });
  const creamMat = makeMat(0xf4ead5, { roughness: 0.82 });
  const roofMat = makeMat(0xc45642, { roughness: 0.82 });
  const goldMat = makeMat(0xf4c542, { roughness: 0.32, metalness: 0.72 });
  const lanternGlowMat = makeMat(0xfff0b8, {
    roughness: 0.3,
    emissive: 0xffc857,
    emissiveIntensity: 0.65,
    name: "lantern_glow",
  });

  // Raised octagonal stone & wood platform
  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.86, 0.92, 0.26, 8), stoneBaseMat);
  base.position.y = 0.13;
  root.add(base);

  const deck = new THREE.Mesh(new THREE.CylinderGeometry(0.84, 0.84, 0.08, 8), deckMat);
  deck.position.y = 0.3;
  root.add(deck);

  // Front entry steps (+Z)
  const step1 = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.12, 0.24), timberMat);
  step1.position.set(0, 0.06, 0.92);
  const step2 = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.12, 0.2), deckMat);
  step2.position.set(0, 0.18, 0.82);
  root.add(step1, step2);

  // 6 perimeter posts + warm hanging lanterns + railings (leaving front opening clear)
  const postGeo = new THREE.CylinderGeometry(0.042, 0.048, 1.08, 6);
  const lanternGeo = new THREE.OctahedronGeometry(0.075, 0);
  const postCount = 6;
  const radius = 0.72;
  for (let i = 0; i < postCount; i++) {
    const angle = (i / postCount) * Math.PI * 2 + Math.PI / 6;
    const px = Math.cos(angle) * radius;
    const pz = Math.sin(angle) * radius;

    const post = new THREE.Mesh(postGeo, creamMat);
    post.position.set(px, 0.86, pz);
    root.add(post);

    // Hanging lantern on alternating posts
    if (i % 2 === 0) {
      const lamp = new THREE.Mesh(lanternGeo, lanternGlowMat);
      lamp.name = "lantern_glass";
      lamp.position.set(px * 0.88, 1.26, pz * 0.88);
      root.add(lamp);
    }

    // Railing between consecutive posts except the front entrance gap
    const nextAngle = ((i + 1) / postCount) * Math.PI * 2 + Math.PI / 6;
    const midAngle = (angle + nextAngle) / 2;
    const isFrontGap = Math.sin(midAngle) > 0.75;
    if (!isFrontGap) {
      const nx = Math.cos(nextAngle) * radius;
      const nz = Math.sin(nextAngle) * radius;
      const len = Math.hypot(nx - px, nz - pz);
      const rail = new THREE.Mesh(new THREE.BoxGeometry(len, 0.05, 0.045), timberMat);
      rail.position.set((px + nx) / 2, 0.62, (pz + nz) / 2);
      rail.rotation.y = -Math.atan2(nz - pz, nx - px);
      root.add(rail);
    }
  }

  // Music stand centerpiece
  const standPole = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.03, 0.56, 6), timberMat);
  standPole.position.set(0, 0.62, -0.1);
  const standDesk = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.16, 0.03), creamMat);
  standDesk.position.set(0, 0.9, -0.08);
  standDesk.rotation.x = -0.45;
  root.add(standPole, standDesk);

  // Decorative eaves ring + pitched octagonal roof
  const eaves = new THREE.Mesh(new THREE.CylinderGeometry(0.96, 0.98, 0.1, 8), creamMat);
  eaves.position.y = 1.42;
  root.add(eaves);

  const roof = new THREE.Mesh(new THREE.ConeGeometry(1.06, 0.74, 8), roofMat);
  roof.position.y = 1.84;
  roof.name = "roof_body";
  root.add(roof);

  const spire = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.032, 0.28, 6), goldMat);
  spire.position.y = 2.3;
  const orb = new THREE.Mesh(new THREE.OctahedronGeometry(0.07, 0), goldMat);
  orb.position.y = 2.46;
  root.add(spire, orb);

  root.traverse((child) => {
    if (child instanceof THREE.Mesh) {
      child.castShadow = true;
      child.receiveShadow = true;
    }
  });
  return root;
}

/**
 * Procedural low-poly Coastal Lighthouse: stone foundation, crimson-and-white striped tower,
 * gallery balcony, glowing lantern room with rotating warm beacon cone, and crimson cap roof.
 */
export function buildLighthouseTemplate(): THREE.Group {
  const root = new THREE.Group();

  const stoneMat = makeMat(0x88919a, { roughness: 0.94 });
  const whiteMat = makeMat(0xf7f2e8, { roughness: 0.84 });
  const redMat = makeMat(0xc9423a, { roughness: 0.82 });
  const ironMat = makeMat(0x3a404a, { roughness: 0.45, metalness: 0.65 });
  const doorMat = makeMat(0x6e472b, { roughness: 0.88 });
  const lanternGlowMat = makeMat(0xfff5c4, {
    roughness: 0.2,
    emissive: 0xffd260,
    emissiveIntensity: 0.9,
    name: "lantern_glow",
  });
  const beamMat = new THREE.MeshBasicMaterial({
    color: 0xffe799,
    transparent: true,
    opacity: 0.18,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  // Rocky coastal foundation
  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.76, 0.88, 0.34, 8), stoneMat);
  base.position.y = 0.17;
  root.add(base);

  // 4 tapered striped tower tiers (white / red / white / red)
  const tiers: Array<{ rTop: number; rBot: number; h: number; y: number; mat: THREE.Material }> = [
    { rTop: 0.56, rBot: 0.66, h: 0.62, y: 0.65, mat: whiteMat },
    { rTop: 0.48, rBot: 0.56, h: 0.58, y: 1.25, mat: redMat },
    { rTop: 0.41, rBot: 0.48, h: 0.56, y: 1.82, mat: whiteMat },
    { rTop: 0.36, rBot: 0.41, h: 0.48, y: 2.34, mat: redMat },
  ];
  for (const t of tiers) {
    const seg = new THREE.Mesh(new THREE.CylinderGeometry(t.rTop, t.rBot, t.h, 8), t.mat);
    seg.position.y = t.y;
    root.add(seg);
  }

  // Cozy wooden door at the base (+Z)
  const door = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.4, 0.08), doorMat);
  door.position.set(0, 0.54, 0.62);
  root.add(door);

  // Gallery deck & iron railing
  const gallery = new THREE.Mesh(new THREE.CylinderGeometry(0.52, 0.44, 0.12, 8), ironMat);
  gallery.position.y = 2.64;
  root.add(gallery);

  const railRing = new THREE.Mesh(new THREE.TorusGeometry(0.48, 0.025, 5, 8), ironMat);
  railRing.rotation.x = Math.PI / 2;
  railRing.position.y = 2.84;
  root.add(railRing);

  // Glowing lantern room
  const lanternGlass = new THREE.Mesh(
    new THREE.CylinderGeometry(0.3, 0.3, 0.44, 8),
    lanternGlowMat,
  );
  lanternGlass.position.y = 2.92;
  lanternGlass.name = "lantern_glass";
  root.add(lanternGlass);

  // Rotating beacon light beam pivot
  const beamPivot = new THREE.Group();
  beamPivot.name = "lighthouse_beacon";
  beamPivot.position.y = 2.94;

  const beamGeo = new THREE.ConeGeometry(0.95, 4.4, 10, 1, true);
  beamGeo.translate(0, -2.2, 0);
  beamGeo.rotateX(Math.PI / 2);

  const beamFwd = new THREE.Mesh(beamGeo, beamMat);
  beamFwd.name = "lighthouse_beam_mesh";
  beamFwd.castShadow = false;
  beamFwd.receiveShadow = false;
  beamPivot.add(beamFwd);

  const beamBack = new THREE.Mesh(beamGeo, beamMat);
  beamBack.name = "lighthouse_beam_mesh";
  beamBack.rotation.y = Math.PI;
  beamBack.castShadow = false;
  beamBack.receiveShadow = false;
  beamPivot.add(beamBack);

  root.add(beamPivot);

  // Domed crimson cap roof
  const cap = new THREE.Mesh(new THREE.ConeGeometry(0.38, 0.42, 8), redMat);
  cap.position.y = 3.35;
  cap.name = "cap_roof";
  root.add(cap);

  const finial = new THREE.Mesh(new THREE.OctahedronGeometry(0.06, 0), ironMat);
  finial.position.y = 3.6;
  root.add(finial);

  root.traverse((child) => {
    if (child instanceof THREE.Mesh && child.name !== "lighthouse_beam_mesh") {
      child.castShadow = true;
      child.receiveShadow = true;
    }
  });
  return root;
}

export function buildProceduralLandmarkTemplate(kind: ProceduralLandmarkKind): THREE.Group {
  switch (kind) {
    case "wishing_fountain":
      return buildWishingFountainTemplate();
    case "bandstand":
      return buildBandstandTemplate();
    case "lighthouse":
      return buildLighthouseTemplate();
  }
}

/**
 * Animates landmark-specific details (fountain water droplets & lighthouse sweeping beacon).
 */
export function animateLandmarkVisuals(
  b: BuildingInstance,
  elapsed: number,
  timeOfDay: TimeOfDay,
): void {
  if (!b.constructed) return;

  if (b.kind === "wishing_fountain") {
    b.mesh.traverse((child) => {
      if (child.name.startsWith("fountain_droplet_")) {
        const angle = (child.userData["angle"] as number | undefined) ?? 0;
        const phase = (child.userData["phase"] as number | undefined) ?? 0;
        const cycle = (elapsed * 1.45 + phase) % 1;
        const r = 0.06 + cycle * 0.42;
        const arcY = 1.24 + Math.sin(cycle * Math.PI) * 0.26 - cycle * 0.72;
        child.position.set(Math.cos(angle) * r, Math.max(0.48, arcY), Math.sin(angle) * r);
        const s = 0.65 + Math.sin(cycle * Math.PI) * 0.55;
        child.scale.setScalar(s);
      }
    });
    return;
  }

  if (b.kind === "lighthouse") {
    const beacon = b.mesh.getObjectByName("lighthouse_beacon");
    if (beacon) {
      beacon.rotation.y = elapsed * 0.9 + b.gx * 0.4;
      const targetOpacity = timeOfDay === "dusk" ? 0.26 : timeOfDay === "golden" ? 0.14 : 0.04;
      beacon.traverse((child) => {
        if (child instanceof THREE.Mesh && child.name === "lighthouse_beam_mesh") {
          const mat = child.material as THREE.MeshBasicMaterial;
          mat.opacity = targetOpacity;
          child.visible = targetOpacity > 0.05;
        }
      });
    }
  }
}
