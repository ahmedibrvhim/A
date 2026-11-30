import { useEffect, useRef } from 'react';
import * as THREE from 'three';

/*
  YOUR skull in 3D. The artwork (/skull-base.png + the mouth frames in /skull-mouth.png) becomes real geometry:
  a depth map is derived from the picture itself (face dome, sunken sockets/nose, raised crown + hair strands),
  then used for displacement + a normal map, so lights glide over the bone and the head turns with true parallax.
  The jaw/mouth is a second 3D layer that swaps your 6 mouth frames from the audio volume (levelRef) and drops a little.
  Eyes glow with the voice (rawRef).
*/
const sstep = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const S = 512, FRAMES = 6, FX = 170, FY = 376, FW = 200, FH = 136;
const loadImg = (src) => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });

function blur(a, w, h, r) {
  const t = new Float32Array(a.length);
  for (let p = 0; p < 2; p++) {
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let s = 0, n = 0; for (let k = -r; k <= r; k++) { const xx = x + k; if (xx >= 0 && xx < w) { s += a[y * w + xx]; n++; } } t[y * w + x] = s / n; }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let s = 0, n = 0; for (let k = -r; k <= r; k++) { const yy = y + k; if (yy >= 0 && yy < h) { s += t[yy * w + x]; n++; } } a[y * w + x] = s / n; }
  }
  return a;
}

let mapsPromise = null;
const getAssets = () => (mapsPromise ||= Promise.all([loadImg('/skull-base.png'), loadImg('/skull-mouth.png')]).then(([base, mouth]) => {
  // 1) composite base + closed mouth, so the depth reflects teeth and chin too
  // 0) cut-out: remove the round badge (rim + black disc) so only hair, crown and skull remain, with soft edges
  const bc = document.createElement('canvas'); bc.width = bc.height = S;
  const bg = bc.getContext('2d', { willReadFrequently: true }); bg.drawImage(base, 0, 0, S, S);
  const bd = bg.getImageData(0, 0, S, S), q = bd.data;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const i = (y * S + x) * 4, l = (0.3 * q[i] + 0.59 * q[i + 1] + 0.11 * q[i + 2]) / 255;
    const r = Math.hypot(x - 256, y - 256) / 256, fade = 1 - sstep(0.8, 0.96, r);
    const fx = (x - 262) / 125, fy = (y - 345) / 150, inFace = 1 - sstep(0.85, 1.15, fx * fx + fy * fy);   // skull face stays fully solid
    q[i + 3] = q[i + 3] * fade * Math.max(inFace, sstep(0.03, 0.13, l));
  }
  bg.putImageData(bd, 0, 0);
  const c = document.createElement('canvas'); c.width = c.height = S;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(bc, 0, 0); g.drawImage(mouth, 0, 0, FW, FH, FX, FY, FW, FH);
  const px = g.getImageData(0, 0, S, S).data, H = new Float32Array(S * S);
  // 2) height from the picture: soft badge dome + face dome (dark sockets/nose sink) + brightness detail
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const i = y * S + x, a = px[i * 4 + 3] / 255, l = (0.3 * px[i * 4] + 0.59 * px[i * 4 + 1] + 0.11 * px[i * 4 + 2]) / 255;
    const bx = (x - 256) / 250, by = (y - 256) / 250, b = Math.max(0, 1 - bx * bx - by * by);
    const fx = (x - 262) / 118, fy = (y - 345) / 145, f = Math.max(0, 1 - fx * fx - fy * fy);
    const cr = Math.exp(-Math.pow((y - 150) / 55, 2)) * Math.max(0, 1 - Math.pow((x - 256) / 165, 2));   // crown band
    H[i] = a * (0.18 * b + 0.22 * Math.pow(l, 0.8) + 0.6 * Math.pow(f, 0.7) * (0.25 + 0.75 * Math.pow(l, 0.7)) + 0.16 * cr * l);
  }
  blur(H, S, S, 2);
  let mx = 0; for (const v of H) mx = Math.max(mx, v); for (let i = 0; i < H.length; i++) H[i] /= mx || 1;
  // 3) displacement map + normal map
  const dc = document.createElement('canvas'); dc.width = dc.height = S;
  const nc = document.createElement('canvas'); nc.width = nc.height = S;
  const dg = dc.getContext('2d'), ng = nc.getContext('2d'), di = dg.createImageData(S, S), ni = ng.createImageData(S, S);
  const at = (x, y) => H[Math.max(0, Math.min(S - 1, y)) * S + Math.max(0, Math.min(S - 1, x))];
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const i = (y * S + x) * 4, v = H[y * S + x] * 255;
    di.data[i] = di.data[i + 1] = di.data[i + 2] = v; di.data[i + 3] = 255;
    let nx = -(at(x + 1, y) - at(x - 1, y)) * 7, ny = (at(x, y + 1) - at(x, y - 1)) * 7, nz = 1;
    const l = Math.sqrt(nx * nx + ny * ny + 1); nx /= l; ny /= l; nz /= l;
    ni.data[i] = (nx * 0.5 + 0.5) * 255; ni.data[i + 1] = (ny * 0.5 + 0.5) * 255; ni.data[i + 2] = (nz * 0.5 + 0.5) * 255; ni.data[i + 3] = 255;
  }
  dg.putImageData(di, 0, 0); ng.putImageData(ni, 0, 0);
  return { base: bc, mouth, dc, nc };
}));

