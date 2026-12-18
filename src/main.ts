import * as THREE from "three";
import { AssetLibrary } from "./game/assets.ts";
import { CozyAudio } from "./game/audio.ts";
import { CloudSystem } from "./game/clouds.ts";
import { compositePostcardCanvas, downloadPostcardPng } from "./game/postcard.ts";
import { createRendererContext } from "./game/renderer.ts";
import { VillageSimulation } from "./game/simulation.ts";
import { decodeSeedHash, decodeShareHash, loadAutosave, saveAutosave } from "./game/storage.ts";
import { TILE_SIZE, type BuildingKind, type ToolMode } from "./game/types.ts";
import { CozyHud } from "./game/ui.ts";
import { WildlifeSystem } from "./game/wildlife.ts";
import { IslandWorld } from "./game/world.ts";

async function bootstrap(): Promise<void> {
  const appEl = document.getElementById("app");
  const canvas = document.getElementById("game-canvas") as HTMLCanvasElement | null;
  const vignetteEl = document.getElementById("photo-vignette");
  const hudEl = document.getElementById("hud");
  const floatingLayer = document.getElementById("floating-layer");
  const loadingOverlay = document.getElementById("loading-overlay");
  const loadingStatus = document.getElementById("loading-status");
  const loadingBarFill = document.getElementById("loading-bar-fill");
  if (!appEl || !canvas || !hudEl || !floatingLayer) {
    throw new Error("Missing required DOM elements");
  }

  const setLoadingProgress = (pct: number, status: string) => {
    if (loadingBarFill) loadingBarFill.style.width = `${Math.max(4, Math.min(100, pct))}%`;
    if (loadingStatus) loadingStatus.textContent = status;
  };

  setLoadingProgress(10, "Initializing cozy 3D renderer...");
  const ctx = await createRendererContext(canvas);
  const assets = new AssetLibrary();
  await assets.loadAll((loaded, total) => {
    const pct = total > 0 ? 15 + Math.round((loaded / total) * 77) : 92;
    setLoadingProgress(pct, `Loading village models (${loaded}/${total})...`);
  });

  setLoadingProgress(95, "Shaping your cozy island...");
  const audio = new CozyAudio();
  const world = new IslandWorld(ctx.scene, assets, ctx.supportsTSL);
  const clouds = new CloudSystem(ctx.scene);
  const wildlife = new WildlifeSystem(ctx.scene, world);
  const sim = new VillageSimulation(ctx.scene, world, assets, audio, floatingLayer);

  let activeTool: ToolMode = { category: "select" };
  let buildRotation = 0;
  let isPointerDown = false;
  let lastPaintedKey = "";
  let isSpaceHeld = false;
  let didDragWhileSpaceHeld = false;
  let lastNonZeroSpeed = 1;
  const pressedKeys = new Set<string>();

  const focusPosition = (x: number, y: number, z: number, immediate = false) => {
    ctx.focusOn(x, y, z, immediate);
  };

  const focusTownCenter = (immediate = false) => {
    const tc = world.layout.townCenter;
    const pos = world.gridToWorld(tc.gx, tc.gz);
    const elev = world.getTile(tc.gx, tc.gz)?.elevation ?? 0;
    focusPosition(pos.x, elev, pos.z, immediate);
  };

  // Hover tile outline & translucent 3D placement ghost
  const hoverRing = new THREE.Mesh(
    new THREE.RingGeometry(TILE_SIZE * 0.42, TILE_SIZE * 0.5, 4),
    new THREE.MeshBasicMaterial({
      color: 0xffe484,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
    }),
  );
  hoverRing.rotation.x = -Math.PI / 2;
  hoverRing.rotation.z = Math.PI / 4;
  hoverRing.position.y = 0.06;
  hoverRing.visible = false;
  ctx.scene.add(hoverRing);

  // Pulsing 3D selection ring under the selected building or villager
  const selectionRingMat = new THREE.MeshBasicMaterial({
    color: 0xffe484,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.85,
    depthWrite: false,
  });
  const selectionRing = new THREE.Mesh(
    new THREE.RingGeometry(TILE_SIZE * 0.43, TILE_SIZE * 0.54, 36),
    selectionRingMat,
  );
  selectionRing.rotation.x = -Math.PI / 2;
  selectionRing.visible = false;
  ctx.scene.add(selectionRing);

  // Translucent Windmill synergy radius preview (5.5 tiles, matching simulation.ts)
  const WINDMILL_SYNERGY_RADIUS = 5.5 * TILE_SIZE;
  const windmillRangeGroup = new THREE.Group();
  const windmillFillMat = new THREE.MeshBasicMaterial({
    color: 0xf2d16b,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.11,
    depthWrite: false,
  });
  const windmillRimMat = new THREE.MeshBasicMaterial({
    color: 0xf2d16b,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.55,
    depthWrite: false,
  });
  const windmillFill = new THREE.Mesh(
    new THREE.CircleGeometry(WINDMILL_SYNERGY_RADIUS, 64),
    windmillFillMat,
  );
  windmillFill.rotation.x = -Math.PI / 2;
  const windmillRim = new THREE.Mesh(
    new THREE.RingGeometry(WINDMILL_SYNERGY_RADIUS - 0.18, WINDMILL_SYNERGY_RADIUS, 64),
    windmillRimMat,
  );
  windmillRim.rotation.x = -Math.PI / 2;
  windmillRangeGroup.add(windmillFill, windmillRim);
  windmillRangeGroup.visible = false;
  ctx.scene.add(windmillRangeGroup);

  let ghostMesh: THREE.Group | null = null;
  let ghostKind: BuildingKind | null = null;

  const setGhostBuilding = (kind: BuildingKind | null) => {
    if (ghostMesh) {
      ctx.scene.remove(ghostMesh);
      ghostMesh = null;
      ghostKind = null;
    }
    if (!kind) return;
    ghostKind = kind;
    const clone = assets.clone(kind);
    clone.traverse((child) => {
      if (child instanceof THREE.Mesh) {
        child.castShadow = false;
        child.receiveShadow = false;
        const m = (child.material as THREE.MeshStandardMaterial).clone();
        m.transparent = true;
        m.opacity = 0.58;
        child.material = m;
      }
    });
    clone.visible = false;
    ctx.scene.add(clone);
    ghostMesh = clone;
  };

  const tintGhost = (valid: boolean) => {
    if (!ghostMesh) return;
    const tint = valid ? 0x6de384 : 0xf06b5d;
    ghostMesh.traverse((child) => {
      if (child instanceof THREE.Mesh) {
        const m = child.material as THREE.MeshStandardMaterial;
        m.emissive.setHex(tint);
        m.emissiveIntensity = 0.45;
      }
    });
  };

  let pendingPostcardCapture: { tiltShift: boolean; postcardFrame: boolean } | null = null;

  const performUndo = () => {
    const res = sim.undoLastAction();
    if (res.ok) {
      updateHoverVisuals();
      hud.syncInspector();
    }
  };

  const hud = new CozyHud(hudEl, sim, audio, ctx.backend, {
    onToolChange(tool) {
      activeTool = tool;
      setGhostBuilding(tool.category === "build" ? tool.building : null);
      updateHoverVisuals();
    },
    onTimeOfDayChange(tod) {
      sim.setTimeOfDay(tod);
    },
    onSeasonChange(season) {
      sim.setSeason(season);
    },
    onFocusPosition(x, y, z) {
      focusPosition(x, y, z, false);
    },
    onUndo() {
      performUndo();
    },
    onNewIsland(config) {
      sim.startNewIsland(config);
      saveAutosave(sim.exportSaveData());
      focusTownCenter(false);
    },
    onPhotoModeChange(enabled) {
      appEl.classList.toggle("photo-mode", enabled);
      ctx.setPhotoModeCamera(enabled);
      if (enabled) {
        hoveredTile = null;
        hoverRing.visible = false;
        selectionRing.visible = false;
        windmillRangeGroup.visible = false;
        if (ghostMesh) ghostMesh.visible = false;
        hud.setHoverHint(null);
      }
    },
    onTurntableChange() {
      // Turntable state is read directly in the main loop
    },
    onTiltShiftChange(enabled) {
      appEl.classList.toggle("tilt-shift-active", enabled);
    },
    onCapturePostcard(options) {
      pendingPostcardCapture = options;
    },
  });

  sim.onAtmosphereChanged = (tod, season) => {
    ctx.setAtmosphere(tod, season);
    clouds.setAtmosphere(tod, season);
    wildlife.setAtmosphere(tod, season);
  };

  sim.onIslandChanged = () => {
    wildlife.refreshForWorld(world);
  };

  sim.onMilestoneUnlocked = (event) => {
    hud.notifyMilestoneUnlocked(event);
  };

  sim.onStateChanged = () => {
    if (!hud.isModalOpen && !hud.photoMode) hud.syncState();
  };

  // Restore shared village (#village=...), shared map seed (#seed=...), or local autosave on startup
  const shared = decodeShareHash(window.location.hash);
  const sharedSeed = decodeSeedHash(window.location.hash);
  if (shared && shared.ok) {
    sim.loadSaveData(shared.data);
    window.history.replaceState(null, "", window.location.pathname);
  } else if (sharedSeed) {
    sim.startNewIsland(sharedSeed);
    saveAutosave(sim.exportSaveData());
    window.history.replaceState(null, "", window.location.pathname);
  } else {
    const autosaved = loadAutosave();
    if (autosaved) {
      sim.loadSaveData(autosaved);
    }
  }
  ctx.setAtmosphere(sim.timeOfDay, sim.season, true);
  clouds.setAtmosphere(sim.timeOfDay, sim.season, true);
  wildlife.setAtmosphere(sim.timeOfDay, sim.season);
  wildlife.refreshForWorld(world);
  focusTownCenter(true);
  hud.render();

  // Persist latest village state when player hides tab or closes/refreshes the page
  const flushAutosave = () => {
    saveAutosave(sim.exportSaveData());
  };
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      flushAutosave();
    }
  });
  window.addEventListener("beforeunload", flushAutosave);

  setLoadingProgress(100, "Welcome to Meadowbrook!");
  if (loadingOverlay) {
    requestAnimationFrame(() => {
      loadingOverlay.classList.add("fade-out");
      setTimeout(() => loadingOverlay.remove(), 500);
    });
  }

  // Periodic subtle HUD refresh & localStorage auto-save
  let uiRefreshTimer = 0;
  let autosaveTimer = 0;

  // Raycasting
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  let hoveredTile: { gx: number; gz: number } | null = null;

  const updatePointer = (ev: PointerEvent) => {
    const rect = canvas.getBoundingClientRect();
    pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
  };

  const raycastTile = (): { gx: number; gz: number } | null => {
    raycaster.setFromCamera(pointer, ctx.camera);
    return world.raycastGround(raycaster);
  };

  const updateWindmillRange = () => {
    if (hud.photoMode) {
      windmillRangeGroup.visible = false;
      return;
    }

    if (activeTool.category === "build" && activeTool.building === "windmill" && hoveredTile) {
      const tile = world.getTile(hoveredTile.gx, hoveredTile.gz);
      if (tile) {
        const check = sim.canPlaceBuilding("windmill", hoveredTile.gx, hoveredTile.gz);
        const pos = world.gridToWorld(hoveredTile.gx, hoveredTile.gz);
        const color = check.ok ? 0x8be88b : 0xf06b5d;
        windmillFillMat.color.setHex(color);
        windmillRimMat.color.setHex(color);
        windmillRangeGroup.position.set(pos.x, Math.max(0, tile.elevation) + 0.09, pos.z);
        windmillRangeGroup.visible = true;
        return;
      }
    }

    if (sim.selectedBuildingId) {
      const b = sim.getBuildingById(sim.selectedBuildingId);
      if (b && b.kind === "windmill") {
        const tile = world.getTile(b.gx, b.gz);
        const pos = world.gridToWorld(b.gx, b.gz);
        windmillFillMat.color.setHex(0xf2d16b);
        windmillRimMat.color.setHex(0xf2d16b);
        windmillRangeGroup.position.set(pos.x, Math.max(0, tile?.elevation ?? 0) + 0.09, pos.z);
        windmillRangeGroup.visible = true;
        return;
      }
    }

    windmillRangeGroup.visible = false;
  };

  const updateSelectionVisuals = (elapsed: number) => {
    if (hud.photoMode) {
      selectionRing.visible = false;
      windmillRangeGroup.visible = false;
      return;
    }

    if (sim.selectedBuildingId) {
      const b = sim.getBuildingById(sim.selectedBuildingId);
      if (b) {
        const tile = world.getTile(b.gx, b.gz);
        const pos = world.gridToWorld(b.gx, b.gz);
        const ringY = b.kind === "bridge" ? 0.16 : (tile?.elevation ?? 0) + 0.08;
        const pulse = 1 + 0.055 * Math.sin(elapsed * 4.2);
        selectionRing.position.set(pos.x, ringY, pos.z);
        selectionRing.scale.set(pulse, pulse, 1);
        selectionRingMat.opacity = 0.72 + 0.2 * Math.sin(elapsed * 4.2);
        selectionRing.visible = true;
        updateWindmillRange();
        return;
      }
    }

    if (sim.selectedVillagerId) {
      const v = sim.getVillagerById(sim.selectedVillagerId);
      if (v) {
        const baseY = (v.mesh.userData["baseY"] as number | undefined) ?? v.mesh.position.y;
        const pulse = 0.52 * (1 + 0.08 * Math.sin(elapsed * 4.8));
        selectionRing.position.set(v.mesh.position.x, baseY + 0.06, v.mesh.position.z);
        selectionRing.scale.set(pulse, pulse, 1);
        selectionRingMat.opacity = 0.78 + 0.18 * Math.sin(elapsed * 4.8);
        selectionRing.visible = true;
        updateWindmillRange();
        return;
      }
    }

    selectionRing.visible = false;
    updateWindmillRange();
  };

  const updateHoverVisuals = () => {
    if (!hoveredTile) {
      hoverRing.visible = false;
      if (ghostMesh) ghostMesh.visible = false;
      hud.setHoverHint(null);
      updateWindmillRange();
      return;
    }

    const tile = world.getTile(hoveredTile.gx, hoveredTile.gz);
    if (!tile) return;
    const pos = world.gridToWorld(hoveredTile.gx, hoveredTile.gz);
    const hoverY =
      tile.terrain === "water"
        ? -0.12
        : tile.hasSteps
          ? tile.elevation + 0.28
          : tile.elevation + 0.06;
    hoverRing.position.set(pos.x, hoverY, pos.z);
    hoverRing.visible = true;

    const ringMat = hoverRing.material as THREE.MeshBasicMaterial;
    if (activeTool.category === "build" && ghostMesh && ghostKind) {
      const check = sim.canPlaceBuilding(ghostKind, hoveredTile.gx, hoveredTile.gz);
      const rot =
        ghostKind === "fishing_dock"
          ? world.getWaterFacingRotation(hoveredTile.gx, hoveredTile.gz)
          : buildRotation;
      const ghostY = ghostKind === "bridge" ? -0.2 : tile.elevation;
      ghostMesh.position.set(pos.x, ghostY, pos.z);
      ghostMesh.rotation.y = rot * (Math.PI / 2);
      ghostMesh.visible = true;
      tintGhost(check.ok);
      ringMat.color.setHex(check.ok ? 0x7be88b : 0xf06b5d);
      hud.setHoverHint(check.ok ? null : (check.reason ?? "Cannot place here"));
    } else if (activeTool.category === "demolish") {
      ringMat.color.setHex(0xf06b5d);
      hud.setHoverHint(null);
    } else {
      ringMat.color.setHex(0xffe484);
      hud.setHoverHint(null);
    }
    updateWindmillRange();
  };

  const applyToolAtHovered = (isDrag: boolean) => {
    if (!hoveredTile) return;
    const { gx, gz } = hoveredTile;
    const key = `${gx},${gz}`;

    if (activeTool.category === "build") {
      const check = sim.canPlaceBuilding(activeTool.building, gx, gz);
      if (!check.ok) {
        if (check.reason) {
          hud.setHoverHint(check.reason);
          const pos = world.gridToWorld(gx, gz);
          const elev = world.getTile(gx, gz)?.elevation ?? 0;
          sim.spawnPopup(pos.x, elev + 1.15, pos.z, `⚠️ ${check.reason}`, "#ff9c90");
        }
        return;
      }
      sim.placeBuilding(activeTool.building, gx, gz, buildRotation);
      updateHoverVisuals();
      return;
    }

    if (activeTool.category === "paint") {
      if (lastPaintedKey === key) return;
      lastPaintedKey = key;
      sim.paintAt(gx, gz, activeTool.paint);
      return;
    }

    if (activeTool.category === "demolish") {
      if (lastPaintedKey === key) return;
      lastPaintedKey = key;
      // Require an explicit click to demolish buildings; drag-clear only removes painted tiles & props
      sim.demolishAt(gx, gz, { allowBuildings: !isDrag });
      return;
    }

    // Select mode: inspect building or villager on clicked tile
    const tile = world.getTile(gx, gz);
    if (tile?.buildingId) {
      sim.selectedBuildingId = tile.buildingId;
      sim.selectedVillagerId = null;
      hud.syncInspector();
      return;
    }

    const pos = world.gridToWorld(gx, gz);
    const nearestVillager = sim.villagers.find((v) => Math.hypot(v.x - pos.x, v.z - pos.z) < 1.3);
    if (nearestVillager) {
      sim.selectedVillagerId = nearestVillager.id;
      sim.selectedBuildingId = null;
      hud.syncInspector();
      return;
    }

    sim.selectedBuildingId = null;
    sim.selectedVillagerId = null;
    hud.syncInspector();
  };

  const setSimSpeed = (speed: number) => {
    if (speed > 0) lastNonZeroSpeed = speed;
    sim.speedMultiplier = speed;
    hud.syncState();
  };

  const togglePause = () => {
    if (sim.speedMultiplier > 0) {
      lastNonZeroSpeed = sim.speedMultiplier;
      sim.speedMultiplier = 0;
    } else {
      sim.speedMultiplier = lastNonZeroSpeed > 0 ? lastNonZeroSpeed : 1;
    }
    hud.syncState();
  };

  canvas.addEventListener("pointermove", (ev) => {
    if (hud.photoMode) return;
    if (isSpaceHeld) return;
    updatePointer(ev);
    hoveredTile = raycastTile();
    updateHoverVisuals();
    if (isPointerDown && (activeTool.category === "paint" || activeTool.category === "demolish")) {
      applyToolAtHovered(true);
    }
  });

  canvas.addEventListener("pointerleave", () => {
    hoveredTile = null;
    updateHoverVisuals();
  });

  canvas.addEventListener("pointerdown", (ev) => {
    audio.unlock();
    if (hud.photoMode) return;
    if (isSpaceHeld) {
      didDragWhileSpaceHeld = true;
      return;
    }
    if (ev.button !== 0) return; // Left-click only (right-click orbits, middle-click pans)
    isPointerDown = true;
    lastPaintedKey = "";
    updatePointer(ev);
    hoveredTile = raycastTile();
    applyToolAtHovered(false);
  });

  window.addEventListener("pointerdown", () => {
    audio.unlock();
  });

  window.addEventListener("pointerup", () => {
    isPointerDown = false;
    lastPaintedKey = "";
  });

  window.addEventListener("blur", () => {
    pressedKeys.clear();
    isPointerDown = false;
    lastPaintedKey = "";
    if (isSpaceHeld) {
      isSpaceHeld = false;
      didDragWhileSpaceHeld = false;
      ctx.setSpacePanMode(false);
      appEl.classList.remove("space-panning");
    }
  });

  window.addEventListener("keydown", (ev) => {
    audio.unlock();
    const target = ev.target as HTMLElement | null;
    const isTyping =
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      Boolean(target?.isContentEditable);

    if (ev.code === "Escape") {
      if (hud.isModalOpen) {
        hud.closeModal();
        return;
      }
      if (hud.photoMode) {
        hud.togglePhotoMode(false);
        return;
      }
      hud.setTool({ category: "select" });
      sim.selectedBuildingId = null;
      sim.selectedVillagerId = null;
      hud.syncInspector();
      return;
    }

    if (isTyping) return;

    // Cmd/Ctrl+Z Undo
    if ((ev.metaKey || ev.ctrlKey) && !ev.shiftKey && ev.code === "KeyZ") {
      if (!hud.isModalOpen && !hud.photoMode) {
        ev.preventDefault();
        performUndo();
      }
      return;
    }

    if (hud.isModalOpen || ev.metaKey || ev.ctrlKey || ev.altKey) return;

    // Space: hold + left-drag to pan camera, or tap to pause/resume
    if (ev.code === "Space") {
      ev.preventDefault();
      if (!ev.repeat && !isSpaceHeld) {
        isSpaceHeld = true;
        didDragWhileSpaceHeld = false;
        ctx.setSpacePanMode(true);
        appEl.classList.add("space-panning");
      }
      return;
    }

    if (!ev.repeat) {
      if (ev.code === "Digit0" || ev.code === "Numpad0") {
        setSimSpeed(0);
        return;
      }
      if (ev.code === "Digit1" || ev.code === "Numpad1") {
        setSimSpeed(1);
        return;
      }
      if (ev.code === "Digit2" || ev.code === "Numpad2") {
        setSimSpeed(2);
        return;
      }
      if (ev.code === "Digit3" || ev.code === "Numpad3") {
        setSimSpeed(3);
        return;
      }
      if (ev.code === "KeyF") {
        focusTownCenter(false);
        return;
      }
      if (ev.code === "KeyX" && !hud.photoMode) {
        hud.setTool({ category: "demolish" });
        return;
      }
      if (ev.code === "KeyH") {
        hud.togglePhotoMode();
        return;
      }
      if (ev.code === "KeyT") {
        hud.toggleTurntable();
        return;
      }
    }

    pressedKeys.add(ev.code);
    if (ev.code === "KeyR" && activeTool.category === "build" && !hud.photoMode) {
      buildRotation = (buildRotation + 1) % 4;
      updateHoverVisuals();
    }
  });

  window.addEventListener("keyup", (ev) => {
    pressedKeys.delete(ev.code);
    if (ev.code === "Space" && isSpaceHeld) {
      const wasDrag = didDragWhileSpaceHeld;
      isSpaceHeld = false;
      didDragWhileSpaceHeld = false;
      ctx.setSpacePanMode(false);
      appEl.classList.remove("space-panning");
      if (!wasDrag && !hud.isModalOpen) {
        togglePause();
      }
    }
  });

  // Main animation loop
  let lastTime = performance.now();
  const startTime = lastTime;

  const tick = (now: number) => {
    requestAnimationFrame(tick);
    const dt = Math.min(0.05, (now - lastTime) / 1000);
    lastTime = now;
    const elapsed = (now - startTime) / 1000;

    ctx.updateCameraFocus(dt);
    ctx.updateKeyboardPan(dt, pressedKeys);
    ctx.updateTurntable(dt, hud.turntable, pressedKeys);
    ctx.controls.update();
    ctx.updateAtmosphere(dt, elapsed);
    world.updateVisuals(elapsed);
    clouds.update(dt, elapsed, ctx.camera);
    wildlife.update(dt, elapsed);
    sim.update(dt, elapsed, ctx.camera);
    updateSelectionVisuals(elapsed);

    let windmillCount = 0;
    let smithyCount = 0;
    for (const b of sim.buildings) {
      if (!b.constructed) continue;
      if (b.kind === "windmill") windmillCount++;
      else if (b.kind === "smithy") smithyCount++;
    }
    const activeSmithWorking = sim.villagers.some(
      (v) => v.job === "smith" && v.state === "working",
    );
    const cameraDistance = ctx.camera.position.distanceTo(ctx.controls.target);
    audio.updateAmbient(dt, {
      timeOfDay: sim.timeOfDay,
      season: sim.season,
      windmillCount,
      smithyCount,
      activeSmithWorking,
      cameraDistance,
    });

    uiRefreshTimer += dt;
    if (uiRefreshTimer >= 1.0) {
      uiRefreshTimer = 0;
      if (!hud.isModalOpen && !hud.photoMode) {
        hud.refreshDynamicText();
      }
    }

    autosaveTimer += dt;
    if (autosaveTimer >= 20) {
      autosaveTimer = 0;
      saveAutosave(sim.exportSaveData());
    }

    ctx.renderer.render(ctx.scene, ctx.camera);

    if (pendingPostcardCapture) {
      const opts = pendingPostcardCapture;
      pendingPostcardCapture = null;
      audio.playShutter();
      if (vignetteEl) {
        vignetteEl.classList.remove("shutter-flash");
        void vignetteEl.offsetWidth;
        vignetteEl.classList.add("shutter-flash");
      }
      const cfg = sim.getIslandConfig();
      const postcard = compositePostcardCanvas(canvas, {
        tiltShift: opts.tiltShift,
        postcardFrame: opts.postcardFrame,
        island: cfg,
        season: sim.season,
        timeOfDay: sim.timeOfDay,
        villagerCount: sim.villagers.length,
        buildingCount: sim.buildings.length,
        coziness: sim.getCoziness(),
      });
      void downloadPostcardPng(postcard, cfg.seed).then((ok) => {
        hud.showPhotoToast(ok ? "📸 Postcard PNG saved!" : "⚠️ Could not export PNG");
      });
    }
  };

  requestAnimationFrame(tick);
}

void bootstrap();
