import * as THREE from 'three';
import { ArmorParticleSystem } from '/armor_particles.js';
import { NeuroBrainSystem } from '/neuro_brain.js';
import { ParticleMatrix } from '/particles.js';

const THEMES = {
  cyan: {
    keyLight: 0x22e3ff,
    rimLight: 0xffae38,
    ambient: 0x88eeff,
    primary: 0x22e3ff,
    primaryEmissive: 0x0b6b88,
    accent: 0xffae38,
    accentEmissive: 0x994c00,
    scan: 0x5ef6ff,
  },
  cyber: {
    keyLight: 0x007ba7,
    rimLight: 0xff2d95,
    ambient: 0x5ac8fa,
    primary: 0x007ba7,
    primaryEmissive: 0x004966,
    accent: 0xff2d95,
    accentEmissive: 0x8c004a,
    scan: 0xff2d95,
  },
  wildhouse: {
    keyLight: 0xdde6da,
    rimLight: 0xff2e8a,
    ambient: 0x3b7668,
    primary: 0xdde6da,
    primaryEmissive: 0x12302a,
    accent: 0xff2e8a,
    accentEmissive: 0x800a43,
    scan: 0xff2e8a,
  },
  canyon: {
    keyLight: 0xeadbc8,
    rimLight: 0x19d3c5,
    ambient: 0x73422e,
    primary: 0xeadbc8,
    primaryEmissive: 0x2b1710,
    accent: 0x19d3c5,
    accentEmissive: 0x0a5e58,
    scan: 0x19d3c5,
  },
  northfall: {
    keyLight: 0xdce7f0,
    rimLight: 0xffd21f,
    ambient: 0x5c6e82,
    primary: 0xdce7f0,
    primaryEmissive: 0x2c3540,
    accent: 0xffd21f,
    accentEmissive: 0x806500,
    scan: 0xffd21f,
  },
  emerald: {
    keyLight: 0x2aff9d,
    rimLight: 0x22e3ff,
    ambient: 0x9bf6d1,
    primary: 0x1ee68a,
    primaryEmissive: 0x085c37,
    accent: 0x7bf5ff,
    accentEmissive: 0x0e6e7a,
    scan: 0x4dffad,
  },
};

export const HOLODESK_MODELS = [
  'reactor',
  'helmet',
  'suit',
  'engine',
  'drone',
  'globe',
  'dna',
  'topology',
  'transformer',
  'armor',
  'harp',
  'neuro',
  'arcane',
  'particles',
];

export class HolodeskScene {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(48, 1, 0.1, 100);
    this.camera.position.set(0, 0.3, 4.9);

    this.rootGroup = new THREE.Group();
    this.scene.add(this.rootGroup);
    this.particleMatrix = new ParticleMatrix();
    this.scene.add(this.particleMatrix.group);
    this.armorSystem = new ArmorParticleSystem();
    this.rootGroup.add(this.armorSystem.group);
    this.neuroSystem = new NeuroBrainSystem();
    this.rootGroup.add(this.neuroSystem.group);

    this.ambient = new THREE.AmbientLight(0x88eeff, 1.05);
    this.keyLight = new THREE.DirectionalLight(0x22e3ff, 2.4);
    this.keyLight.position.set(3, 5, 4);
    this.rimLight = new THREE.DirectionalLight(0xffae38, 1.35);
    this.rimLight.position.set(-4, -2, 2);
    this.scene.add(this.ambient, this.keyLight, this.rimLight);

    // Hologram floor pedestal grid + orbital ring + CAD axes triad
    this.grid = new THREE.PolarGridHelper(2.2, 12, 6, 64, 0x22e3ff, 0x0b4c68);
    this.grid.position.y = -1.58;
    this.grid.material.opacity = 0.48;
    this.grid.material.transparent = true;
    this.scene.add(this.grid);

    this.pedestalRing = new THREE.Mesh(
      new THREE.RingGeometry(2.15, 2.24, 64),
      new THREE.MeshBasicMaterial({ color: 0x22e3ff, side: THREE.DoubleSide, transparent: true, opacity: 0.35 })
    );
    this.pedestalRing.rotation.x = Math.PI / 2;
    this.pedestalRing.position.y = -1.57;
    this.scene.add(this.pedestalRing);

    this.axesHelper = new THREE.AxesHelper(1.85);
    this.axesHelper.visible = false;
    this.rootGroup.add(this.axesHelper);

    this.inspectBox = new THREE.BoxHelper(new THREE.Object3D(), 0xffae38);
    this.inspectBox.visible = false;
    this.scene.add(this.inspectBox);

