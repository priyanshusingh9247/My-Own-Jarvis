// Interactive J.A.R.V.I.S. Earth Command Center:
// Seamless 3D Blueprint / Satellite Globe <-> High-Zoom Tactical Map with Live Earthquakes, Flights, Satellites & Weather.
import * as THREE from 'three';

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;

const FEATURED_CITIES = [
  { name: 'New York', lat: 40.7128, lon: -74.006, country: 'United States' },
  { name: 'Pune', lat: 18.5204, lon: 73.8567, country: 'India' },
  { name: 'London', lat: 51.5072, lon: -0.1276, country: 'United Kingdom' },
  { name: 'Tokyo', lat: 35.6762, lon: 139.6503, country: 'Japan' },
  { name: 'San Francisco', lat: 37.7749, lon: -122.4194, country: 'United States' },
  { name: 'Dubai', lat: 25.2048, lon: 55.2708, country: 'UAE' },
  { name: 'Singapore', lat: 1.3521, lon: 103.8198, country: 'Singapore' },
  { name: 'Sydney', lat: -33.8688, lon: 151.2093, country: 'Australia' },
  { name: 'New Delhi', lat: 28.6139, lon: 77.209, country: 'India' },
  { name: 'Paris', lat: 48.8566, lon: 2.3522, country: 'France' },
  { name: 'Sao Paulo', lat: -23.5505, lon: -46.6333, country: 'Brazil' },
];

export class EarthCommandCenter {
  constructor(opts = {}) {
    this.glHost = opts.glHost;
    this.canvas = opts.canvas;
    this.ctx = this.canvas ? this.canvas.getContext('2d') : null;
    this.onWeather = opts.onWeather || (() => {});
    this.onTelemetry = opts.onTelemetry || (() => {});
    this.onHoverInfo = opts.onHoverInfo || (() => {});

    this.active = false;
    this.lat = 18.5204;
    this.lon = 73.8567;
    this.altitudeKm = 12742;
    this.layerMode = 'blueprint'; // 'blueprint' | 'satellite'
    this.showQuakes = true;
    this.showFlights = true;
    this.showSats = true;
    this.autoSpin = true;

    this.coast = null;
    this.quakes = [];
    this.satellites = [];
    this.flights = [];
    this.weather = null;
    this.hoveredFeature = null;

    this._tileCache = new Map();
    this._globeTexReady = false;
    this._globeTex = null;
    this._three = null;
    this._dragging = false;
    this._lastPtr = { x: 0, y: 0 };
    this._lastSyncMs = 0;
    this._weatherTimer = null;
    this._pollTimer = null;
    this._raf = 0;
    this._targetCam = null;

    this._bindInput();
    this._loadCoastline();
    this._initGlobeGL();
  }

  _palette() {
    const cs = getComputedStyle(document.body);
    return {
      bg: cs.getPropertyValue('--bg').trim() || '#010409',
      cyan: cs.getPropertyValue('--cyan').trim() || '#24e6ff',
      cobalt: cs.getPropertyValue('--cobalt').trim() || '#1d7fff',
      amber: cs.getPropertyValue('--amber').trim() || '#ffae38',
      text: cs.getPropertyValue('--text-bright').trim() || '#f0fdff',
      muted: cs.getPropertyValue('--muted').trim() || '#6f9fb5',
    };
  }

  async _loadCoastline() {
    try {
      const r = await fetch('/data/world_coast.json');
      if (r.ok) this.coast = await r.json();
    } catch {}
  }

