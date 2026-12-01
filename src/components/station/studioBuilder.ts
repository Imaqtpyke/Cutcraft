import * as THREE from 'three';
import {
  createClapperTexture,
  createMarqueeTexture,
  createPressureGaugeTexture,
  createStoryboardTexture,
  createTabbyFurTexture,
  createWoodPlankFloorTexture,
  createWovenRugTexture,
  drawArcadeScreen,
  drawMonitorScreen,
  drawRobotVisorFace,
} from './proceduralTextures';

export { drawArcadeScreen, drawMonitorScreen, drawRobotVisorFace };

export interface StudioRefs {
  chairSwivel: THREE.Group;
  monitorLeftTex: THREE.CanvasTexture;
  monitorRightTex: THREE.CanvasTexture;
  monitorLeftCtx: CanvasRenderingContext2D;
  monitorRightCtx: CanvasRenderingContext2D;
  arcadeScreenTex: THREE.CanvasTexture;
  arcadeScreenCtx: CanvasRenderingContext2D;
  towerLedMat: THREE.MeshStandardMaterial;
  steamParticles: THREE.Mesh[];
  espressoSteamParticles: THREE.Mesh[];
  plantLeaves: THREE.Group;
  sprite: SpriteRefs;
  cat: CatRefs;
  clickTargets: THREE.Object3D[];
}

export interface CatRefs {
  root: THREE.Group;
  bodyGroup: THREE.Group;
  headGroup: THREE.Group;
  earL: THREE.Group;
  earR: THREE.Group;
  tailGroup: THREE.Group;
  tailMid: THREE.Group;
  tailTip: THREE.Group;
  frontLeftLeg: THREE.Group;
  frontRightLeg: THREE.Group;
  backLeftLeg: THREE.Group;
  backRightLeg: THREE.Group;
  eyeLeftMat: THREE.MeshBasicMaterial;
  eyeRightMat: THREE.MeshBasicMaterial;
}

export interface SpriteRefs {
  root: THREE.Group;
  bodyGroup: THREE.Group;
  headGroup: THREE.Group;
  antennaGroup: THREE.Group;
  leftArm: THREE.Group;
  rightArm: THREE.Group;
  leftLeg: THREE.Group;
  rightLeg: THREE.Group;
  heldMug: THREE.Group;
  visorFaceTex: THREE.CanvasTexture;
  visorFaceCtx: CanvasRenderingContext2D;
  visorLightMat: THREE.MeshStandardMaterial;
  chestLedMat: THREE.MeshStandardMaterial;
}

function createRoundedRectShape(w: number, h: number, r: number): THREE.Shape {
  const shape = new THREE.Shape();
  const hw = w / 2;
  const hh = h / 2;
  const rad = Math.min(r, hw, hh);
  shape.moveTo(-hw + rad, -hh);
  shape.lineTo(hw - rad, -hh);
  shape.quadraticCurveTo(hw, -hh, hw, -hh + rad);
  shape.lineTo(hw, hh - rad);
  shape.quadraticCurveTo(hw, hh, hw - rad, hh);
  shape.lineTo(-hw + rad, hh);
  shape.quadraticCurveTo(-hw, hh, -hw, hh - rad);
  shape.lineTo(-hw, -hh + rad);
  shape.quadraticCurveTo(-hw, -hh, -hw + rad, -hh);
  return shape;
}

function createBeveledBoxGeometry(
  w: number,
  h: number,
  d: number,
  radius = 0.04,
  bevel = 0.015,
): THREE.ExtrudeGeometry {
  const shape = createRoundedRectShape(Math.max(0.02, w - bevel * 2), Math.max(0.02, d - bevel * 2), radius);
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: Math.max(0.01, h - bevel * 2),
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 3,
    curveSegments: 8,
  });
  geo.rotateX(-Math.PI / 2);
  geo.center();
  return geo;
}

function createLeafShapeGeometry(): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(0, 0);
  shape.bezierCurveTo(0.11, 0.09, 0.14, 0.27, 0, 0.42);
  shape.bezierCurveTo(-0.14, 0.27, -0.11, 0.09, 0, 0);
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.012,
    bevelEnabled: true,
    bevelThickness: 0.004,
    bevelSize: 0.004,
    bevelSegments: 2,
    curveSegments: 10,
  });
  return geo;
}

