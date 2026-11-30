import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

/*
  3D skull, built in code (no model file): signed-distance shapes -> surface-nets mesh -> baked cavity shading.
  Skull and jaw are separate meshes; the jaw hinges and follows levelRef (0..1 voice loudness), the eyes flare with rawRef.
  Geometry is built once and shared by every Skull3D on the page.
*/
const len = (x, y, z) => Math.sqrt(x * x + y * y + z * z);
const sphere = (x, y, z, cx, cy, cz, r) => len(x - cx, y - cy, z - cz) - r;
const ellip = (x, y, z, cx, cy, cz, rx, ry, rz) => (len((x - cx) / rx, (y - cy) / ry, (z - cz) / rz) - 1) * Math.min(rx, ry, rz);
const caps = (x, y, z, ax, ay, az, bx, by, bz, r) => {
  const px = x - ax, py = y - ay, pz = z - az, bax = bx - ax, bay = by - ay, baz = bz - az;
  const h = Math.max(0, Math.min(1, (px * bax + py * bay + pz * baz) / (bax * bax + bay * bay + baz * baz)));
  return len(px - bax * h, py - bay * h, pz - baz * h) - r;
};
const smin = (a, b, k) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * 0.25; };
const smax = (a, b, k) => -smin(-a, -b, k);

function skullSDF(x, y, z) {
  const ax = Math.abs(x);
  let d = ellip(x, y, z, 0, 0.28, -0.08, 0.6, 0.6, 0.72);                                  // cranium
  d = smin(d, ellip(x, y, z, 0, -0.2, 0.18, 0.46, 0.4, 0.5), 0.18);                        // face block
  d = smin(d, caps(ax, y, z, 0.42, -0.08, 0.34, 0.56, -0.02, 0.0, 0.09), 0.1);             // cheekbones
  d = smin(d, caps(ax, y, z, 0.0, 0.14, 0.6, 0.4, 0.13, 0.54, 0.075), 0.1);                // brow ridge
  d = smin(d, ellip(x, y, z, 0, -0.43, 0.42, 0.3, 0.16, 0.2), 0.1);                         // upper jaw
  d = smax(d, -ellip(ax, y, z, 0.74, 0.0, 0.3, 0.2, 0.34, 0.42), 0.12);                     // temple hollow
  d = smax(d, -sphere(ax, y, z, 0.235, 0.0, 0.6, 0.165), 0.05);                             // eye sockets
  d = smax(d, -sphere(ax, y, z, 0.235, 0.0, 0.45, 0.2), 0.05);
  d = smax(d, -ellip(x, y, z, 0, -0.21, 0.72, 0.075, 0.13, 0.2), 0.04);                     // nose hole
  d = smax(d, -ellip(x, y, z, 0, -0.1, 0.7, 0.04, 0.07, 0.12), 0.03);
  d = smax(d, -ellip(x, y, z, 0, -0.5, 0.12, 0.34, 0.2, 0.42), 0.1);                        // mouth cavity (under upper jaw)
  d = smax(d, -y - 0.72, 0.05);                                                             // flat base
  return d;
}
function jawSDF(x, y, z) {
  const ax = Math.abs(x);
  let d = caps(ax, y, z, 0.43, -0.3, -0.12, 0.43, -0.66, 0.02, 0.07);                      // ramus
  d = smin(d, caps(ax, y, z, 0.43, -0.66, 0.02, 0.22, -0.74, 0.5, 0.075), 0.08);           // body
  d = smin(d, caps(ax, y, z, 0.22, -0.74, 0.5, 0.0, -0.76, 0.6, 0.085), 0.08);             // chin
  return d;
}