  _initGlobeGL() {
    if (!this.glHost) return;
    try {
      const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.setSize(this.glHost.clientWidth || 1200, this.glHost.clientHeight || 800);
      this.glHost.appendChild(renderer.domElement);

      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(34, 16 / 9, 0.1, 100);
      camera.position.set(0, 0, 4.4);
      const ambient = new THREE.AmbientLight(0xdff7ff, 1.35);
      const sun = new THREE.DirectionalLight(0xffffff, 1.45);
      sun.position.set(3.5, 2.2, 4.0);
      scene.add(ambient, sun);

      const texCanvas = document.createElement('canvas');
      texCanvas.width = 1024;
      texCanvas.height = 512;
      const tex = new THREE.CanvasTexture(texCanvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      const sphereMat = new THREE.MeshPhongMaterial({
        map: tex,
        shininess: 18,
        specular: new THREE.Color(0x225577),
      });
      const sphere = new THREE.Mesh(new THREE.SphereGeometry(1.0, 56, 40), sphereMat);
      scene.add(sphere);

      this._three = { renderer, scene, camera, sphere, tex, texCanvas };
      this._buildSatelliteGlobeTexture();
    } catch {
      this._three = null;
    }
  }

  async _buildSatelliteGlobeTexture() {
    if (!this._three || this._globeTexReady) return;
    const tilesX = 4;
    const tilesY = 4;
    const src = document.createElement('canvas');
    src.width = tilesX * 256;
    src.height = tilesY * 256;
    const sctx = src.getContext('2d');
    if (!sctx) return;

    const loads = [];
    for (let x = 0; x < tilesX; x++) {
      for (let y = 0; y < tilesY; y++) {
        loads.push(
          this._loadImg(`/api/earth/tile/satellite/2/${x}/${y}`).then((img) => {
            if (img) sctx.drawImage(img, x * 256, y * 256, 256, 256);
          })
        );
      }
    }
    await Promise.all(loads);

    // Reproject WebMercator (y_merc) into Equirectangular rows for zero-distortion SphereGeometry UVs
    const { texCanvas, tex } = this._three;
    const dstCtx = texCanvas.getContext('2d');
    if (!dstCtx) return;
    const w = texCanvas.width;
    const h = texCanvas.height;
    const srcH = src.height;
    for (let py = 0; py < h; py++) {
      const latDeg = 90 - (py / h) * 180;
      const clampedLat = Math.max(-85.0511, Math.min(85.0511, latDeg));
      const sinLat = Math.sin(clampedLat * DEG);
      const mercY = 0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI);
      const sy = Math.max(0, Math.min(srcH - 1, Math.floor(mercY * srcH)));
      dstCtx.drawImage(src, 0, sy, src.width, 1, 0, py, w, 1);
    }
    tex.needsUpdate = true;
    this._globeTexReady = true;
  }

  _loadImg(url) {
    if (this._tileCache.has(url)) {
      const cached = this._tileCache.get(url);
      if (cached.complete && cached.naturalWidth > 0) return Promise.resolve(cached);
      if (cached._promise) return cached._promise;
      return Promise.resolve(null);
    }
    const img = new Image();
    img._promise = new Promise((resolve) => {
      img.onload = () => {
        img._ok = true;
        resolve(img);
      };
      img.onerror = () => {
        img._ok = false;
        resolve(null);
      };
    });
    if (this._tileCache.size > 320) {
      const firstKey = this._tileCache.keys().next().value;
      if (firstKey) this._tileCache.delete(firstKey);
    }
    this._tileCache.set(url, img);
    img.src = url;
    return img._promise;
  }

  setActive(flag) {
    this.active = Boolean(flag);
    if (this.active) {
      this._resize();
      this.refreshFeeds(true);
      this._scheduleRegionRefresh(50);
      if (!this._pollTimer) {
        this._pollTimer = setInterval(() => {
          if (this.active) this.refreshFeeds(false);
        }, 18000);
      }
      if (!this._raf) this._loop();
    } else {
      if (this._pollTimer) {
        clearInterval(this._pollTimer);
        this._pollTimer = null;
      }
      if (this._raf) {
        cancelAnimationFrame(this._raf);
        this._raf = 0;
      }
    }
  }

  setLayerMode(mode) {
    if (mode !== 'blueprint' && mode !== 'satellite') return;
    this.layerMode = mode;
    if (mode === 'satellite') this._buildSatelliteGlobeTexture();
    this._syncStateToBackend();
  }

  setToggle(key, flag) {
    if (key === 'quakes') this.showQuakes = Boolean(flag);
    if (key === 'flights') this.showFlights = Boolean(flag);
    if (key === 'sats') this.showSats = Boolean(flag);
    this._syncStateToBackend();
  }

  flyTo(lat, lon, altitudeKm = 1600, regionLabel = '') {
    this.autoSpin = false;
    this._targetCam = {
      lat: Math.max(-85, Math.min(85, Number(lat) || 0)),
      lon: this._wrapLon(Number(lon) || 0),
      alt: Math.max(2, Math.min(18000, Number(altitudeKm) || 1600)),
    };
    if (regionLabel) {
      this.weather = { ...(this.weather || {}), region: regionLabel };
      this.onWeather(this.weather);
    }
    this._scheduleRegionRefresh(60, this._targetCam.lat, this._targetCam.lon, this._targetCam.alt);
  }

  zoomBy(factor) {
    this.autoSpin = false;
    this.altitudeKm = Math.max(2.0, Math.min(18000, this.altitudeKm * factor));
    this._scheduleRegionRefresh(280);
    this._syncStateToBackend();
  }

