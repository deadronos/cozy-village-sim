import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { WebGPURenderer } from "three/webgpu";
import type { Season, TimeOfDay } from "./types.ts";

export interface RendererContext {
  renderer:
    | THREE.WebGLRenderer
    | {
        render(scene: THREE.Scene, camera: THREE.Camera): void;
        setSize(w: number, h: number): void;
        setPixelRatio(r: number): void;
        domElement: HTMLCanvasElement;
      };
  backend: "WebGPU" | "WebGL2";
  supportsTSL: boolean;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  sunLight: THREE.DirectionalLight;
  hemiLight: THREE.HemisphereLight;
  setAtmosphere(tod: TimeOfDay, season: Season, immediate?: boolean): void;
  updateAtmosphere(dt: number, elapsed: number): void;
  setPhotoModeCamera(enabled: boolean): void;
  setSpacePanMode(enabled: boolean): void;
  focusOn(x: number, y: number, z: number, immediate?: boolean): void;
  updateCameraFocus(dt: number): void;
  updateTurntable(dt: number, enabled: boolean, keys: Set<string>): void;
  updateKeyboardPan(dt: number, keys: Set<string>): void;
}

interface AtmosphereState {
  zenith: THREE.Color;
  horizon: THREE.Color;
  nadir: THREE.Color;
  bg: THREE.Color;
  fog: THREE.Color;
  sunColor: THREE.Color;
  sunIntensity: number;
  sunPos: THREE.Vector3;
  hemiSky: THREE.Color;
  hemiGround: THREE.Color;
  hemiIntensity: number;
  duskFactor: number;
}

const SKY_PRESETS: Record<
  TimeOfDay,
  {
    zenith: number;
    horizon: number;
    nadir: number;
    bg: number;
    fog: number;
    sunColor: number;
    sunIntensity: number;
    sunPos: [number, number, number];
    hemiSky: number;
    hemiGround: number;
    hemiIntensity: number;
    duskFactor: number;
  }
> = {
  morning: {
    zenith: 0x62aee8,
    horizon: 0xd4eefc,
    nadir: 0x93c4df,
    bg: 0xbce3f7,
    fog: 0xcbe8f6,
    sunColor: 0xfff5dc,
    sunIntensity: 2.3,
    sunPos: [22, 30, 18],
    hemiSky: 0xdff4ff,
    hemiGround: 0x739c57,
    hemiIntensity: 1.05,
    duskFactor: 0,
  },
  golden: {
    zenith: 0x5c7eb8,
    horizon: 0xffcfa0,
    nadir: 0xd4a47e,
    bg: 0xf7cfa0,
    fog: 0xf5d6ad,
    sunColor: 0xffb86b,
    sunIntensity: 2.5,
    sunPos: [30, 21, 14],
    hemiSky: 0xffe0b5,
    hemiGround: 0x6e5f3d,
    hemiIntensity: 0.9,
    duskFactor: 0.12,
  },
  dusk: {
    zenith: 0x101830,
    horizon: 0x354672,
    nadir: 0x1c2540,
    bg: 0x263252,
    fog: 0x2d3a5e,
    sunColor: 0x8ea9e6,
    sunIntensity: 0.95,
    sunPos: [-20, 22, -16],
    hemiSky: 0x5c72ad,
    hemiGround: 0x222838,
    hemiIntensity: 0.65,
    duskFactor: 1,
  },
};

const ATMOSPHERE_TRANSITION_SECONDS = 1.25;

