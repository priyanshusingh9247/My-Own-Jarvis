import * as THREE from 'three';

const PART_SPECS = [
  { id: 'helmet', name: 'MK-VII HELMET', center: [0, 1.42, 0], shape: 'ellipsoid', rx: 0.21, ry: 0.25, rz: 0.23, count: 320, color: 'primary' },
  { id: 'visor_l', name: 'OPTICAL HUD L', center: [-0.08, 1.45, 0.20], shape: 'box', rx: 0.055, ry: 0.018, rz: 0.02, count: 55, color: 'bright' },
  { id: 'visor_r', name: 'OPTICAL HUD R', center: [0.08, 1.45, 0.20], shape: 'box', rx: 0.055, ry: 0.018, rz: 0.02, count: 55, color: 'bright' },
  { id: 'chest', name: 'TORSO CUIRASS', center: [0, 0.78, 0], shape: 'chest', rx: 0.38, ry: 0.36, rz: 0.24, count: 520, color: 'primary' },
  { id: 'rt_core', name: 'ARC REACTOR CORE', center: [0, 0.84, 0.24], shape: 'ring', rx: 0.14, ry: 0.14, rz: 0.04, count: 190, color: 'bright' },
  { id: 'ab_plate', name: 'ABDOMINAL SERVOS', center: [0, 0.24, 0], shape: 'box', rx: 0.26, ry: 0.20, rz: 0.19, count: 300, color: 'primary' },
  { id: 'pelvis', name: 'PELVIC CHASSIS', center: [0, -0.06, 0], shape: 'box', rx: 0.30, ry: 0.12, rz: 0.20, count: 220, color: 'primary' },
  { id: 'pauldron_l', name: 'LEFT PAULDRON', center: [-0.54, 0.96, 0], shape: 'ellipsoid', rx: 0.20, ry: 0.18, rz: 0.21, count: 260, color: 'accent' },
  { id: 'pauldron_r', name: 'RIGHT PAULDRON', center: [0.54, 0.96, 0], shape: 'ellipsoid', rx: 0.20, ry: 0.18, rz: 0.21, count: 260, color: 'accent' },
  { id: 'bicep_l', name: 'LEFT BICEP SERVO', center: [-0.58, 0.62, 0.01], shape: 'cyl', rx: 0.12, ry: 0.20, rz: 0.12, count: 180, color: 'primary' },
  { id: 'bicep_r', name: 'RIGHT BICEP SERVO', center: [0.58, 0.62, 0.01], shape: 'cyl', rx: 0.12, ry: 0.20, rz: 0.12, count: 180, color: 'primary' },
  { id: 'arm_l', name: 'LEFT GAUNTLET', center: [-0.62, 0.16, 0.05], shape: 'cyl', rx: 0.13, ry: 0.26, rz: 0.13, count: 240, color: 'accent' },
  { id: 'arm_r', name: 'RIGHT GAUNTLET', center: [0.62, 0.16, 0.05], shape: 'cyl', rx: 0.13, ry: 0.26, rz: 0.13, count: 240, color: 'accent' },
  { id: 'thigh_l', name: 'LEFT THIGH ARMOR', center: [-0.21, -0.44, 0], shape: 'cyl', rx: 0.16, ry: 0.30, rz: 0.16, count: 280, color: 'primary' },
  { id: 'thigh_r', name: 'RIGHT THIGH ARMOR', center: [0.21, -0.44, 0], shape: 'cyl', rx: 0.16, ry: 0.30, rz: 0.16, count: 280, color: 'primary' },
  { id: 'knee_l', name: 'LEFT KNEE ACTUATOR', center: [-0.21, -0.80, 0.08], shape: 'ellipsoid', rx: 0.12, ry: 0.10, rz: 0.12, count: 120, color: 'accent' },
  { id: 'knee_r', name: 'RIGHT KNEE ACTUATOR', center: [0.21, -0.80, 0.08], shape: 'ellipsoid', rx: 0.12, ry: 0.10, rz: 0.12, count: 120, color: 'accent' },
  { id: 'shin_l', name: 'LEFT BOOT THRUSTER', center: [-0.22, -1.18, 0.02], shape: 'cyl', rx: 0.13, ry: 0.28, rz: 0.15, count: 260, color: 'primary' },
  { id: 'shin_r', name: 'RIGHT BOOT THRUSTER', center: [0.22, -1.18, 0.02], shape: 'cyl', rx: 0.13, ry: 0.28, rz: 0.15, count: 260, color: 'primary' },
];

