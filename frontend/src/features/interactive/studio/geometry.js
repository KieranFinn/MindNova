import * as T from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { contours } from 'd3-contour';
const $ = (q) => document.querySelector(q),
  PI = Math.PI,
  tau = 2 * PI,
  sin = Math.sin,
  cos = Math.cos,
  V = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z);
const clamp = (v, min = 0, max = 1) => Math.min(max, Math.max(min, v)),
  blend = (a, b, f) => a + (b - a) * f;
const fade = (l, r, t) => {
  const x = clamp((t - l) / (r - l));
  return x * x * (3 - 2 * x);
};
function rng(seed) {
  return () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}
const press = (id, x) => $(id).setAttribute('aria-pressed', String(x));
const setText = (el, t) => {
  if (el.textContent !== t) el.textContent = t;
};
const font = '-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif';
function group(host, x = 0, y = 0, z = 0) {
  let o = new T.Group();
  host.add(o);
  o.position.set(x, y, z);
  return o;
}
function mesh(parent, geo, mat, x = 0, y = 0, z = 0) {
  let m = new T.Mesh(geo, mat);
  parent.add(m);
  m.position.set(x, y, z);
  return m;
}
const paint = (c, s = 16) =>
  new T.MeshPhongMaterial({ color: c, shininess: s, specular: 0x2c3034, side: T.DoubleSide });
const ink = (c) => new T.MeshBasicMaterial({ color: c, side: T.DoubleSide });
const cubeG = new T.BoxGeometry(1, 1, 1),
  sphereG = new T.SphereGeometry(1, 14, 10);
