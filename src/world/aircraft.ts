/**
 * High-detail composite PBR twin-tail fighter jet (F-18 / F-14 inspired aerospace silhouette):
 *  - Procedural riveted panel-line albedo, roughness & bump textures (`textures.ts`)
 *  - Blended LERX leading-edge root extensions, sculpted chined fuselage & ogive nose radome
 *  - Forward refueling probe, pitot boom, dorsal spine fairing, angled diverterless air intakes
 *  - Detailed cockpit interior with ACES-II ejection headrest, pilot visor & emerald HUD combiner
 *  - Gold-ITO tinted stealth bubble canopy reflecting live Rayleigh sky IBL
 *  - Wingtip navigation lights (port red / starboard green) + dorsal anti-collision strobe
 *  - Dual-layer supersonic Shock Diamond afterburner plumes (inner cyan-white core + outer amber shear)
 *  - Segmented titanium turkey-feather nozzles & glowing inner afterburner ring liner
 *  - Prandtl-Glauert transonic Mach 1 condensation vapor cone
 *  - Wingtip vortex ribbons + damage smoke anchors on left wing, right wing & twin fins
 */

import * as THREE from 'three';
import type { EnemyArchetype } from '../sim/types';
import {
  SHOCK_DIAMOND_FRAGMENT_SHADER,
  SHOCK_DIAMOND_VERTEX_SHADER,
  VAPOR_CONE_FRAGMENT_SHADER,
  VAPOR_CONE_VERTEX_SHADER,
  VORTEX_RIBBON_FRAGMENT_SHADER,
  VORTEX_RIBBON_VERTEX_SHADER,
} from './shaders';
import {
  createExtrudedBoxGeometry,
  createMetricBoxGeometry,
  createMirroredWingGeometry,
  sanitizeAndComputeTangents,
  unwrapBoxUVs,
  unwrapCylinderMetricUVs,
  unwrapLatheArcLengthUVs,
} from './geometryUtils';
import { createJetPbrTextures } from './textures';

const JET_UV_TILE_M = 3.8;

export interface VortexRibbon {
  mesh: THREE.Mesh;
  geometry: THREE.BufferGeometry;
  material: THREE.ShaderMaterial;
  points: THREE.Vector3[];
  headIdx: number;
  count: number;
  maxPoints: number;
  reset(pos: THREE.Vector3): void;
  pushPoint(pos: THREE.Vector3, camPos: THREE.Vector3, width: number, opacity: number): void;
}

export interface FighterJetRig {
  root: THREE.Group;
  body: THREE.Group;
  afterburnerMat: THREE.ShaderMaterial;
  afterburnerOuterMat: THREE.ShaderMaterial;
  afterburnerMeshes: THREE.Mesh[];
  vaporConeMesh: THREE.Mesh;
  vaporConeMat: THREE.ShaderMaterial;
  leftTipAnchor: THREE.Object3D;
  rightTipAnchor: THREE.Object3D;
  leftLerxAnchor: THREE.Object3D;
  rightLerxAnchor: THREE.Object3D;
  leftFinAnchor: THREE.Object3D;
  rightFinAnchor: THREE.Object3D;
  muzzleAnchor: THREE.Object3D;
  leftPylonAnchor: THREE.Object3D;
  rightPylonAnchor: THREE.Object3D;
  leftFlareAnchor: THREE.Object3D;
  rightFlareAnchor: THREE.Object3D;
  leftExhaustAnchor: THREE.Object3D;
  rightExhaustAnchor: THREE.Object3D;
  strobeMesh: THREE.Mesh;
  strobeMat: THREE.MeshBasicMaterial;
  hitFlashMaterials: THREE.MeshStandardMaterial[];
  updateEffects(
    time: number,
    shockIntensity: number,
    vaporIntensity: number,
    hitFlash: number,
    ignitionFlash?: number,
  ): void;
  dispose(): void;
}

function createWingGeometry(): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(0, 2.05);
  shape.lineTo(1.25, 1.4);
  shape.lineTo(5.95, -1.65);
  shape.lineTo(5.95, -2.95);
  shape.lineTo(1.15, -2.55);
  shape.lineTo(0, -2.75);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.22,
    bevelEnabled: true,
    bevelThickness: 0.08,
    bevelSize: 0.08,
    bevelSegments: 2,
  });
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, 0.07, 0);
  unwrapBoxUVs(geo, JET_UV_TILE_M, 'wing');
  sanitizeAndComputeTangents(geo);
  return geo;
}