function sampleShape(spec) {
  const { shape, rx, ry, rz } = spec;
  if (shape === 'ellipsoid') {
    const u = Math.random() * Math.PI * 2;
    const v = Math.acos(2 * Math.random() - 1);
    const shell = 0.88 + Math.random() * 0.12;
    return [
      Math.sin(v) * Math.cos(u) * rx * shell,
      Math.cos(v) * ry * shell,
      Math.sin(v) * Math.sin(u) * rz * shell,
    ];
  }
  if (shape === 'chest') {
    // Tapered heroic V-torso shell
    const yNorm = Math.random() * 2 - 1;
    const taper = 0.72 + ((yNorm + 1) * 0.5) * 0.34;
    const edge = Math.random() < 0.65;
    if (edge) {
      const side = Math.random() < 0.5 ? (Math.random() < 0.5 ? -1 : 1) : 0;
      const x = side !== 0 ? side * rx * taper : (Math.random() * 2 - 1) * rx * taper;
      const z = side === 0 ? (Math.random() < 0.5 ? -1 : 1) * rz : (Math.random() * 2 - 1) * rz;
      return [x, yNorm * ry, z];
    }
    return [(Math.random() * 2 - 1) * rx * taper, yNorm * ry, (Math.random() * 2 - 1) * rz];
  }
  if (shape === 'ring') {
    const a = Math.random() * Math.PI * 2;
    const r = 0.55 + Math.random() * 0.45;
    return [Math.cos(a) * rx * r, Math.sin(a) * ry * r, (Math.random() - 0.5) * rz];
  }
  if (shape === 'cyl') {
    const a = Math.random() * Math.PI * 2;
    const shell = 0.82 + Math.random() * 0.18;
    return [Math.cos(a) * rx * shell, (Math.random() * 2 - 1) * ry, Math.sin(a) * rz * shell];
  }
  // Surface-weighted box
  const face = Math.floor(Math.random() * 3);
  const s = Math.random() < 0.5 ? -1 : 1;
  return [
    face === 0 ? s * rx : (Math.random() * 2 - 1) * rx,
    face === 1 ? s * ry : (Math.random() * 2 - 1) * ry,
    face === 2 ? s * rz : (Math.random() * 2 - 1) * rz,
  ];
}

