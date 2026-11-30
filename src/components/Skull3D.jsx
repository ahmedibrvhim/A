import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

/*
  Mr. Skull, built as a REAL 3D model (no flat picture stretched over a plane):
  cranium with carved eye sockets + nose, cheekbones, upper teeth, a separate hinged jaw (opens with the voice),
  a dark spiked crown with gems, and ~700 individual hair strands that sway.
  Same props as before: levelRef (jaw 0..1), rawRef (voice loudness -> glowing eyes), speaking, onTap, lite, label.
*/
const sstep = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const rng = (s) => () => { s |= 0; s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

/* ---------- bone texture: warm ivory, brown stains, cracks (procedural, no image files) ---------- */
function boneTextures(W, H) {
  const R = rng(11), G = 256, lat = new Float32Array(G * G);
  for (let i = 0; i < lat.length; i++) lat[i] = R();
  const vn = (x, y) => {
    const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi, sx = xf * xf * (3 - 2 * xf), sy = yf * yf * (3 - 2 * yf);
    const a = lat[(yi & 255) * G + (xi & 255)], b = lat[(yi & 255) * G + ((xi + 1) & 255)], c = lat[((yi + 1) & 255) * G + (xi & 255)], d = lat[((yi + 1) & 255) * G + ((xi + 1) & 255)];
    return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
  };
  const fbm = (x, y, o = 5) => { let v = 0, a = 0.5, f = 1; for (let i = 0; i < o; i++) { v += a * vn(x * f, y * f); f *= 2; a *= 0.5; } return v; };
  const cc = document.createElement('canvas'), bc = document.createElement('canvas');
  cc.width = bc.width = W; cc.height = bc.height = H;
  const cg = cc.getContext('2d'), bg = bc.getContext('2d'), ci = cg.createImageData(W, H), bi = bg.createImageData(W, H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const u = x / W, v = y / H, i = (y * W + x) * 4;
    const n = fbm(u * 7, v * 5), m = fbm(u * 26 + 9, v * 20 + 3, 4), r = fbm(u * 4 + 40, v * 4 + 11, 3);
    const stain = sstep(0.42, 0.72, n) * 0.7, red = sstep(0.5, 0.75, r) * 0.35;
    let cr = 0.80, cgc = 0.66, cb = 0.50;                       // ivory
    cr += (0.40 - cr) * stain; cgc += (0.22 - cgc) * stain; cb += (0.12 - cb) * stain;   // brown stains
    cr += (0.70 - cr) * red * 0.5; cgc += (0.40 - cgc) * red * 0.5; cb += (0.30 - cb) * red * 0.5;
    const sp = (m - 0.5) * 0.18; cr += sp; cgc += sp; cb += sp * 0.9;
    ci.data[i] = Math.max(0, Math.min(1, cr)) * 255; ci.data[i + 1] = Math.max(0, Math.min(1, cgc)) * 255; ci.data[i + 2] = Math.max(0, Math.min(1, cb)) * 255; ci.data[i + 3] = 255;
    const h = (0.6 * fbm(u * 12, v * 9) + 0.4 * m) * 255; bi.data[i] = bi.data[i + 1] = bi.data[i + 2] = h; bi.data[i + 3] = 255;
  }
  cg.putImageData(ci, 0, 0); bg.putImageData(bi, 0, 0);
  // cracks: jagged random walks, dark in colour and cut into the bump map
  const crack = (g, col, w) => {
    const Rc = rng(5); g.lineCap = 'round'; g.lineJoin = 'round';
    for (let k = 0; k < 24; k++) {
      let x = (0.36 + Rc() * 0.28) * W, y = (0.2 + Rc() * 0.6) * H, a = Rc() * 6.28; const len = 14 + Rc() * 40;
      g.beginPath(); g.moveTo(x, y);
      for (let s = 0; s < len; s++) { a += (Rc() - 0.5) * 1.1; x += Math.cos(a) * 3.2; y += Math.sin(a) * 3.2; g.lineTo(x, y); }
      g.strokeStyle = col; g.lineWidth = w * (0.5 + Rc() * 0.9); g.stroke();
    }
  };
  crack(cg, 'rgba(50,24,12,.5)', 1.3); crack(bg, 'rgba(0,0,0,.8)', 2);
  const map = new THREE.CanvasTexture(cc); map.colorSpace = THREE.SRGBColorSpace; map.anisotropy = 4; map.wrapS = map.wrapT = THREE.RepeatWrapping;
  const bump = new THREE.CanvasTexture(bc); bump.wrapS = bump.wrapT = THREE.RepeatWrapping;
  return { map, bump };
}

/* ---------- cranium + face: a sphere reshaped into a skull, with sockets and nose carved into it ---------- */
const EYE = { x: 0.34, y: 0.2, a: 0.215, b: 0.19 };
function buildSkull(seg) {
  const g = new THREE.SphereGeometry(1, Math.round(seg * 1.4), seg), p = g.attributes.position, n = p.count;
  const col = new Float32Array(n * 3), uv = new Float32Array(n * 2);
  const sup = (dx, dy, a, b, k) => Math.pow(Math.pow(Math.abs(dx) / a, k) + Math.pow(Math.abs(dy) / b, k), 1 / k);
  for (let i = 0; i < n; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i), s = Math.sqrt(Math.max(0, 1 - y * y)), dx = s > 1e-5 ? x / s : 0, dz = s > 1e-5 ? z / s : 0;
    const w = y >= 0 ? s : Math.pow(s, 0.45), low = sstep(0.05, -0.8, y);
    let px = dx * w * 0.8 * (1 - 0.26 * low), pz = dz * w * (0.9 + 0.02 * low), py = 0.3 + 0.95 * y;
    const side = px < 0 ? -1 : 1, ax = Math.abs(px), front = sstep(0.12, 0.55, pz);
    // eye sockets (squarish, slanting down at the outer corners) + nose (two overlapping rounded holes)
    const ey = EYE.y - 0.07 * Math.max(0, ax - EYE.x) * 3 + 0.04 * Math.max(0, EYE.x - ax) * 2;
    const se = sup(ax - EYE.x, py - ey, EYE.a, EYE.b, 2.7);
    const sn = Math.min(sup(px, py + 0.13, 0.09, 0.13, 2.3), sup(px, py + 0.3, 0.155, 0.085, 2.3));
    // bone relief: brow ridge, cheekbones, nasal bridge, maxilla, temples
    pz += front * (0.055 * Math.exp(-Math.pow((py - 0.44) / 0.075, 2)) * sstep(0.75, 0.15, ax)
      + 0.085 * Math.exp(-(Math.pow((ax - 0.58) / 0.13, 2) + Math.pow((py + 0.1) / 0.11, 2)))
      + 0.045 * Math.exp(-(Math.pow(px / 0.05, 2) + Math.pow((py - 0.12) / 0.12, 2)))
      + 0.07 * Math.exp(-(Math.pow(px / 0.42, 2) + Math.pow((py + 0.45) / 0.17, 2))));
    px += side * 0.035 * Math.exp(-(Math.pow((ax - 0.58) / 0.13, 2) + Math.pow((py + 0.1) / 0.11, 2))) * front;
    pz -= front * (0.7 * (1 - sstep(0.78, 1.08, se)) + 0.5 * (1 - sstep(0.75, 1.05, sn)));
    // vertex colours: dark inside the holes, brown stain halo around them
    const hole = 1 - Math.min(sstep(0.98, 1.12, se), sstep(0.94, 1.1, sn)), halo = Math.max(sstep(1.9, 1.0, se), sstep(2.3, 1.0, sn)) * front;
    const dk = 1 - 0.985 * hole * front, hr = 1 - 0.2 * halo, hg = 1 - 0.38 * halo, hb = 1 - 0.5 * halo;
    col[i * 3] = dk * hr; col[i * 3 + 1] = dk * hg; col[i * 3 + 2] = dk * hb;
    p.setXYZ(i, px, py, pz);
    uv[i * 2] = Math.atan2(dx, dz) / (Math.PI * 2) + 0.5; uv[i * 2 + 1] = (py + 0.8) / 2.2;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3)); g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.computeVertexNormals();
  return g;
}