export function buildIsometricStudio(
  scene: THREE.Scene,
  isSoftwareGl: boolean,
  maxAnisotropy = 4,
): StudioRefs {
  const clickTargets: THREE.Object3D[] = [];

  const matFloor = new THREE.MeshStandardMaterial({
    map: createWoodPlankFloorTexture(maxAnisotropy),
    roughness: 0.58,
    metalness: 0.06,
  });
  const matWall = new THREE.MeshStandardMaterial({
    color: 0x19202c,
    roughness: 0.88,
    metalness: 0.04,
  });
  const matAcousticFelt = new THREE.MeshStandardMaterial({
    color: 0x121721,
    roughness: 0.95,
    metalness: 0.0,
  });
  const matSlat = new THREE.MeshStandardMaterial({
    color: 0x6b4a37,
    roughness: 0.65,
    metalness: 0.04,
  });
  const matDarkMetal = new THREE.MeshStandardMaterial({
    color: 0x1f2633,
    roughness: 0.34,
    metalness: 0.78,
  });
  const matBrushedSteel = new THREE.MeshStandardMaterial({
    color: 0x9aa4b5,
    roughness: 0.24,
    metalness: 0.88,
  });
  const matBrass = new THREE.MeshStandardMaterial({
    color: 0xd99b43,
    roughness: 0.26,
    metalness: 0.85,
  });
  const matWood = new THREE.MeshStandardMaterial({
    color: 0x7a5438,
    roughness: 0.56,
    metalness: 0.05,
  });
  const matSofa = new THREE.MeshStandardMaterial({
    color: 0x2c3648,
    roughness: 0.88,
    metalness: 0.02,
  });
  const matPillowAmber = new THREE.MeshStandardMaterial({
    color: 0xd97706,
    roughness: 0.86,
    metalness: 0.02,
  });
  const matPillowSlate = new THREE.MeshStandardMaterial({
    color: 0x3b4a62,
    roughness: 0.86,
    metalness: 0.02,
  });
  const matThrowBlanket = new THREE.MeshStandardMaterial({
    color: 0xb45309,
    roughness: 0.92,
    metalness: 0.0,
  });
  const matPlant = new THREE.MeshStandardMaterial({
    color: 0x2d7056,
    roughness: 0.62,
    metalness: 0.04,
  });
  const matCeramic = new THREE.MeshStandardMaterial({
    color: 0xe6e9ef,
    roughness: 0.26,
    metalness: 0.05,
  });

  // 1. Studio Slab, Wood Floor, Baseboards & Architectural Walls
  const studioGroup = new THREE.Group();

  const baseSlab = new THREE.Mesh(
    createBeveledBoxGeometry(7.7, 0.38, 7.7, 0.14, 0.02),
    matDarkMetal,
  );
  baseSlab.position.set(0, -0.19, 0);
  baseSlab.receiveShadow = true;
  studioGroup.add(baseSlab);

  const floorTop = new THREE.Mesh(new THREE.BoxGeometry(7.36, 0.04, 7.36), matFloor);
  floorTop.position.set(0, 0.02, 0);
  floorTop.receiveShadow = true;
  studioGroup.add(floorTop);

  // Textured woven lounge rug
  const rugMat = new THREE.MeshStandardMaterial({
    map: createWovenRugTexture(maxAnisotropy),
    roughness: 0.94,
    metalness: 0.0,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const loungeRug = new THREE.Mesh(
    createBeveledBoxGeometry(2.86, 0.026, 2.38, 0.08, 0.006),
    rugMat,
  );
  loungeRug.position.set(-1.55, 0.052, 1.35);
  loungeRug.receiveShadow = true;
  studioGroup.add(loungeRug);

  const backWall = new THREE.Mesh(new THREE.BoxGeometry(7.6, 3.3, 0.22), matWall);
  backWall.position.set(0, 1.65, -3.7);
  backWall.receiveShadow = true;
  studioGroup.add(backWall);

  const leftWall = new THREE.Mesh(new THREE.BoxGeometry(0.22, 3.3, 7.6), matWall);
  leftWall.position.set(-3.7, 1.65, 0);
  leftWall.receiveShadow = true;
  studioGroup.add(leftWall);

  // Subtle architectural wall trim & baseboards
  const backBaseboard = new THREE.Mesh(new THREE.BoxGeometry(7.38, 0.12, 0.04), matDarkMetal);
  backBaseboard.position.set(0.05, 0.1, -3.57);
  const leftBaseboard = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.12, 7.38), matDarkMetal);
  leftBaseboard.position.set(-3.57, 0.1, 0.05);
  const backCrown = new THREE.Mesh(new THREE.BoxGeometry(7.6, 0.09, 0.26), matDarkMetal);
  backCrown.position.set(0, 3.32, -3.7);
  const leftCrown = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.09, 7.6), matDarkMetal);
  leftCrown.position.set(-3.7, 3.32, 0);
  studioGroup.add(backBaseboard, leftBaseboard, backCrown, leftCrown);

  // Acoustic wood-slat feature wall with warm cove LED strip behind desk
  const acousticBacking = new THREE.Mesh(new THREE.BoxGeometry(3.6, 2.58, 0.03), matAcousticFelt);
  acousticBacking.position.set(1.55, 1.56, -3.58);
  studioGroup.add(acousticBacking);

  const slatGeo = new THREE.BoxGeometry(0.085, 2.52, 0.055);
  const slatMesh = new THREE.InstancedMesh(slatGeo, matSlat, 18);
  const dummy = new THREE.Object3D();
  for (let i = 0; i < 18; i++) {
    dummy.position.set(-0.15 + i * 0.2, 1.56, -3.545);
    dummy.updateMatrix();
    slatMesh.setMatrixAt(i, dummy.matrix);
  }
  slatMesh.computeBoundingSphere();
  studioGroup.add(slatMesh);

  const coveLedMat = new THREE.MeshStandardMaterial({
    color: 0xfde68a,
    emissive: 0xf59e0b,
    emissiveIntensity: 0.75,
    roughness: 0.3,
  });
  const backCoveStrip = new THREE.Mesh(new THREE.BoxGeometry(3.56, 0.035, 0.04), coveLedMat);
  backCoveStrip.position.set(1.55, 2.84, -3.55);
  studioGroup.add(backCoveStrip);

  // Overhead studio ceiling beam & track spotlights along back wall
  const lightTrack = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.05, 0.06), matDarkMetal);
  lightTrack.position.set(1.55, 3.16, -2.55);
  studioGroup.add(lightTrack);
  [-0.95, 0.1, 1.15].forEach((tx) => {
    const spotCan = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.065, 0.14, 12), matDarkMetal);
    spotCan.position.set(1.55 + tx, 3.06, -2.52);
    spotCan.rotation.x = 0.38;
    const spotLens = new THREE.Mesh(
      new THREE.CircleGeometry(0.045, 12),
      new THREE.MeshBasicMaterial({ color: 0xfef3c7 }),
    );
    spotLens.position.set(1.55 + tx, 3.0, -2.47);
    spotLens.rotation.x = Math.PI / 2 + 0.38;
    studioGroup.add(spotCan, spotLens);
  });

  // Warm backlit cinema lightbox window on left wall above lounge
  const wallFrame = new THREE.Group();
  wallFrame.position.set(-3.55, 2.02, 1.35);
  const frameOuter = new THREE.Mesh(new THREE.BoxGeometry(0.06, 1.25, 1.85), matDarkMetal);
  const frameGlow = new THREE.Mesh(
    new THREE.PlaneGeometry(1.66, 1.06),
    new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      emissive: 0x0ea5e9,
      emissiveIntensity: 0.22,
      roughness: 0.35,
    }),
  );
  frameGlow.rotation.y = Math.PI / 2;
  frameGlow.position.x = 0.036;
  // Window mullions
  const mullionV = new THREE.Mesh(new THREE.BoxGeometry(0.025, 1.08, 0.04), matDarkMetal);
  mullionV.position.x = 0.04;
  const mullionH = new THREE.Mesh(new THREE.BoxGeometry(0.025, 0.04, 1.68), matDarkMetal);
  mullionH.position.x = 0.04;
  wallFrame.add(frameOuter, frameGlow, mullionV, mullionH);
  studioGroup.add(wallFrame);

  // 2. Editing Desk Station (Zone: desk)
  const deskGroup = new THREE.Group();
  deskGroup.position.set(1.55, 0, -1.75);

  const deskTop = new THREE.Mesh(
    createBeveledBoxGeometry(2.44, 0.085, 1.08, 0.05, 0.015),
    matWood,
  );
  deskTop.position.set(0, 0.78, 0);
  deskTop.castShadow = !isSoftwareGl;
  deskTop.receiveShadow = true;
  deskGroup.add(deskTop);

  // Sleek steel sled desk frame + under-desk drawer pedestal
  [
    [-1.06, 0.38, 0],
    [1.06, 0.38, 0],
  ].forEach(([lx, ly, lz]) => {
    const legF = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.74, 0.055), matDarkMetal);
    legF.position.set(lx, ly, 0.38);
    legF.castShadow = !isSoftwareGl;
    const legB = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.74, 0.055), matDarkMetal);
    legB.position.set(lx, ly, -0.38);
    legB.castShadow = !isSoftwareGl;
    const runner = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.04, 0.86), matDarkMetal);
    runner.position.set(lx, 0.04, lz);
    deskGroup.add(legF, legB, runner);
  });

  const drawerCab = new THREE.Mesh(
    createBeveledBoxGeometry(0.42, 0.56, 0.68, 0.025, 0.01),
    matDarkMetal,
  );
  drawerCab.position.set(0.78, 0.32, 0);
  drawerCab.castShadow = !isSoftwareGl;
  const drawerPull1 = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.018, 0.02), matBrushedSteel);
  drawerPull1.position.set(0.78, 0.46, 0.35);
  const drawerPull2 = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.018, 0.02), matBrushedSteel);
  drawerPull2.position.set(0.78, 0.25, 0.35);
  deskGroup.add(drawerCab, drawerPull1, drawerPull2);

  // Stitched desk mat, backlit mechanical keyboard & ergonomic mouse
  const deskMat = new THREE.Mesh(
    createBeveledBoxGeometry(1.18, 0.014, 0.46, 0.03, 0.004),
    new THREE.MeshStandardMaterial({ color: 0x131822, roughness: 0.92 }),
  );
  deskMat.position.set(0, 0.826, 0.14);
  deskGroup.add(deskMat);

  const keyboardBase = new THREE.Mesh(
    createBeveledBoxGeometry(0.46, 0.026, 0.16, 0.015, 0.005),
    matBrushedSteel,
  );
  keyboardBase.position.set(-0.08, 0.846, 0.14);
  const keycapBlock = new THREE.Mesh(
    new THREE.BoxGeometry(0.42, 0.014, 0.125),
    new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      emissive: 0x06b6d4,
      emissiveIntensity: 0.18,
      roughness: 0.5,
    }),
  );
  keycapBlock.position.set(-0.08, 0.862, 0.14);
  const mouse = new THREE.Mesh(
    createBeveledBoxGeometry(0.075, 0.028, 0.11, 0.025, 0.008),
    matDarkMetal,
  );
  mouse.position.set(0.28, 0.844, 0.15);
  deskGroup.add(keyboardBase, keycapBlock, mouse);

  // Dual monitors on an articulated desk-clamp arm
  const armPole = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.032, 0.46, 12), matDarkMetal);
  armPole.position.set(0, 1.05, -0.36);
  const armBar = new THREE.Mesh(new THREE.BoxGeometry(0.88, 0.032, 0.032), matBrushedSteel);
  armBar.position.set(0, 1.24, -0.32);
  deskGroup.add(armPole, armBar);

  const monitorLeftCanvas = document.createElement('canvas');
  monitorLeftCanvas.width = 320;
  monitorLeftCanvas.height = 192;
  const monitorLeftCtx = monitorLeftCanvas.getContext('2d')!;
  drawMonitorScreen(monitorLeftCtx, 'idle', 0, 'left');
  const monitorLeftTex = new THREE.CanvasTexture(monitorLeftCanvas);
  monitorLeftTex.colorSpace = THREE.SRGBColorSpace;
  monitorLeftTex.anisotropy = Math.max(1, maxAnisotropy);

  const monitorRightCanvas = document.createElement('canvas');
  monitorRightCanvas.width = 320;
  monitorRightCanvas.height = 192;
  const monitorRightCtx = monitorRightCanvas.getContext('2d')!;
  drawMonitorScreen(monitorRightCtx, 'idle', 0, 'right');
  const monitorRightTex = new THREE.CanvasTexture(monitorRightCanvas);
  monitorRightTex.colorSpace = THREE.SRGBColorSpace;
  monitorRightTex.anisotropy = Math.max(1, maxAnisotropy);

  const buildMonitor = (x: number, rotY: number, tex: THREE.CanvasTexture) => {
    const mon = new THREE.Group();
    mon.position.set(x, 1.24, -0.24);
    mon.rotation.y = rotY;
    const housing = new THREE.Mesh(
      createBeveledBoxGeometry(0.92, 0.54, 0.042, 0.025, 0.008),
      matDarkMetal,
    );
    housing.castShadow = !isSoftwareGl;
    mon.add(housing);
    const screen = new THREE.Mesh(
      new THREE.PlaneGeometry(0.86, 0.48),
      new THREE.MeshBasicMaterial({ map: tex }),
    );
    screen.position.set(0, 0, 0.024);
    mon.add(screen);
    return mon;
  };

  deskGroup.add(buildMonitor(-0.48, 0.16, monitorLeftTex));
  deskGroup.add(buildMonitor(0.48, -0.16, monitorRightTex));

  // Studio reference monitors with copper-amber woofer & tweeter
  [-1.02, 1.02].forEach((sx, idx) => {
    const spk = new THREE.Group();
    spk.position.set(sx, 0.98, -0.22);
    spk.rotation.y = idx === 0 ? 0.18 : -0.18;
    const box = new THREE.Mesh(
      createBeveledBoxGeometry(0.22, 0.32, 0.22, 0.02, 0.008),
      matDarkMetal,
    );
    box.castShadow = !isSoftwareGl;
    const woofer = new THREE.Mesh(
      new THREE.CylinderGeometry(0.062, 0.062, 0.018, 18),
      new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.36, metalness: 0.6 }),
    );
    woofer.rotation.x = Math.PI / 2;
    woofer.position.set(0, -0.045, 0.11);
    const tweeter = new THREE.Mesh(
      new THREE.CylinderGeometry(0.026, 0.026, 0.018, 14),
      matBrushedSteel,
    );
    tweeter.rotation.x = Math.PI / 2;
    tweeter.position.set(0, 0.075, 0.11);
    spk.add(box, woofer, tweeter);
    deskGroup.add(spk);
  });

  // Podcast boom-arm microphone with pop filter
  const micArm = new THREE.Group();
  micArm.position.set(-0.72, 0.82, -0.34);
  const micBoom1 = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.36, 8), matDarkMetal);
  micBoom1.position.set(0.06, 0.17, 0.08);
  micBoom1.rotation.set(0.35, 0, -0.35);
  const micBody = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.026, 0.11, 12), matBrushedSteel);
  micBody.position.set(0.16, 0.3, 0.24);
  micBody.rotation.x = 0.6;
  const popFilter = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.008, 14), matAcousticFelt);
  popFilter.rotation.x = Math.PI / 2 - 0.3;
  popFilter.position.set(0.16, 0.28, 0.3);
  micArm.add(micBoom1, micBody, popFilter);
  deskGroup.add(micArm);

  // Brass & charcoal articulated desk lamp
  const lampGroup = new THREE.Group();
  lampGroup.position.set(-0.96, 0.82, 0.24);
  const lampBase = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.1, 0.036, 16), matDarkMetal);
  const lampStem = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.016, 0.42, 8), matBrass);
  lampStem.position.set(0, 0.21, 0);
  const lampHead = new THREE.Mesh(new THREE.ConeGeometry(0.105, 0.14, 16), matDarkMetal);
  lampHead.position.set(0.08, 0.4, 0);
  lampHead.rotation.z = -0.52;
  const lampBulb = new THREE.Mesh(
    new THREE.SphereGeometry(0.04, 10, 10),
    new THREE.MeshBasicMaterial({ color: 0xfef08a }),
  );
  lampBulb.position.set(0.11, 0.36, 0);
  lampGroup.add(lampBase, lampStem, lampHead, lampBulb);
  deskGroup.add(lampGroup);

  // Ergonomic 5-star caster studio chair
  const chairSwivel = new THREE.Group();
  chairSwivel.position.set(1.55, 0, -0.82);
  const chairHub = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.06, 0.05, 12), matDarkMetal);
  chairHub.position.y = 0.06;
  chairSwivel.add(chairHub);
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.03, 0.27), matDarkMetal);
    arm.position.set(Math.sin(a) * 0.14, 0.055, Math.cos(a) * 0.14);
    arm.rotation.y = a;
    const caster = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.025, 10), matBrushedSteel);
    caster.rotation.z = Math.PI / 2;
    caster.position.set(Math.sin(a) * 0.25, 0.03, Math.cos(a) * 0.25);
    chairSwivel.add(arm, caster);
  }
  const chairPole = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.04, 0.36, 10), matBrushedSteel);
  chairPole.position.y = 0.25;
  const chairSeat = new THREE.Mesh(
    createBeveledBoxGeometry(0.54, 0.085, 0.5, 0.06, 0.02),
    matSofa,
  );
  chairSeat.position.y = 0.45;
  chairSeat.castShadow = !isSoftwareGl;
  const chairBack = new THREE.Mesh(
    createBeveledBoxGeometry(0.48, 0.56, 0.08, 0.06, 0.02),
    matSofa,
  );
  chairBack.position.set(0, 0.76, 0.23);
  chairBack.rotation.x = 0.08;
  chairBack.castShadow = !isSoftwareGl;
  [-0.27, 0.27].forEach((ax) => {
    const armRest = new THREE.Mesh(
      createBeveledBoxGeometry(0.06, 0.035, 0.26, 0.015, 0.006),
      matDarkMetal,
    );
    armRest.position.set(ax, 0.62, 0.04);
    const armPost = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.16, 0.03), matBrushedSteel);
    armPost.position.set(ax, 0.53, 0.04);
    chairSwivel.add(armRest, armPost);
  });
  chairSwivel.add(chairPole, chairSeat, chairBack);
  studioGroup.add(chairSwivel);

  const deskHit = new THREE.Mesh(
    new THREE.BoxGeometry(2.5, 1.8, 1.6),
    new THREE.MeshBasicMaterial({ visible: false }),
  );
  deskHit.position.set(0, 0.9, 0.25);
  deskHit.userData.zone = 'desk';
  deskGroup.add(deskHit);
  clickTargets.push(deskHit);
  studioGroup.add(deskGroup);

  // 3. Tempered-Glass Workstation Render Tower
  const towerGroup = new THREE.Group();
  towerGroup.position.set(2.96, 0, -2.54);
  const towerFrame = new THREE.Mesh(
    createBeveledBoxGeometry(0.44, 0.92, 0.56, 0.03, 0.01),
    matDarkMetal,
  );
  towerFrame.position.y = 0.46;
  towerFrame.castShadow = !isSoftwareGl;
  const towerLedMat = new THREE.MeshStandardMaterial({
    color: 0x0f172a,
    emissive: 0x06b6d4,
    emissiveIntensity: 0.2,
    roughness: 0.25,
  });
  const towerFrontLed = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.68, 0.02), towerLedMat);
  towerFrontLed.position.set(-0.14, 0.48, 0.282);
  // Internal illuminated GPU bar + glass side window
  const gpuBar = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.045, 0.26), towerLedMat);
  gpuBar.position.set(-0.18, 0.42, 0);
  const glassSide = new THREE.Mesh(
    new THREE.PlaneGeometry(0.42, 0.72),
    new THREE.MeshPhysicalMaterial({
      color: 0x94a3b8,
      transparent: true,
      opacity: 0.28,
      roughness: 0.12,
      metalness: 0.1,
      clearcoat: 1.0,
      depthWrite: false,
    }),
  );
  glassSide.rotation.y = -Math.PI / 2;
  glassSide.position.set(-0.223, 0.48, 0);
  glassSide.renderOrder = 2;

  const cableCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 0.25, -0.26),
    new THREE.Vector3(-0.18, 0.14, -0.46),
    new THREE.Vector3(-0.55, 0.1, -0.35),
  ]);
  const cableMesh = new THREE.Mesh(
    new THREE.TubeGeometry(cableCurve, 12, 0.016, 6, false),
    matDarkMetal,
  );
  towerGroup.add(towerFrame, towerFrontLed, gpuBar, glassSide, cableMesh);
  studioGroup.add(towerGroup);

  // 4. Resting Lounge (Zone: lounge)
  const loungeGroup = new THREE.Group();
  loungeGroup.position.set(-1.95, 0, 1.35);
  loungeGroup.rotation.y = Math.PI / 2;

  const sofaBase = new THREE.Mesh(
    createBeveledBoxGeometry(1.94, 0.2, 0.9, 0.04, 0.014),
    matWood,
  );
  sofaBase.position.set(0, 0.17, 0);
  sofaBase.castShadow = !isSoftwareGl;
  [-0.86, 0.86].forEach((lx) => {
    const sLegF = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.018, 0.09, 10), matDarkMetal);
    sLegF.position.set(lx, 0.045, 0.36);
    const sLegB = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.018, 0.09, 10), matDarkMetal);
    sLegB.position.set(lx, 0.045, -0.36);
    loungeGroup.add(sLegF, sLegB);
  });

  const cushion1 = new THREE.Mesh(
    createBeveledBoxGeometry(0.84, 0.19, 0.78, 0.07, 0.025),
    matSofa,
  );
  cushion1.position.set(-0.44, 0.34, 0.03);
  const cushion2 = new THREE.Mesh(
    createBeveledBoxGeometry(0.84, 0.19, 0.78, 0.07, 0.025),
    matSofa,
  );
  cushion2.position.set(0.44, 0.34, 0.03);
  const sofaBack = new THREE.Mesh(
    createBeveledBoxGeometry(1.9, 0.56, 0.22, 0.07, 0.025),
    matSofa,
  );
  sofaBack.position.set(0, 0.54, -0.34);
  sofaBack.castShadow = !isSoftwareGl;
  const armL = new THREE.Mesh(
    createBeveledBoxGeometry(0.18, 0.36, 0.88, 0.06, 0.02),
    matSofa,
  );
  armL.position.set(-0.88, 0.42, 0);
  const armR = new THREE.Mesh(
    createBeveledBoxGeometry(0.18, 0.36, 0.88, 0.06, 0.02),
    matSofa,
  );
  armR.position.set(0.88, 0.42, 0);

  // Draped throw blanket over right sofa cushion
  const blanketTop = new THREE.Mesh(
    createBeveledBoxGeometry(0.36, 0.04, 0.55, 0.03, 0.01),
    matThrowBlanket,
  );
  blanketTop.position.set(0.56, 0.44, 0.14);
  const blanketDrop = new THREE.Mesh(
    createBeveledBoxGeometry(0.36, 0.24, 0.045, 0.02, 0.008),
    matThrowBlanket,
  );
  blanketDrop.position.set(0.56, 0.32, 0.42);

  const pillow1 = new THREE.Mesh(
    createBeveledBoxGeometry(0.32, 0.28, 0.12, 0.06, 0.024),
    matPillowAmber,
  );
  pillow1.position.set(-0.58, 0.54, -0.14);
  pillow1.rotation.set(-0.22, 0.22, 0.08);
  const pillow2 = new THREE.Mesh(
    createBeveledBoxGeometry(0.3, 0.26, 0.12, 0.06, 0.022),
    matPillowSlate,
  );
  pillow2.position.set(0.6, 0.53, -0.14);
  pillow2.rotation.set(-0.22, -0.24, -0.08);

  loungeGroup.add(
    sofaBase,
    cushion1,
    cushion2,
    sofaBack,
    armL,
    armR,
    blanketTop,
    blanketDrop,
    pillow1,
    pillow2,
  );

  const loungeHit = new THREE.Mesh(
    new THREE.BoxGeometry(2.1, 1.2, 1.3),
    new THREE.MeshBasicMaterial({ visible: false }),
  );
  loungeHit.position.set(0, 0.6, 0.15);
  loungeHit.userData.zone = 'lounge';
  loungeGroup.add(loungeHit);
  clickTargets.push(loungeHit);
  studioGroup.add(loungeGroup);

  // Coffee table + Coaster + Ceramic Mug + Steam Particles
  const coffeeTable = new THREE.Group();
  coffeeTable.position.set(-0.82, 0, 1.38);
  const tableTop = new THREE.Mesh(new THREE.CylinderGeometry(0.48, 0.46, 0.05, 28), matWood);
  tableTop.position.y = 0.36;
  tableTop.castShadow = !isSoftwareGl;
  const tableRim = new THREE.Mesh(
    new THREE.TorusGeometry(0.47, 0.014, 8, 28),
    matDarkMetal,
  );
  tableRim.rotation.x = Math.PI / 2;
  tableRim.position.y = 0.36;
  const tableLeg = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.16, 0.34, 18), matDarkMetal);
  tableLeg.position.y = 0.17;
  const coaster = new THREE.Mesh(
    new THREE.CylinderGeometry(0.075, 0.075, 0.008, 16),
    matSlat,
  );
  coaster.position.set(0.08, 0.39, -0.05);
  const mug = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.048, 0.105, 16), matCeramic);
  mug.position.set(0.08, 0.445, -0.05);
  const mugHandle = new THREE.Mesh(
    new THREE.TorusGeometry(0.032, 0.009, 6, 12, Math.PI),
    matCeramic,
  );
  mugHandle.rotation.z = -Math.PI / 2;
  mugHandle.position.set(0.135, 0.445, -0.05);
  coffeeTable.add(tableTop, tableRim, tableLeg, coaster, mug, mugHandle);

  const steamParticles: THREE.Mesh[] = [];
  const steamGeo = new THREE.SphereGeometry(0.024, 8, 8);
  const steamMat = new THREE.MeshBasicMaterial({
    color: 0xe2e8f0,
    transparent: true,
    opacity: 0.35,
  });
  for (let i = 0; i < 3; i++) {
    const p = new THREE.Mesh(steamGeo, steamMat.clone());
    p.position.set(0.08 + (i - 1) * 0.02, 0.54 + i * 0.08, -0.05);
    coffeeTable.add(p);
    steamParticles.push(p);
  }
  studioGroup.add(coffeeTable);

  // Potted Studio Plant with sculpted ExtrudeGeometry leaves & soil
  const plantGroup = new THREE.Group();
  plantGroup.position.set(-2.95, 0, 2.75);
  const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.17, 0.38, 20), matCeramic);
  pot.position.y = 0.19;
  pot.castShadow = !isSoftwareGl;
  const potRim = new THREE.Mesh(new THREE.TorusGeometry(0.24, 0.02, 8, 20), matCeramic);
  potRim.rotation.x = Math.PI / 2;
  potRim.position.y = 0.375;
  const soil = new THREE.Mesh(
    new THREE.CylinderGeometry(0.21, 0.21, 0.02, 16),
    new THREE.MeshStandardMaterial({ color: 0x2a1e17, roughness: 0.95 }),
  );
  soil.position.y = 0.36;

  const plantLeaves = new THREE.Group();
  plantLeaves.position.y = 0.36;
  const leafGeo = createLeafShapeGeometry();
  for (let i = 0; i < 7; i++) {
    const angle = (i / 7) * Math.PI * 2;
    const stem = new THREE.Group();
    stem.rotation.y = angle;
    const leaf = new THREE.Mesh(leafGeo, matPlant);
    leaf.position.set(0, 0.04 + (i % 3) * 0.05, 0.04);
    leaf.rotation.x = 0.42 + (i % 2) * 0.18;
    leaf.castShadow = !isSoftwareGl;
    stem.add(leaf);
    plantLeaves.add(stem);
  }
  plantGroup.add(pot, potRim, soil, plantLeaves);
  studioGroup.add(plantGroup);

  // Brass & Walnut Warm Floor Lamp beside sofa
  const floorLamp = new THREE.Group();
  floorLamp.position.set(-2.95, 0, 0.15);
  const flBase = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.2, 0.04, 20), matDarkMetal);
  flBase.position.y = 0.02;
  const flPole = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.022, 1.9, 12), matBrass);
  flPole.position.y = 0.95;
  const flShade = new THREE.Mesh(
    new THREE.CylinderGeometry(0.16, 0.25, 0.3, 20),
    new THREE.MeshStandardMaterial({
      color: 0xfef3c7,
      emissive: 0xf59e0b,
      emissiveIntensity: 0.52,
      roughness: 0.48,
    }),
  );
  flShade.position.y = 1.86;
  floorLamp.add(flBase, flPole, flShade);
  studioGroup.add(floorLamp);

  // 5. Espresso Bar & Coffee Machine (Zone: coffee, left wall facing +X)
  const coffeeStation = new THREE.Group();
  coffeeStation.position.set(-3.2, 0, -0.78);

  const barCabinet = new THREE.Mesh(
    createBeveledBoxGeometry(0.68, 0.78, 0.96, 0.03, 0.01),
    matDarkMetal,
  );
  barCabinet.position.y = 0.39;
  barCabinet.castShadow = !isSoftwareGl;
  barCabinet.receiveShadow = true;
  const barTop = new THREE.Mesh(
    createBeveledBoxGeometry(0.75, 0.06, 1.03, 0.03, 0.01),
    matWood,
  );
  barTop.position.y = 0.81;
  barTop.castShadow = !isSoftwareGl;

  // Under-counter warm LED accent
  const barLed = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.02, 0.92), coveLedMat);
  barLed.position.set(0.35, 0.77, 0);

  // Sculpted stainless espresso machine with gauge dial, milk pitcher & canister jars
  const espressoBody = new THREE.Mesh(
    createBeveledBoxGeometry(0.42, 0.44, 0.46, 0.045, 0.014),
    matBrushedSteel,
  );
  espressoBody.position.set(-0.04, 1.06, 0.05);
  espressoBody.castShadow = !isSoftwareGl;
  const espressoRoof = new THREE.Mesh(
    createBeveledBoxGeometry(0.44, 0.042, 0.48, 0.03, 0.008),
    matDarkMetal,
  );
  espressoRoof.position.set(-0.04, 1.29, 0.05);
  const gaugeDial = new THREE.Mesh(
    new THREE.CylinderGeometry(0.045, 0.045, 0.015, 16),
    new THREE.MeshBasicMaterial({ map: createPressureGaugeTexture(maxAnisotropy) }),
  );
  gaugeDial.rotation.z = Math.PI / 2;
  gaugeDial.position.set(0.175, 1.21, -0.06);
  const dripTray = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.05, 0.34), matDarkMetal);
  dripTray.position.set(0.18, 0.865, 0.05);
  const groupHead = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.08, 14), matDarkMetal);
  groupHead.position.set(0.16, 1.14, 0.05);
  const portafilter = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.018, 0.16, 8), matWood);
  portafilter.rotation.z = Math.PI / 2;
  portafilter.position.set(0.24, 1.11, 0.05);
  const brewCup = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.04, 0.1, 14), matCeramic);
  brewCup.position.set(0.16, 0.94, 0.05);
  const milkPitcher = new THREE.Mesh(
    new THREE.CylinderGeometry(0.042, 0.052, 0.11, 14),
    matBrushedSteel,
  );
  milkPitcher.position.set(0.14, 0.895, 0.34);
  const cupStack = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.042, 0.1, 14), matCeramic);
  cupStack.position.set(-0.04, 1.36, -0.06);
  const beanJar = new THREE.Mesh(
    new THREE.CylinderGeometry(0.055, 0.055, 0.16, 14),
    new THREE.MeshStandardMaterial({ color: 0x3b2618, roughness: 0.35 }),
  );
  beanJar.position.set(-0.08, 0.92, -0.34);
  const beanLid = new THREE.Mesh(new THREE.CylinderGeometry(0.058, 0.058, 0.025, 14), matWood);
  beanLid.position.set(-0.08, 1.01, -0.34);
  const powerLed = new THREE.Mesh(
    new THREE.SphereGeometry(0.02, 8, 8),
    new THREE.MeshBasicMaterial({ color: 0xf59e0b }),
  );
  powerLed.position.set(0.18, 1.22, 0.21);

  const espressoSteamParticles: THREE.Mesh[] = [];
  for (let i = 0; i < 3; i++) {
    const ep = new THREE.Mesh(steamGeo, steamMat.clone());
    ep.position.set(0.16, 1.02 + i * 0.07, 0.05);
    coffeeStation.add(ep);
    espressoSteamParticles.push(ep);
  }

  coffeeStation.add(
    barCabinet,
    barTop,
    barLed,
    espressoBody,
    espressoRoof,
    gaugeDial,
    dripTray,
    groupHead,
    portafilter,
    brewCup,
    milkPitcher,
    cupStack,
    beanJar,
    beanLid,
    powerLed,
  );

  const coffeeHit = new THREE.Mesh(
    new THREE.BoxGeometry(0.95, 1.6, 1.15),
    new THREE.MeshBasicMaterial({ visible: false }),
  );
  coffeeHit.position.set(0.05, 0.8, 0);
  coffeeHit.userData.zone = 'coffee';
  coffeeStation.add(coffeeHit);
  clickTargets.push(coffeeHit);
  studioGroup.add(coffeeStation);

  // 6. Retro-Modern Arcade Console (Zone: arcade, left wall facing +X)
  const arcadeGroup = new THREE.Group();
  arcadeGroup.position.set(-3.16, 0, -2.18);

  const cabBase = new THREE.Mesh(
    createBeveledBoxGeometry(0.76, 0.82, 0.72, 0.035, 0.01),
    matDarkMetal,
  );
  cabBase.position.y = 0.41;
  cabBase.castShadow = !isSoftwareGl;
  const cabUpper = new THREE.Mesh(
    createBeveledBoxGeometry(0.62, 0.92, 0.72, 0.035, 0.01),
    matDarkMetal,
  );
  cabUpper.position.set(-0.07, 1.28, 0);
  cabUpper.castShadow = !isSoftwareGl;
  const cabMarqueeBox = new THREE.Mesh(
    createBeveledBoxGeometry(0.74, 0.24, 0.74, 0.03, 0.01),
    matDarkMetal,
  );
  cabMarqueeBox.position.set(0.02, 1.84, 0);
  const marqueeFace = new THREE.Mesh(
    new THREE.PlaneGeometry(0.66, 0.18),
    new THREE.MeshBasicMaterial({ map: createMarqueeTexture(maxAnisotropy) }),
  );
  marqueeFace.rotation.y = Math.PI / 2;
  marqueeFace.position.set(0.395, 1.84, 0);

  const sideStripeMat = new THREE.MeshStandardMaterial({
    color: 0xf59e0b,
    emissive: 0xf59e0b,
    emissiveIntensity: 0.35,
    roughness: 0.35,
  });
  const stripeFront = new THREE.Mesh(new THREE.BoxGeometry(0.03, 1.65, 0.03), sideStripeMat);
  stripeFront.position.set(0.25, 0.9, 0.365);
  const stripeBack = new THREE.Mesh(new THREE.BoxGeometry(0.03, 1.65, 0.03), sideStripeMat);
  stripeBack.position.set(0.25, 0.9, -0.365);

  const arcadeCanvas = document.createElement('canvas');
  arcadeCanvas.width = 256;
  arcadeCanvas.height = 224;
  const arcadeScreenCtx = arcadeCanvas.getContext('2d')!;
  drawArcadeScreen(arcadeScreenCtx, false, 0);
  const arcadeScreenTex = new THREE.CanvasTexture(arcadeCanvas);
  arcadeScreenTex.colorSpace = THREE.SRGBColorSpace;
  arcadeScreenTex.anisotropy = Math.max(1, maxAnisotropy);

  const arcadeScreen = new THREE.Mesh(
    new THREE.PlaneGeometry(0.56, 0.48),
    new THREE.MeshBasicMaterial({ map: arcadeScreenTex }),
  );
  arcadeScreen.rotation.y = Math.PI / 2;
  arcadeScreen.rotation.z = 0.22;
  arcadeScreen.position.set(0.25, 1.38, 0);

  const controlDeck = new THREE.Mesh(
    createBeveledBoxGeometry(0.34, 0.08, 0.68, 0.03, 0.01),
    matSofa,
  );
  controlDeck.position.set(0.28, 0.96, 0);
  controlDeck.rotation.z = -0.14;

  const stickShaft = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.1, 8), matBrushedSteel);
  stickShaft.position.set(0.28, 1.04, -0.14);
  const stickBall = new THREE.Mesh(
    new THREE.SphereGeometry(0.036, 12, 12),
    new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.28 }),
  );
  stickBall.position.set(0.28, 1.1, -0.14);

  const btnColors = [0x06b6d4, 0xf59e0b, 0x22d3ee, 0xe2e8f0];
  btnColors.forEach((col, bi) => {
    const btn = new THREE.Mesh(
      new THREE.CylinderGeometry(0.024, 0.024, 0.02, 12),
      new THREE.MeshStandardMaterial({ color: col, roughness: 0.3 }),
    );
    btn.position.set(
      0.26 + (bi % 2) * 0.07,
      1.01,
      0.06 + Math.floor(bi / 2) * 0.09,
    );
    arcadeGroup.add(btn);
  });

  const coinDoor = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.32, 0.28), matBrushedSteel);
  coinDoor.position.set(0.382, 0.42, 0);
  const coinSlot = new THREE.Mesh(
    new THREE.BoxGeometry(0.036, 0.05, 0.04),
    new THREE.MeshBasicMaterial({ color: 0xf59e0b }),
  );
  coinSlot.position.set(0.386, 0.47, -0.05);

  arcadeGroup.add(
    cabBase,
    cabUpper,
    cabMarqueeBox,
    marqueeFace,
    stripeFront,
    stripeBack,
    arcadeScreen,
    controlDeck,
    stickShaft,
    stickBall,
    coinDoor,
    coinSlot,
  );

  const arcadeHit = new THREE.Mesh(
    new THREE.BoxGeometry(1.0, 2.0, 0.95),
    new THREE.MeshBasicMaterial({ visible: false }),
  );
  arcadeHit.position.set(0.05, 1.0, 0);
  arcadeHit.userData.zone = 'arcade';
  arcadeGroup.add(arcadeHit);
  clickTargets.push(arcadeHit);
  studioGroup.add(arcadeGroup);

  // 7. Storyboard & Trend Wall + Clapperboard Shelf (Zone: storyboard)
  const storyboardGroup = new THREE.Group();
  storyboardGroup.position.set(-1.65, 0, -3.52);

  const credenza = new THREE.Mesh(
    createBeveledBoxGeometry(2.12, 0.5, 0.48, 0.035, 0.012),
    matWood,
  );
  credenza.position.set(0, 0.27, 0.28);
  credenza.castShadow = !isSoftwareGl;
  storyboardGroup.add(credenza);

  // Miniature cinema clapperboard & vintage camera lens sitting on credenza
  const clapper = new THREE.Mesh(
    new THREE.BoxGeometry(0.34, 0.26, 0.03),
    new THREE.MeshStandardMaterial({ map: createClapperTexture(maxAnisotropy), roughness: 0.45 }),
  );
  clapper.position.set(-0.52, 0.65, 0.24);
  clapper.rotation.set(-0.18, 0.24, 0);
  const lensBody = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.075, 0.14, 16), matDarkMetal);
  lensBody.position.set(0.48, 0.59, 0.28);
  const lensGlass = new THREE.Mesh(
    new THREE.CylinderGeometry(0.056, 0.056, 0.02, 16),
    new THREE.MeshPhysicalMaterial({ color: 0x0ea5e9, roughness: 0.08, clearcoat: 1.0 }),
  );
  lensGlass.position.set(0.48, 0.66, 0.28);
  storyboardGroup.add(clapper, lensBody, lensGlass);

  const boardFrame = new THREE.Mesh(
    createBeveledBoxGeometry(2.34, 1.38, 0.055, 0.03, 0.01),
    matWood,
  );
  boardFrame.position.set(0, 1.65, 0);
  const boardInner = new THREE.Mesh(new THREE.BoxGeometry(2.2, 1.24, 0.045), matAcousticFelt);
  boardInner.position.set(0, 1.65, 0.012);
  storyboardGroup.add(boardFrame, boardInner);

  for (let i = 0; i < 4; i++) {
    const card = new THREE.Mesh(
      new THREE.PlaneGeometry(0.44, 0.56),
      new THREE.MeshBasicMaterial({ map: createStoryboardTexture(i, maxAnisotropy) }),
    );
    card.position.set(-0.74 + i * 0.49, 1.68 + (i % 2 === 0 ? 0.08 : -0.06), 0.04);
    card.rotation.z = (i % 2 === 0 ? 1 : -1) * 0.025;
    storyboardGroup.add(card);
  }

  const storyHit = new THREE.Mesh(
    new THREE.BoxGeometry(2.4, 2.2, 1.0),
    new THREE.MeshBasicMaterial({ visible: false }),
  );
  storyHit.position.set(0, 1.1, 0.4);
  storyHit.userData.zone = 'storyboard';
  storyboardGroup.add(storyHit);
  clickTargets.push(storyHit);
  studioGroup.add(storyboardGroup);

  scene.add(studioGroup);

  // 8. Articulated AI Editor Robot Sprite
  const sprite = buildEditorSprite(isSoftwareGl, maxAnisotropy);
  sprite.root.position.set(-0.4, 0, 0.55);
  scene.add(sprite.root);

  const spriteHit = new THREE.Mesh(
    new THREE.CylinderGeometry(0.44, 0.44, 1.38, 12),
    new THREE.MeshBasicMaterial({ visible: false }),
  );
  spriteHit.position.set(0, 0.68, 0);
  spriteHit.userData.zone = 'sprite';
  sprite.root.add(spriteHit);
  clickTargets.push(spriteHit);

  // 9. Articulated Ginger Tabby Studio Cat Companion (Pixel)
  const cat = buildStudioCat(isSoftwareGl, maxAnisotropy);
  cat.root.position.set(-1.35, 0, 1.65);
  scene.add(cat.root);

  const catHit = new THREE.Mesh(
    new THREE.CylinderGeometry(0.34, 0.34, 0.68, 12),
    new THREE.MeshBasicMaterial({ visible: false }),
  );
  catHit.position.set(0, 0.34, 0);
  catHit.userData.zone = 'cat';
  cat.root.add(catHit);
  clickTargets.push(catHit);

  return {
    chairSwivel,
    monitorLeftTex,
    monitorRightTex,
    monitorLeftCtx,
    monitorRightCtx,
    arcadeScreenTex,
    arcadeScreenCtx,
    towerLedMat,
    steamParticles,
    espressoSteamParticles,
    plantLeaves,
    sprite,
    cat,
    clickTargets,
  };
}