  resetView() {
    this.autoSpin = true;
    this._targetCam = { lat: 24, lon: 73.8567, alt: 12742 };
    this._scheduleRegionRefresh(250);
  }

  async refreshFeeds(includeFlights = false) {
    try {
      const [qRes, sRes] = await Promise.all([
        fetch(`/api/earth/quakes?lat=${this.lat.toFixed(3)}&lon=${this.lon.toFixed(3)}&radius_km=${this._viewportRadiusKm().toFixed(0)}`).then((r) => r.json()).catch(() => null),
        fetch('/api/earth/satellites').then((r) => r.json()).catch(() => null),
      ]);
      if (qRes && Array.isArray(qRes.quakes)) this.quakes = qRes.quakes;
      if (sRes && Array.isArray(sRes.satellites)) this.satellites = sRes.satellites;
      if (includeFlights || this.altitudeKm <= 4800) {
        const span = Math.max(3, Math.min(16, this.altitudeKm / 260));
        const fRes = await fetch(`/api/earth/flights?lat=${this.lat.toFixed(3)}&lon=${this.lon.toFixed(3)}&span_deg=${span.toFixed(1)}`).then((r) => r.json()).catch(() => null);
        if (fRes && Array.isArray(fRes.flights)) this.flights = fRes.flights;
      }
    } catch {}
  }

  _scheduleRegionRefresh(delayMs = 350, tLat = null, tLon = null, tAlt = null) {
    if (this._weatherTimer) clearTimeout(this._weatherTimer);
    this._weatherTimer = setTimeout(async () => {
      try {
        const qLat = tLat != null ? tLat : this.lat;
        const qLon = tLon != null ? tLon : this.lon;
        const qAlt = tAlt != null ? tAlt : this.altitudeKm;
        const wRes = await fetch(`/api/earth/weather?lat=${qLat.toFixed(3)}&lon=${qLon.toFixed(3)}`).then((r) => r.json()).catch(() => null);
        if (wRes && wRes.weather) {
          this.weather = wRes.weather;
          this.onWeather(this.weather);
        }
        if (qAlt <= 4800 && this.showFlights) {
          const span = Math.max(3, Math.min(16, qAlt / 260));
          const fRes = await fetch(`/api/earth/flights?lat=${qLat.toFixed(3)}&lon=${qLon.toFixed(3)}&span_deg=${span.toFixed(1)}`).then((r) => r.json()).catch(() => null);
          if (fRes && Array.isArray(fRes.flights)) this.flights = fRes.flights;
        }
        this._syncStateToBackend();
      } catch {}
    }, delayMs);
  }

  _viewportRadiusKm() {
    return Math.max(120, Math.min(8000, this.altitudeKm * 0.48));
  }