export default function Skull3D({ levelRef, rawRef, speaking, onTap, lite = false, label }) {
  const mountRef = useRef(null);
  const speakRef = useRef(false);
  useEffect(() => { speakRef.current = speaking; }, [speaking]);

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return undefined;
    let alive = true, raf = 0, visible = true;
    const renderer = new THREE.WebGLRenderer({ antialias: !lite, powerPreference: 'high-performance', alpha: true });
    renderer.setClearColor(0x000000, 0);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, lite ? 1.5 : 2));
    renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.1;
    mount.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 50);
    camera.position.set(0, 0, lite ? 4.1 : 4.2);

    scene.add(new THREE.AmbientLight(0x3a2028, 1.6));
    const key = new THREE.DirectionalLight(0xfff1e0, 2.8); key.position.set(1.5, 2, 3.5); scene.add(key);   // glides over the relief with the pointer
    const rimL = new THREE.PointLight(0xff1030, 10, 8); rimL.position.set(-2.2, 0.6, 0.8); scene.add(rimL);
    const rimR = new THREE.PointLight(0xff3050, 8, 8); rimR.position.set(2.2, 0.2, 0.8); scene.add(rimR);

    const head = new THREE.Group(); head.visible = false; scene.add(head);
    const seg = lite ? 110 : 200, disp = 0.34;
    const ownTex = [];

    // faint embers
    const EM = lite ? 30 : 80, ep = new Float32Array(EM * 3), es = new Float32Array(EM);
    const seed = (i, y) => { ep[i * 3] = (Math.random() - 0.5) * 4; ep[i * 3 + 1] = y; ep[i * 3 + 2] = (Math.random() - 0.5) * 2 - 0.6; es[i] = 0.1 + Math.random() * 0.35; };
    for (let i = 0; i < EM; i++) seed(i, (Math.random() - 0.5) * 3.2);
    const eg = new THREE.BufferGeometry(); eg.setAttribute('position', new THREE.BufferAttribute(ep, 3));
    scene.add(new THREE.Points(eg, new THREE.PointsMaterial({ color: 0xff4a3a, size: 0.022, transparent: true, opacity: 0.45, depthWrite: false, blending: THREE.AdditiveBlending })));

    let mouthTex = null;
    getAssets().then(({ base, mouth, dc, nc }) => {
      if (!alive) return;
      const map = new THREE.CanvasTexture(base); map.colorSpace = THREE.SRGBColorSpace; map.anisotropy = 4; map.needsUpdate = true;
      const dm = new THREE.CanvasTexture(dc), nm = new THREE.CanvasTexture(nc);
      ownTex.push(map, dm, nm);
      // body: hair, crown, skull, from the base picture
      const body = new THREE.Mesh(new THREE.PlaneGeometry(2, 2, seg, seg), new THREE.MeshStandardMaterial({
        map, normalMap: nm, normalScale: new THREE.Vector2(1.3, 1.3), displacementMap: dm, displacementScale: disp, transparent: true, alphaTest: 0.04, roughness: 0.72, metalness: 0.08, side: THREE.DoubleSide }));
      head.add(body);
      // mouth: your 6 frames on their own 3D layer; depth is sampled from the same depth map (second UV set)
      mouthTex = new THREE.Texture(mouth); mouthTex.colorSpace = THREE.SRGBColorSpace; mouthTex.generateMipmaps = false;
      mouthTex.minFilter = THREE.LinearFilter; mouthTex.needsUpdate = true; ownTex.push(mouthTex);
      const dm2 = dm.clone(), nm2 = nm.clone(); dm2.channel = 1; nm2.channel = 1; dm2.needsUpdate = nm2.needsUpdate = true; ownTex.push(dm2, nm2);
      const mg = new THREE.PlaneGeometry(FW / S * 2, FH / S * 2, 60, 40), uv = mg.attributes.uv, uv1 = new Float32Array(uv.count * 2);
      for (let i = 0; i < uv.count; i++) { const a = uv.getX(i), b = uv.getY(i); uv1[i * 2] = (FX + FW * a) / S; uv1[i * 2 + 1] = 1 - (FY + FH * (1 - b)) / S; }
      mg.setAttribute('uv1', new THREE.BufferAttribute(uv1, 2));
      const mouthMesh = new THREE.Mesh(mg, new THREE.MeshStandardMaterial({
        map: mouthTex, normalMap: nm2, normalScale: new THREE.Vector2(1.3, 1.3), displacementMap: dm2, displacementScale: disp, transparent: true, alphaTest: 0.05, roughness: 0.7, metalness: 0.05, side: THREE.DoubleSide }));
      mouthMesh.renderOrder = 2;
      mouthMesh.position.set(((FX + FW / 2) - 256) / 256, -((FY + FH / 2) - 256) / 256, 0.02);
      mouthMesh.userData.y0 = mouthMesh.position.y; head.add(mouthMesh); head.userData.mouth = mouthMesh;
      mouthTex.repeat.set((FW - 1) / (FW * FRAMES), 1); mouthTex.offset.set(0.5 / (FW * FRAMES), 0);
      head.userData.ready = performance.now();
    }).catch((e) => console.error('skull assets', e));

    const composer = null;
    const resize = () => { const w = mount.clientWidth || 300, h = mount.clientHeight || 300; renderer.setSize(w, h, false); composer && composer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix(); };
    resize();
    const ro = new ResizeObserver(resize); ro.observe(mount);
    const io = new IntersectionObserver((e) => { visible = e[0].isIntersecting; }, { threshold: 0.01 }); io.observe(mount);
    const aim = { x: 0, y: 0 }, cur = { x: 0, y: 0 };
    const onMove = (e) => { aim.x = (e.clientX / window.innerWidth - 0.5) * 2; aim.y = (e.clientY / window.innerHeight - 0.5) * 2; };
    window.addEventListener('pointermove', onMove, { passive: true });

    const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let jawV = 0, glow = 0.35, frame = -1; const t0 = performance.now();
    const loop = (now) => {
      raf = requestAnimationFrame(loop);
      if (!visible || document.hidden) return;
      const t = (now - t0) / 1000, talk = speakRef.current;
      const lvl = levelRef ? levelRef.current : 0, raw = rawRef ? rawRef.current : 0;
      jawV += (lvl - jawV) * 0.5;
      const mouth = head.userData.mouth;
      if (mouth && mouthTex) {
        const k = Math.max(0, Math.min(FRAMES - 1, Math.round(jawV * (FRAMES - 1))));
        if (k !== frame) { frame = k; mouthTex.offset.x = (k * FW + 0.5) / (FW * FRAMES); }
        mouth.position.y = mouth.userData.y0 - jawV * 0.035; mouth.rotation.x = jawV * 0.05;
      }
      glow += ((talk ? 1 + Math.min(1, raw * 6) * 1.5 : 0.4 + Math.sin(t * 1.6) * 0.1) - glow) * 0.12;
      rimL.intensity = 8 + glow * 8 + Math.sin(t * 2.3) * 1.5; rimR.intensity = 6 + glow * 6;
      cur.x += (aim.x - cur.x) * 0.06; cur.y += (aim.y - cur.y) * 0.06;
      const sway = reduce ? 0 : Math.sin(t * 0.7) * 0.07, shake = talk && !reduce ? Math.sin(t * 17) * 0.004 * (0.3 + raw * 5) : 0;
      head.rotation.y = cur.x * 0.38 + sway + shake; head.rotation.x = cur.y * 0.2;
      head.position.y = reduce ? 0 : Math.sin(t * 1.1) * 0.03;
      key.position.set(1.5 + cur.x * 2.2, 2 - cur.y * 1.6, 3.5);
      const born = head.userData.ready ? Math.min(1, (now - head.userData.ready) / 900) : 0;
      head.scale.setScalar(0.85 + 0.15 * (1 - Math.pow(1 - born, 3)) + (talk ? raw * 0.05 : 0)); head.visible = born > 0;
      for (let i = 0; i < EM; i++) { ep[i * 3 + 1] += es[i] * 0.012; ep[i * 3] += Math.sin(t + i) * 0.0008; if (ep[i * 3 + 1] > 1.7) seed(i, -1.6); }
      eg.attributes.position.needsUpdate = true;
      composer ? composer.render() : renderer.render(scene, camera);
    };
    raf = requestAnimationFrame(loop);

    return () => {
      alive = false; cancelAnimationFrame(raf); ro.disconnect(); io.disconnect(); window.removeEventListener('pointermove', onMove);
      scene.traverse((o) => { o.geometry && o.geometry.dispose(); if (o.material) o.material.dispose(); });
      ownTex.forEach((x) => x.dispose()); renderer.dispose(); composer && composer.dispose();
      if (renderer.domElement.parentNode === mount) mount.removeChild(renderer.domElement);
    };
  }, [lite, levelRef, rawRef]);

  return <div className={'skull3d' + (lite ? ' is-lite' : '')} ref={mountRef} role="button" tabIndex={0} aria-label={label} onClick={onTap}
    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onTap && onTap(); } }} />;
}
