import * as THREE from 'three';

const PARTICLE_COUNT = 1800;
const BLADE_COUNT = 48;

export class ParticleMatrix {
  constructor() {
    this.group = new THREE.Group();
    this.group.visible = false;

    this.mode = 'burst'; // 'burst' | 'stream' | 'explode' | 'vortex' | 'swords'
    this.handPos = new THREE.Vector3(0, 0, 0);
    this.trailPos = new THREE.Vector3(0, 0, 0);
    this.time = 0;

    // 1. High-density particle cloud
    this.positions = new Float32Array(PARTICLE_COUNT * 3);
    this.colors = new Float32Array(PARTICLE_COUNT * 3);
    this.targets = new Float32Array(PARTICLE_COUNT * 3);
    this.seeds = new Float32Array(PARTICLE_COUNT * 3);

    for (let i = 0; i < PARTICLE_COUNT; i++) {
      const a = Math.random() * Math.PI * 2;
      const b = Math.acos(2 * Math.random() - 1);
      const r = 0.35 + Math.random() * 1.45;
      this.seeds[i * 3] = a;
      this.seeds[i * 3 + 1] = b;
      this.seeds[i * 3 + 2] = r;

      this.positions[i * 3] = Math.sin(b) * Math.cos(a) * r;
      this.positions[i * 3 + 1] = Math.sin(b) * Math.sin(a) * r;
      this.positions[i * 3 + 2] = Math.cos(b) * r;

      // Emerald + Golden + Cyan blend
      const goldMix = i % 3 === 0 ? 1.0 : 0.25;
      this.colors[i * 3] = 0.15 + 0.85 * goldMix;
      this.colors[i * 3 + 1] = 0.82 + 0.18 * (1 - goldMix);
      this.colors[i * 3 + 2] = 0.25 + 0.7 * (1 - goldMix);
    }

    const pGeo = new THREE.BufferGeometry();
    pGeo.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    pGeo.setAttribute('color', new THREE.BufferAttribute(this.colors, 3));
    const pMat = new THREE.PointsMaterial({
      size: 0.048,
      vertexColors: true,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.points = new THREE.Points(pGeo, pMat);
    this.group.add(this.points);

    // 2. Overhead Golden Halo Gate (Sword Swarm Mode)
    const haloGeo = new THREE.TorusGeometry(1.15, 0.03, 12, 64);
    const haloMat = new THREE.MeshBasicMaterial({
      color: 0xffc857,
      transparent: true,
      opacity: 0.0,
      blending: THREE.AdditiveBlending,
    });
    this.halo = new THREE.Mesh(haloGeo, haloMat);
    this.halo.rotation.x = Math.PI / 2;
    this.halo.position.y = 1.25;
    this.group.add(this.halo);

    // 3. Instanced Energy Blades (rising glow swords for 'swords' morph)
    const bladeGeo = new THREE.ConeGeometry(0.032, 0.52, 4);
    const bladeMat = new THREE.MeshBasicMaterial({
      color: 0x7bff9e,
      transparent: true,
      opacity: 0.0,
      blending: THREE.AdditiveBlending,
    });
    this.blades = new THREE.InstancedMesh(bladeGeo, bladeMat, BLADE_COUNT);
    this.bladeMeta = Array.from({ length: BLADE_COUNT }, (_, i) => ({
      x: ((i % 12) - 5.5) * 0.36 + (Math.random() - 0.5) * 0.2,
      z: (Math.floor(i / 12) - 1.5) * 0.55 + (Math.random() - 0.5) * 0.25,
      y: -1.8 + Math.random() * 3.2,
      speed: 0.025 + Math.random() * 0.035,
      scale: 0.7 + Math.random() * 0.85,
    }));
    this._dummy = new THREE.Object3D();
    this.group.add(this.blades);
  }

  setVisible(vis) {
    this.group.visible = Boolean(vis);
  }

  setThemeColors(primaryHex, accentHex) {
    const c1 = new THREE.Color(primaryHex);
    const c2 = new THREE.Color(accentHex);
    this.halo.material.color.copy(c2);
    this.blades.material.color.copy(c1);
    for (let i = 0; i < PARTICLE_COUNT; i++) {
      const c = i % 3 === 0 ? c2 : c1;
      this.colors[i * 3] = c.r;
      this.colors[i * 3 + 1] = c.g;
      this.colors[i * 3 + 2] = c.b;
    }
    this.points.geometry.attributes.color.needsUpdate = true;
  }

  setHandState(mode, nx, ny) {
    if (mode) this.mode = mode;
    if (nx != null && ny != null) {
      this.handPos.set((nx - 0.5) * 4.2, -(ny - 0.5) * 2.7, 0);
    }
  }

  update(dt = 0.016) {
    if (!this.group.visible) return;
    this.time += dt;
    this.trailPos.lerp(this.handPos, 0.12);

    const isSwords = this.mode === 'swords';
    this.halo.material.opacity += ((isSwords ? 0.85 : 0.0) - this.halo.material.opacity) * 0.12;
    this.blades.material.opacity += ((isSwords ? 0.82 : 0.0) - this.blades.material.opacity) * 0.12;
    this.halo.rotation.z += 0.018;

    if (isSwords) {
      for (let i = 0; i < BLADE_COUNT; i++) {
        const bm = this.bladeMeta[i];
        bm.y += bm.speed;
        if (bm.y > 1.7) bm.y = -1.75;
        this._dummy.position.set(bm.x + this.handPos.x * 0.35, bm.y, bm.z);
        this._dummy.scale.set(bm.scale, bm.scale, bm.scale);
        this._dummy.rotation.y = this.time * 1.4 + i;
        this._dummy.updateMatrix();
        this.blades.setMatrixAt(i, this._dummy.matrix);
      }
      this.blades.instanceMatrix.needsUpdate = true;
    }

    const posAttr = this.points.geometry.attributes.position;
    for (let i = 0; i < PARTICLE_COUNT; i++) {
      const a = this.seeds[i * 3];
      const b = this.seeds[i * 3 + 1];
      const r = this.seeds[i * 3 + 2];

      let tx = 0;
      let ty = 0;
      let tz = 0;

      if (this.mode === 'vortex') {
        // Spinning orbital sphere around hand
        const ang = a + this.time * (1.2 + (i % 5) * 0.15);
        const rad = 0.88 + Math.sin(this.time * 2 + r) * 0.12;
        tx = this.handPos.x + Math.sin(b) * Math.cos(ang) * rad;
        ty = this.handPos.y + Math.cos(b) * rad;
        tz = Math.sin(b) * Math.sin(ang) * rad;
      } else if (this.mode === 'explode') {
        // Wide radial supernova expansion
        const pulse = 1.65 + Math.sin(this.time * 3 + i * 0.1) * 0.35;
        tx = this.handPos.x * 0.4 + Math.sin(b) * Math.cos(a + this.time * 0.3) * r * pulse;
        ty = this.handPos.y * 0.4 + Math.cos(b) * r * pulse;
        tz = Math.sin(b) * Math.sin(a + this.time * 0.3) * r * pulse;
      } else if (this.mode === 'stream') {
        // Sweeping comet ribbon trailing hand movement
        const frac = (i % 120) / 120;
        const lagX = THREE.MathUtils.lerp(this.handPos.x, this.trailPos.x - 1.5, frac);
        const lagY = THREE.MathUtils.lerp(this.handPos.y, this.trailPos.y, frac);
        tx = lagX + Math.sin(this.time * 4 + i * 0.2) * (0.18 + frac * 0.55);
        ty = lagY + Math.cos(this.time * 3.5 + i * 0.17) * (0.18 + frac * 0.42);
        tz = Math.sin(a + this.time * 2) * (0.2 + frac * 0.5);
      } else if (isSwords) {
        // Vertical rising plasma streaks beneath halo
        const col = i % BLADE_COUNT;
        const bm = this.bladeMeta[col];
        tx = bm.x + this.handPos.x * 0.35 + Math.sin(i + this.time * 5) * 0.06;
        ty = ((bm.y + (i % 7) * 0.28 + 1.8) % 3.4) - 1.7;
        tz = bm.z + Math.cos(i + this.time * 5) * 0.06;
      } else {
        // Blooming radial burst sphere
        const rad = r * (0.95 + 0.18 * Math.sin(this.time * 2.5 + r * 3));
        tx = this.handPos.x * 0.5 + Math.sin(b) * Math.cos(a + this.time * 0.4) * rad;
        ty = this.handPos.y * 0.5 + Math.cos(b) * rad;
        tz = Math.sin(b) * Math.sin(a + this.time * 0.4) * rad;
      }

      const ix = i * 3;
      this.positions[ix] += (tx - this.positions[ix]) * 0.11;
      this.positions[ix + 1] += (ty - this.positions[ix + 1]) * 0.11;
      this.positions[ix + 2] += (tz - this.positions[ix + 2]) * 0.11;
    }
    posAttr.needsUpdate = true;
  }
}