  _syncStateToBackend() {
    const now = performance.now();
    if (now - this._lastSyncMs < 240) return;
    this._lastSyncMs = now;
    fetch('/api/earth/state', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        lat: Number(this.lat.toFixed(4)),
        lon: Number(this.lon.toFixed(4)),
        altitude_km: Number(this.altitudeKm.toFixed(1)),
        radius_km: Number(this._viewportRadiusKm().toFixed(1)),
        layer_mode: this.layerMode,
        region: this.weather ? `${this.weather.region || ''}, ${this.weather.country || ''}`.replace(/^,\s*|,\s*$/g, '') : undefined,
        show_quakes: this.showQuakes,
        show_flights: this.showFlights,
        show_sats: this.showSats,
      }),
    }).catch(() => {});
  }

  _wrapLon(lon) {
    let x = lon;
    while (x > 180) x -= 360;
    while (x < -180) x += 360;
    return x;
  }

  _bindInput() {
    if (!this.canvas) return;
    this.canvas.addEventListener('pointerdown', (e) => {
      this._dragging = true;
      this.autoSpin = false;
      this._targetCam = null;
      this._lastPtr = { x: e.clientX, y: e.clientY };
      this.canvas.setPointerCapture?.(e.pointerId);
    });
    this.canvas.addEventListener('pointermove', (e) => {
      if (this._dragging) {
        const dx = e.clientX - this._lastPtr.x;
        const dy = e.clientY - this._lastPtr.y;
        this._lastPtr = { x: e.clientX, y: e.clientY };
        const scale = this.altitudeKm > 2400 ? 0.28 : Math.max(0.0005, (this.altitudeKm / 12000) * 0.35);
        this.lon = this._wrapLon(this.lon - dx * scale);
        this.lat = Math.max(-82, Math.min(82, this.lat + dy * scale * 0.85));
        this._scheduleRegionRefresh(380);
      } else {
        this._hitTestHover(e.offsetX, e.offsetY);
      }
    });
    const endDrag = () => {
      if (this._dragging) {
        this._dragging = false;
        this._syncStateToBackend();
      }
    };
    this.canvas.addEventListener('pointerup', endDrag);
    this.canvas.addEventListener('pointercancel', endDrag);
    this.canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const factor = e.deltaY > 0 ? 1.16 : 0.86;
        this.zoomBy(factor);
      },
      { passive: false }
    );
    window.addEventListener('resize', () => {
      if (this.active) this._resize();
    });
  }

  _hitTestHover(mx, my) {
    let best = null;
    let bestD = 18;
    for (const f of this.flights) {
      if (f._px == null) continue;
      const d = Math.hypot(mx - f._px, my - f._py);
      if (d < bestD) {
        bestD = d;
        best = { kind: 'flight', x: f._px, y: f._py, title: f.callsign || 'ACFT', detail: `${f.country || ''} • ${f.alt_m} m • ${f.speed_kmh} km/h` };
      }
    }
    for (const q of this.quakes) {
      if (q._px == null) continue;
      const d = Math.hypot(mx - q._px, my - q._py);
      if (d < bestD) {
        bestD = d;
        best = { kind: 'quake', x: q._px, y: q._py, title: `M${q.mag}`, detail: `${q.place} • Depth ${q.depth_km} km` };
      }
    }
    for (const s of this.satellites) {
      if (s._px == null) continue;
      const d = Math.hypot(mx - s._px, my - s._py);
      if (d < bestD) {
        bestD = d;
        best = { kind: 'sat', x: s._px, y: s._py, title: s.name, detail: `ALT ${s.alt_km} km • ${s.vel_kms} km/s` };
      }
    }
    this.hoveredFeature = best;
    this.onHoverInfo(best);
  }

  _resize() {
    if (!this.canvas) return;
    const rect = this.canvas.parentElement?.getBoundingClientRect();
    const w = Math.max(640, Math.round(rect?.width || window.innerWidth));
    const h = Math.max(400, Math.round(rect?.height || window.innerHeight));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    if (this._three) {
      this._three.renderer.setSize(w, h);
      this._three.camera.aspect = w / h;
      this._three.camera.updateProjectionMatrix();
    }
  }

  _loop() {
    this._raf = requestAnimationFrame(() => this._loop());
    if (!this.active || !this.ctx || document.hidden) return;
    if (this._targetCam) {
      this.lat += (this._targetCam.lat - this.lat) * 0.12;
      const dLon = ((this._targetCam.lon - this.lon + 540) % 360) - 180;
      this.lon = this._wrapLon(this.lon + dLon * 0.12);
      this.altitudeKm += (this._targetCam.alt - this.altitudeKm) * 0.12;
      if (Math.abs(this._targetCam.lat - this.lat) < 0.04 && Math.abs(dLon) < 0.04 && Math.abs(this._targetCam.alt - this.altitudeKm) < 5) {
        this._targetCam = null;
        this._syncStateToBackend();
      }
    } else if (this.autoSpin && !this._dragging && this.altitudeKm > 3200) {
      this.lon = this._wrapLon(this.lon + 0.09);
    }
    this._render();
  }

  _orthoProjectRing(latDeg, lonDeg, cx, cy, R) {
    const phi0 = this.lat * DEG;
    const lam0 = this.lon * DEG;
    const phi = latDeg * DEG;
    const lam = lonDeg * DEG;
    const cosc = Math.sin(phi0) * Math.sin(phi) + Math.cos(phi0) * Math.cos(phi) * Math.cos(lam - lam0);
    let dx = Math.cos(phi) * Math.sin(lam - lam0);
    let dy = -(Math.cos(phi0) * Math.sin(phi) - Math.sin(phi0) * Math.cos(phi) * Math.cos(lam - lam0));
    if (cosc < 0) {
      const len = Math.hypot(dx, dy) || 1e-6;
      dx /= len;
      dy /= len;
    }
    return { x: cx + R * dx, y: cy + R * dy, visible: cosc >= 0 };
  }

  _orthoProject(latDeg, lonDeg, cx, cy, R) {
    const phi0 = this.lat * DEG;
    const lam0 = this.lon * DEG;
    const phi = latDeg * DEG;
    const lam = lonDeg * DEG;
    const cosc = Math.sin(phi0) * Math.sin(phi) + Math.cos(phi0) * Math.cos(phi) * Math.cos(lam - lam0);
    if (cosc < -0.02) return null;
    const x = cx + R * Math.cos(phi) * Math.sin(lam - lam0);
    const y = cy - R * (Math.cos(phi0) * Math.sin(phi) - Math.sin(phi0) * Math.cos(phi) * Math.cos(lam - lam0));
    return { x, y, visible: cosc >= 0, cosc };
  }

  _render() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = this.canvas.width / dpr;
    const H = this.canvas.height / dpr;
    const ctx = this.ctx;
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, W, H);

    const pal = this._palette();
    const isGlobe = this.altitudeKm > 4800;

    if (isGlobe) {
      this._renderGlobeView(ctx, W, H, pal);
    } else {
      this._renderTileMapView(ctx, W, H, pal);
    }
    ctx.restore();

    this.onTelemetry({
      lat: this.lat,
      lon: this.lon,
      altitudeKm: this.altitudeKm,
      layerMode: this.layerMode,
      quakesCount: this.quakes.length,
      flightsCount: this.flights.length,
      satsCount: this.satellites.length,
    });
  }

  _renderGlobeView(ctx, W, H, pal) {
    const cx = W / 2;
    const cy = H / 2;
    const zoomScale = Math.max(0.76, Math.min(1.22, 12742 / Math.max(4800, this.altitudeKm)));
    const R = Math.min(W, H) * 0.34 * zoomScale;

    if (this._three && this.layerMode === 'satellite' && this._globeTexReady) {
      this.glHost.classList.remove('hidden');
      const { renderer, scene, camera, sphere } = this._three;
      const dist = R > 0 ? Math.max(2.2, (H * 0.5) / (R * Math.tan((34 * DEG) / 2))) : 4.4;
      camera.position.set(0, 0, dist);
      // Match camera look to (lat, lon)
      sphere.rotation.set(this.lat * DEG, -this.lon * DEG - Math.PI / 2, 0, 'XYZ');
      renderer.render(scene, camera);
    } else if (this._three) {
      this.glHost.classList.add('hidden');
    }

    // Atmospheric Outer Aura & Polar Aurora Glow
    const aura = ctx.createRadialGradient(cx, cy, R * 0.78, cx, cy, R * 1.24);
    aura.addColorStop(0, 'rgba(0,0,0,0)');
    aura.addColorStop(0.66, this.layerMode === 'satellite' ? 'rgba(42, 168, 255, 0.20)' : `${pal.cyan}33`);
    aura.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = aura;
    ctx.beginPath();
    ctx.arc(cx, cy, R * 1.24, 0, Math.PI * 2);
    ctx.fill();

    if (this.layerMode === 'blueprint' || !this._globeTexReady) {
      // Dark tactical globe body
      const bodyGrad = ctx.createRadialGradient(cx - R * 0.28, cy - R * 0.25, R * 0.1, cx, cy, R);
      bodyGrad.addColorStop(0, `${pal.cobalt}55`);
      bodyGrad.addColorStop(0.65, `${pal.bg}e8`);
      bodyGrad.addColorStop(1, '#02060c');
      ctx.fillStyle = bodyGrad;
      ctx.beginPath();
      ctx.arc(cx, cy, R, 0, Math.PI * 2);
      ctx.fill();

      // Clip interior coastlines & graticule
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, R, 0, Math.PI * 2);
      ctx.clip();

      // Polar Aurora shimmer (as seen in 8.mp4 frame 00:03)
      const aur = ctx.createRadialGradient(cx + R * 0.28, cy - R * 0.62, 4, cx + R * 0.28, cy - R * 0.62, R * 0.45);
      aur.addColorStop(0, 'rgba(84, 255, 168, 0.22)');
      aur.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = aur;
      ctx.fillRect(cx - R, cy - R, R * 2, R * 2);

      // Subtle Lat/Lon Graticule
      ctx.strokeStyle = `${pal.cyan}24`;
      ctx.lineWidth = 0.8;
      for (let lat = -60; lat <= 60; lat += 30) {
        ctx.beginPath();
        let started = false;
        for (let lon = -180; lon <= 180; lon += 6) {
          const p = this._orthoProject(lat, lon, cx, cy, R);
          if (p) {
            if (!started) { ctx.moveTo(p.x, p.y); started = true; } else ctx.lineTo(p.x, p.y);
          } else {
            started = false;
          }
        }
        ctx.stroke();
      }
      for (let lon = -150; lon <= 180; lon += 30) {
        ctx.beginPath();
        let started = false;
        for (let lat = -84; lat <= 84; lat += 6) {
          const p = this._orthoProject(lat, lon, cx, cy, R);
          if (p) {
            if (!started) { ctx.moveTo(p.x, p.y); started = true; } else ctx.lineTo(p.x, p.y);
          } else {
            started = false;
          }
        }
        ctx.stroke();
      }

      // Continents (horizon-clamped rings prevent diagonal chords across Eurasia/Americas)
      if (this.coast) {
        ctx.fillStyle = `${pal.cyan}38`;
        ctx.strokeStyle = pal.cyan;
        ctx.lineWidth = 1.1;
        for (const ring of this.coast.land || []) {
          ctx.beginPath();
          let frontCount = 0;
          let idxPt = 0;
          for (const [rlon, rlat] of ring) {
            const p = this._orthoProjectRing(rlat, rlon, cx, cy, R);
            if (p.visible) frontCount++;
            if (idxPt === 0) ctx.moveTo(p.x, p.y);
            else ctx.lineTo(p.x, p.y);
            idxPt++;
          }
          if (frontCount > 0) {
            ctx.closePath();
            ctx.fill();
            // Stroke only visible front-hemisphere coastline segments
            ctx.beginPath();
            let pen = false;
            for (const [rlon, rlat] of ring) {
              const pv = this._orthoProject(rlat, rlon, cx, cy, R);
              if (pv) {
                if (!pen) { ctx.moveTo(pv.x, pv.y); pen = true; } else ctx.lineTo(pv.x, pv.y);
              } else {
                pen = false;
              }
            }
            ctx.stroke();
          }
        }
        ctx.strokeStyle = `${pal.cyan}48`;
        ctx.lineWidth = 0.65;
        for (const b of this.coast.borders || []) {
          ctx.beginPath();
          let pen = false;
          for (const [blon, blat] of b) {
            const p = this._orthoProject(blat, blon, cx, cy, R);
            if (p) {
              if (!pen) { ctx.moveTo(p.x, p.y); pen = true; } else ctx.lineTo(p.x, p.y);
            } else {
              pen = false;
            }
          }
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    // Globe rim ring
    ctx.strokeStyle = pal.cyan;
    ctx.lineWidth = 1.7;
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.stroke();

    // Featured City Beacons
    ctx.font = '600 10px SF Pro Display, -apple-system, sans-serif';
    for (const c of FEATURED_CITIES) {
      const p = this._orthoProject(c.lat, c.lon, cx, cy, R);
      if (!p || !p.visible) continue;
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(p.x, p.y, 2.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = pal.text;
      ctx.fillText(c.name, p.x + 6, p.y + 3);
    }

    // Earthquakes on Globe
    for (const q of this.quakes) { q._px = null; q._py = null; }
    if (this.showQuakes) {
      const tPulse = (performance.now() % 2000) / 2000;
      for (const q of this.quakes.slice(0, 90)) {
        const p = this._orthoProject(q.lat, q.lon, cx, cy, R);
        if (!p || !p.visible) continue;
        q._px = p.x;
        q._py = p.y;
        const mr = Math.max(4, (q.mag - 1.5) * 2.5);
        const col = q.mag >= 5.5 ? '#ff453a' : q.mag >= 4.5 ? '#ff9f0a' : pal.amber;
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.arc(p.x, p.y, mr, 0, Math.PI * 2);
        ctx.fill();
        if (q.mag >= 4.5) {
          ctx.strokeStyle = `${col}88`;
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.arc(p.x, p.y, mr + tPulse * 10, 0, Math.PI * 2);
          ctx.stroke();
          ctx.fillStyle = '#081018';
          ctx.font = '700 8px SF Mono, monospace';
          ctx.fillText(q.mag.toFixed(1), p.x - 6, p.y + 3);
        }
      }
    }

    // Satellites & Orbital Tracks (matching 8.mp4 ODALYS-26 / POLO-26 / FAY-26 aesthetic)
    for (const s of this.satellites) { s._px = null; s._py = null; }
    if (this.showSats) {
      for (const s of this.satellites) {
        ctx.strokeStyle = s.live ? `${pal.amber}bb` : `${pal.text}55`;
        ctx.lineWidth = s.live ? 1.5 : 0.9;
        ctx.beginPath();
        let pen = false;
        const rOrbit = R * (1 + (s.alt_km || 500) / 11000);
        for (const [tlon, tlat] of s.track || []) {
          const p = this._orthoProject(tlat, tlon, cx, cy, rOrbit);
          if (p) {
            if (!pen) { ctx.moveTo(p.x, p.y); pen = true; } else ctx.lineTo(p.x, p.y);
          } else {
            pen = false;
          }
        }
        ctx.stroke();

        const sp = this._orthoProject(s.lat, s.lon, cx, cy, rOrbit);
        if (sp && sp.visible) {
          s._px = sp.x;
          s._py = sp.y;
          ctx.save();
          ctx.translate(sp.x, sp.y);
          ctx.fillStyle = s.live ? pal.amber : pal.text;
          ctx.beginPath();
          ctx.arc(0, 0, 3.2, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = pal.cyan;
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.arc(0, 0, 7, 0, Math.PI * 2);
          ctx.stroke();
          ctx.font = '700 9px SF Mono, monospace';
          ctx.fillStyle = pal.text;
          ctx.fillText(s.name, 10, 3);
          ctx.restore();
        }
      }
    }

    this._drawHoverCallout(ctx);
  }

  _latLonToTile(latDeg, lonDeg, z) {
    const n = Math.pow(2, z);
    const x = ((lonDeg + 180) / 360) * n;
    const latRad = Math.max(-85.0511, Math.min(85.0511, latDeg)) * DEG;
    const y = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
    return { x, y };
  }

  _renderTileMapView(ctx, W, H, pal) {
    if (this._three) this.glHost.classList.add('hidden');

    const zFloat = Math.max(4, Math.min(15, 15.8 - Math.log2(Math.max(1.4, this.altitudeKm))));
    const z = Math.round(zFloat);
    const scalePow = Math.pow(2, zFloat - z);
    const tilePx = 256 * scalePow;
    const n = Math.pow(2, z);
    const centerT = this._latLonToTile(this.lat, this.lon, z);

    const tileAtScreen = (pxLat, pxLon) => {
      const t = this._latLonToTile(pxLat, pxLon, z);
      return {
        x: W / 2 + (t.x - centerT.x) * tilePx,
        y: H / 2 + (t.y - centerT.y) * tilePx,
      };
    };

    if (this.layerMode === 'satellite') {
      ctx.fillStyle = '#071420';
      ctx.fillRect(0, 0, W, H);
      // Draw coastlines subtly underneath while high-res tiles stream in
      if (this.coast) {
        ctx.fillStyle = '#0c2338';
        ctx.strokeStyle = `${pal.cyan}40`;
        ctx.lineWidth = 1;
        for (const ring of this.coast.land || []) {
          ctx.beginPath();
          let started = false;
          for (const [rlon, rlat] of ring) {
            const p = tileAtScreen(rlat, rlon);
            if (!started) { ctx.moveTo(p.x, p.y); started = true; } else ctx.lineTo(p.x, p.y);
          }
          ctx.fill();
          ctx.stroke();
        }
      }
      const tx0 = Math.floor(centerT.x - W / 2 / tilePx) - 1;
      const tx1 = Math.ceil(centerT.x + W / 2 / tilePx) + 1;
      const ty0 = Math.max(0, Math.floor(centerT.y - H / 2 / tilePx) - 1);
      const ty1 = Math.min(n - 1, Math.ceil(centerT.y + H / 2 / tilePx) + 1);

      const tilesToDraw = [];
      for (let tx = tx0; tx <= tx1; tx++) {
        const wx = ((tx % n) + n) % n;
        for (let ty = ty0; ty <= ty1; ty++) {
          const d2 = (tx + 0.5 - centerT.x) ** 2 + (ty + 0.5 - centerT.y) ** 2;
          tilesToDraw.push({ tx, wx, ty, d2 });
        }
      }
      tilesToDraw.sort((a, b) => a.d2 - b.d2);

      for (const { tx, wx, ty } of tilesToDraw) {
        const sx = W / 2 + (tx - centerT.x) * tilePx;
        const sy = H / 2 + (ty - centerT.y) * tilePx;
        const satUrl = `/api/earth/tile/satellite/${z}/${wx}/${ty}`;
        this._loadImg(satUrl);
        const satImg = this._tileCache.get(satUrl);
        if (satImg && satImg.complete && satImg.naturalWidth > 0) {
          ctx.drawImage(satImg, sx, sy, tilePx + 1, tilePx + 1);
        }
      }
      for (const { tx, wx, ty } of tilesToDraw) {
        const sx = W / 2 + (tx - centerT.x) * tilePx;
        const sy = H / 2 + (ty - centerT.y) * tilePx;
        const lblUrl = `/api/earth/tile/labels/${z}/${wx}/${ty}`;
        this._loadImg(lblUrl);
        const lblImg = this._tileCache.get(lblUrl);
        if (lblImg && lblImg.complete && lblImg.naturalWidth > 0) {
          ctx.drawImage(lblImg, sx, sy, tilePx + 1, tilePx + 1);
        }
      }
      ctx.fillStyle = 'rgba(4, 14, 24, 0.14)';
      ctx.fillRect(0, 0, W, H);
    } else {
      ctx.fillStyle = pal.bg;
      ctx.fillRect(0, 0, W, H);
      ctx.strokeStyle = `${pal.cyan}20`;
      ctx.lineWidth = 0.8;
      for (let x = 0; x < W; x += 64) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke(); }
      for (let y = 0; y < H; y += 64) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }
      if (this.coast) {
        ctx.fillStyle = `${pal.cyan}30`;
        ctx.strokeStyle = pal.cyan;
        ctx.lineWidth = 1.4;
        for (const ring of this.coast.land || []) {
          ctx.beginPath();
          let started = false;
          for (const [rlon, rlat] of ring) {
            const p = tileAtScreen(rlat, rlon);
            if (!started) { ctx.moveTo(p.x, p.y); started = true; } else ctx.lineTo(p.x, p.y);
          }
          ctx.fill();
          ctx.stroke();
        }
        ctx.strokeStyle = `${pal.cyan}55`;
        ctx.lineWidth = 0.8;
        for (const b of this.coast.borders || []) {
          ctx.beginPath();
          let started = false;
          for (const [blon, blat] of b) {
            const p = tileAtScreen(blat, blon);
            if (!started) { ctx.moveTo(p.x, p.y); started = true; } else ctx.lineTo(p.x, p.y);
          }
          ctx.stroke();
        }
      }
    }

    // Center Tactical Focus Range Circle (matching 8.mp4 frame 00:16)
    ctx.strokeStyle = `${pal.cyan}99`;
    ctx.lineWidth = 1.2;
    ctx.setLineDash([6, 5]);
    ctx.beginPath();
    ctx.arc(W / 2, H / 2, Math.min(W, H) * 0.28, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    // Earthquakes on Regional Map
    for (const q of this.quakes) { q._px = null; q._py = null; }
    if (this.showQuakes) {
      for (const q of this.quakes) {
        const p = tileAtScreen(q.lat, q.lon);
        if (p.x < -30 || p.x > W + 30 || p.y < -30 || p.y > H + 30) continue;
        q._px = p.x;
        q._py = p.y;
        const r = Math.max(5, (q.mag - 1.2) * 3.0);
        const col = q.mag >= 5.0 ? '#ff453a' : q.mag >= 3.8 ? '#ff9f0a' : '#ffd21f';
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#081018';
        ctx.lineWidth = 1.2;
        ctx.stroke();
        ctx.fillStyle = '#081018';
        ctx.font = '700 9px SF Mono, monospace';
        ctx.fillText(q.mag.toFixed(1), p.x - 8, p.y + 3);
      }
    }

    // Live OpenSky Aviation Icons (matching 8.mp4 frames 00:13 - 00:15)
    for (const f of this.flights) { f._px = null; f._py = null; }
    if (this.showFlights) {
      for (const f of this.flights) {
        const p = tileAtScreen(f.lat, f.lon);
        if (p.x < -20 || p.x > W + 20 || p.y < -20 || p.y > H + 20) continue;
        f._px = p.x;
        f._py = p.y;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate((f.heading || 0) * DEG);
        ctx.fillStyle = '#f8fbff';
        ctx.strokeStyle = 'rgba(0,0,0,0.65)';
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        ctx.moveTo(0, -6);
        ctx.lineTo(4.5, 4);
        ctx.lineTo(0, 1.5);
        ctx.lineTo(-4.5, 4);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
    }

    this._drawHoverCallout(ctx);
  }

  _drawHoverCallout(ctx) {
    const h = this.hoveredFeature;
    if (!h) return;
    const text = `${h.title}  ${h.detail}`;
    ctx.font = '600 11px SF Mono, monospace';
    const w = Math.min(340, ctx.measureText(text).width + 20);
    const bx = Math.max(12, h.x + 12);
    const by = Math.max(12, h.y - 16);
    ctx.fillStyle = 'rgba(6, 16, 28, 0.92)';
    ctx.strokeStyle = '#24e6ff';
    ctx.lineWidth = 1;
    ctx.fillRect(bx, by - 14, w, 24);
    ctx.strokeRect(bx, by - 14, w, 24);
    ctx.fillStyle = '#f0fdff';
    ctx.fillText(text, bx + 10, by + 2);
  }
}