/* ---------- hair: individual tapered strands that drape over the skull and frame the face ---------- */
function buildHair(count, segs, seed) {
  const R = rng(seed), pos = [], nor = [], colr = [], idx = [], RAD = 4;
  let base = 0;
  const collide = (p, sgn) => {
    const qx = p[0] / 0.8, qy = (p[1] - 0.3) / 0.95, qz = p[2] / 0.9, r = Math.hypot(qx, qy, qz), lim = 1.1;
    if (r < lim && p[1] > -0.25) { const k = lim / Math.max(r, 1e-4); p = [qx * k * 0.8, 0.3 + qy * k * 0.95, qz * k * 0.9]; }
    const zf = sstep(0.1, 0.45, p[2]), yf = 1 - sstep(0.55, 0.9, p[1]), lim2 = (0.72 + 0.1 * (1 - sstep(0.0, 0.5, p[1]))) * zf * yf;
    if (Math.abs(p[0]) < lim2) p[0] = (Math.abs(p[0]) < 0.01 ? sgn : Math.sign(p[0])) * lim2;
    return p;
  };
  for (let k = 0; k < count; k++) {
    const az = R() * Math.PI * 2, fr = Math.max(0, Math.cos(az));
    const pol = 0.04 + Math.pow(R(), 0.8) * ((1.85 - 0.8 * fr * fr) - 0.04), sp = Math.sin(pol), cp = Math.cos(pol);
    const d = [sp * Math.sin(az), cp, sp * Math.cos(az)];
    const root = [0.8 * d[0] * 1.03, 0.3 + 0.95 * d[1] * 1.03, 0.9 * d[2] * 1.03];
    const nx = d[0] / 0.8, ny = d[1] / 0.95, nz = d[2] / 0.9, nl = Math.hypot(nx, ny, nz), nn = [nx / nl, ny / nl, nz / nl];
    const sgn = Math.abs(Math.sin(az)) < 0.12 ? (R() < 0.5 ? -1 : 1) : Math.sign(Math.sin(az));
    const top = pol < 0.75, L = top ? 0.25 + R() * 0.3 + pol * 0.5 : 0.5 + R() * 0.8 + (R() < 0.2 ? 0.35 : 0), arch = 0.06 + R() * 0.12, flare = top ? 0.05 : 0.1 + R() * 0.28, hx = Math.sin(az), hz = Math.cos(az);
    const wph = R() * 6.28, wamp = 0.04 + R() * 0.1, wfr = 2 + R() * 3, thick = 0.008 + R() * 0.008, b0 = 0.05 + R() * 0.17;
    const P = [];
    for (let i = 0; i <= segs; i++) {
      const t = i / segs, up = Math.sin(Math.min(1, t * 2.2) * Math.PI / 2), wv = Math.sin(t * wfr + wph) * wamp * t;
      P.push(collide([
        root[0] + nn[0] * arch * up + hx * flare * t * t + sgn * 0.5 * fr * Math.pow(t, 1.4) - hz * wv,
        root[1] + nn[1] * arch * up - L * Math.pow(t, 1.25),
        root[2] + nn[2] * arch * up + hz * flare * t * t + hx * wv,
      ], sgn));
    }
    for (let i = 0; i <= segs; i++) {
      const a = P[Math.max(0, i - 1)], b = P[Math.min(segs, i + 1)];
      let T = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]; const tl = Math.hypot(...T) || 1; T = T.map((v) => v / tl);
      let N = [T[1] * 1 - T[2] * 0, T[2] * 0 - T[0] * 1, 0]; // cross(T, z)
      let nl2 = Math.hypot(...N); if (nl2 < 1e-4) { N = [1, 0, 0]; nl2 = 1; } N = N.map((v) => v / nl2);
      const B = [T[1] * N[2] - T[2] * N[1], T[2] * N[0] - T[0] * N[2], T[0] * N[1] - T[1] * N[0]];
      const t = i / segs, rad = thick * Math.pow(1 - t, 0.7) + 0.0012, c = b0 * (0.5 + 0.85 * t);
      for (let j = 0; j < RAD; j++) {
        const an = (j / RAD) * Math.PI * 2, dc = [N[0] * Math.cos(an) + B[0] * Math.sin(an), N[1] * Math.cos(an) + B[1] * Math.sin(an), N[2] * Math.cos(an) + B[2] * Math.sin(an)];
        const q = P[i]; pos.push(q[0] + dc[0] * rad, q[1] + dc[1] * rad, q[2] + dc[2] * rad); nor.push(dc[0], dc[1], dc[2]); colr.push(c * 0.9, c * 0.95, c * 1.1);
      }
    }
    for (let i = 0; i < segs; i++) for (let j = 0; j < RAD; j++) {
      const a = base + i * RAD + j, b = base + i * RAD + ((j + 1) % RAD), c2 = a + RAD, d2 = b + RAD;
      idx.push(a, c2, b, b, c2, d2);
    }
    base += (segs + 1) * RAD;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(colr, 3));
  g.setIndex(idx);
  return g;
}