// ---- surface nets ----
function meshFromSDF(f, lo, hi, n) {
  const s = n + 1, d = [(hi[0] - lo[0]) / n, (hi[1] - lo[1]) / n, (hi[2] - lo[2]) / n];
  const F = new Float32Array(s * s * s);
  const at = (i, j, k) => i + s * (j + s * k);
  for (let k = 0; k < s; k++) for (let j = 0; j < s; j++) for (let i = 0; i < s; i++) F[at(i, j, k)] = f(lo[0] + i * d[0], lo[1] + j * d[1], lo[2] + k * d[2]);
  const C = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
  const E = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
  const cell = new Int32Array(n * n * n).fill(-1), P = [];
  const ci = (i, j, k) => i + n * (j + n * k);
  for (let k = 0; k < n; k++) for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const v = C.map((c) => F[at(i + c[0], j + c[1], k + c[2])]);
    let m = 0; for (let q = 0; q < 8; q++) if (v[q] < 0) m |= 1 << q;
    if (m === 0 || m === 255) continue;
    let sx = 0, sy = 0, sz = 0, cnt = 0;
    for (const [a, b] of E) {
      if ((v[a] < 0) === (v[b] < 0)) continue;
      const t = v[a] / (v[a] - v[b]);
      sx += C[a][0] + t * (C[b][0] - C[a][0]); sy += C[a][1] + t * (C[b][1] - C[a][1]); sz += C[a][2] + t * (C[b][2] - C[a][2]); cnt++;
    }
    cell[ci(i, j, k)] = P.length / 3;
    P.push(lo[0] + (i + sx / cnt) * d[0], lo[1] + (j + sy / cnt) * d[1], lo[2] + (k + sz / cnt) * d[2]);
  }
  const idx = [];
  for (let k = 1; k < n; k++) for (let j = 1; j < n; j++) for (let i = 1; i < n; i++) {
    const a0 = F[at(i, j, k)] < 0;
    for (let ax = 0; ax < 3; ax++) {
      const o = [0, 0, 0]; o[ax] = 1;
      const a1 = F[at(i + o[0], j + o[1], k + o[2])] < 0;
      if (a0 === a1) continue;
      const b = (ax + 1) % 3, c = (ax + 2) % 3, p = [i, j, k];
      const g = (db, dc) => { const q = p.slice(); q[b] -= db; q[c] -= dc; return cell[ci(q[0], q[1], q[2])]; };
      const q = [g(0, 0), g(1, 0), g(1, 1), g(0, 1)];
      if (q.some((x) => x < 0)) continue;
      if (a0) idx.push(q[0], q[1], q[2], q[0], q[2], q[3]); else idx.push(q[0], q[2], q[1], q[0], q[3], q[2]);
    }
  }
  return { P, idx };
}

function buildGeometry(f, lo, hi, n, bone) {
  const { P, idx } = meshFromSDF(f, lo, hi, n);
  const nv = P.length / 3, N = new Float32Array(P.length), Col = new Float32Array(P.length), e = 0.012;
  for (let v = 0; v < nv; v++) {
    const x = P[v * 3], y = P[v * 3 + 1], z = P[v * 3 + 2];
    let nx = f(x + e, y, z) - f(x - e, y, z), ny = f(x, y + e, z) - f(x, y - e, z), nz = f(x, y, z + e) - f(x, y, z - e);
    const l = len(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
    N[v * 3] = nx; N[v * 3 + 1] = ny; N[v * 3 + 2] = nz;
    // cavity shading: how enclosed is this spot? crevices go dark and brown, open bone stays ivory
    const ao = Math.max(0, Math.min(1, (f(x + nx * 0.07, y + ny * 0.07, z + nz * 0.07) + f(x + nx * 0.16, y + ny * 0.16, z + nz * 0.16) * 0.5) / 0.15));
    const grain = 0.94 + 0.06 * Math.sin(x * 61 + Math.sin(y * 47) * 2) * Math.sin(z * 53 + y * 29);
    const k = Math.pow(ao, 1.6) * grain;
    Col[v * 3] = bone[0] * (0.1 + 0.9 * k); Col[v * 3 + 1] = bone[1] * (0.08 + 0.9 * k * k); Col[v * 3 + 2] = bone[2] * (0.07 + 0.8 * k * k * k);
  }
  // make sure triangles face the same way as the gradient normals
  const a = idx[0] * 3, b = idx[1] * 3, c = idx[2] * 3;
  const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
  const dot = (uy * vz - uz * vy) * N[a] + (uz * vx - ux * vz) * N[a + 1] + (ux * vy - uy * vx) * N[a + 2];
  if (dot < 0) for (let i = 0; i < idx.length; i += 3) { const t = idx[i + 1]; idx[i + 1] = idx[i + 2]; idx[i + 2] = t; }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(N, 3));
  g.setAttribute('color', new THREE.BufferAttribute(Col, 3));
  g.setIndex(idx);
  return g;
}

let geoPromise = null;
const getGeometry = () => (geoPromise ||= new Promise((res) => setTimeout(() => {
  res({
    skull: buildGeometry(skullSDF, [-0.85, -0.8, -0.85], [0.85, 0.95, 1.0], 84, [0.93, 0.89, 0.8]),
    jaw: buildGeometry(jawSDF, [-0.6, -0.85, -0.25], [0.6, -0.2, 0.75], 52, [0.9, 0.86, 0.77]),
  });
}, 30)));