function computeTargetAtmosphere(tod: TimeOfDay, season: Season): AtmosphereState {
  const p = SKY_PRESETS[tod];
  const zenith = new THREE.Color(p.zenith);
  const horizon = new THREE.Color(p.horizon);
  const nadir = new THREE.Color(p.nadir);
  const bg = new THREE.Color(p.bg);
  const fog = new THREE.Color(p.fog);
  const sunColor = new THREE.Color(p.sunColor);

  // Subtle seasonal mood tinting
  if (season === "spring" && tod !== "dusk") {
    zenith.lerp(new THREE.Color(0x6ec0f0), 0.2);
    horizon.lerp(new THREE.Color(0xe2f3fc), 0.25);
    bg.lerp(new THREE.Color(0xcdebf8), 0.25);
    fog.lerp(new THREE.Color(0xdaf0fa), 0.25);
  } else if (season === "autumn" && tod !== "dusk") {
    zenith.lerp(new THREE.Color(0x6a8ab8), 0.24);
    horizon.lerp(new THREE.Color(0xf4d2a8), 0.3);
    bg.lerp(new THREE.Color(0xf0cba0), 0.28);
    fog.lerp(new THREE.Color(0xf0d2ae), 0.28);
    sunColor.lerp(new THREE.Color(0xffc078), 0.25);
  } else if (season === "winter") {
    zenith.lerp(new THREE.Color(tod === "dusk" ? 0x0e162b : 0x8eb2d4), 0.42);
    horizon.lerp(new THREE.Color(tod === "dusk" ? 0x263556 : 0xe0edf6), 0.45);
    nadir.lerp(new THREE.Color(tod === "dusk" ? 0x162038 : 0xb2c8dc), 0.45);
    bg.lerp(new THREE.Color(tod === "dusk" ? 0x1c2844 : 0xd0e2f0), 0.45);
    fog.lerp(new THREE.Color(tod === "dusk" ? 0x243252 : 0xdbe9f4), 0.45);
    sunColor.lerp(new THREE.Color(0xe6f2ff), 0.3);
  }

  return {
    zenith,
    horizon,
    nadir,
    bg,
    fog,
    sunColor,
    sunIntensity: season === "winter" && tod !== "dusk" ? p.sunIntensity * 0.9 : p.sunIntensity,
    sunPos: new THREE.Vector3(...p.sunPos),
    hemiSky: new THREE.Color(p.hemiSky),
    hemiGround: new THREE.Color(season === "winter" && tod !== "dusk" ? 0xaabcc9 : p.hemiGround),
    hemiIntensity: p.hemiIntensity,
    duskFactor: p.duskFactor,
  };
}

function cloneAtmosphere(a: AtmosphereState): AtmosphereState {
  return {
    zenith: a.zenith.clone(),
    horizon: a.horizon.clone(),
    nadir: a.nadir.clone(),
    bg: a.bg.clone(),
    fog: a.fog.clone(),
    sunColor: a.sunColor.clone(),
    sunIntensity: a.sunIntensity,
    sunPos: a.sunPos.clone(),
    hemiSky: a.hemiSky.clone(),
    hemiGround: a.hemiGround.clone(),
    hemiIntensity: a.hemiIntensity,
    duskFactor: a.duskFactor,
  };
}

function copyAtmosphere(dst: AtmosphereState, src: AtmosphereState): void {
  dst.zenith.copy(src.zenith);
  dst.horizon.copy(src.horizon);
  dst.nadir.copy(src.nadir);
  dst.bg.copy(src.bg);
  dst.fog.copy(src.fog);
  dst.sunColor.copy(src.sunColor);
  dst.sunIntensity = src.sunIntensity;
  dst.sunPos.copy(src.sunPos);
  dst.hemiSky.copy(src.hemiSky);
  dst.hemiGround.copy(src.hemiGround);
  dst.hemiIntensity = src.hemiIntensity;
  dst.duskFactor = src.duskFactor;
}