    // Volumetric X-Ray scan plane
    const scanRingGeo = new THREE.RingGeometry(0.15, 1.75, 64);
    const scanRingMat = new THREE.MeshBasicMaterial({
      color: 0x5ef6ff,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.24,
    });
    this.scanPlane = new THREE.Mesh(scanRingGeo, scanRingMat);
    this.scanPlane.rotation.x = Math.PI / 2;
    this.scanPlane.visible = false;
    this.scene.add(this.scanPlane);

    this.modelId = 'reactor';
    this.themeId = 'cyan';
    this.wireframe = false;
    this.explode = false;
    this.explodeAmount = 0;
    this.explodeLerp = 0;
    this.autoRotate = true;
    this.scanEnabled = false;

    this.targetRotX = 0.18;
    this.targetRotY = 0;
    this.targetRotZ = 0;
    this.targetPosX = 0;
    this.targetPosY = 0;
    this.targetScale = 1.0;

    this.parts = [];
    this.inspectedPart = null;
    this.raycaster = new THREE.Raycaster();
    this.dragging = false;
    this.prevPointer = null;
    this.active = false;

    this._buildModel('reactor');
    this._bindMouse();
    this.resize();
  }

  _theme() {
    return THEMES[this.themeId] || THEMES.cyan;
  }

  _holoMat(color, emissive, opacity = 0.75, role = 'primary') {
    const t = this._theme();
    const resolvedColor = color ?? (role === 'accent' ? t.accent : t.primary);
    const resolvedEmissive = emissive ?? (role === 'accent' ? t.accentEmissive : t.primaryEmissive);
    return new THREE.MeshPhysicalMaterial({
      color: resolvedColor,
      emissive: resolvedEmissive,
      emissiveIntensity: 0.75,
      metalness: 0.32,
      roughness: 0.24,
      transparent: true,
      opacity,
      wireframe: this.wireframe,
      side: THREE.DoubleSide,
    });
  }

  _addPart(mesh, basePos, explodeOffset, meta = {}) {
    mesh.position.copy(basePos);
    mesh.userData.basePos = basePos.clone();
    mesh.userData.explodeOffset = explodeOffset.clone();
    mesh.userData.partName = meta.name || 'HOLOGRAM SUB-ASSEMBLY';
    mesh.userData.partSpec = meta.spec || 'NOMINAL // STRUCTURAL INTEGRITY 100%';
    mesh.userData.baseEmissiveIntensity = mesh.material?.emissiveIntensity ?? 0.75;
    this.parts.push(mesh);
    this.rootGroup.add(mesh);
    return mesh;
  }

  _clearModel() {
    this.clearInspect();
    const toRemove = this.rootGroup.children.filter(
      (c) => c !== this.axesHelper && c !== this.armorSystem.group && c !== this.neuroSystem.group
    );
    for (const child of toRemove) {
      this.rootGroup.remove(child);
      child.traverse((obj) => {
        if (obj.geometry) obj.geometry.dispose();
        if (obj.material) {
          if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
          else obj.material.dispose();
        }
      });
    }
    this.parts = [];
  }

  setModel(modelId) {
    if (!HOLODESK_MODELS.includes(modelId)) return;
    this.modelId = modelId;
    this._buildModel(modelId);
  }

  setTheme(themeId) {
    if (!THEMES[themeId]) return;
    this.themeId = themeId;
    const t = THEMES[themeId];
    this.ambient.color.setHex(t.ambient || t.keyLight);
    this.keyLight.color.setHex(t.keyLight);
    this.rimLight.color.setHex(t.rimLight);
    this.scanPlane.material.color.setHex(t.scan);
    if (this.pedestalRing?.material) this.pedestalRing.material.color.setHex(t.primary);
    if (this.inspectBox?.material) this.inspectBox.material.color.setHex(t.accent);
    if (this.grid) {
      this.scene.remove(this.grid);
      this.grid.geometry?.dispose();
      this.grid.material?.dispose();
      this.grid = new THREE.PolarGridHelper(2.2, 12, 6, 64, t.primary, t.primaryEmissive);
      this.grid.position.y = -1.58;
      this.grid.material.opacity = 0.48;
      this.grid.material.transparent = true;
      this.scene.add(this.grid);
    }
    this.particleMatrix.setThemeColors(t.primary, t.accent);
    this.armorSystem.setThemeColors(t.primary, t.accent);
    this._buildModel(this.modelId);
  }

  setAxesVisible(enabled) {
    if (this.axesHelper) this.axesHelper.visible = Boolean(enabled);
  }

  setViewPreset(preset) {
    if (preset === 'top') {
      this.autoRotate = false;
      this.targetRotX = 1.48;
      this.targetRotY = 0;
      this.targetRotZ = 0;
    } else if (preset === 'front') {
      this.autoRotate = false;
      this.targetRotX = 0;
      this.targetRotY = 0;
      this.targetRotZ = 0;
    } else if (preset === 'side') {
      this.autoRotate = false;
      this.targetRotX = 0;
      this.targetRotY = Math.PI / 2;
      this.targetRotZ = 0;
    } else {
      this.targetRotX = 0.42;
      this.targetRotY = 0.68;
      this.targetRotZ = 0;
    }
    this.targetPosX = 0;
    this.targetPosY = 0;
  }

  setParticleHand(mode, nx, ny) {
    this.particleMatrix.setHandState(mode, nx, ny);
  }

  setScanMode(enabled) {
    this.scanEnabled = Boolean(enabled);
    this.scanPlane.visible = this.scanEnabled;
  }

  setAutoRotate(enabled) {
    this.autoRotate = Boolean(enabled);
  }

  setWireframe(enabled) {
    this.wireframe = Boolean(enabled);
    for (const part of this.parts) {
      if (part.material && !part.userData.keepWireframe) {
        part.material.wireframe = this.wireframe;
      }
    }
  }

  setExplode(enabled) {
    this.explode = Boolean(enabled);
    this.explodeAmount = this.explode ? 1.0 : 0.0;
  }

  setExplodeAmount(amount) {
    this.explodeAmount = Math.max(0, Math.min(1.6, amount));
    this.explode = this.explodeAmount > 0.15;
  }

  applyPanDelta(dx, dy) {
    this.targetPosX = Math.max(-2.4, Math.min(2.4, this.targetPosX + dx * 4.2));
    this.targetPosY = Math.max(-1.6, Math.min(1.6, this.targetPosY - dy * 3.4));
  }

  resetTransform() {
    this.targetRotX = this.modelId === 'armor' ? 0.04 : 0.18;
    this.targetRotY = 0;
    this.targetRotZ = 0;
    this.targetPosX = 0;
    this.targetPosY = 0;
    this.targetScale = 1.0;
    this.setExplode(false);
    this.armorSystem.resetSuit();
    this.clearInspect();
  }

  clearInspect() {
    if (this.inspectedPart && this.inspectedPart.material) {
      this.inspectedPart.material.emissiveIntensity = this.inspectedPart.userData.baseEmissiveIntensity ?? 0.75;
    }
    this.inspectedPart = null;
    if (this.inspectBox) this.inspectBox.visible = false;
  }

  // Normalized screen coords nx, ny in [0, 1] -> raycast 3D component
  inspectAt(nx, ny) {
    if (nx == null || ny == null || !this.active) {
      this.clearInspect();
      return null;
    }
    const ndc = new THREE.Vector2(nx * 2 - 1, -(ny * 2 - 1));
    this.raycaster.setFromCamera(ndc, this.camera);
    const hits = this.raycaster.intersectObjects(this.parts, false);
    if (!hits.length) {
      this.clearInspect();
      return null;
    }
    const hit = hits[0].object;
    if (this.inspectedPart && this.inspectedPart !== hit) {
      this.clearInspect();
    }
    this.inspectedPart = hit;
    if (hit.material) {
      hit.material.emissiveIntensity = 1.75;
    }
    if (this.inspectBox) {
      this.inspectBox.setFromObject(hit);
      this.inspectBox.visible = true;
    }
    const box = new THREE.Box3().setFromObject(hit);
    const sz = new THREE.Vector3();
    box.getSize(sz);
    return {
      name: hit.userData.partName,
      spec: hit.userData.partSpec,
      dims: `${sz.x.toFixed(2)}×${sz.y.toFixed(2)}×${sz.z.toFixed(2)}m`,
      coords: `X:${hit.position.x.toFixed(2)} Y:${hit.position.y.toFixed(2)} Z:${hit.position.z.toFixed(2)}`,
    };
  }

  _buildModel(id) {
    this._clearModel();
    const showFloor = !['armor', 'arcane', 'harp', 'neuro'].includes(id);
    if (this.grid) this.grid.visible = showFloor;
    if (this.pedestalRing) this.pedestalRing.visible = showFloor;
    this.particleMatrix.setVisible(id === 'particles');
    this.armorSystem.setVisible(id === 'armor');
    this.neuroSystem.setVisible(id === 'neuro');
    if (id === 'armor') {
      this.autoRotate = false;
      this.targetRotX = 0.02;
      this.targetRotY = 0;
      this.targetRotZ = 0;
      this.targetPosX = 0;
      this.targetPosY = 0;
      return;
    }
    if (id === 'neuro') {
      this.autoRotate = false;
      this.targetRotX = 0.06;
      this.targetRotY = 0.34;
      this.targetRotZ = 0;
      this.targetPosX = 0;
      this.targetPosY = 0;
      return;
    }
    if (id === 'harp') {
      this.autoRotate = false;
      return;
    }
    if (id === 'particles' || id === 'arcane') return;
    if (id === 'reactor') this._buildReactor();
    else if (id === 'helmet') this._buildHelmet();
    else if (id === 'suit') this._buildSuit();
    else if (id === 'engine') this._buildEngine();
    else if (id === 'drone') this._buildDrone();
    else if (id === 'globe') this._buildGlobe();
    else if (id === 'dna') this._buildDna();
    else if (id === 'transformer') this._buildTransformer();
    else this._buildTopology();
  }

  _buildReactor() {
    this._addPart(
      new THREE.Mesh(new THREE.TorusGeometry(1.18, 0.12, 20, 64), this._holoMat(null, null, 0.78, 'primary')),
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, 0, 0.7),
      { name: 'OUTER TOROIDAL RING', spec: 'SUPERCONDUCTING FLUX FRAME // 3.2 GJ/s' }
    );
    this._addPart(
      new THREE.Mesh(new THREE.TorusGeometry(0.76, 0.08, 16, 48), this._holoMat(null, null, 0.85, 'primary')),
      new THREE.Vector3(0, 0, 0.08),
      new THREE.Vector3(0, 0, 1.25),
      { name: 'PLASMA CONTAINMENT RING', spec: 'HARMONIC LOCK // TEMP 1,420 K' }
    );
    this._addPart(
      new THREE.Mesh(new THREE.IcosahedronGeometry(0.42, 1), this._holoMat(0xffffff, 0x22e3ff, 0.92)),
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, 0, -0.5),
      { name: 'PALLADIUM-ARC CORE', spec: 'ZERO-POINT OUTPUT // EFFICIENCY 99.2%' }
    );
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      const coil = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.34, 0.18), this._holoMat(null, null, 0.84, 'accent'));
      coil.rotation.z = a;
      this._addPart(
        coil,
        new THREE.Vector3(Math.cos(a) * 1.18, Math.sin(a) * 1.18, 0),
        new THREE.Vector3(Math.cos(a) * 0.85, Math.sin(a) * 0.85, 0.35),
        { name: `MAGNETIC COIL #${i + 1}`, spec: 'COPPER-GRAPHENE WINDING // 12.4 T' }
      );
    }
    const backPlate = new THREE.Mesh(
      new THREE.CylinderGeometry(1.05, 1.18, 0.16, 32),
      this._holoMat(null, null, 0.52, 'primary')
    );
    backPlate.rotation.x = Math.PI / 2;
    this._addPart(backPlate, new THREE.Vector3(0, 0, -0.25), new THREE.Vector3(0, 0, -1.0), {
      name: 'CHASSIS BACKPLANE',
      spec: 'CARBON-TITANIUM THERMAL SINK',
    });
  }

  _buildHelmet() {
    const cranium = new THREE.Mesh(new THREE.SphereGeometry(0.92, 24, 20), this._holoMat(null, null, 0.64, 'primary'));
    cranium.scale.set(0.88, 1.08, 0.98);
    this._addPart(cranium, new THREE.Vector3(0, 0.14, 0), new THREE.Vector3(0, 0.45, -0.5), {
      name: 'CRANIAL SHELL',
      spec: 'GOLD-TITANIUM ALLOY // IMPACT 99.6%',
    });
    const faceplate = new THREE.Mesh(
      new THREE.CylinderGeometry(0.7, 0.56, 1.18, 6, 1, false, -0.85, 1.7),
      this._holoMat(null, null, 0.8, 'accent')
    );
    this._addPart(faceplate, new THREE.Vector3(0, -0.02, 0.25), new THREE.Vector3(0, 0.25, 1.1), {
      name: 'FRONT FACEPLATE',
      spec: 'RETRACTABLE SERVO SHIELD // LOCKED',
    });
    const jaw = new THREE.Mesh(new THREE.BoxGeometry(0.88, 0.44, 0.78), this._holoMat(null, null, 0.72, 'primary'));
    this._addPart(jaw, new THREE.Vector3(0, -0.62, 0.14), new THREE.Vector3(0, -0.65, 0.45), {
      name: 'MANDIBLE ASSEMBLY',
      spec: 'COMMS & AUDIO TRANSDUCER ARRAY',
    });
    for (const side of [-1, 1]) {
      const eye = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.08, 0.12), this._holoMat(0xffffff, 0x66f3ff, 0.96));
      eye.rotation.z = side * -0.14;
      this._addPart(eye, new THREE.Vector3(side * 0.26, 0.16, 0.88), new THREE.Vector3(side * 0.45, 0.3, 1.35), {
        name: side < 0 ? 'RIGHT OPTICAL HUD' : 'LEFT OPTICAL HUD',
        spec: 'TARGETING LIDAR // CALIBRATED',
      });
    }
  }

  _buildSuit() {
    const chest = new THREE.Mesh(new THREE.CylinderGeometry(0.76, 0.58, 1.15, 6), this._holoMat(null, null, 0.74, 'primary'));
    chest.scale.set(1.25, 1.0, 0.68);
    this._addPart(chest, new THREE.Vector3(0, 0.15, 0), new THREE.Vector3(0, 0, -0.45), {
      name: 'MARK VII TORSO CUIRASS',
      spec: 'TITANIUM HONEYCOMB ARMOR // CLASS IV',
    });
    const rtCore = new THREE.Mesh(new THREE.CylinderGeometry(0.23, 0.23, 0.12, 24), this._holoMat(0xffffff, 0x22e3ff, 0.96));
    rtCore.rotation.x = Math.PI / 2;
    this._addPart(rtCore, new THREE.Vector3(0, 0.25, 0.44), new THREE.Vector3(0, 0.15, 1.25), {
      name: 'CHEST RT UNIT',
      spec: 'CHEST-MOUNTED ARC REPULSOR // ONLINE',
    });
    const abs = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.48, 0.58, 6), this._holoMat(null, null, 0.7, 'accent'));
    abs.scale.set(1.18, 1, 0.65);
    this._addPart(abs, new THREE.Vector3(0, -0.68, 0), new THREE.Vector3(0, -0.65, 0.2), {
      name: 'ARTICULATED AB PLATES',
      spec: 'FLEX-JOINT MICRO-SERVOS',
    });
    for (const side of [-1, 1]) {
      const pauldron = new THREE.Mesh(new THREE.SphereGeometry(0.36, 16, 12), this._holoMat(null, null, 0.82, 'accent'));
      pauldron.scale.set(1.1, 0.82, 0.95);
      this._addPart(pauldron, new THREE.Vector3(side * 1.02, 0.48, 0), new THREE.Vector3(side * 0.95, 0.45, 0), {
        name: side < 0 ? 'RIGHT PAULDRON POD' : 'LEFT PAULDRON POD',
        spec: 'MICRO-MISSILE BAY // ARMED',
      });
      const gauntlet = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.17, 1.05, 8), this._holoMat(null, null, 0.75, 'primary'));
      gauntlet.rotation.z = side * 0.18;
      this._addPart(gauntlet, new THREE.Vector3(side * 1.18, -0.25, 0.08), new THREE.Vector3(side * 1.15, -0.2, 0.35), {
        name: side < 0 ? 'RIGHT REPULSOR GAUNTLET' : 'LEFT REPULSOR GAUNTLET',
        spec: 'PALM FLIGHT STABILIZER // READY',
      });
      const flap = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.75, 0.08), this._holoMat(null, null, 0.7, 'accent'));
      flap.rotation.y = side * 0.35;
      this._addPart(flap, new THREE.Vector3(side * 0.6, 0.22, -0.52), new THREE.Vector3(side * 0.75, 0.35, -1.05), {
        name: side < 0 ? 'RIGHT AERO FLAP' : 'LEFT AERO FLAP',
        spec: 'MACH-2 FLIGHT VECTOR CONTROL',
      });
    }
  }

  _buildEngine() {
    const cowl = new THREE.Mesh(
      new THREE.CylinderGeometry(1.02, 1.12, 1.65, 28, 1, true),
      this._holoMat(null, null, 0.48, 'primary')
    );
    cowl.rotation.x = Math.PI / 2;
    this._addPart(cowl, new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0.55, 0), {
      name: 'TURBINE INTAKE NACELLE',
      spec: 'CARBON-CERAMIC SHROUD // MACH 2.8',
    });
    const hub = new THREE.Mesh(new THREE.ConeGeometry(0.34, 0.62, 20), this._holoMat(null, null, 0.9, 'accent'));
    hub.rotation.x = Math.PI / 2;
    this._addPart(hub, new THREE.Vector3(0, 0, 0.85), new THREE.Vector3(0, 0, 1.3), {
      name: 'SPINNER CONE',
      spec: 'TITANIUM INLET CONE // 18,400 RPM',
    });
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      const blade = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.78, 0.04), this._holoMat(0x9ff7ff, 0x22e3ff, 0.85));
      blade.rotation.z = a;
      blade.rotation.y = 0.38;
      blade.userData.spinFan = true;
      this._addPart(blade, new THREE.Vector3(Math.cos(a) * 0.46, Math.sin(a) * 0.46, 0.52), new THREE.Vector3(0, 0, 0.8), {
        name: `COMPRESSOR BLADE #${i + 1}`,
        spec: 'SINGLE-CRYSTAL ALLOY STAGE 1',
      });
    }
    const core = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.38, 1.0, 20), this._holoMat(0xffffff, 0xffae38, 0.88));
    core.rotation.x = Math.PI / 2;
    this._addPart(core, new THREE.Vector3(0, 0, -0.25), new THREE.Vector3(0, 0, -0.45), {
      name: 'PLASMA THRUST CORE',
      spec: 'IONIZED REPULSOR THRUST // 112 kN',
    });
    const nozzle = new THREE.Mesh(new THREE.TorusGeometry(0.84, 0.1, 14, 40), this._holoMat(null, null, 0.82, 'accent'));
    this._addPart(nozzle, new THREE.Vector3(0, 0, -0.92), new THREE.Vector3(0, 0, -1.25), {
      name: 'VECTOR EXHAUST RING',
      spec: 'MAGNETIC THRUST VECTORING',
    });
  }

  _buildDrone() {
    const hub = new THREE.Mesh(new THREE.OctahedronGeometry(0.55, 1), this._holoMat(null, null, 0.78, 'primary'));
    hub.scale.set(1.2, 0.48, 1.4);
    this._addPart(hub, new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0.45, 0), {
      name: 'AIRFRAME CHASSIS',
      spec: 'STEALTH COMPOSITE // AUTOPILOT ON',
    });
    const camPod = new THREE.Mesh(new THREE.SphereGeometry(0.22, 16, 16), this._holoMat(null, null, 0.88, 'accent'));
    this._addPart(camPod, new THREE.Vector3(0, -0.34, 0.32), new THREE.Vector3(0, -0.75, 0.4), {
      name: 'OPTICAL GIMBAL POD',
      spec: '4K THERMAL + LIDAR SCANNER',
    });
    for (const [idx, [sx, sz]] of [[1, 1], [-1, 1], [1, -1], [-1, -1]].entries()) {
      const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 1.25, 12), this._holoMat(null, null, 0.78, 'primary'));
      arm.rotation.z = Math.PI / 2;
      arm.rotation.y = Math.atan2(sz, sx);
      this._addPart(arm, new THREE.Vector3(sx * 0.55, 0.05, sz * 0.55), new THREE.Vector3(sx * 0.7, 0.15, sz * 0.7), {
        name: `STRUT ARM #${idx + 1}`,
        spec: 'CARBON TUBULAR BOOM',
      });
      const rotor = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.03, 10, 32), this._holoMat(0x9ff7ff, 0x22e3ff, 0.84));
      rotor.rotation.x = Math.PI / 2;
      rotor.userData.spinRotor = true;
      this._addPart(rotor, new THREE.Vector3(sx * 1.05, 0.14, sz * 1.05), new THREE.Vector3(sx * 1.15, 0.55, sz * 1.15), {
        name: `ROTOR UNIT #${idx + 1}`,
        spec: 'BRUSHLESS SERVO // 4,200 RPM',
      });
    }
  }

  _buildGlobe() {
    const earthWire = new THREE.Mesh(new THREE.SphereGeometry(0.98, 22, 18), this._holoMat(null, null, 0.42, 'primary'));
    earthWire.material.wireframe = true;
    earthWire.userData.keepWireframe = true;
    this._addPart(earthWire, new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 0), {
      name: 'PLANETARY MESH',
      spec: 'GLOBAL STARK TELEMETRY GRID',
    });
    const innerCore = new THREE.Mesh(new THREE.SphereGeometry(0.76, 20, 16), this._holoMat(null, null, 0.25, 'primary'));
    this._addPart(innerCore, new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, -0.45, 0), {
      name: 'GEODESIC CORE',
      spec: 'ATMOS LINK // 48 ACTIVE NODES',
    });
    for (let i = 0; i < 3; i++) {
      const orbitRing = new THREE.Mesh(new THREE.TorusGeometry(1.36 + i * 0.12, 0.014, 8, 64), this._holoMat(null, null, 0.65, 'accent'));
      orbitRing.rotation.x = 0.65 + i * 0.45;
      orbitRing.rotation.y = i * 0.85;
      this._addPart(orbitRing, new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, (i - 1) * 0.35, 0), {
        name: `ORBITAL TRACK #${i + 1}`,
        spec: 'LOW-EARTH CONSTELLATION VERIFIED',
      });
      const sat = new THREE.Mesh(new THREE.OctahedronGeometry(0.1, 0), this._holoMat(0xffffff, 0xffae38, 0.95));
      const ang = i * 2.1;
      const pos = new THREE.Vector3(Math.cos(ang) * (1.36 + i * 0.12), Math.sin(ang) * 0.55, Math.sin(ang) * 1.15);
      this._addPart(sat, pos, pos.clone().multiplyScalar(0.5), {
        name: `STARK-SAT #0${i + 1}`,
        spec: 'OPTICAL UPLINK // 1.8 GBPS',
      });
    }
  }

  _buildDna() {
    const steps = 12;
    for (let i = 0; i < steps; i++) {
      const y = -1.15 + (i / (steps - 1)) * 2.3;
      const a = i * 0.56;
      const r = 0.65;
      const x1 = Math.cos(a) * r;
      const z1 = Math.sin(a) * r;
      const x2 = Math.cos(a + Math.PI) * r;
      const z2 = Math.sin(a + Math.PI) * r;

      const nodeA = new THREE.Mesh(new THREE.SphereGeometry(0.095, 14, 14), this._holoMat(null, null, 0.92, 'primary'));
      this._addPart(nodeA, new THREE.Vector3(x1, y, z1), new THREE.Vector3(x1 * 0.8, 0, z1 * 0.8), {
        name: `HELIX STRAND A-${i + 1}`,
        spec: 'QUANTUM NANO-POLYMER NODE',
      });
      const nodeB = new THREE.Mesh(new THREE.SphereGeometry(0.095, 14, 14), this._holoMat(null, null, 0.92, 'accent'));
      this._addPart(nodeB, new THREE.Vector3(x2, y, z2), new THREE.Vector3(x2 * 0.8, 0, z2 * 0.8), {
        name: `HELIX STRAND B-${i + 1}`,
        spec: 'COMPLEMENTARY LATTICE LOCK',
      });
      const rung = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, r * 2, 8), this._holoMat(0xffffff, 0x22e3ff, 0.68));
      rung.rotation.z = Math.PI / 2;
      rung.rotation.y = -a;
      this._addPart(rung, new THREE.Vector3(0, y, 0), new THREE.Vector3(0, (i - steps / 2) * 0.08, 0), {
        name: `BASE PAIR BOND #${i + 1}`,
        spec: 'SYNTHETIC SEQUENCE // STABLE',
      });
    }
  }

  _buildTopology() {
    const outer = new THREE.Mesh(new THREE.IcosahedronGeometry(1.15, 2), this._holoMat(null, null, 0.4, 'primary'));
    outer.material.wireframe = true;
    outer.userData.keepWireframe = true;
    this._addPart(outer, new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 0), {
      name: 'NEURAL LATTICE SHELL',
      spec: '86B SYNAPTIC ROUTING GRAPH',
    });
    const inner = new THREE.Mesh(new THREE.DodecahedronGeometry(0.58, 0), this._holoMat(null, null, 0.84, 'accent'));
    this._addPart(inner, new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0.5, 0), {
      name: 'REASONING KERNEL',
      spec: 'QWEN LOCAL INFERENCE // ACTIVE',
    });
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const node = new THREE.Mesh(new THREE.SphereGeometry(0.11, 14, 14), this._holoMat(0x9cf7ff, 0x22e3ff, 0.92));
      const pos = new THREE.Vector3(Math.cos(a) * 1.35, Math.sin(a * 2) * 0.45, Math.sin(a) * 1.35);
      this._addPart(node, pos, pos.clone().multiplyScalar(0.65), {
        name: `EDGE NODE #${i + 1}`,
        spec: 'LOW-LATENCY TELEMETRY BUS',
      });
    }
  }

  _buildTransformer() {
    const embedSlab = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.18, 1.2), this._holoMat(null, null, 0.72, 'primary'));
    this._addPart(embedSlab, new THREE.Vector3(0, -1.05, 0), new THREE.Vector3(0, -0.7, 0), {
      name: 'TOKEN EMBEDDING + RoPE',
      spec: 'D_MODEL 4096 // ROTARY POSITIONAL ENCODING',
    });

    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
      const head = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.22, 0.78, 6), this._holoMat(null, null, 0.85, 'accent'));
      const px = Math.cos(a) * 0.56;
      const pz = Math.sin(a) * 0.45;
      this._addPart(head, new THREE.Vector3(px, -0.35, pz), new THREE.Vector3(px * 0.9, -0.1, pz * 0.9), {
        name: `ATTENTION HEAD #${i + 1}`,
        spec: 'SOFTMAX(Q·K^T / √d_k)·V // KV-CACHE ACTIVE',
      });
    }

    const residualBus = new THREE.Mesh(new THREE.TorusGeometry(0.78, 0.055, 12, 48), this._holoMat(0xffffff, 0x22e3ff, 0.88));
    residualBus.rotation.x = Math.PI / 2;
    this._addPart(residualBus, new THREE.Vector3(0, 0.18, 0), new THREE.Vector3(0, 0.15, 0.65), {
      name: 'RMSNORM + RESIDUAL BUS',
      spec: 'SKIP CONNECTION // ZERO GRADIENT VANISH',
    });

    const ffnBlock = new THREE.Mesh(new THREE.CylinderGeometry(0.58, 0.7, 0.56, 8), this._holoMat(null, null, 0.78, 'primary'));
    this._addPart(ffnBlock, new THREE.Vector3(0, 0.65, 0), new THREE.Vector3(0, 0.55, 0), {
      name: 'SwiGLU FEED-FORWARD CORE',
      spec: 'HIDDEN 11008 // GATED LINEAR UNIT',
    });

    const logitsSpire = new THREE.Mesh(new THREE.OctahedronGeometry(0.28, 0), this._holoMat(0xffffff, 0xffae38, 0.95));
    this._addPart(logitsSpire, new THREE.Vector3(0, 1.25, 0), new THREE.Vector3(0, 1.05, 0), {
      name: 'LM HEAD + SOFTMAX LOGITS',
      spec: 'VOCAB 151,936 // TOP-P NUCLEUS SAMPLING',
    });
  }

  applyGestureDelta(dx, dy) {
    this.targetRotY += dx * 5.0;
    this.targetRotX = Math.max(-1.35, Math.min(1.35, this.targetRotX + dy * 4.2));
  }

  applyRollDelta(dAngle) {
    this.targetRotZ += dAngle;
  }

  applyScaleFactor(factor) {
    this.targetScale = Math.max(0.45, Math.min(2.3, this.targetScale * factor));
  }

  _bindMouse() {
    this.canvas.addEventListener('pointerdown', (e) => {
      this.dragging = true;
      this.prevPointer = { x: e.clientX, y: e.clientY };
    });
    window.addEventListener('pointermove', (e) => {
      if (!this.dragging || !this.prevPointer) return;
      const dx = (e.clientX - this.prevPointer.x) / 340;
      const dy = (e.clientY - this.prevPointer.y) / 340;
      this.prevPointer = { x: e.clientX, y: e.clientY };
      this.applyGestureDelta(dx, dy);
    });
    window.addEventListener('pointerup', () => {
      this.dragging = false;
      this.prevPointer = null;
    });
    this.canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.applyScaleFactor(e.deltaY > 0 ? 0.94 : 1.06);
      },
      { passive: false }
    );
  }

  resize() {
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / Math.max(1, h);
    this.camera.updateProjectionMatrix();
  }

  setActive(active) {
    this.active = Boolean(active);
    if (this.active) this.resize();
    else this.clearInspect();
  }

  tick() {
    requestAnimationFrame(() => this.tick());
    if (!this.active) return;

    if (this.autoRotate && !this.dragging) {
      this.targetRotY += 0.0036;
    }
    this.rootGroup.rotation.y += (this.targetRotY - this.rootGroup.rotation.y) * 0.18;
    this.rootGroup.rotation.x += (this.targetRotX - this.rootGroup.rotation.x) * 0.18;
    this.rootGroup.rotation.z += (this.targetRotZ - this.rootGroup.rotation.z) * 0.18;
    this.rootGroup.position.x += (this.targetPosX - this.rootGroup.position.x) * 0.2;
    this.rootGroup.position.y += (this.targetPosY - this.rootGroup.position.y) * 0.2;

    const s = this.rootGroup.scale.x + (this.targetScale - this.rootGroup.scale.x) * 0.16;
    this.rootGroup.scale.set(s, s, s);

    if (this.scanEnabled) {
      const t = performance.now() * 0.0018;
      this.scanPlane.position.y = Math.sin(t) * 1.25;
      const pulse = 1.0 + 0.06 * Math.sin(t * 3.0);
      this.scanPlane.scale.set(pulse, pulse, 1);
    }

    const targetExplode = this.explode ? Math.max(1, this.explodeAmount) : this.explodeAmount;
    this.explodeLerp += (targetExplode - this.explodeLerp) * 0.14;
    this.neuroSystem.setExplode(this.explodeLerp);
    for (const part of this.parts) {
      if (part.userData.basePos && part.userData.explodeOffset) {
        part.position.copy(part.userData.basePos).addScaledVector(part.userData.explodeOffset, this.explodeLerp);
      }
      if (part.userData.spinRotor) {
        part.rotation.z += 0.22;
      }
      if (part.userData.spinFan) {
        part.rotation.z += 0.14;
      }
    }

    if (this.inspectBox && this.inspectBox.visible && this.inspectedPart) {
      this.inspectBox.update();
    }
    this.particleMatrix.update(0.016);
    this.armorSystem.update(0.016);
    this.neuroSystem.update(0.016, performance.now() * 0.001);
    this.renderer.render(this.scene, this.camera);
  }
}