export class ArmorParticleSystem {
  constructor() {
    this.group = new THREE.Group();
    this.group.visible = false;

    this.primaryColor = new THREE.Color(0x2be4ff);
    this.accentColor = new THREE.Color(0xffb84d);
    this.brightColor = new THREE.Color(0xe6fdff);
    this.chargeLevel = 0;
    this.blastEnergy = 0;
    this.time = 0;

    this.parts = [];
    let total = 0;
    for (const s of PART_SPECS) total += s.count;
    this.totalParticles = total;

    this.positions = new Float32Array(total * 3);
    this.velocities = new Float32Array(total * 3);
    this.colors = new Float32Array(total * 3);
    this.localOffsets = new Float32Array(total * 3);
    this.partIndexOfParticle = new Int16Array(total);

    let cursor = 0;
    for (let pi = 0; pi < PART_SPECS.length; pi++) {
      const spec = PART_SPECS[pi];
      const basePos = new THREE.Vector3(...spec.center);
      this.parts.push({
        id: spec.id,
        name: spec.name,
        colorRole: spec.color,
        home: basePos.clone(),
        offset: new THREE.Vector3(0, 0, 0),
        targetOffset: new THREE.Vector3(0, 0, 0),
        detached: false,
        grabbedBy: -1,
      });

      const c = spec.color === 'bright' ? this.brightColor : spec.color === 'accent' ? this.accentColor : this.primaryColor;
      for (let k = 0; k < spec.count; k++) {
        const [lx, ly, lz] = sampleShape(spec);
        const ix = cursor * 3;
        this.localOffsets[ix] = lx;
        this.localOffsets[ix + 1] = ly;
        this.localOffsets[ix + 2] = lz;
        this.positions[ix] = basePos.x + lx;
        this.positions[ix + 1] = basePos.y + ly;
        this.positions[ix + 2] = basePos.z + lz;
        this.colors[ix] = c.r;
        this.colors[ix + 1] = c.g;
        this.colors[ix + 2] = c.b;
        this.partIndexOfParticle[cursor] = pi;
        cursor += 1;
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(this.colors, 3));
    const mat = new THREE.PointsMaterial({
      size: 0.038,
      vertexColors: true,
      transparent: true,
      opacity: 0.96,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.points = new THREE.Points(geo, mat);
    this.group.add(this.points);

    this.grabs = [null, null];
  }

  setVisible(flag) {
    this.group.visible = Boolean(flag);
  }

  setThemeColors(primaryHex, accentHex) {
    this.primaryColor.setHex(primaryHex);
    this.accentColor.setHex(accentHex);
    for (let i = 0; i < this.totalParticles; i++) {
      const p = this.parts[this.partIndexOfParticle[i]];
      const c = p.colorRole === 'bright' ? this.brightColor : p.colorRole === 'accent' ? this.accentColor : this.primaryColor;
      this.colors[i * 3] = c.r;
      this.colors[i * 3 + 1] = c.g;
      this.colors[i * 3 + 2] = c.b;
    }
    this.points.geometry.attributes.color.needsUpdate = true;
  }

  setCharge(level01) {
    this.chargeLevel = Math.max(0, Math.min(1, Number(level01)));
  }

  triggerBlast() {
    this.blastEnergy = 1.0;
    this.chargeLevel = 0;
    for (let i = 0; i < this.totalParticles; i++) {
      const ix = i * 3;
      const vx = this.positions[ix];
      const vy = this.positions[ix + 1] - 0.1;
      const vz = this.positions[ix + 2];
      const mag = Math.hypot(vx, vy, vz) || 0.2;
      const speed = 0.16 + Math.random() * 0.24;
      this.velocities[ix] += (vx / mag) * speed + (Math.random() - 0.5) * 0.06;
      this.velocities[ix + 1] += (vy / mag) * speed + (Math.random() - 0.5) * 0.06;
      this.velocities[ix + 2] += (vz / mag) * speed + (Math.random() - 0.5) * 0.06;
    }
  }

  resetSuit() {
    this.chargeLevel = 0;
    this.blastEnergy = 0;
    this.grabs = [null, null];
    for (const p of this.parts) {
      p.targetOffset.set(0, 0, 0);
      p.detached = false;
      p.grabbedBy = -1;
    }
  }

  getDetachedCount() {
    return this.parts.filter((p) => p.detached).length;
  }

  getStats() {
    return {
      totalParts: this.parts.length,
      detachedParts: this.getDetachedCount(),
      charging: this.chargeLevel,
      grabbedNames: this.grabs.filter(Boolean).map((g) => this.parts[g.partIdx].name),
    };
  }

  _ndcToWorldOnRootPlane(nx, ny, camera, rootGroup) {
    const ndc = new THREE.Vector3(nx * 2 - 1, -(ny * 2 - 1), 0.5);
    ndc.unproject(camera);
    const dir = ndc.sub(camera.position).normalize();
    const planeZ = rootGroup.position.z;
    const denom = Math.abs(dir.z) > 1e-4 ? dir.z : -1;
    const t = (planeZ - camera.position.z) / denom;
    const worldPt = camera.position.clone().addScaledVector(dir, t);
    return rootGroup.worldToLocal(worldPt);
  }

  grabAt(handIdx, nx, ny, camera, rootGroup) {
    if (!this.group.visible) return null;
    const localPt = this._ndcToWorldOnRootPlane(nx, ny, camera, rootGroup);
    let bestIdx = -1;
    let bestDist = 0.95;
    for (let i = 0; i < this.parts.length; i++) {
      if (this.parts[i].grabbedBy !== -1 && this.parts[i].grabbedBy !== handIdx) continue;
      const curPos = this.parts[i].home.clone().add(this.parts[i].offset);
      const d = curPos.distanceTo(localPt);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    if (bestIdx === -1) return null;
    this.parts[bestIdx].grabbedBy = handIdx;
    this.grabs[handIdx] = {
      partIdx: bestIdx,
      startLocal: localPt,
      startOffset: this.parts[bestIdx].offset.clone(),
    };
    return this.parts[bestIdx].name;
  }

  moveGrab(handIdx, nx, ny, camera, rootGroup) {
    const g = this.grabs[handIdx];
    if (!g) return null;
    const curLocal = this._ndcToWorldOnRootPlane(nx, ny, camera, rootGroup);
    const delta = curLocal.sub(g.startLocal);
    const part = this.parts[g.partIdx];
    part.targetOffset.copy(g.startOffset).add(delta);
    part.detached = part.targetOffset.length() > 0.25;
    return part.name;
  }

  releaseGrab(handIdx) {
    const g = this.grabs[handIdx];
    if (!g) return null;
    const part = this.parts[g.partIdx];
    part.grabbedBy = -1;
    if (part.targetOffset.length() < 0.42) {
      part.targetOffset.set(0, 0, 0);
      part.detached = false;
    } else {
      part.detached = true;
    }
    this.grabs[handIdx] = null;
    return part.name;
  }

  update(dt = 0.016) {
    if (!this.group.visible) return;
    this.time += dt;
    this.blastEnergy = Math.max(0, this.blastEnergy - dt * 0.52);

    for (const p of this.parts) {
      p.offset.lerp(p.targetOffset, 0.24);
    }

    const posAttr = this.points.geometry.attributes.position;
    const contract = 1.0 - this.chargeLevel * 0.38;
    const jitter = this.chargeLevel * 0.032;

    for (let i = 0; i < this.totalParticles; i++) {
      const part = this.parts[this.partIndexOfParticle[i]];
      const ix = i * 3;
      const hx = (part.home.x + part.offset.x) * contract + this.localOffsets[ix] * (1.0 - this.chargeLevel * 0.22);
      const hy = (part.home.y + part.offset.y) * contract + this.localOffsets[ix + 1] * (1.0 - this.chargeLevel * 0.22);
      const hz = (part.home.z + part.offset.z) * contract + this.localOffsets[ix + 2] * (1.0 - this.chargeLevel * 0.22);

      const spring = this.blastEnergy > 0.1 ? 0.032 : 0.17;
      this.velocities[ix] = this.velocities[ix] * 0.84 + (hx - this.positions[ix]) * spring;
      this.velocities[ix + 1] = this.velocities[ix + 1] * 0.84 + (hy - this.positions[ix + 1]) * spring;
      this.velocities[ix + 2] = this.velocities[ix + 2] * 0.84 + (hz - this.positions[ix + 2]) * spring;

      this.positions[ix] += this.velocities[ix] + (jitter ? (Math.random() - 0.5) * jitter : 0);
      this.positions[ix + 1] += this.velocities[ix + 1] + (jitter ? (Math.random() - 0.5) * jitter : 0);
      this.positions[ix + 2] += this.velocities[ix + 2] + (jitter ? (Math.random() - 0.5) * jitter : 0);
    }
    posAttr.needsUpdate = true;
  }
}