export async function createRendererContext(canvas: HTMLCanvasElement): Promise<RendererContext> {
  let backend: "WebGPU" | "WebGL2" = "WebGL2";
  let supportsTSL = false;
  let renderer: RendererContext["renderer"];

  // Prefer Three.js WebGPURenderer (which uses WebGPU when available or WebGLBackend with TSL).
  try {
    const gpuRenderer = new WebGPURenderer({
      canvas,
      antialias: true,
      powerPreference: "high-performance",
    });
    gpuRenderer.shadowMap.enabled = true;
    gpuRenderer.shadowMap.type = THREE.PCFShadowMap;
    gpuRenderer.toneMapping = THREE.ACESFilmicToneMapping;
    gpuRenderer.toneMappingExposure = 1.08;
    await gpuRenderer.init();
    const backendObj = gpuRenderer.backend as { isWebGPUBackend?: boolean } | undefined;
    backend = backendObj?.isWebGPUBackend ? "WebGPU" : "WebGL2";
    supportsTSL = true;
    renderer = gpuRenderer;
  } catch {
    backend = "WebGL2";
    supportsTSL = false;
    renderer = createWebGLFallback(canvas);
  }

  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);

  const scene = new THREE.Scene();
  const sceneBg = new THREE.Color(SKY_PRESETS.morning.bg);
  const sceneFog = new THREE.Fog(SKY_PRESETS.morning.fog, 42, 95);
  scene.background = sceneBg;
  scene.fog = sceneFog;

  // Lightweight stylized gradient sky dome + dusk moon & stars (WebGPU + WebGL2 compatible)
  const skyGroup = new THREE.Group();
  const skyRadius = 135;
  const skyGeo = new THREE.SphereGeometry(skyRadius, 32, 20);
  const skyPosAttr = skyGeo.getAttribute("position");
  const skyColors = new Float32Array(skyPosAttr.count * 3);
  const skyColorAttr = new THREE.BufferAttribute(skyColors, 3);
  skyGeo.setAttribute("color", skyColorAttr);
  const skyMat = new THREE.MeshBasicMaterial({
    vertexColors: true,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
  });
  const skyDome = new THREE.Mesh(skyGeo, skyMat);
  skyDome.renderOrder = -2;
  skyGroup.add(skyDome);

  // Subtle dusk moon + soft outer halo
  const moonGroup = new THREE.Group();
  const moonDiscMat = new THREE.MeshBasicMaterial({
    color: 0xfff6dc,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    fog: false,
  });
  const moonHaloMat = new THREE.MeshBasicMaterial({
    color: 0x8ea9e6,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    fog: false,
  });
  const moonDisc = new THREE.Mesh(new THREE.CircleGeometry(3.8, 24), moonDiscMat);
  const moonHalo = new THREE.Mesh(new THREE.CircleGeometry(7.8, 24), moonHaloMat);
  moonHalo.position.z = -0.2;
  moonGroup.add(moonHalo, moonDisc);
  moonGroup.position.set(-54, 58, -48);
  moonGroup.lookAt(0, 0, 0);
  moonGroup.visible = false;
  skyGroup.add(moonGroup);

  // Subtle dusk starfield across the upper sky dome
  const starCount = 140;
  const starPositions = new Float32Array(starCount * 3);
  let starSeed = 1337;
  const nextStarRand = () => {
    starSeed = (Math.imul(starSeed, 1664525) + 1013904223) >>> 0;
    return starSeed / 4294967296;
  };
  for (let i = 0; i < starCount; i++) {
    const theta = nextStarRand() * Math.PI * 2;
    const phi = Math.acos(0.16 + nextStarRand() * 0.82); // Upper sky hemisphere
    const r = skyRadius - 6;
    starPositions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
    starPositions[i * 3 + 1] = r * Math.cos(phi);
    starPositions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
  }
  const starGeo = new THREE.BufferGeometry();
  starGeo.setAttribute("position", new THREE.BufferAttribute(starPositions, 3));
  const starMat = new THREE.PointsMaterial({
    color: 0xfff7e2,
    size: 1.15,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    fog: false,
    sizeAttenuation: true,
  });
  const stars = new THREE.Points(starGeo, starMat);
  stars.visible = false;
  skyGroup.add(stars);
  scene.add(skyGroup);

  const tmpSkyCol = new THREE.Color();
  const updateSkyDomeColors = (zenith: THREE.Color, horizon: THREE.Color, nadir: THREE.Color) => {
    for (let i = 0; i < skyPosAttr.count; i++) {
      const ny = skyPosAttr.getY(i) / skyRadius;
      if (ny >= 0) {
        const t = Math.pow(ny, 0.62);
        tmpSkyCol.copy(horizon).lerp(zenith, t);
      } else {
        const t = Math.min(1, -ny * 2.2);
        tmpSkyCol.copy(horizon).lerp(nadir, t);
      }
      skyColorAttr.setXYZ(i, tmpSkyCol.r, tmpSkyCol.g, tmpSkyCol.b);
    }
    skyColorAttr.needsUpdate = true;
  };

  const camera = new THREE.PerspectiveCamera(38, window.innerWidth / window.innerHeight, 0.5, 180);
  camera.position.set(22, 23, 22);

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.screenSpacePanning = false;
  controls.minDistance = 10;
  controls.maxDistance = 46;
  controls.maxPolarAngle = Math.PI * 0.43;
  controls.minPolarAngle = Math.PI * 0.14;
  controls.target.set(0, 0, 0);
  // Keep left-click free for building/painting; right-drag orbits, middle-drag or Space+left-drag pans
  controls.mouseButtons = {
    LEFT: null as unknown as THREE.MOUSE,
    MIDDLE: THREE.MOUSE.PAN,
    RIGHT: THREE.MOUSE.ROTATE,
  };
  controls.touches = {
    ONE: THREE.TOUCH.ROTATE,
    TWO: THREE.TOUCH.DOLLY_PAN,
  };
  controls.update();

  const hemiLight = new THREE.HemisphereLight(
    SKY_PRESETS.morning.hemiSky,
    SKY_PRESETS.morning.hemiGround,
    SKY_PRESETS.morning.hemiIntensity,
  );
  scene.add(hemiLight);

  const sunLight = new THREE.DirectionalLight(
    SKY_PRESETS.morning.sunColor,
    SKY_PRESETS.morning.sunIntensity,
  );
  sunLight.position.set(...SKY_PRESETS.morning.sunPos);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(2048, 2048);
  sunLight.shadow.camera.near = 2;
  sunLight.shadow.camera.far = 100;
  const d = 32;
  sunLight.shadow.camera.left = -d;
  sunLight.shadow.camera.right = d;
  sunLight.shadow.camera.top = d;
  sunLight.shadow.camera.bottom = -d;
  sunLight.shadow.bias = -0.0008;
  scene.add(sunLight);

  const currentAtmo = computeTargetAtmosphere("morning", "summer");
  const fromAtmo = cloneAtmosphere(currentAtmo);
  const targetAtmo = cloneAtmosphere(currentAtmo);
  let transitionProgress = 1;

  const applyCurrentAtmosphere = (elapsed = 0) => {
    sceneBg.copy(currentAtmo.bg);
    sceneFog.color.copy(currentAtmo.fog);
    sunLight.color.copy(currentAtmo.sunColor);
    sunLight.intensity = currentAtmo.sunIntensity;
    sunLight.position.copy(currentAtmo.sunPos);
    hemiLight.color.copy(currentAtmo.hemiSky);
    hemiLight.groundColor.copy(currentAtmo.hemiGround);
    hemiLight.intensity = currentAtmo.hemiIntensity;

    updateSkyDomeColors(currentAtmo.zenith, currentAtmo.horizon, currentAtmo.nadir);

    const dusk = currentAtmo.duskFactor;
    const showNightSky = dusk > 0.04;
    moonGroup.visible = showNightSky;
    stars.visible = showNightSky;
    if (showNightSky) {
      const nightAlpha = THREE.MathUtils.smoothstep(dusk, 0.08, 0.92);
      moonDiscMat.opacity = nightAlpha * 0.92;
      moonHaloMat.opacity = nightAlpha * 0.24;
      const twinkle = 0.86 + 0.14 * Math.sin(elapsed * 2.1);
      starMat.opacity = nightAlpha * 0.85 * twinkle;
    }
  };

  applyCurrentAtmosphere(0);

  const setAtmosphere = (tod: TimeOfDay, season: Season, immediate = false) => {
    const next = computeTargetAtmosphere(tod, season);
    copyAtmosphere(targetAtmo, next);
    if (immediate) {
      copyAtmosphere(fromAtmo, next);
      copyAtmosphere(currentAtmo, next);
      transitionProgress = 1;
      applyCurrentAtmosphere(0);
    } else {
      copyAtmosphere(fromAtmo, currentAtmo);
      transitionProgress = 0;
    }
  };

  const updateAtmosphere = (dt: number, elapsed: number) => {
    skyGroup.position.copy(camera.position);

    if (transitionProgress < 1) {
      transitionProgress = Math.min(1, transitionProgress + dt / ATMOSPHERE_TRANSITION_SECONDS);
      const t = transitionProgress * transitionProgress * (3 - 2 * transitionProgress);

      currentAtmo.zenith.copy(fromAtmo.zenith).lerp(targetAtmo.zenith, t);
      currentAtmo.horizon.copy(fromAtmo.horizon).lerp(targetAtmo.horizon, t);
      currentAtmo.nadir.copy(fromAtmo.nadir).lerp(targetAtmo.nadir, t);
      currentAtmo.bg.copy(fromAtmo.bg).lerp(targetAtmo.bg, t);
      currentAtmo.fog.copy(fromAtmo.fog).lerp(targetAtmo.fog, t);
      currentAtmo.sunColor.copy(fromAtmo.sunColor).lerp(targetAtmo.sunColor, t);
      currentAtmo.sunIntensity = THREE.MathUtils.lerp(
        fromAtmo.sunIntensity,
        targetAtmo.sunIntensity,
        t,
      );
      currentAtmo.sunPos.copy(fromAtmo.sunPos).lerp(targetAtmo.sunPos, t);
      currentAtmo.hemiSky.copy(fromAtmo.hemiSky).lerp(targetAtmo.hemiSky, t);
      currentAtmo.hemiGround.copy(fromAtmo.hemiGround).lerp(targetAtmo.hemiGround, t);
      currentAtmo.hemiIntensity = THREE.MathUtils.lerp(
        fromAtmo.hemiIntensity,
        targetAtmo.hemiIntensity,
        t,
      );
      currentAtmo.duskFactor = THREE.MathUtils.lerp(fromAtmo.duskFactor, targetAtmo.duskFactor, t);

      applyCurrentAtmosphere(elapsed);
    } else if (currentAtmo.duskFactor > 0.04) {
      const nightAlpha = THREE.MathUtils.smoothstep(currentAtmo.duskFactor, 0.08, 0.92);
      const twinkle = 0.86 + 0.14 * Math.sin(elapsed * 2.1);
      starMat.opacity = nightAlpha * 0.85 * twinkle;
    }
  };

  const forward = new THREE.Vector3();
  const right = new THREE.Vector3();
  let isUserOrbiting = false;
  let isPhotoMode = false;
  let isSpacePanning = false;

  interface FocusTween {
    startTarget: THREE.Vector3;
    endTarget: THREE.Vector3;
    elapsed: number;
    duration: number;
  }
  let focusTween: FocusTween | null = null;
  const tmpFocusTarget = new THREE.Vector3();
  const tmpFocusDelta = new THREE.Vector3();

  const applyMouseButtons = () => {
    controls.mouseButtons = {
      LEFT: isSpacePanning
        ? THREE.MOUSE.PAN
        : isPhotoMode
          ? THREE.MOUSE.ROTATE
          : (null as unknown as THREE.MOUSE),
      MIDDLE: THREE.MOUSE.PAN,
      RIGHT: THREE.MOUSE.ROTATE,
    };
  };

  controls.addEventListener("start", () => {
    isUserOrbiting = true;
    focusTween = null;
  });
  controls.addEventListener("end", () => {
    isUserOrbiting = false;
  });

  const setPhotoModeCamera = (enabled: boolean) => {
    isPhotoMode = enabled;
    if (enabled) {
      // Unlock lower horizon-level diorama angles & closer macro shots
      controls.minDistance = 5.5;
      controls.maxDistance = 56;
      controls.maxPolarAngle = Math.PI * 0.485;
      controls.minPolarAngle = Math.PI * 0.08;
    } else {
      controls.minDistance = 10;
      controls.maxDistance = 46;
      controls.maxPolarAngle = Math.PI * 0.43;
      controls.minPolarAngle = Math.PI * 0.14;
    }
    applyMouseButtons();
    controls.update();
  };

  const setSpacePanMode = (enabled: boolean) => {
    if (isSpacePanning === enabled) return;
    isSpacePanning = enabled;
    applyMouseButtons();
  };

  const focusOn = (x: number, y: number, z: number, immediate = false) => {
    const clampedX = THREE.MathUtils.clamp(x, -24, 24);
    const clampedZ = THREE.MathUtils.clamp(z, -24, 24);
    if (immediate) {
      focusTween = null;
      tmpFocusDelta.set(
        clampedX - controls.target.x,
        y - controls.target.y,
        clampedZ - controls.target.z,
      );
      controls.target.set(clampedX, y, clampedZ);
      camera.position.add(tmpFocusDelta);
      return;
    }
    focusTween = {
      startTarget: controls.target.clone(),
      endTarget: new THREE.Vector3(clampedX, y, clampedZ),
      elapsed: 0,
      duration: 0.35,
    };
  };

  const updateCameraFocus = (dt: number) => {
    if (!focusTween) return;
    focusTween.elapsed += dt;
    const t = Math.min(1, focusTween.elapsed / focusTween.duration);
    // Smooth ease-out cubic
    const eased = 1 - (1 - t) ** 3;
    tmpFocusTarget.lerpVectors(focusTween.startTarget, focusTween.endTarget, eased);
    tmpFocusDelta.copy(tmpFocusTarget).sub(controls.target);
    controls.target.copy(tmpFocusTarget);
    camera.position.add(tmpFocusDelta);
    if (t >= 1) {
      focusTween = null;
    }
  };

  const updateTurntable = (dt: number, enabled: boolean, keys: Set<string>) => {
    if (!enabled || isUserOrbiting || keys.has("KeyQ") || keys.has("KeyE")) return;
    const orbitSpeed = 0.13 * dt; // Gentle relaxing turntable showcase orbit
    const offset = camera.position.clone().sub(controls.target);
    offset.applyAxisAngle(THREE.Object3D.DEFAULT_UP, orbitSpeed);
    camera.position.copy(controls.target).add(offset);
  };

  const updateKeyboardPan = (dt: number, keys: Set<string>) => {
    const panSpeed = 18 * dt;
    const rotSpeed = 1.6 * dt;

    camera.getWorldDirection(forward);
    forward.y = 0;
    forward.normalize();
    right.crossVectors(forward, THREE.Object3D.DEFAULT_UP).normalize();

    const move = new THREE.Vector3();
    if (keys.has("KeyW") || keys.has("ArrowUp")) move.add(forward);
    if (keys.has("KeyS") || keys.has("ArrowDown")) move.sub(forward);
    if (keys.has("KeyD") || keys.has("ArrowRight")) move.add(right);
    if (keys.has("KeyA") || keys.has("ArrowLeft")) move.sub(right);

    if (move.lengthSq() > 0) {
      focusTween = null;
      move.normalize().multiplyScalar(panSpeed);
      controls.target.add(move);
      camera.position.add(move);
    }

    if (keys.has("KeyQ") || keys.has("KeyE")) {
      focusTween = null;
      const angle = keys.has("KeyQ") ? rotSpeed : -rotSpeed;
      const offset = camera.position.clone().sub(controls.target);
      offset.applyAxisAngle(THREE.Object3D.DEFAULT_UP, angle);
      camera.position.copy(controls.target).add(offset);
    }

    // Clamp camera target to island bounds (also guards Space/middle/touch panning)
    const clampedX = THREE.MathUtils.clamp(controls.target.x, -24, 24);
    const clampedZ = THREE.MathUtils.clamp(controls.target.z, -24, 24);
    if (clampedX !== controls.target.x || clampedZ !== controls.target.z) {
      camera.position.x += clampedX - controls.target.x;
      camera.position.z += clampedZ - controls.target.z;
      controls.target.x = clampedX;
      controls.target.z = clampedZ;
    }
  };

  window.addEventListener("resize", () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  return {
    renderer,
    backend,
    supportsTSL,
    scene,
    camera,
    controls,
    sunLight,
    hemiLight,
    setAtmosphere,
    updateAtmosphere,
    setPhotoModeCamera,
    setSpacePanMode,
    focusOn,
    updateCameraFocus,
    updateTurntable,
    updateKeyboardPan,
  };
}

function createWebGLFallback(canvas: HTMLCanvasElement): THREE.WebGLRenderer {
  const gl = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    powerPreference: "high-performance",
  });
  gl.shadowMap.enabled = true;
  gl.shadowMap.type = THREE.PCFSoftShadowMap;
  gl.toneMapping = THREE.ACESFilmicToneMapping;
  gl.toneMappingExposure = 1.08;
  return gl;
}