function createLerxGeometry(): THREE.ExtrudeGeometry {
  // Smooth swooping Leading-Edge Root Extension strakes along cockpit sides
  const shape = new THREE.Shape();
  shape.moveTo(0, 3.8);
  shape.bezierCurveTo(0.85, 2.9, 1.45, 1.4, 1.65, -0.4);
  shape.lineTo(0, -0.4);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.14,
    bevelEnabled: true,
    bevelThickness: 0.05,
    bevelSize: 0.05,
    bevelSegments: 2,
  });
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, 0.05, 0);
  unwrapBoxUVs(geo, JET_UV_TILE_M, 'wing');
  sanitizeAndComputeTangents(geo);
  return geo;
}

function createTailFinGeometry(): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(0, 0);
  shape.lineTo(2.7, 0);
  shape.lineTo(1.38, 2.95);
  shape.lineTo(0.38, 2.95);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.14,
    bevelEnabled: true,
    bevelThickness: 0.04,
    bevelSize: 0.04,
    bevelSegments: 2,
  });
  geo.rotateY(Math.PI / 2);
  geo.translate(-0.07, 0, 1.35);
  unwrapBoxUVs(geo, JET_UV_TILE_M, 'fin');
  sanitizeAndComputeTangents(geo);
  return geo;
}