function buildEditorSprite(isSoftwareGl: boolean, maxAnisotropy: number): SpriteRefs {
  const root = new THREE.Group();

  const matJacket = new THREE.MeshStandardMaterial({
    color: 0x263244,
    roughness: 0.78,
    metalness: 0.08,
  });
  const matPants = new THREE.MeshStandardMaterial({
    color: 0x1b2331,
    roughness: 0.82,
    metalness: 0.05,
  });
  const matAccent = new THREE.MeshStandardMaterial({
    color: 0xf59e0b,
    roughness: 0.38,
    metalness: 0.25,
  });
  const matHeadShell = new THREE.MeshStandardMaterial({
    color: 0xe5e9f0,
    roughness: 0.26,
    metalness: 0.32,
  });
  const matSteelJoint = new THREE.MeshStandardMaterial({
    color: 0x94a3b8,
    roughness: 0.22,
    metalness: 0.88,
  });
  const matHeadphone = new THREE.MeshStandardMaterial({
    color: 0x1a2230,
    roughness: 0.42,
    metalness: 0.55,
  });
  const matSole = new THREE.MeshStandardMaterial({
    color: 0x0f172a,
    roughness: 0.75,
    metalness: 0.05,
  });

  const contactShadow = new THREE.Mesh(
    new THREE.CircleGeometry(0.3, 24),
    new THREE.MeshBasicMaterial({
      color: 0x000000,
      transparent: true,
      opacity: 0.38,
      depthWrite: false,
    }),
  );
  contactShadow.rotation.x = -Math.PI / 2;
  contactShadow.position.y = 0.045;
  root.add(contactShadow);

  const bodyGroup = new THREE.Group();
  bodyGroup.position.y = 0.04;
  root.add(bodyGroup);

  // Articulated legs with steel knee joints + multi-part studio sneakers
  const makeLeg = (x: number) => {
    const leg = new THREE.Group();
    leg.position.set(x, 0.34, 0);
    const hipBall = new THREE.Mesh(new THREE.SphereGeometry(0.058, 10, 10), matSteelJoint);
    const thigh = new THREE.Mesh(new THREE.CapsuleGeometry(0.062, 0.14, 6, 12), matPants);
    thigh.position.y = -0.14;
    thigh.castShadow = !isSoftwareGl;
    const kneeRing = new THREE.Mesh(new THREE.CylinderGeometry(0.054, 0.054, 0.032, 12), matSteelJoint);
    kneeRing.position.y = -0.17;
    const shoeUpper = new THREE.Mesh(
      createBeveledBoxGeometry(0.135, 0.07, 0.19, 0.035, 0.012),
      matHeadShell,
    );
    shoeUpper.position.set(0, -0.295, 0.03);
    const shoeSole = new THREE.Mesh(
      createBeveledBoxGeometry(0.145, 0.028, 0.205, 0.035, 0.006),
      matSole,
    );
    shoeSole.position.set(0, -0.325, 0.03);
    const shoeStripe = new THREE.Mesh(new THREE.BoxGeometry(0.142, 0.015, 0.04), matAccent);
    shoeStripe.position.set(0, -0.285, 0.01);
    leg.add(hipBall, thigh, kneeRing, shoeUpper, shoeSole, shoeStripe);
    return leg;
  };
  const leftLeg = makeLeg(-0.11);
  const rightLeg = makeLeg(0.11);
  bodyGroup.add(leftLeg, rightLeg);

  // Sculpted jacketed torso, waist ring, power pack & glowing chest VU core
  const waistRing = new THREE.Mesh(new THREE.CylinderGeometry(0.155, 0.145, 0.06, 16), matSteelJoint);
  waistRing.position.y = 0.39;
  const torso = new THREE.Mesh(
    createBeveledBoxGeometry(0.38, 0.36, 0.28, 0.11, 0.035),
    matJacket,
  );
  torso.position.y = 0.56;
  torso.castShadow = !isSoftwareGl;
  const collarTrim = new THREE.Mesh(
    new THREE.TorusGeometry(0.135, 0.028, 8, 18),
    matSteelJoint,
  );
  collarTrim.rotation.x = Math.PI / 2;
  collarTrim.position.y = 0.74;

  const chestBezel = new THREE.Mesh(
    createBeveledBoxGeometry(0.18, 0.068, 0.03, 0.015, 0.004),
    matSole,
  );
  chestBezel.position.set(0, 0.6, 0.145);
  const chestLedMat = new THREE.MeshStandardMaterial({
    color: 0xf59e0b,
    emissive: 0xf59e0b,
    emissiveIntensity: 0.65,
    roughness: 0.25,
  });
  const chestBadge = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.028, 0.02), chestLedMat);
  chestBadge.position.set(0, 0.6, 0.158);

  const backpack = new THREE.Mesh(
    createBeveledBoxGeometry(0.24, 0.26, 0.09, 0.03, 0.012),
    matHeadShell,
  );
  backpack.position.set(0, 0.57, -0.155);
  const backpackBand = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.03, 0.095), matAccent);
  backpackBand.position.set(0, 0.6, -0.155);

  bodyGroup.add(waistRing, torso, collarTrim, chestBezel, chestBadge, backpack, backpackBand);

  // Articulated arms with steel shoulder pauldrons, elbow cuffs, and sculpted hands
  const makeArm = (x: number) => {
    const arm = new THREE.Group();
    arm.position.set(x, 0.68, 0);
    const shoulder = new THREE.Mesh(new THREE.SphereGeometry(0.068, 12, 12), matSteelJoint);
    const sleeve = new THREE.Mesh(new THREE.CapsuleGeometry(0.056, 0.17, 6, 12), matJacket);
    sleeve.position.y = -0.125;
    sleeve.castShadow = !isSoftwareGl;
    const wristCuff = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.048, 0.032, 12), matSteelJoint);
    wristCuff.position.y = -0.22;
    const hand = new THREE.Mesh(new THREE.SphereGeometry(0.054, 12, 12), matHeadShell);
    hand.scale.set(0.95, 1.05, 0.85);
    hand.position.y = -0.268;
    arm.add(shoulder, sleeve, wristCuff, hand);
    return arm;
  };
  const leftArm = makeArm(-0.245);
  const rightArm = makeArm(0.245);

  // Held ceramic coffee mug attached to right hand (visible when drinking coffee)
  const heldMug = new THREE.Group();
  heldMug.position.set(0, -0.3, 0.06);
  const heldCupBody = new THREE.Mesh(
    new THREE.CylinderGeometry(0.048, 0.04, 0.1, 14),
    new THREE.MeshStandardMaterial({ color: 0xf3f4f6, roughness: 0.25 }),
  );
  const heldCoffeeTop = new THREE.Mesh(
    new THREE.CircleGeometry(0.042, 12),
    new THREE.MeshBasicMaterial({ color: 0x4b2e1e }),
  );
  heldCoffeeTop.rotation.x = -Math.PI / 2;
  heldCoffeeTop.position.y = 0.048;
  heldMug.add(heldCupBody, heldCoffeeTop);
  heldMug.visible = false;
  rightArm.add(heldMug);

  bodyGroup.add(leftArm, rightArm);

  // Sculpted Beveled CRT Helmet + Glossy Visor + Live OLED Face Texture + Studio Headphones
  const headGroup = new THREE.Group();
  headGroup.position.set(0, 0.94, 0);

  const cranium = new THREE.Mesh(
    createBeveledBoxGeometry(0.43, 0.35, 0.37, 0.11, 0.032),
    matHeadShell,
  );
  cranium.castShadow = !isSoftwareGl;

  // Cheek vent accents
  [-0.215, 0.215].forEach((vx) => {
    const cheek = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.036, 0.02, 12), matSteelJoint);
    cheek.rotation.z = Math.PI / 2;
    cheek.position.set(vx, -0.055, 0.08);
    headGroup.add(cheek);
  });

  // Recessed glossy OLED screen with dynamic CanvasTexture face
  const visorCanvas = document.createElement('canvas');
  visorCanvas.width = 256;
  visorCanvas.height = 160;
  const visorFaceCtx = visorCanvas.getContext('2d')!;
  drawRobotVisorFace(visorFaceCtx, 'idle', false, 0);
  const visorFaceTex = new THREE.CanvasTexture(visorCanvas);
  visorFaceTex.colorSpace = THREE.SRGBColorSpace;
  visorFaceTex.anisotropy = Math.max(1, maxAnisotropy);

  const visorBezel = new THREE.Mesh(
    createBeveledBoxGeometry(0.37, 0.22, 0.045, 0.06, 0.012),
    matSole,
  );
  visorBezel.position.set(0, -0.008, 0.172);

  const visorScreen = new THREE.Mesh(
    new THREE.PlaneGeometry(0.31, 0.165),
    new THREE.MeshBasicMaterial({ map: visorFaceTex }),
  );
  visorScreen.position.set(0, -0.008, 0.197);

  // Subtle curved outer protective glass glare layer
  const visorGlass = new THREE.Mesh(
    new THREE.PlaneGeometry(0.32, 0.175),
    new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.12,
      roughness: 0.06,
      metalness: 0.1,
      clearcoat: 1.0,
      depthWrite: false,
    }),
  );
  visorGlass.position.set(0, -0.008, 0.201);
  visorGlass.renderOrder = 2;

  // Over-ear studio headphones with gimbal yokes & mic boom
  const headband = new THREE.Mesh(
    new THREE.TorusGeometry(0.238, 0.025, 10, 24, Math.PI),
    matHeadphone,
  );
  headband.position.y = 0.025;
  const cupOuterL = new THREE.Mesh(new THREE.CylinderGeometry(0.082, 0.082, 0.045, 16), matAccent);
  cupOuterL.rotation.z = Math.PI / 2;
  cupOuterL.position.set(-0.238, -0.01, 0);
  const cupPadL = new THREE.Mesh(new THREE.CylinderGeometry(0.088, 0.088, 0.025, 16), matHeadphone);
  cupPadL.rotation.z = Math.PI / 2;
  cupPadL.position.set(-0.214, -0.01, 0);
  const cupOuterR = new THREE.Mesh(new THREE.CylinderGeometry(0.082, 0.082, 0.045, 16), matAccent);
  cupOuterR.rotation.z = Math.PI / 2;
  cupOuterR.position.set(0.238, -0.01, 0);
  const cupPadR = new THREE.Mesh(new THREE.CylinderGeometry(0.088, 0.088, 0.025, 16), matHeadphone);
  cupPadR.rotation.z = Math.PI / 2;
  cupPadR.position.set(0.214, -0.01, 0);

  // Headset mic boom curving forward from left earcup
  const micBoomCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.235, -0.04, 0.03),
    new THREE.Vector3(-0.22, -0.09, 0.15),
    new THREE.Vector3(-0.12, -0.1, 0.21),
  ]);
  const headsetMic = new THREE.Mesh(
    new THREE.TubeGeometry(micBoomCurve, 10, 0.008, 6, false),
    matHeadphone,
  );
  const headsetMicTip = new THREE.Mesh(new THREE.SphereGeometry(0.018, 8, 8), matSole);
  headsetMicTip.position.set(-0.12, -0.1, 0.21);

  // Spring antenna + glowing status beacon
  const antennaGroup = new THREE.Group();
  antennaGroup.position.set(0.11, 0.175, -0.04);
  const antennaMount = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.028, 0.025, 10), matSteelJoint);
  const antennaStem = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.01, 0.1, 8), matSteelJoint);
  antennaStem.position.y = 0.055;
  const visorLightMat = new THREE.MeshStandardMaterial({
    color: 0x06b6d4,
    emissive: 0x06b6d4,
    emissiveIntensity: 0.8,
    roughness: 0.2,
  });
  const antennaTip = new THREE.Mesh(new THREE.SphereGeometry(0.026, 12, 12), visorLightMat);
  antennaTip.position.y = 0.11;
  antennaGroup.add(antennaMount, antennaStem, antennaTip);

  headGroup.add(
    cranium,
    visorBezel,
    visorScreen,
    visorGlass,
    headband,
    cupOuterL,
    cupPadL,
    cupOuterR,
    cupPadR,
    headsetMic,
    headsetMicTip,
    antennaGroup,
  );
  bodyGroup.add(headGroup);

  return {
    root,
    bodyGroup,
    headGroup,
    antennaGroup,
    leftArm,
    rightArm,
    leftLeg,
    rightLeg,
    heldMug,
    visorFaceTex,
    visorFaceCtx,
    visorLightMat,
    chestLedMat,
  };
}