function cube(host, mat, x, y, z, a, b, c) {
  const o = mesh(host, cubeG, mat, x, y, z);
  o.scale.set(a, b, c);
  return o;
}
function ellipsoid(host, mat, x, y, z, a, b, c) {
  const o = mesh(host, sphereG, mat, x, y, z);
  o.scale.set(a, b, c);
  return o;
}
function pipe(host, mat, a, b, r, N = 16) {
  const p = V(...a),
    q = V(...b),
    d = q.clone().sub(p);
  const m = mesh(host, new T.CylinderGeometry(r, r, d.length(), N), mat);
  m.position.addVectors(p, q).multiplyScalar(0.5);
  m.quaternion.setFromUnitVectors(V(0, 1, 0), d.normalize());
  return m;
}
function tube(host, mat, pts, r, N = 50) {
  const path = new T.CatmullRomCurve3(pts.map((a) => V(...a)));
  return mesh(host, new T.TubeGeometry(path, N, r, 8, false), mat);
}
function disc(host, mat, x, y, z, r, len, n = 48) {
  return pipe(host, mat, [x - len / 2, y, z], [x + len / 2, y, z], r, n);
}
function rim(host, mat, x, r, wire, y = 0, z = 0, N = 64) {
  const tor = mesh(host, new T.TorusGeometry(r, wire, 8, N), mat, x, y, z);
  tor.rotation.y = PI / 2;
  return tor;
}
function ribbon(host, mat, n, vertex) {
  const pos = [],
    index = [];
  for (let i = 0; i <= n; i++) {
    pos.push(...vertex(i / n, 0), ...vertex(i / n, 1));
    const k = 2 * i;
    if (i < n) index.push(k, k + 1, k + 2, k + 2, k + 1, k + 3);
  }
  const geo = new T.BufferGeometry();
  geo.setIndex(index);
  geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  geo.computeVertexNormals();
  return mesh(host, geo, mat);
}
function arc(host, mat, x1, x2, r1, r2, a, b, N = 42) {
  const path = (r, x, w) => [x, r * cos(w), r * sin(w)];
  for (const r of [r1, r2]) ribbon(host, mat, N, (u, v) => path(r, blend(x1, x2, v), blend(a, b, u)));
  for (const x of [x1, x2]) ribbon(host, mat, N, (u, v) => path(blend(r1, r2, v), x, blend(a, b, u)));
  for (const w of [a, b]) ribbon(host, mat, 1, (u, v) => path(blend(r1, r2, v), blend(x1, x2, u), w));
}
function batch(g) {
  g.updateWorldMatrix(true, true);
  const inv = g.matrixWorld.clone().invert(),
    byMat = new Map();
  g.traverse((m) => {
    if (!m.isMesh) return;
    const a = byMat.get(m.material) || [];
    const z = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
    z.deleteAttribute('uv');
    z.applyMatrix4(new T.Matrix4().multiplyMatrices(inv, m.matrixWorld));
    a.push(z);
    byMat.set(m.material, a);
  });
  g.clear();
  for (const [mat, list] of byMat) {
    let merged = mergeGeometries(list);
    mesh(g, merged, mat);
    list.forEach((item) => item.dispose());
  }
}
function dots(host, n, r) {
  const geometry = new T.BufferGeometry(),
    pos = new Float32Array(n * 3),
    col = new Float32Array(n * 3);
  const attr = new T.BufferAttribute(pos, 3);
  attr.setUsage(T.DynamicDrawUsage);
  geometry.setAttribute('position', attr);
  geometry.setAttribute('color', new T.BufferAttribute(col, 3));
  const can = document.createElement('canvas');
  can.width = can.height = 32;
  const ctx = can.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.beginPath();
  ctx.arc(16, 16, 14, 0, tau);
  ctx.fill();
  const material = new T.PointsMaterial({
    size: r,
    sizeAttenuation: false,
    map: new T.CanvasTexture(can),
    alphaTest: 0.4,
    vertexColors: true,
  });
  const points = new T.Points(geometry, material);
  points.frustumCulled = false;
  host.add(points);
  return {
    set: (i, x, y, z) => attr.setXYZ(i, x, y, z),
    color: (i, c) => new T.Color(c).toArray(col, i * 3),
    show: (num, scale = 1) => {
      geometry.setDrawRange(0, num);
      attr.needsUpdate = true;
      material.size = r * scale;
    },
  };
}
function gradientField(canvas, make) {
  const ctx = canvas.getContext('2d'),
    n = 38,
    values = new Float32Array(n * n),
    stops = [0.17, 0.27, 0.37, 0.47, 0.57, 0.67, 0.77, 0.87],
    iso = contours().size([n, n]).thresholds(stops),
    size = canvas.width;
  const colors = [
    '#bb5946',
    '#de724e',
    '#ef9062',
    '#eab46e',
    '#c8c493',
    '#89bfb0',
    '#64b5b3',
    '#439da6',
    '#277883',
  ];
  let last = '';
  return (i, tone) => {
    const stamp = Math.round(i * 80) + ':' + tone;
    if (last === stamp) return;
    last = stamp;
    const m = size * 0.465,
      center = size / 2;
    for (let k = 0; k < values.length; k++)
      values[k] = make((((k % n) + 0.5) / n) * 2 - 1, ((Math.floor(k / n) + 0.5) / n) * 2 - 1, i);
    ctx.clearRect(0, 0, size, size);
    ctx.save();
    ctx.translate(center, center);
    ctx.beginPath();
    ctx.arc(0, 0, m, 0, tau);
    ctx.clip();
    ctx.fillStyle = colors[0];
    ctx.fillRect(-m, -m, 2 * m, 2 * m);
    iso(values).forEach((shape, j) => {
      ctx.beginPath();
      for (const poly of shape.coordinates)
        for (const line of poly) {
          for (let k = 0; k < line.length; k++) {
            let [x, y] = line[k];
            ctx[k ? 'lineTo' : 'moveTo'](((x * 2) / n - 1) * m, ((y * 2) / n - 1) * m);
          }
          ctx.closePath();
        }
      ctx.fillStyle = colors[j + 1];
      ctx.fill('evenodd');
      ctx.strokeStyle = '#fff5';
      ctx.lineWidth = 1.3;
      ctx.stroke();
    });
    ctx.strokeStyle = '#fff4';
    ctx.lineWidth = 1.3;
    for (const r of [0.34, 0.68, 1]) {
      ctx.beginPath();
      ctx.arc(0, 0, m * r, 0, tau);
      ctx.stroke();
    }
    ctx.setLineDash([7, 5]);
    ctx.strokeStyle = '#213634bc';
    ctx.lineWidth = 2.3;
    ctx.beginPath();
    ctx.moveTo(-m, -26);
    ctx.lineTo(m, 21);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = 'bold 26px ' + font;
    ctx.fillStyle = '#112429';
    ctx.fillText('黏土侧', 0, -69);
    ctx.fillText('砂侧', 0, 65);
    ctx.restore();
  };
}

export {
  T,
  $,
  PI,
  tau,
  sin,
  cos,
  V,
  clamp,
  blend,
  fade,
  rng,
  press,
  setText,
  font,
  group,
  mesh,
  paint,
  ink,
  cube,
  ellipsoid,
  pipe,
  tube,
  disc,
  rim,
  ribbon,
  arc,
  batch,
  dots,
  gradientField,
};