export function createFighterJet(
  variant: 'player' | EnemyArchetype,
): FighterJetRig {
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);

  const disposables: Array<{ dispose(): void }> = [];
  const track = <T extends { dispose(): void }>(o: T): T => {
    disposables.push(o);
    return o;
  };

  // Authentic naval & aggressor squadron liveries with high-res PBR panel textures
  const palette =
    variant === 'player'
      ? {
          baseHex: '#92a0ad',
          secHex: '#6c7a88',
          accHex: '#e6a128',
          trim: 0x26313d,
          accent: 0xe8a428,
          canopy: 0xd9a854,
          seed: 101,
        }
      : variant === 'ace'
        ? {
            baseHex: '#252a32',
            secHex: '#3c434d',
            accHex: '#d8382e',
            trim: 0xd4a438,
            accent: 0xd8382e,
            canopy: 0xd44f38,
            seed: 202,
          }
        : variant === 'striker'
          ? {
              baseHex: '#4f5a4f',
              secHex: '#363f36',
              accHex: '#e87e22',
              trim: 0x232a24,
              accent: 0xe87e22,
              canopy: 0xc99c4a,
              seed: 303,
            }
          : {
              baseHex: '#5e6873',
              secHex: '#444c54',
              accHex: '#c83434',
              trim: 0x992626,
              accent: 0xe84040,
              canopy: 0x5c8ab0,
              seed: 404,
            };

  const isHero = variant === 'player';
  const pbr = createJetPbrTextures(
    palette.baseHex,
    palette.secHex,
    palette.accHex,
    palette.seed,
    isHero,
  );
  disposables.push(pbr);

  const hullMat = track(
    new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      map: pbr.map,
      normalMap: pbr.normalMap,
      normalScale: new THREE.Vector2(0.88, 0.88),
      roughnessMap: pbr.roughnessMap,
      roughness: 1.0, // driven by linear roughnessMap (0.16 bare wear .. 0.78 grime)
      metalnessMap: pbr.metalnessMap,
      metalness: 1.0, // driven by linear metalnessMap (0.28 grime .. 0.96 worn edges)
      aoMap: pbr.aoMap,
      aoMapIntensity: 0.72,
      anisotropy: 0.62,
      anisotropyRotation: Math.PI * 0.5,
      clearcoat: 0.54,
      clearcoatRoughness: 0.18,
      reflectivity: 0.9,
      envMapIntensity: 1.32,
    }),
  );
  const trimMat = track(
    new THREE.MeshPhysicalMaterial({
      color: palette.trim,
      roughness: 0.28,
      metalness: 0.78,
      anisotropy: 0.45,
      anisotropyRotation: Math.PI * 0.5,
      envMapIntensity: 1.55,
    }),
  );
  const accentMat = track(
    new THREE.MeshStandardMaterial({
      color: palette.accent,
      roughness: 0.30,
      metalness: 0.42,
      envMapIntensity: 1.35,
    }),
  );
  const titaniumMat = track(
    new THREE.MeshPhysicalMaterial({
      color: 0x4b5460,
      roughness: 0.18,
      metalness: 0.98,
      anisotropy: 0.9,
      anisotropyRotation: 0,
      iridescence: 0.32,
      iridescenceIOR: 1.48,
      envMapIntensity: 2.35,
    }),
  );
  const canopyMat = track(
    new THREE.MeshPhysicalMaterial({
      color: palette.canopy,
      roughness: 0.03,
      metalness: 0.50,
      clearcoat: 1.0,
      clearcoatRoughness: 0.02,
      reflectivity: 1.0,
      envMapIntensity: 2.8,
      transparent: true,
      opacity: 0.78,
    }),
  );
  const cockpitInteriorMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x15181d,
      roughness: 0.92,
      metalness: 0.08,
    }),
  );
  const burnerRingMat = track(
    new THREE.MeshBasicMaterial({
      color: 0xffc66d,
      transparent: true,
      opacity: 0.65,
      toneMapped: false,
    }),
  );

  // 1. Sculpted twin-engine center fuselage (chamfered extruded chine hull) + raised dorsal avionics spine
  const fuselageGeo = track(createExtrudedBoxGeometry(2.05, 0.96, 8.8, 0.10, JET_UV_TILE_M, 2));
  const fuselage = new THREE.Mesh(fuselageGeo, hullMat);
  fuselage.position.set(0, 0.08, 0.55);
  body.add(fuselage);

  const dorsalSpinePts = [
    new THREE.Vector2(0.84, 0),
    new THREE.Vector2(0.76, -3.5),
    new THREE.Vector2(0.54, -5.6),
    new THREE.Vector2(0.05, -6.2),
  ];
  const spineGeo = track(new THREE.LatheGeometry(dorsalSpinePts, 12));
  unwrapLatheArcLengthUVs(spineGeo, dorsalSpinePts, 12, JET_UV_TILE_M, 0.85);
  spineGeo.rotateX(Math.PI / 2);
  sanitizeAndComputeTangents(spineGeo);
  const spine = new THREE.Mesh(spineGeo, hullMat);
  spine.position.set(0, 0.44, 4.95);
  spine.scale.set(1.05, 0.58, 1.0);
  body.add(spine);

  // 2. Seamless ogive supersonic nose radome + dark stealth radome tip + pitot boom
  const nosePts = [
    new THREE.Vector2(1.02, 0),
    new THREE.Vector2(0.95, -0.85),
    new THREE.Vector2(0.74, -2.0),
    new THREE.Vector2(0.42, -3.3),
    new THREE.Vector2(0.05, -4.5),
  ];
  const noseGeo = track(new THREE.LatheGeometry(nosePts, 20));
  unwrapLatheArcLengthUVs(noseGeo, nosePts, 20, JET_UV_TILE_M, 0.82);
  noseGeo.rotateX(Math.PI / 2);
  sanitizeAndComputeTangents(noseGeo);
  const nose = new THREE.Mesh(noseGeo, hullMat);
  nose.position.set(0, 0.06, -3.8);
  nose.scale.set(1.04, 0.56, 1.0);
  body.add(nose);

  const radomeTipGeo = track(new THREE.ConeGeometry(0.36, 1.35, 16));
  unwrapCylinderMetricUVs(radomeTipGeo, 0.01, 0.36, 1.35, JET_UV_TILE_M);
  radomeTipGeo.rotateX(-Math.PI / 2);
  sanitizeAndComputeTangents(radomeTipGeo);
  const radomeTip = new THREE.Mesh(radomeTipGeo, trimMat);
  radomeTip.position.set(0, 0.05, -8.05);
  radomeTip.scale.set(1.0, 0.62, 1.0);
  body.add(radomeTip);

  const pitotGeo = track(new THREE.CylinderGeometry(0.025, 0.035, 1.1, 6)).rotateX(Math.PI / 2);
  sanitizeAndComputeTangents(pitotGeo);
  const pitot = new THREE.Mesh(pitotGeo, titaniumMat);
  pitot.position.set(0, 0.05, -9.0);
  body.add(pitot);

  // 3. Detailed cockpit tub, ejection seat headrest, pilot helmet & glowing HUD glass
  const cockpitTub = new THREE.Mesh(track(new THREE.BoxGeometry(1.02, 0.5, 2.9)), cockpitInteriorMat);
  cockpitTub.position.set(0, 0.52, -2.55);
  body.add(cockpitTub);

  const seat = new THREE.Mesh(track(new THREE.BoxGeometry(0.48, 0.68, 0.42)), cockpitInteriorMat);
  seat.position.set(0, 0.85, -1.85);
  seat.rotation.x = -0.22;
  body.add(seat);

  const pilotHelmet = new THREE.Mesh(
    track(new THREE.SphereGeometry(0.24, 12, 10)),
    track(new THREE.MeshStandardMaterial({ color: 0xe6ecf2, roughness: 0.25, metalness: 0.2 })),
  );
  pilotHelmet.position.set(0, 0.96, -2.25);
  body.add(pilotHelmet);

  const hudGlass = new THREE.Mesh(
    track(new THREE.PlaneGeometry(0.46, 0.34)),
    track(
      new THREE.MeshBasicMaterial({
        color: 0x34f59a,
        transparent: true,
        opacity: 0.48,
        side: THREE.DoubleSide,
      }),
    ),
  );
  hudGlass.position.set(0, 0.98, -3.42);
  hudGlass.rotation.x = -0.45;
  body.add(hudGlass);

  // Gold-ITO tinted stealth bubble canopy reflecting Rayleigh sky IBL
  const canopyGeo = track(new THREE.SphereGeometry(0.84, 22, 16));
  sanitizeAndComputeTangents(canopyGeo);
  const canopy = new THREE.Mesh(canopyGeo, canopyMat);
  canopy.position.set(0, 0.72, -2.55);
  canopy.scale.set(0.75, 0.74, 2.42);
  body.add(canopy);

  // 4. Swept wings + blended LERX leading-edge root extensions (properly wound mirrored left copies!)
  const wingGeoRight = track(createWingGeometry());
  const wingGeoLeft = track(createMirroredWingGeometry(wingGeoRight, JET_UV_TILE_M, 'wing'));
  const lerxGeoRight = track(createLerxGeometry());
  const lerxGeoLeft = track(createMirroredWingGeometry(lerxGeoRight, JET_UV_TILE_M, 'wing'));
  for (const side of [-1, 1]) {
    const wing = new THREE.Mesh(side === -1 ? wingGeoLeft : wingGeoRight, hullMat);
    wing.position.set(side * 0.92, 0.04, 0.75);
    body.add(wing);

    const lerx = new THREE.Mesh(side === -1 ? lerxGeoLeft : lerxGeoRight, hullMat);
    lerx.position.set(side * 0.65, 0.14, -0.4);
    body.add(lerx);
  }

  // 5. Underwing pylons, drop tanks & wingtip AIM-9 Sidewinders + nav lights!
  const railGeo = track(createMetricBoxGeometry(0.22, 0.22, 2.9, 2.0));
  const missileBodyGeo = track(new THREE.CylinderGeometry(0.11, 0.11, 2.6, 10)).rotateX(Math.PI / 2);
  const missileFinGeo = track(new THREE.BoxGeometry(0.46, 0.03, 0.42));
  const navLightGeo = track(new THREE.SphereGeometry(0.14, 8, 6));
  const navRedMat = track(new THREE.MeshBasicMaterial({ color: 0xff2b20 }));
  const navGreenMat = track(new THREE.MeshBasicMaterial({ color: 0x24ff6a }));

  const pylonGeo = track(createMetricBoxGeometry(0.18, 0.42, 1.8, 2.0));
  const fuelTankGeo = track(new THREE.CylinderGeometry(0.26, 0.22, 3.6, 12));
  unwrapCylinderMetricUVs(fuelTankGeo, 0.26, 0.22, 3.6, JET_UV_TILE_M);
  fuelTankGeo.rotateX(Math.PI / 2);
  sanitizeAndComputeTangents(fuelTankGeo);

  for (const side of [-1, 1]) {
    // Wingtip Sidewinder launch rail & missile
    const rail = new THREE.Mesh(railGeo, trimMat);
    rail.position.set(side * 6.9, 0.14, 2.7);
    body.add(rail);

    const mBody = new THREE.Mesh(missileBodyGeo, track(new THREE.MeshStandardMaterial({ color: 0xe6e9ec, roughness: 0.4, metalness: 0.2 })));
    mBody.position.set(side * 6.9, 0.04, 2.35);
    const mTip = new THREE.Mesh(track(new THREE.ConeGeometry(0.11, 0.34, 8)).rotateX(-Math.PI / 2), accentMat);
    mTip.position.set(0, 0, -1.45);
    mBody.add(mTip);
    const mFin = new THREE.Mesh(missileFinGeo, trimMat);
    mFin.position.set(0, 0, 1.0);
    mBody.add(mFin);
    body.add(mBody);

    // Wingtip aviation nav strobe (port red, starboard green)
    const nav = new THREE.Mesh(navLightGeo, side === -1 ? navRedMat : navGreenMat);
    nav.position.set(side * 6.92, 0.24, 1.75);
    body.add(nav);

    // Inner wing ordnance pylon + drop tank
    const pylon = new THREE.Mesh(pylonGeo, trimMat);
    pylon.position.set(side * 3.1, -0.22, 0.9);
    body.add(pylon);
    const tank = new THREE.Mesh(fuelTankGeo, hullMat);
    tank.position.set(side * 3.1, -0.52, 0.8);
    body.add(tank);
  }

  // 6. Sculpted canted twin air intakes with splitter plates & shadowed ducts
  const intakeGeo = track(createExtrudedBoxGeometry(0.92, 0.84, 4.9, 0.08, JET_UV_TILE_M, 1));
  const intakeHoleGeo = track(new THREE.BoxGeometry(0.76, 0.68, 0.22));
  for (const side of [-1, 1]) {
    const intake = new THREE.Mesh(intakeGeo, hullMat);
    intake.position.set(side * 1.48, -0.05, -0.55);
    intake.rotation.z = side * 0.14;
    body.add(intake);

    const hole = new THREE.Mesh(intakeHoleGeo, cockpitInteriorMat);
    hole.position.set(side * 1.48, -0.05, -2.98);
    hole.rotation.z = side * 0.14;
    body.add(hole);

    const band = new THREE.Mesh(track(new THREE.BoxGeometry(0.96, 0.22, 0.72)), accentMat);
    band.position.set(side * 1.48, 0.26, -1.75);
    band.rotation.z = side * 0.14;
    body.add(band);
  }

  // 7. Twin canted vertical tail stabilizers (flush painted squadron caps + anti-collision beacon)
  const tailGeo = track(createTailFinGeometry());
  const stripeGeo = track(new THREE.BoxGeometry(0.24, 0.36, 0.96));
  const strobeMat = track(new THREE.MeshBasicMaterial({ color: 0xff3b30 }));
  let strobeMesh: THREE.Mesh | null = null;

  for (const side of [-1, 1]) {
    const fin = new THREE.Mesh(tailGeo, hullMat);
    fin.position.set(side * 1.12, 0.48, 4.05);
    fin.rotation.z = -side * 0.28;
    const stripe = new THREE.Mesh(stripeGeo, accentMat);
    stripe.position.set(0, 2.66, 0.44);
    fin.add(stripe);

    if (side === 1) {
      strobeMesh = new THREE.Mesh(track(new THREE.SphereGeometry(0.14, 8, 6)), strobeMat);
      strobeMesh.position.set(0, 2.98, 0.48);
      fin.add(strobeMesh);
    }
    body.add(fin);
  }

  // 8. Twin swept horizontal stabilators
  const hStabGeo = track(createMetricBoxGeometry(3.2, 0.15, 2.05, JET_UV_TILE_M));
  for (const side of [-1, 1]) {
    const stab = new THREE.Mesh(hStabGeo, trimMat);
    stab.position.set(side * 2.25, -0.02, 5.15);
    stab.rotation.y = side * -0.46;
    body.add(stab);
  }

  // 9. Twin segmented titanium turkey-feather exhaust nozzles with glowing liner rings
  const nozzleOuterGeo = track(new THREE.CylinderGeometry(0.54, 0.72, 1.55, 16));
  unwrapCylinderMetricUVs(nozzleOuterGeo, 0.54, 0.72, 1.55, 2.4);
  nozzleOuterGeo.rotateX(Math.PI / 2);
  sanitizeAndComputeTangents(nozzleOuterGeo);
  const burnerRingGeo = track(new THREE.RingGeometry(0.32, 0.50, 18));
  for (const side of [-1, 1]) {
    const noz = new THREE.Mesh(nozzleOuterGeo, titaniumMat);
    noz.position.set(side * 0.76, 0.06, 5.6);
    body.add(noz);

    const ring = new THREE.Mesh(burnerRingGeo, burnerRingMat);
    ring.position.set(side * 0.76, 0.06, 6.32);
    body.add(ring);
  }

  // 10. Multi-layer supersonic Shock Diamond Afterburner Plumes + Glowing Turbine Core Discs
  // Inner crisp cyan-gold diamond core + outer translucent amber-orange shear flame + crossed ribs visible from rear
  const plumeInnerGeo = track(new THREE.CylinderGeometry(0.08, 0.54, 1, 18, 12, true));
  plumeInnerGeo.rotateX(Math.PI / 2);
  plumeInnerGeo.translate(0, 0, 0.5);
  const pPos = plumeInnerGeo.attributes.position;
  const uvAttr = plumeInnerGeo.attributes.uv;
  for (let i = 0; i < uvAttr.count; i++) uvAttr.setY(i, pPos.getZ(i));

  const plumeOuterGeo = track(new THREE.CylinderGeometry(0.14, 0.72, 1, 18, 12, true));
  plumeOuterGeo.rotateX(Math.PI / 2);
  plumeOuterGeo.translate(0, 0, 0.5);
  const pPosO = plumeOuterGeo.attributes.position;
  const uvAttrO = plumeOuterGeo.attributes.uv;
  for (let i = 0; i < uvAttrO.count; i++) uvAttrO.setY(i, pPosO.getZ(i));

  const coreDiscGeo = track(new THREE.CircleGeometry(0.58, 20));
  const coreDiscMat = track(
    new THREE.MeshBasicMaterial({
      color: 0xff8c24,
      transparent: true,
      opacity: 0.90,
      blending: THREE.NormalBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    }),
  );

  const afterburnerMat = track(
    new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uIntensity: { value: 0.35 },
        uIsOuter: { value: 0.0 },
        uIgnition: { value: 0.0 },
      },
      vertexShader: SHOCK_DIAMOND_VERTEX_SHADER,
      fragmentShader: SHOCK_DIAMOND_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    }),
  );

  const afterburnerOuterMat = track(
    new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uIntensity: { value: 0.25 },
        uIsOuter: { value: 1.0 },
        uIgnition: { value: 0.0 },
      },
      vertexShader: SHOCK_DIAMOND_VERTEX_SHADER,
      fragmentShader: SHOCK_DIAMOND_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      side: THREE.DoubleSide,
    }),
  );

  const afterburnerMeshes: THREE.Mesh[] = [];
  for (const side of [-1, 1]) {
    const inner = new THREE.Mesh(plumeInnerGeo, afterburnerMat);
    inner.position.set(side * 0.76, 0.06, 6.26);
    inner.renderOrder = 10;
    body.add(inner);
    afterburnerMeshes.push(inner);

    const outer = new THREE.Mesh(plumeOuterGeo, afterburnerOuterMat);
    outer.position.set(side * 0.76, 0.06, 6.22);
    outer.renderOrder = 9;
    body.add(outer);
    afterburnerMeshes.push(outer);

    // Incandescent inner turbine core disc staring directly back toward chase camera
    const core = new THREE.Mesh(coreDiscGeo, coreDiscMat);
    core.position.set(side * 0.76, 0.06, 6.28);
    core.renderOrder = 11;
    body.add(core);
  }

  // 11. Prandtl-Glauert Transonic Mach 1 Vapor Cone (fuselage-scaled, parented to aircraft body)
  const coneGeo = track(new THREE.CylinderGeometry(0.72, 3.85, 4.6, 48, 24, true));
  coneGeo.rotateX(-Math.PI / 2);
  const vaporConeMat = track(
    new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uIntensity: { value: 0 },
      },
      vertexShader: VAPOR_CONE_VERTEX_SHADER,
      fragmentShader: VAPOR_CONE_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  );
  const vaporConeMesh = new THREE.Mesh(coneGeo, vaporConeMat);
  vaporConeMesh.position.set(0, 0.18, 0.65);
  vaporConeMesh.visible = false;
  vaporConeMesh.renderOrder = 10;
  body.add(vaporConeMesh);

  // 12. Key attachment anchors for vortices, LERX vapor sheets, fin smoke & combat fire
  const leftTipAnchor = new THREE.Object3D();
  leftTipAnchor.position.set(-6.95, 0.12, 3.85);
  body.add(leftTipAnchor);

  const rightTipAnchor = new THREE.Object3D();
  rightTipAnchor.position.set(6.95, 0.12, 3.85);
  body.add(rightTipAnchor);

  const leftLerxAnchor = new THREE.Object3D();
  leftLerxAnchor.position.set(-1.95, 0.35, -0.3);
  body.add(leftLerxAnchor);

  const rightLerxAnchor = new THREE.Object3D();
  rightLerxAnchor.position.set(1.95, 0.35, -0.3);
  body.add(rightLerxAnchor);

  const leftFinAnchor = new THREE.Object3D();
  leftFinAnchor.position.set(-1.55, 2.2, 4.4);
  body.add(leftFinAnchor);

  const rightFinAnchor = new THREE.Object3D();
  rightFinAnchor.position.set(1.55, 2.2, 4.4);
  body.add(rightFinAnchor);

  const muzzleAnchor = new THREE.Object3D();
  muzzleAnchor.position.set(0, -0.35, -8.6);
  body.add(muzzleAnchor);

  // Underwing missile rail hardpoints for authentic alternating left/right drops
  const leftPylonAnchor = new THREE.Object3D();
  leftPylonAnchor.position.set(-3.35, -0.58, 0.35);
  body.add(leftPylonAnchor);

  const rightPylonAnchor = new THREE.Object3D();
  rightPylonAnchor.position.set(3.35, -0.58, 0.35);
  body.add(rightPylonAnchor);

  // Aft belly countermeasure dispenser buckets (left & right angel-wing salvo pods)
  const leftFlareAnchor = new THREE.Object3D();
  leftFlareAnchor.position.set(-1.35, -0.55, 3.8);
  body.add(leftFlareAnchor);

  const rightFlareAnchor = new THREE.Object3D();
  rightFlareAnchor.position.set(1.35, -0.55, 3.8);
  body.add(rightFlareAnchor);

  const leftExhaustAnchor = new THREE.Object3D();
  leftExhaustAnchor.position.set(-0.76, 0.06, 6.4);
  body.add(leftExhaustAnchor);

  const rightExhaustAnchor = new THREE.Object3D();
  rightExhaustAnchor.position.set(0.76, 0.06, 6.4);
  body.add(rightExhaustAnchor);

  if (variant === 'ace') root.scale.setScalar(1.12);
  else if (variant === 'striker') root.scale.setScalar(1.06);

  // Enable soft self-shadowing across wings, tail fins, canopy frame & fuselage
  body.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      const mat = obj.material;
      if (mat instanceof THREE.MeshStandardMaterial) {
        obj.castShadow = true;
        obj.receiveShadow = true;
      }
    }
  });

  const hitFlashMaterials = [hullMat, trimMat, accentMat];

  return {
    root,
    body,
    afterburnerMat,
    afterburnerOuterMat,
    afterburnerMeshes,
    vaporConeMesh,
    vaporConeMat,
    leftTipAnchor,
    rightTipAnchor,
    leftLerxAnchor,
    rightLerxAnchor,
    leftFinAnchor,
    rightFinAnchor,
    muzzleAnchor,
    leftPylonAnchor,
    rightPylonAnchor,
    leftFlareAnchor,
    rightFlareAnchor,
    leftExhaustAnchor,
    rightExhaustAnchor,
    strobeMesh: strobeMesh!,
    strobeMat,
    hitFlashMaterials,
    updateEffects(
      time: number,
      shockIntensity: number,
      vaporIntensity: number,
      hitFlash: number,
      ignitionFlash = 0,
    ) {
      // At cruise (shockIntensity < 0.25), show only a dark smoldering amber turbine ember.
      // On mil/afterburner (Shift), surge HDR emissive bloom on ignition and roar out fiery orange-gold + shock diamonds!
      const raw = Math.max(0.0, Math.min(1.0, shockIntensity));
      const abBoost = Math.pow(raw, 0.80);
      const ign = Math.max(0.0, Math.min(1.0, ignitionFlash));
      afterburnerMat.uniforms.uTime.value = time;
      afterburnerMat.uniforms.uIntensity.value = 0.05 + abBoost * 0.95;
      afterburnerMat.uniforms.uIgnition.value = ign;
      afterburnerOuterMat.uniforms.uTime.value = time * 1.28 + 0.7;
      afterburnerOuterMat.uniforms.uIntensity.value = 0.04 + abBoost * 0.96;
      afterburnerOuterMat.uniforms.uIgnition.value = ign;

      // HDR emissive ring & core disc feeding UnrealBloomPass -> ACESFilmicToneMapping OutputPass (deep fiery amber-orange ratio!)
      const hdrCore = 0.85 + abBoost * 0.95 + ign * 0.72;
      burnerRingMat.opacity = 0.24 + abBoost * 0.72;
      burnerRingMat.color.setRGB(hdrCore * 1.0, hdrCore * (0.20 + abBoost * 0.09), hdrCore * (0.02 + ign * 0.04));
      coreDiscMat.opacity = 0.22 + abBoost * 0.74;
      const coreScale = 0.56 + abBoost * 0.48 + ign * 0.20 + Math.sin(time * 55) * 0.03;
      coreDiscMat.color.setRGB(
        hdrCore * 1.0,
        hdrCore * (0.14 + abBoost * 0.14 + ign * 0.08),
        hdrCore * (0.015 + abBoost * 0.03 + ign * 0.04),
      );

      // Keep cruise flame short/tucked inside dark titanium nozzles; roar out huge fiery plume on afterburner!
      const plumeLen = 0.9 + abBoost * 16.5 + ign * 3.5;
      const plumeRad = 0.58 + abBoost * 0.42 + ign * 0.16;
      for (let i = 0; i < afterburnerMeshes.length; i++) {
        const isOuter = i % 2 === 1;
        afterburnerMeshes[i].scale.set(
          plumeRad * (isOuter ? 1.26 : 0.84),
          plumeRad * (isOuter ? 1.26 : 0.84),
          plumeLen * (isOuter ? 1.18 : 0.96),
        );
      }
      // Subtle flicker pulse on inner incandescent exhaust core discs
      for (const child of body.children) {
        if (child instanceof THREE.Mesh && child.geometry === coreDiscGeo) {
          child.scale.setScalar(coreScale);
        }
      }

      vaporConeMat.uniforms.uTime.value = time;
      vaporConeMat.uniforms.uIntensity.value = vaporIntensity;
      vaporConeMesh.visible = vaporIntensity > 0.02;
      if (vaporConeMesh.visible) {
        const pulse = 1.0 + Math.sin(time * 32) * 0.02;
        const rScale = pulse * (0.86 + vaporIntensity * 0.18);
        const zScale = 0.90 + vaporIntensity * 0.16;
        vaporConeMesh.scale.set(rScale, rScale, zScale);
      }

      // Crisp rhythmic anti-collision beacon strobe
      if (strobeMesh) {
        strobeMesh.visible = Math.sin(time * 9.5) > 0.55;
      }

      if (hitFlash > 0) {
        for (const m of hitFlashMaterials) {
          m.emissive.setRGB(hitFlash, hitFlash * 0.78, hitFlash * 0.45);
          m.emissiveIntensity = 1.5;
        }
      } else {
        for (const m of hitFlashMaterials) {
          m.emissive.setRGB(0, 0, 0);
          m.emissiveIntensity = 0;
        }
      }
    },
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}