/* ---------- small helpers ---------- */
function glowTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 128; const g = c.getContext('2d'), gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  gr.addColorStop(0, 'rgba(255,90,90,1)'); gr.addColorStop(0.25, 'rgba(255,30,50,.6)'); gr.addColorStop(1, 'rgba(255,0,30,0)'); g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}

const PIVOT = new THREE.Vector3(0, 0.0, -0.25);   // jaw hinge

export default function Skull3D({ levelRef, rawRef, speaking, onTap, lite = false, label }) {
  const mountRef = useRef(null);
  const speakRef = useRef(false);
  useEffect(() => { speakRef.current = speaking; }, [speaking]);

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return undefined;
    let raf = 0, visible = true;
    const renderer = new THREE.WebGLRenderer({ antialias: !lite, powerPreference: 'high-performance', alpha: true });
    renderer.setClearColor(0x000000, 0);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, lite ? 1.5 : 2));
    renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.0;
    mount.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 50);
    camera.position.set(0, 0.02, lite ? 5.0 : 5.1);
    const pm = new THREE.PMREMGenerator(renderer), envTex = pm.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex; scene.environmentIntensity = 0.28;

    scene.add(new THREE.AmbientLight(0x221a20, 1.1));
    const key = new THREE.DirectionalLight(0xfff1e0, 2.5); key.position.set(1.5, 2, 3.5); scene.add(key);
    const fill = new THREE.DirectionalLight(0x6a7cff, 0.45); fill.position.set(-3, 0.5, 2); scene.add(fill);
    const rimL = new THREE.PointLight(0xff1030, 10, 9); rimL.position.set(-2.2, 0.6, 0.8); scene.add(rimL);
    const rimR = new THREE.PointLight(0xff3050, 8, 9); rimR.position.set(2.2, 0.2, 0.8); scene.add(rimR);
    
    const head = new THREE.Group(); scene.add(head);
    const model = new THREE.Group(); model.position.y = -0.04; head.add(model);
    const own = [];
    const tex = boneTextures(lite ? 512 : 1024, lite ? 256 : 512); own.push(tex.map, tex.bump);

    // ----- cranium + face -----
    const boneV = new THREE.MeshStandardMaterial({ map: tex.map, bumpMap: tex.bump, bumpScale: 2.2, vertexColors: true, roughness: 0.66, metalness: 0.02 });
    const bone = new THREE.MeshStandardMaterial({ map: tex.map, bumpMap: tex.bump, bumpScale: 1.4, roughness: 0.62, metalness: 0.02, color: 0xf2e4cf });
    const skull = new THREE.Mesh(buildSkull(lite ? 84 : 132), boneV); model.add(skull);

    // dark mouth cavity so an open mouth is black, not see-through
    const cavity = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), new THREE.MeshBasicMaterial({ color: 0x050102 }));
    cavity.scale.set(0.46, 0.2, 0.42); cavity.position.set(0, -0.7, 0.28); model.add(cavity);

    // ----- eyes: glowing embers deep in the sockets -----
    const glowT = glowTexture(); own.push(glowT);
    const orbs = [], sprites = [];
    [-1, 1].forEach((s) => {
      const orb = new THREE.Mesh(new THREE.SphereGeometry(0.04, 16, 12), new THREE.MeshBasicMaterial({ color: 0xff2a38, toneMapped: false }));
      orb.position.set(s * EYE.x, EYE.y - 0.01, 0.22); model.add(orb); orbs.push(orb);
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowT, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0.8 }));
      sp.position.copy(orb.position); sp.position.z += 0.04; sp.scale.setScalar(0.3); model.add(sp); sprites.push(sp);
    });
    

    // ----- teeth + upper jaw block -----
    const tmats = [0xd4bc8c, 0xc7ac7c, 0xdcc89a, 0xb99c6c].map((c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.5, metalness: 0.02 }));
    const teethGeo = new Map();
    const tgeo = (w, h, d) => { const k = [w, h, d].join(); if (!teethGeo.has(k)) teethGeo.set(k, new RoundedBoxGeometry(w, h, d, 3, Math.min(w, d) * 0.34)); return teethGeo.get(k); };
    // teeth sit on an elliptical arch (centre zc, half-width rx, depth rz); each tooth turns to face outward along the curve
    const arch = (x, rx, rz, zc) => zc + rz * Math.sqrt(Math.max(0, 1 - (x / rx) * (x / rx)));
    const addTeeth = (parent, offset, y, rx, rz, zc, n, lowRow) => {
      for (let i = 0; i < n; i++) {
        const x = (i - (n - 1) / 2) * 0.087, mid = 1 - Math.abs(x) / 0.5, w = 0.078 + 0.026 * mid, h = (lowRow ? 0.105 : 0.12) + 0.045 * mid;
        const m = new THREE.Mesh(tgeo(w, h, 0.075), tmats[(i * 7 + (lowRow ? 1 : 0)) % 4]), z = arch(x, rx, rz, zc);
        m.position.set(x - offset.x, y - offset.y, z - offset.z); m.rotation.y = Math.atan((arch(x + 0.01, rx, rz, zc) - arch(x - 0.01, rx, rz, zc)) / -0.02);
        m.rotation.z = (((i * 13) % 5) - 2) * 0.012; parent.add(m);
      }
    };
    const zero = new THREE.Vector3();
    const maxilla = new THREE.Mesh(new THREE.SphereGeometry(1, 40, 28), bone); maxilla.scale.set(0.46, 0.1, 0.26); maxilla.position.set(0, -0.55, 0.5); model.add(maxilla);
    addTeeth(model, zero, -0.6, 0.5, 0.3, 0.46, 10, false);

    [-1, 1].forEach((sd) => {
      const zyg = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3([new THREE.Vector3(sd * 0.56, -0.12, 0.42), new THREE.Vector3(sd * 0.7, -0.08, 0.1), new THREE.Vector3(sd * 0.7, 0.0, -0.18)]), 24, 0.042, 8), bone); model.add(zyg);
      const tmp = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 18), bone); tmp.scale.set(0.2, 0.3, 0.3); tmp.position.set(sd * 0.6, -0.1, -0.2); model.add(tmp);
    });

    // ----- mandible: its own object hinged at the ears so it can open -----
    const jaw = new THREE.Group(); jaw.position.copy(PIVOT); model.add(jaw);
    const jp = [[-0.55, 0.05, -0.25], [-0.56, -0.38, -0.22], [-0.54, -0.78, -0.1], [-0.42, -0.98, 0.14], [-0.25, -1.02, 0.42], [0, -1.03, 0.58], [0.25, -1.02, 0.42], [0.42, -0.98, 0.14], [0.54, -0.78, -0.1], [0.56, -0.38, -0.22], [0.55, 0.05, -0.25]];
    const jg = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(jp.map((q) => new THREE.Vector3(...q))), 120, 0.075, 10); jg.translate(-PIVOT.x, -PIVOT.y, -PIVOT.z);
    jaw.add(new THREE.Mesh(jg, bone));
    const body = new THREE.Mesh(new THREE.SphereGeometry(1, 40, 28), bone); body.scale.set(0.46, 0.17, 0.3); body.position.set(0, -0.85 - PIVOT.y, 0.42 - PIVOT.z); jaw.add(body);
    const chin = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 14), bone); chin.scale.set(0.2, 0.1, 0.12); chin.position.set(0, -1.02 - PIVOT.y, 0.6 - PIVOT.z); jaw.add(chin);
    [-1, 1].forEach((sd) => { const ram = new THREE.Mesh(new RoundedBoxGeometry(0.05, 0.7, 0.36, 3, 0.02), bone); ram.position.set(sd * 0.55 - PIVOT.x, -0.38 - PIVOT.y, -0.16 - PIVOT.z); ram.rotation.x = -0.1; jaw.add(ram); });
    addTeeth(jaw, PIVOT, -0.77, 0.47, 0.28, 0.43, 10, true);

    // ----- crown: dark metal band, thorn spikes, gems (sits on top of the hair) -----
    const metal = new THREE.MeshStandardMaterial({ color: 0x302f35, metalness: 0.92, roughness: 0.3 });
    const gemM = new THREE.MeshStandardMaterial({ color: 0x1a0a0e, metalness: 0.2, roughness: 0.1, emissive: 0x4a0010, emissiveIntensity: 0.7 });
    const crown = new THREE.Group(); crown.position.set(0, 0.8, -0.02); crown.rotation.x = 0.15; model.add(crown);
    const CR = 0.8;
    const band = new THREE.Mesh(new THREE.CylinderGeometry(CR, CR - 0.06, 0.24, lite ? 48 : 72, 1, true), new THREE.MeshStandardMaterial({ color: 0x25242a, metalness: 0.9, roughness: 0.38, side: THREE.DoubleSide }));
    crown.add(band);
    [[CR, 0.12, 0.03], [CR - 0.06, -0.12, 0.03], [CR - 0.03, -0.2, 0.016]].forEach(([r, y, t]) => { const tr = new THREE.Mesh(new THREE.TorusGeometry(r, t, 8, lite ? 48 : 80), metal); tr.rotation.x = Math.PI / 2; tr.position.y = y; crown.add(tr); });
    const nSp = 13;
    for (let i = 0; i < nSp; i++) {
      const a = (i / nSp) * Math.PI * 2, tall = i % 2 ? 0.24 : 0.4 + (i % 3) * 0.06, sp = new THREE.Mesh(new THREE.ConeGeometry(0.05, tall, 6), metal);
      sp.rotation.order = 'YXZ'; sp.rotation.y = a; sp.rotation.x = 0.2 + (i % 2 ? 0.1 : 0);
      sp.position.set(Math.sin(a) * CR, 0.12 + tall / 2 - 0.01, Math.cos(a) * CR); crown.add(sp);
    }
    [[0, 0.14], [-0.34, 0.09], [0.34, 0.09], [-0.66, 0.075], [0.66, 0.075]].forEach(([a, sz]) => {
      const gem = new THREE.Mesh(new THREE.OctahedronGeometry(sz, 0), gemM); gem.scale.set(0.7, 1.15, 0.55);
      gem.rotation.y = a; gem.position.set(Math.sin(a) * (CR + 0.01), 0, Math.cos(a) * (CR + 0.01)); crown.add(gem);
    });

    // ----- hair: three clumps that sway a little differently -----
    const hairM = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.62, metalness: 0.05, envMapIntensity: 0.35, side: THREE.DoubleSide });
    const hairs = [];
    for (let h = 0; h < 3; h++) {
      const geo = buildHair(lite ? 100 : 270, lite ? 8 : 12, 101 + h * 37); geo.translate(0, -1, 0);
      const m = new THREE.Mesh(geo, hairM), grp = new THREE.Group(); grp.position.y = 1; grp.add(m); model.add(grp); hairs.push(grp);
    }
    // dark scalp so nothing shows through gaps between strands
    const capM = new THREE.MeshStandardMaterial({ color: 0x0b0b0d, roughness: 0.85, metalness: 0.1 });
    const capTop = new THREE.Mesh(new THREE.SphereGeometry(1.0, 40, 28, 0, Math.PI * 2, 0, 1.12), capM); capTop.scale.set(0.84, 0.99, 0.94); capTop.position.y = 0.3; model.add(capTop);
    const capBack = new THREE.Mesh(new THREE.SphereGeometry(1.0, 40, 28, Math.PI, Math.PI, 0, 1.95), capM); capBack.scale.set(0.84, 0.99, 0.94); capBack.position.set(0, 0.3, -0.02); model.add(capBack);

    // ----- embers -----
    const EM = lite ? 30 : 80, ep = new Float32Array(EM * 3), es = new Float32Array(EM);
    const seed = (i, y) => { ep[i * 3] = (Math.random() - 0.5) * 4; ep[i * 3 + 1] = y; ep[i * 3 + 2] = (Math.random() - 0.5) * 2 - 0.9; es[i] = 0.1 + Math.random() * 0.35; };
    for (let i = 0; i < EM; i++) seed(i, (Math.random() - 0.5) * 3.2);
    const eg = new THREE.BufferGeometry(); eg.setAttribute('position', new THREE.BufferAttribute(ep, 3));
    scene.add(new THREE.Points(eg, new THREE.PointsMaterial({ color: 0xff4a3a, size: 0.022, transparent: true, opacity: 0.45, depthWrite: false, blending: THREE.AdditiveBlending })));

    const resize = () => { const w = mount.clientWidth || 300, h = mount.clientHeight || 300; renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); };
    resize();
    const ro = new ResizeObserver(resize); ro.observe(mount);
    const io = new IntersectionObserver((e) => { visible = e[0].isIntersecting; }, { threshold: 0.01 }); io.observe(mount);
    const aim = { x: 0, y: 0 }, cur = { x: 0, y: 0 };
    const onMove = (e) => { aim.x = (e.clientX / window.innerWidth - 0.5) * 2; aim.y = (e.clientY / window.innerHeight - 0.5) * 2; };
    window.addEventListener('pointermove', onMove, { passive: true });

    const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const BASE = 0.8;
    let jawV = 0, glow = 0.35; const t0 = performance.now(), born0 = t0;
    const loop = (now) => {
      raf = requestAnimationFrame(loop);
      if (!visible || document.hidden) return;
      const t = (now - t0) / 1000, talk = speakRef.current;
      const lvl = levelRef ? levelRef.current : 0, raw = rawRef ? rawRef.current : 0;
      jawV += (lvl - jawV) * 0.5;
      jaw.rotation.x = jawV * 0.36;                                   // mandible swings open on its hinge
      glow += ((talk ? 1 + Math.min(1, raw * 6) * 1.5 : 0.4 + Math.sin(t * 1.6) * 0.1) - glow) * 0.12;
      orbs.forEach((o) => o.scale.setScalar(1 + glow * 0.35)); sprites.forEach((s) => { s.material.opacity = 0.25 + Math.min(1, glow * 0.5) * 0.45; s.scale.setScalar(0.22 + glow * 0.08); });
      rimL.intensity = 2.2 + glow * 4.5 + Math.sin(t * 2.3) * 0.6; rimR.intensity = 1.6 + glow * 3.5;
      cur.x += (aim.x - cur.x) * 0.06; cur.y += (aim.y - cur.y) * 0.06;
      const sway = reduce ? 0 : Math.sin(t * 0.7) * 0.07, shake = talk && !reduce ? Math.sin(t * 17) * 0.004 * (0.3 + raw * 5) : 0;
      head.rotation.y = cur.x * 0.5 + sway + shake; head.rotation.x = cur.y * 0.22;
      head.position.y = reduce ? 0 : Math.sin(t * 1.1) * 0.03;
      hairs.forEach((g, i) => { g.rotation.z = reduce ? 0 : Math.sin(t * 1.15 + i * 2.1) * 0.014 + (talk ? Math.sin(t * 9 + i) * raw * 0.05 : 0); g.rotation.x = reduce ? 0 : Math.sin(t * 0.9 + i) * 0.01; });
      key.position.set(1.5 + cur.x * 2.2, 2 - cur.y * 1.6, 3.5);
      const born = Math.min(1, (now - born0) / 900);
      head.scale.setScalar(BASE * (0.85 + 0.15 * (1 - Math.pow(1 - born, 3))) + (talk ? raw * 0.04 : 0));
      for (let i = 0; i < EM; i++) { ep[i * 3 + 1] += es[i] * 0.012; ep[i * 3] += Math.sin(t + i) * 0.0008; if (ep[i * 3 + 1] > 1.7) seed(i, -1.6); }
      eg.attributes.position.needsUpdate = true;
      renderer.render(scene, camera);
    };
    raf = requestAnimationFrame(loop);

    return () => {
      cancelAnimationFrame(raf); ro.disconnect(); io.disconnect(); window.removeEventListener('pointermove', onMove);
      scene.traverse((o) => { o.geometry && o.geometry.dispose(); if (o.material) { (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m.dispose()); } });
      teethGeo.forEach((g) => g.dispose()); own.forEach((x) => x.dispose()); envTex.dispose(); pm.dispose(); renderer.dispose();
      if (renderer.domElement.parentNode === mount) mount.removeChild(renderer.domElement);
    };
  }, [lite, levelRef, rawRef]);

  return <div className={'skull3d' + (lite ? ' is-lite' : '')} ref={mountRef} role="button" tabIndex={0} aria-label={label} onClick={onTap}
    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onTap && onTap(); } }} />;
}