function buildStudioCat(isSoftwareGl: boolean, maxAnisotropy: number): CatRefs {
  const root = new THREE.Group();

  const furTex = createTabbyFurTexture(maxAnisotropy);
  const matFur = new THREE.MeshStandardMaterial({
    map: furTex,
    roughness: 0.82,
    metalness: 0.02,
  });
  const matFurSolid = new THREE.MeshStandardMaterial({
    color: 0xd9741c,
    roughness: 0.82,
    metalness: 0.02,
  });
  const matCream = new THREE.MeshStandardMaterial({
    color: 0xf6ede1,
    roughness: 0.84,
    metalness: 0.01,
  });
  const matEarInner = new THREE.MeshStandardMaterial({
    color: 0xe8999d,
    roughness: 0.78,
    metalness: 0.02,
  });
  const matCollar = new THREE.MeshStandardMaterial({
    color: 0x111827,
    roughness: 0.42,
    metalness: 0.35,
  });
  const matTag = new THREE.MeshStandardMaterial({
    color: 0x22d3ee,
    emissive: 0x06b6d4,
    emissiveIntensity: 0.55,
    roughness: 0.25,
  });
  const matNose = new THREE.MeshStandardMaterial({ color: 0xf472b6, roughness: 0.45 });
  const matDark = new THREE.MeshBasicMaterial({ color: 0x1e293b });
  const matWhisker = new THREE.MeshBasicMaterial({ color: 0xf8fafc });

  const contactShadow = new THREE.Mesh(
    new THREE.CircleGeometry(0.22, 20),
    new THREE.MeshBasicMaterial({
      color: 0x000000,
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
    }),
  );
  contactShadow.rotation.x = -Math.PI / 2;
  contactShadow.position.y = 0.045;
  root.add(contactShadow);

  const bodyGroup = new THREE.Group();
  bodyGroup.position.y = 0.04;
  root.add(bodyGroup);

  // Rounded horizontal feline torso with tabby fur texture & fluffy cream chest bib
  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.118, 0.23, 10, 16), matFur);
  torso.rotation.x = Math.PI / 2;
  torso.position.set(0, 0.215, 0);
  torso.castShadow = !isSoftwareGl;
  bodyGroup.add(torso);

  const chestPatch = new THREE.Mesh(new THREE.SphereGeometry(0.095, 12, 12), matCream);
  chestPatch.scale.set(0.95, 1.02, 0.78);
  chestPatch.position.set(0, 0.21, 0.135);
  bodyGroup.add(chestPatch);

  const collar = new THREE.Mesh(new THREE.TorusGeometry(0.098, 0.016, 8, 18), matCollar);
  collar.rotation.x = Math.PI / 2.3;
  collar.position.set(0, 0.29, 0.14);
  const tag = new THREE.Mesh(new THREE.SphereGeometry(0.023, 10, 10), matTag);
  tag.position.set(0, 0.238, 0.234);
  bodyGroup.add(collar, tag);

  // 4 articulated feline legs with cream socks/paws
  const makeCatLeg = (x: number, z: number) => {
    const leg = new THREE.Group();
    leg.position.set(x, 0.17, z);
    const upper = new THREE.Mesh(new THREE.CapsuleGeometry(0.034, 0.088, 6, 10), matFurSolid);
    upper.position.y = -0.072;
    upper.castShadow = !isSoftwareGl;
    const paw = new THREE.Mesh(new THREE.SphereGeometry(0.038, 10, 10), matCream);
    paw.scale.set(1, 0.72, 1.25);
    paw.position.set(0, -0.145, 0.014);
    leg.add(upper, paw);
    return leg;
  };
  const frontLeftLeg = makeCatLeg(-0.072, 0.12);
  const frontRightLeg = makeCatLeg(0.072, 0.12);
  const backLeftLeg = makeCatLeg(-0.072, -0.12);
  const backRightLeg = makeCatLeg(0.072, -0.12);
  bodyGroup.add(frontLeftLeg, frontRightLeg, backLeftLeg, backRightLeg);

  // Smooth 3-segment S-curved articulated tail with cream tip
  const tailGroup = new THREE.Group();
  tailGroup.position.set(0, 0.24, -0.175);
  const tailSeg1 = new THREE.Mesh(new THREE.CapsuleGeometry(0.025, 0.1, 6, 10), matFurSolid);
  tailSeg1.position.set(0, 0.055, -0.04);
  tailSeg1.rotation.x = -0.62;
  const tailMid = new THREE.Group();
  tailMid.position.set(0, 0.105, -0.085);
  const tailSeg2 = new THREE.Mesh(new THREE.CapsuleGeometry(0.023, 0.1, 6, 10), matFurSolid);
  tailSeg2.position.set(0, 0.06, -0.015);
  tailSeg2.rotation.x = -0.22;
  const tailTip = new THREE.Group();
  tailTip.position.set(0, 0.12, -0.025);
  const tailTipBall = new THREE.Mesh(new THREE.CapsuleGeometry(0.022, 0.045, 6, 10), matCream);
  tailTipBall.position.set(0, 0.03, 0.015);
  tailTipBall.rotation.x = 0.28;
  tailTip.add(tailTipBall);
  tailMid.add(tailSeg2, tailTip);
  tailGroup.add(tailSeg1, tailMid);
  bodyGroup.add(tailGroup);

  // Sculpted organic feline head (NO sharp boxes): rounded cranium, cheek puffs, cream muzzle, whiskers & ears
  const headGroup = new THREE.Group();
  headGroup.position.set(0, 0.365, 0.185);

  const cranium = new THREE.Mesh(new THREE.SphereGeometry(0.118, 16, 14), matFur);
  cranium.scale.set(1.06, 0.92, 0.96);
  cranium.castShadow = !isSoftwareGl;

  // Soft cheek puffs for cute feline silhouette
  [-0.062, 0.062].forEach((cx) => {
    const cheek = new THREE.Mesh(new THREE.SphereGeometry(0.052, 10, 10), matFurSolid);
    cheek.scale.set(1.05, 0.82, 0.88);
    cheek.position.set(cx, -0.028, 0.056);
    headGroup.add(cheek);
  });

  // Rounded cream muzzle pads + pink triangular nose
  [-0.022, 0.022].forEach((mx) => {
    const pad = new THREE.Mesh(new THREE.SphereGeometry(0.028, 10, 10), matCream);
    pad.position.set(mx, -0.038, 0.095);
    headGroup.add(pad);
  });
  const chin = new THREE.Mesh(new THREE.SphereGeometry(0.026, 8, 8), matCream);
  chin.position.set(0, -0.056, 0.082);
  const nose = new THREE.Mesh(new THREE.ConeGeometry(0.016, 0.018, 3), matNose);
  nose.rotation.x = Math.PI / 2;
  nose.rotation.z = Math.PI;
  nose.position.set(0, -0.018, 0.118);

  // Delicate whiskers (3 per cheek)
  [-1, 1].forEach((side) => {
    [-0.015, -0.032, -0.048].forEach((wy, wi) => {
      const whisker = new THREE.Mesh(new THREE.BoxGeometry(0.065, 0.003, 0.003), matWhisker);
      whisker.position.set(side * 0.068, wy, 0.096);
      whisker.rotation.z = side * (0.14 - wi * 0.14);
      whisker.rotation.y = -side * 0.25;
      headGroup.add(whisker);
    });
  });

  // Twitchable sculpted ears with pink inner conches
  const makeEar = (x: number, rotZ: number) => {
    const ear = new THREE.Group();
    ear.position.set(x, 0.088, 0.008);
    ear.rotation.z = rotZ;
    const outer = new THREE.Mesh(new THREE.ConeGeometry(0.046, 0.092, 6), matFurSolid);
    outer.scale.set(1.0, 1.0, 0.72);
    outer.position.y = 0.025;
    const inner = new THREE.Mesh(new THREE.ConeGeometry(0.025, 0.058, 6), matEarInner);
    inner.scale.set(1.0, 1.0, 0.6);
    inner.position.set(0, 0.02, 0.015);
    ear.add(outer, inner);
    return ear;
  };
  const earL = makeEar(-0.072, 0.22);
  const earR = makeEar(0.072, -0.22);

  // Expressive almond eyes with dark pupils + specular catchlights
  const eyeLeftMat = new THREE.MeshBasicMaterial({ color: 0xfde047 });
  const eyeRightMat = new THREE.MeshBasicMaterial({ color: 0xfde047 });

  const makeEye = (ex: number, mat: THREE.MeshBasicMaterial) => {
    const eyeGroup = new THREE.Group();
    eyeGroup.position.set(ex, 0.014, 0.096);
    const iris = new THREE.Mesh(new THREE.SphereGeometry(0.024, 10, 10), mat);
    iris.scale.set(0.95, 1.1, 0.45);
    const pupil = new THREE.Mesh(new THREE.SphereGeometry(0.013, 8, 8), matDark);
    pupil.scale.set(0.55, 1.15, 0.5);
    pupil.position.z = 0.007;
    const sparkle = new THREE.Mesh(new THREE.SphereGeometry(0.005, 6, 6), matWhisker);
    sparkle.position.set(-0.005, 0.007, 0.012);
    eyeGroup.add(iris, pupil, sparkle);
    return eyeGroup;
  };
  const eyeL = makeEye(-0.048, eyeLeftMat);
  const eyeR = makeEye(0.048, eyeRightMat);

  headGroup.add(cranium, chin, nose, earL, earR, eyeL, eyeR);
  bodyGroup.add(headGroup);

  return {
    root,
    bodyGroup,
    headGroup,
    earL,
    earR,
    tailGroup,
    tailMid,
    tailTip,
    frontLeftLeg,
    frontRightLeg,
    backLeftLeg,
    backRightLeg,
    eyeLeftMat,
    eyeRightMat,
  };
}