// Reusable scratch vectors for zero-GC ribbon updates
const _rDir = new THREE.Vector3();
const _rToCam = new THREE.Vector3();
const _rSide = new THREE.Vector3();

export function createVortexRibbon(maxPoints = 48, color = 0xf4f9ff): VortexRibbon {
  const positions = new Float32Array(maxPoints * 2 * 3);
  const ages = new Float32Array(maxPoints * 2);
  const uvs = new Float32Array(maxPoints * 2 * 2);
  const indices: number[] = [];

  for (let i = 0; i < maxPoints; i++) {
    const age = i / Math.max(1, maxPoints - 1);
    ages[i * 2] = age;
    ages[i * 2 + 1] = age;
    uvs[i * 4 + 0] = age;
    uvs[i * 4 + 1] = 0.0;
    uvs[i * 4 + 2] = age;
    uvs[i * 4 + 3] = 1.0;
  }

  for (let i = 0; i < maxPoints - 1; i++) {
    const a = i * 2;
    const b = a + 1;
    const c = a + 2;
    const d = a + 3;
    indices.push(a, b, c);
    indices.push(b, d, c);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('aAge', new THREE.BufferAttribute(ages, 1));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex(indices);

  const material = new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(color) },
      uOpacity: { value: 0.52 },
      uTime: { value: 0 },
    },
    vertexShader: VORTEX_RIBBON_VERTEX_SHADER,
    fragmentShader: VORTEX_RIBBON_FRAGMENT_SHADER,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 7;

  const points: THREE.Vector3[] = Array.from({ length: maxPoints }, () => new THREE.Vector3());
  const ribbon: VortexRibbon = {
    mesh,
    geometry,
    material,
    points,
    headIdx: 0,
    count: 0,
    maxPoints,
    reset(pos: THREE.Vector3) {
      for (const p of points) p.copy(pos);
      ribbon.headIdx = 0;
      ribbon.count = 0;
      const posArr = geometry.attributes.position.array as Float32Array;
      for (let i = 0; i < maxPoints * 2; i++) {
        posArr[i * 3] = pos.x;
        posArr[i * 3 + 1] = pos.y;
        posArr[i * 3 + 2] = pos.z;
      }
      geometry.attributes.position.needsUpdate = true;
    },
    pushPoint(pos: THREE.Vector3, camPos: THREE.Vector3, width: number, opacity: number) {
      ribbon.headIdx = (ribbon.headIdx + 1) % maxPoints;
      points[ribbon.headIdx].copy(pos);
      if (ribbon.count < maxPoints) ribbon.count++;

      const posArr = geometry.attributes.position.array as Float32Array;
      for (let i = 0; i < maxPoints; i++) {
        const ringIdx = (ribbon.headIdx - i + maxPoints) % maxPoints;
        const p = points[ringIdx];
        const prevIdx = (ringIdx - 1 + maxPoints) % maxPoints;
        const pPrev = points[prevIdx];

        _rDir.subVectors(p, pPrev);
        const segLenSq = _rDir.lengthSq();
        const validSeg = i < ribbon.count && segLenSq > 1e-4 && segLenSq < 6400;
        if (segLenSq < 1e-4) _rDir.set(0, 0, -1);
        else _rDir.normalize();

        _rToCam.subVectors(camPos, p);
        if (_rToCam.lengthSq() < 1e-4) _rToCam.set(0, 1, 0);
        else _rToCam.normalize();
        _rSide.crossVectors(_rDir, _rToCam);
        if (_rSide.lengthSq() < 1e-4) _rSide.set(1, 0, 0);
        else _rSide.normalize();

        const age = i / Math.max(1, maxPoints - 1);
        // Offset centerline with helical corkscrew turbulence so width NEVER collapses or inverts!
        const t = material.uniforms.uTime.value;
        const swirl = Math.sin(age * 14.0 - t * 6.0) * age * 0.55;
        const w = validSeg ? width * (0.46 + Math.pow(age, 0.68) * 1.85) : 0;

        const cx = p.x + _rSide.x * swirl;
        const cy = p.y + _rSide.y * swirl + age * 0.35;
        const cz = p.z + _rSide.z * swirl;
        const vi = i * 2;
        posArr[vi * 3 + 0] = cx + _rSide.x * w;
        posArr[vi * 3 + 1] = cy + _rSide.y * w;
        posArr[vi * 3 + 2] = cz + _rSide.z * w;
        posArr[(vi + 1) * 3 + 0] = cx - _rSide.x * w;
        posArr[(vi + 1) * 3 + 1] = cy - _rSide.y * w;
        posArr[(vi + 1) * 3 + 2] = cz - _rSide.z * w;
      }
      geometry.attributes.position.needsUpdate = true;
      material.uniforms.uOpacity.value = opacity;
    },
  };

  return ribbon;
}