function teeth(mat, upper) {
  const m = new THREE.InstancedMesh(new THREE.BoxGeometry(0.052, 0.085, 0.045), mat, 12), o = new THREE.Object3D();
  for (let i = 0; i < 12; i++) {
    const t = (i / 11 - 0.5) * 2, ang = t * 1.05;
    const r = upper ? 0.33 : 0.3, cz = upper ? 0.3 : 0.24;
    o.position.set(Math.sin(ang) * r, upper ? -0.5 : -0.71, cz + Math.cos(ang) * r * 0.78);
    o.rotation.set(0, ang, 0);
    o.scale.set(1, upper ? 1 - Math.abs(t) * 0.15 : 0.9, 1);
    o.updateMatrix(); m.setMatrixAt(i, o.matrix);
  }
  return m;
}

export default function Skull3D({ levelRef, rawRef, speaking, onTap, lite = false, label }) {
  const mountRef = useRef(null);
  const speakRef = useRef(false);
  useEffect(() => { speakRef.current = speaking; }, [speaking]);

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return undefined;
    let alive = true, raf = 0, visible = true;
    const renderer = new THREE.WebGLRenderer({ antialias: !lite, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, lite ? 1.5 : 2));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    mount.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x050205);
    scene.fog = new THREE.FogExp2(0x050205, 0.28);
    const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 50);
    camera.position.set(0, 0.05, lite ? 4.1 : 4.6);

    // lights: cold key, crimson rim from behind, warm fill from below
    scene.add(new THREE.AmbientLight(0x2a1520, 1.3));
    const key = new THREE.DirectionalLight(0xfff0e0, 2.6); key.position.set(2.2, 2.6, 3); scene.add(key);
    const rimL = new THREE.PointLight(0xff1030, 14, 9); rimL.position.set(-2.4, 0.8, -1.8); scene.add(rimL);
    const rimR = new THREE.PointLight(0xff3050, 10, 9); rimR.position.set(2.4, 0.4, -1.6); scene.add(rimR);
    const under = new THREE.PointLight(0xff5a20, 3, 6); under.position.set(0, -1.6, 1.6); scene.add(under);

    const head = new THREE.Group(); scene.add(head);
    const boneMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.62, metalness: 0.04 });
    const toothMat = new THREE.MeshStandardMaterial({ color: 0xe9e0cc, roughness: 0.45 });
    const jawPivot = new THREE.Group(); jawPivot.position.set(0, -0.3, -0.1); head.add(jawPivot);
    const jawHolder = new THREE.Group(); jawHolder.position.set(0, 0.3, 0.1); jawPivot.add(jawHolder);
    head.add(teeth(toothMat, true)); const lower = teeth(toothMat, false); jawHolder.add(lower);

    // eyes: glowing embers deep in the sockets
    const eyeMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xff1a2a) });
    const eyes = [-1, 1].map((s) => {
      const m = new THREE.Mesh(new THREE.SphereGeometry(0.075, 20, 16), eyeMat.clone());
      m.position.set(0.235 * s, 0.0, 0.5); head.add(m);
      const l = new THREE.PointLight(0xff1020, 1.2, 1.6); l.position.set(0.235 * s, 0.0, 0.58); head.add(l);
      return { m, l };
    });

    // rune ring + embers
    const ring = new THREE.Mesh(new THREE.TorusGeometry(1.45, 0.006, 8, 160), new THREE.MeshBasicMaterial({ color: 0xff2a3d }));
    ring.rotation.x = Math.PI / 2.3; ring.position.y = -0.1; scene.add(ring);
    const ring2 = new THREE.Mesh(new THREE.TorusGeometry(1.7, 0.004, 8, 160), new THREE.MeshBasicMaterial({ color: 0x8b0000 }));
    ring2.rotation.x = Math.PI / 2.1; ring2.rotation.y = 0.4; ring2.position.y = -0.1; scene.add(ring2);
    const EM = lite ? 60 : 160, ep = new Float32Array(EM * 3), es = new Float32Array(EM);
    const seed = (i, y) => { ep[i * 3] = (Math.random() - 0.5) * 4; ep[i * 3 + 1] = y; ep[i * 3 + 2] = (Math.random() - 0.5) * 3 - 0.5; es[i] = 0.1 + Math.random() * 0.35; };
    for (let i = 0; i < EM; i++) seed(i, (Math.random() - 0.5) * 3.2);
    const eg = new THREE.BufferGeometry(); eg.setAttribute('position', new THREE.BufferAttribute(ep, 3));
    const embers = new THREE.Points(eg, new THREE.PointsMaterial({ color: 0xff4a3a, size: 0.03, transparent: true, opacity: 0.85, depthWrite: false, blending: THREE.AdditiveBlending }));
    scene.add(embers);

    let composer = null, bloom = null;
    if (!lite) {
      composer = new EffectComposer(renderer);
      composer.addPass(new RenderPass(scene, camera));
      bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.55, 0.7, 0.62);
      composer.addPass(bloom); composer.addPass(new OutputPass());
    }
    const resize = () => {
      const w = mount.clientWidth || 300, h = mount.clientHeight || 300;
      renderer.setSize(w, h, false); composer && composer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix();
    };
    resize();
    const ro = new ResizeObserver(resize); ro.observe(mount);
    const io = new IntersectionObserver((e) => { visible = e[0].isIntersecting; }, { threshold: 0.01 }); io.observe(mount);

    // pointer parallax: the skull watches the cursor / finger
    const aim = { x: 0, y: 0 }, cur = { x: 0, y: 0 };
    const onMove = (e) => { aim.x = (e.clientX / window.innerWidth - 0.5) * 2; aim.y = (e.clientY / window.innerHeight - 0.5) * 2; };
    window.addEventListener('pointermove', onMove, { passive: true });

    getGeometry().then(({ skull, jaw }) => {
      if (!alive) return;
      head.add(new THREE.Mesh(skull, boneMat));
      jawHolder.add(new THREE.Mesh(jaw, boneMat));
      head.userData.ready = performance.now();
    });

    const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let jawV = 0, glow = 0.35, t0 = performance.now();
    const loop = (now) => {
      raf = requestAnimationFrame(loop);
      if (!visible || document.hidden) return;
      const t = (now - t0) / 1000, talk = speakRef.current;
      const lvl = levelRef ? levelRef.current : 0, raw = rawRef ? rawRef.current : 0;
      jawV += (lvl - jawV) * 0.45;
      jawPivot.rotation.x = jawV * 0.34;
      glow += ((talk ? 1.0 + Math.min(1, raw * 6) * 1.6 : 0.45 + Math.sin(t * 1.6) * 0.1) - glow) * 0.12;
      eyes.forEach((e) => { e.m.scale.setScalar(0.85 + glow * 0.45); e.m.material.color.setRGB(1, 0.1 + glow * 0.08, 0.14 + glow * 0.06); e.l.intensity = 0.8 + glow * 2.2; });
      bloom && (bloom.strength = 0.5 + glow * 0.35);
      rimL.intensity = 12 + glow * 8 + Math.sin(t * 2.3) * 2; rimR.intensity = 9 + glow * 6;
      cur.x += (aim.x - cur.x) * 0.06; cur.y += (aim.y - cur.y) * 0.06;
      const sway = reduce ? 0 : Math.sin(t * 0.7) * 0.08, shake = talk && !reduce ? Math.sin(t * 17) * 0.006 * (0.3 + raw * 5) : 0;
      head.rotation.y = cur.x * 0.5 + sway + shake; head.rotation.x = cur.y * 0.25 + jawV * -0.04;
      head.position.y = reduce ? 0 : Math.sin(t * 1.1) * 0.035;
      const born = head.userData.ready ? Math.min(1, (now - head.userData.ready) / 900) : 0;   // fade-in once the mesh exists
      head.scale.setScalar(0.6 + 0.4 * (1 - Math.pow(1 - born, 3))); head.visible = born > 0;
      ring.rotation.z = t * 0.25; ring2.rotation.z = -t * 0.15;
      ring.material.color.setRGB(1, 0.16, 0.24).multiplyScalar(0.5 + glow * 0.5);
      for (let i = 0; i < EM; i++) { ep[i * 3 + 1] += es[i] * 0.012; ep[i * 3] += Math.sin(t + i) * 0.0008; if (ep[i * 3 + 1] > 1.7) seed(i, -1.6); }
      eg.attributes.position.needsUpdate = true;
      composer ? composer.render() : renderer.render(scene, camera);
    };
    raf = requestAnimationFrame(loop);

    return () => {
      alive = false; cancelAnimationFrame(raf); ro.disconnect(); io.disconnect();
      window.removeEventListener('pointermove', onMove);
      scene.traverse((o) => { if (o.material && o.material !== boneMat && o.material.dispose) o.material.dispose(); });   // skull/jaw geometry stays cached
      renderer.dispose(); composer && composer.dispose();
      if (renderer.domElement.parentNode === mount) mount.removeChild(renderer.domElement);
    };
  }, [lite, levelRef, rawRef]);

  return <div className={'skull3d' + (lite ? ' is-lite' : '')} ref={mountRef} role="button" tabIndex={0} aria-label={label} onClick={onTap}
    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onTap && onTap(); } }} />;
}
