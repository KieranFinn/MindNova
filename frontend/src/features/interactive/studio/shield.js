import {
  T,
  V,
  $,
  PI,
  tau,
  sin,
  cos,
  clamp,
  blend,
  fade,
  rng,
  press,
  setText,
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
} from './geometry.js';
export function section(scene, options) {
  const pressure = Number.isFinite(options.pressure) && options.pressure > 0 ? options.pressure : 180;
  const initial = clamp(options.flow ?? 0.72);
  const rnd = rng(72445);
  const steel = paint(0x6a8288),
    edge = paint(0xc2ced0, 38),
    gold = paint(0xe0a154, 34),
    brass = paint(0xa67540),
    pale = paint(0xffd698),
    inkBlue = paint(0x21353c),
    rubber = paint(0x212927),
    turq = paint(0x36929c),
    shell = paint(0x40565a),
    black = paint(0x101818),
    sand = paint(0xd6a264),
    silt = paint(0x985737),
    sky = ink(0x67e2eb),
    lamp = ink(0xffde8a),
    danger = ink(0xff784e);
  const frame = group(scene),
    drum = group(scene, -1.07),
    rotor = group(scene),
    ground = group(scene);
  // The edge of the section is a sampled surface shared by the clay and sand.
  const left = -5.1,
    right = -1.38,
    base = -1.96,
    top = 2.04,
    back = -1.58,
    front = -0.15;
  const curve = (x) => 0.21 + 0.21 * (x + 3.3) + 0.12 * sin(1.92 * x) + 0.09 * cos(4.72 * x);
  function stratum(high) {
    const cn = document.createElement('canvas');
    cn.width = 768;
    cn.height = 416;
    const ctx = cn.getContext('2d'),
      fill = ctx.createLinearGradient(0, 0, 0, 416);
    fill.addColorStop(0, high ? '#ad6650' : '#d7ac6b');
    fill.addColorStop(1, high ? '#744132' : '#95703e');
    ctx.fillStyle = fill;
    ctx.fillRect(0, 0, 768, 416);
    for (let t = 0; t < 30; t++) {
      let y = rnd() * 425;
      ctx.beginPath();
      for (let x = 0; x < 780; x += 3) ctx.lineTo(x, y + 8 * sin(x * 0.019 + t) + 4 * sin(x * 0.044) + x * 0.012);
      ctx.strokeStyle = t % 2 ? '#43211526' : '#ffe0b02a';
      ctx.lineWidth = rnd() * 6;
      ctx.stroke();
    }
    for (let j = 0; j < 11500; j++) {
      const x = rnd() * 768,
        y = rnd() * 416,
        k = rnd();
      ctx.fillStyle = k < 0.38 ? '#3b190f45' : k < 0.76 ? '#ffe5ae62' : '#70311148';
      ctx.fillRect(x, y, high ? 3 + 9 * rnd() : 0.8 + 3 * rnd(), high ? 0.3 + 1 * rnd() : 0.4 + 2.4 * rnd());
    }
    const texture = new T.CanvasTexture(cn);
    texture.colorSpace = T.SRGBColorSpace;
    texture.anisotropy = 4;
    const surface = paint(0xffffff, 1);
    surface.map = texture;
    surface.specular.setHex(0x060403);
    const a = high ? 0x8c503a : 0xbb8a58,
      m = paint(a, 3);
    const geom = new T.PlaneGeometry(1, 1, 96, 1),
      pos = geom.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = blend(left, right, pos.getX(i) + 0.5),
        h = curve(x);
      pos.setXYZ(i, x, pos.getY(i) > 0 ? (high ? top : h) : high ? h : base, front);
    }
    geom.computeVertexNormals();
    mesh(ground, geom, surface);
    ribbon(ground, m, 96, (u, v) => {
      let x = blend(left, right, u);
      return [x, blend(curve(x), high ? top : base, v), back];
    });
    for (const x of [left, right])
      ribbon(ground, m, 1, (u, v) => [x, blend(curve(x), high ? top : base, u), blend(back, front, v)]);
    ribbon(ground, m, 32, (u, v) => [blend(left, right, u), high ? top : base, blend(back, front, v)]);
    if (high)
      for (let k = 0; k < 12; k++)
        ribbon(ground, paint(k % 2 ? 0x91503b : 0x965540, 2), 1, (u, v) => [
          blend(left, right, u),
          top + 0.006,
          blend(back, front, (k + v) / 12),
        ]);
  }
  stratum(true);
  stratum(false);
  const contact = Array.from({ length: 44 }, (_, i) => {
    const x = blend(left, right, i / 43);
    return [x, curve(x), front + 0.01];
  });
  tube(frame, paint(0xffce86), contact, 0.018);
  for (let i = 0; i < 76; i++) {
    let x = blend(left + 0.05, right - 0.04, rnd()),
      y = base + 0.13 + rnd() * (curve(x) - base - 0.24),
      r = 0.015 + 0.034 * rnd();
    ellipsoid(frame, i % 3 ? sand : brass, x, y, front + 0.008, r * 1.35, r, 0.016);
  }
  // Radial cutters, openings, blade edges, fasteners and the rotating tool carrier.
  for (const [r0, r1, x, l, mat] of [
    [1.43, 1.69, 0, 0.27, steel],
    [1.59, 1.68, -0.147, 0.03, gold],
    [0.39, 0.5, 0, 0.32, gold],
    [0.98, 1.05, -0.07, 0.13, steel],
  ]) {
    arc(drum, mat, x - l / 2, x + l / 2, r0, r1, 0, tau, 64);
  }
  rim(drum, edge, -0.14, 1.44, 0.028);
  rim(drum, edge, 0.14, 1.65, 0.035);
  disc(drum, inkBlue, 0, 0, 0, 0.38, 0.44);
  disc(drum, edge, -0.23, 0, 0, 0.27, 0.06);
  disc(drum, gold, -0.29, 0, 0, 0.17, 0.09, 8);
  for (let k = 0; k < 8; k++) {
    let arm = group(drum);
    arm.rotation.x = (k * PI) / 4;
    cube(arm, k % 2 ? gold : steel, 0, 0.955, 0, 0.26, 1.12, 0.205);
    cube(arm, inkBlue, -0.14, 1.01, 0, 0.05, 0.85, 0.13);
    for (let n = 0; n < 3; n++) {
      cube(arm, brass, -0.18, 0.61 + n * 0.32, 0.02, 0.12, 0.16, 0.16);
      pipe(arm, edge, [-0.255, 0.55 + n * 0.32, 0.02], [-0.255, 0.68 + n * 0.32, 0.02], 0.08, 12);
    }
    cube(arm, k % 2 ? edge : gold, -0.035, 1.686, 0.009, 0.34, 0.065, 0.21);
  }
  for (let i = 0; i < 40; i++) {
    const a = (i * tau) / 40;
    disc(drum, inkBlue, -0.16, 1.526 * cos(a), 1.526 * sin(a), 0.046, 0.04, 8);
  }
  // Near wall removed. Ribs, jacks and casing share fewer draw calls.
  const cutStart = 2.65,
    cutEnd = 6.48;
  for (const [x1, x2] of [
    [-0.87, 0.95],
    [1.01, 2.45],
    [2.51, 3.85],
  ]) {
    arc(frame, shell, x1, x2, 1.63, 1.76, cutStart, cutEnd);
    for (let x of [x1, x2]) arc(frame, edge, x - 0.027, x + 0.027, 1.56, 1.79, cutStart, cutEnd);
    for (const side of [cutStart, cutEnd]) {
      const y = 1.74 * cos(side),
        z = 1.74 * sin(side);
      pipe(frame, gold, [x1, y, z], [x2, y, z], 0.042, 8);
      for (let j = 0; j < 8; j++) {
        let xx = blend(x1 + 0.08, x2 - 0.08, j / 7);
        ellipsoid(frame, rubber, xx, y, z + 0.037, 0.027, 0.027, 0.027);
      }
    }
  }
  for (let j = 0; j < 3; j++) {
    let x = 3.88 + j * 0.38;
    for (let i = 0; i < 6; i++)
      arc(
        frame,
        j % 2 ? steel : edge,
        x,
        x + 0.35,
        1.45,
        1.74,
        cutStart + ((cutEnd - cutStart) * i) / 6 + 0.007,
        cutStart + ((cutEnd - cutStart) * (i + 1)) / 6 - 0.007,
        8
      );
  }
  for (let i = 0; i < 12; i++) {
    let a = 2.8 + i * 0.306;
    let y = 1.35 * cos(a),
      z = 1.35 * sin(a);
    pipe(frame, steel, [1.06, y, z], [3.79, y, z], 0.086);
    pipe(frame, brass, [1.32, y, z], [2.42, y, z], 0.13);
    for (const x of [1.18, 2.47, 3.67]) disc(frame, edge, x, y, z, 0.15, 0.065, 16);
  }
  for (let s of [-1, 1]) {
    let y = s * 1.24,
      z = 0.65;
    disc(frame, edge, 2.26, y, z, 0.115, 2.25);
    disc(frame, gold, 1.92, y, z, 0.172, 1.44);
    for (const x of [1.26, 1.52, 2.63, 3.56]) disc(frame, inkBlue, x, y, z, 0.195, 0.092);
    disc(frame, steel, 3.68, y, z, 0.25, 0.17);
    for (const h of [-1, 1]) pipe(frame, edge, [1.1, y + 0.19 * h, z], [3.66, y + 0.19 * h, z], 0.023, 8);
  }
  tube(
    frame,
    turq,
    [
      [1.22, 1.22, 0.6],
      [1.31, 1.02, 0.59],
      [1.9, 0.92, 0.72],
      [2.9, 0.94, 0.63],
      [3.25, 1.16, 0.54],
    ],
    0.036,
    26
  );
  tube(
    frame,
    brass,
    [
      [1.32, 1.2, 0.69],
      [1.49, 0.93, 0.93],
      [1.96, 0.84, 0.92],
      [2.7, 0.86, 0.84],
      [3.1, 1.16, 0.55],
    ],
    0.03,
    28
  );
  disc(frame, inkBlue, 1.05, 0, 0, 1.64, 0.18);
  disc(frame, steel, 0.93, 0, 0, 1.6, 0.12);
  rim(frame, edge, 0.84, 1.57, 0.085);
  disc(frame, inkBlue, 0.51, 0, 0, 0.48, 0.88);
  disc(frame, steel, 0.18, 0, 0, 0.56, 0.2);
  disc(frame, gold, -0.22, 0, 0, 0.34, 0.74);
  disc(frame, edge, -0.69, 0, 0, 0.22, 0.38);
  for (let n = 0; n < 20; n++) {
    let a = (n * tau) / 20;
    disc(frame, brass, 0.85, 1.4 * cos(a), 1.4 * sin(a), 0.052, 0.08, 6);
  }
  // Local contact patch and single diaphragm gauge.
  const probe = [0.74, 0.54, 1.06];
  disc(frame, black, 0.83, 0.54, 1.06, 0.207, 0.22);
  disc(frame, gold, 0.702, 0.54, 1.06, 0.174, 0.09);
  disc(frame, lamp, 0.64, 0.54, 1.06, 0.1, 0.057);
  tube(
    frame,
    pale,
    [
      [0.89, 0.54, 1.09],
      [1.2, 0.48, 1.09],
      [1.34, 0.42, 0.92],
      [1.31, 0.96, 0.63],
    ],
    0.022,
    18
  );
  const clay = group(scene, 0.29, 0.62, 0.92);
  const soils = [paint(0xc37448), paint(0xb56440), paint(0xdd915c)];
  for (let k = 0; k < 22; k++) {
    let rock = mesh(
      clay,
      new T.DodecahedronGeometry(0.13 + 0.16 * rnd(), 0),
      soils[k % 3],
      rnd() * 0.82 - 0.54,
      rnd() * 0.49 - 0.19,
      rnd() * 0.51 - 0.32
    );
    rock.rotation.set(rnd(), rnd(), rnd());
  }
  batch(clay);
  // Screw conveyor with rotating continuous flight and open upper channel.
  const sx = 0.57,
    sy = -0.98,
    sz = 0.84,
    tilt = 0.235,
    L = 4.23;
  const screwBase = group(frame, sx, sy, sz);
  screwBase.rotation.z = tilt;
  rotor.position.copy(screwBase.position);
  rotor.rotation.z = tilt;
  arc(screwBase, steel, 0, L, 0.216, 0.275, 2, 5.62);
  for (const x of [0.06, L - 0.12]) {
    disc(screwBase, inkBlue, x, 0, 0, 0.295, 0.15);
    rim(screwBase, gold, x, 0.298, 0.035);
  }
  pipe(rotor, edge, [0, 0, 0], [L, 0, 0], 0.05);
  ribbon(rotor, gold, 212, (u, v) => [L * u, 0.205 * v * cos(13 * tau * u), 0.205 * v * sin(13 * tau * u)]);
  const turn = group(scene);
  turn.position.copy(rotor.position);
  turn.rotation.z = tilt;
  turn.attach(rotor);
  rotor.position.set(0, 0, 0);
  rotor.rotation.set(0, 0, 0);
  for (let j = 0; j < 4; j++) disc(screwBase, edge, L + 0.036 * j, 0, 0, 0.2 - j * 0.02, 0.035, 24);
  batch(frame);
  batch(rotor);
  batch(drum);
  const returnPath = [
    [-4.95, -0.83, -0.09],
    [-3.19, -0.55, -0.07],
    [-2.1, -0.53, -0.035],
    [-1.46, -0.65, 0.13],
    [-1.03, -0.69, 1.38],
    [-0.4, -0.9, 1.3],
    [0.38, -0.88, 1.16],
    [0.76, -0.77, 1.1],
    [2.85, -0.25, 1.09],
    [4.47, 0.11, 1.05],
    [4.95, -0.16, 0.9],
    [5.05, -1.13, 0.83],
  ];
  const channels = [];
  for (let k = 0; k < 5; k++) {
    const path = returnPath.map(([x, y, z], i) => [
      x,
      y + (k - 2) * [0.49, 0.38, 0.27, 0.17, 0.09, 0.081, 0.07, 0.03, 0.022, 0.019, 0.05, 0.074][i],
      z + 0.012 * k,
    ]);
    const spline = new T.CatmullRomCurve3(path.map((p) => V(...p)));
    const mat = new T.MeshBasicMaterial({ color: 0x56d8e7, transparent: true, opacity: 0.3, depthWrite: false });
    const hose = mesh(
      scene,
      new T.TubeGeometry(new T.CatmullRomCurve3(path.slice(0, 8).map((p) => V(...p))), 55, 0.021, 6, false),
      mat
    );
    channels.push({ hose, spline });
  }
  const pore = group(scene, -1.88, -0.53, -0.12);
  const scallop = new T.Shape();
  for (let i = 0; i <= 56; i++) {
    let a = (i / 56) * tau,
      r = 1 + 0.056 * sin(a * 7) + 0.09 * cos(a * 3);
    let x = 0.56 * r * cos(a),
      y = 0.42 * r * sin(a);
    i ? scallop.lineTo(x, y) : scallop.moveTo(x, y);
  }
  const holeGeo = new T.ShapeGeometry(scallop);
  const edgeHole = mesh(pore, holeGeo, danger);
  const center = mesh(pore, holeGeo, ink(0x4a2418), 0, 0, 0.013);
  center.scale.setScalar(0.89);

  const count = 260,
    grains = dots(scene, count, 4.3),
    offsets = [];
  for (let i = 0; i < count; i++) {
    grains.color(i, [0x74e6f2, 0x45bfdc, 0x9ff7f2, 0xffc379, 0xe79949][(i >> 1) % 5]);
    offsets.push([rnd(), rnd() - 0.5, rnd() - 0.5]);
  }
  const arrows = [];
  for (let j = 0; j < 4; j++) {
    const posY = -0.27 - j * 0.26;
    let g = group(scene, -0.17, posY, 1.49);
    pipe(g, sky, [0, 0, 0], [-0.59, 0, 0], 0.021, 8);
    let arr = mesh(g, new T.ConeGeometry(0.079, 0.175, 9), sky, -0.66, 0, 0);
    arr.rotation.z = PI / 2;
    arrows.push(g);
  }
  const field = gradientField($('#map'), (x, y, v) => {
    const patch = Math.exp(-((x + 0.24) ** 2 / 0.39 + (y - 0.43) ** 2 / 0.26));
    return (
      0.795 +
      0.07 * sin(2.4 * x + 3 * y) +
      0.046 * cos(4 * x - 2 * y) -
      v * (0.71 * patch + 0.12 * fade(0.05, 0.33, y - 0.135 * x))
    );
  });
  let erosion = true,
    force = initial;
  const captions = [
    [
      '盾构机要顶住前方的土。压力表只量探头这一点，旁边的砂层可能没被顶住。',
      '盾构机要顶住前方的土。这里两边都顶得住，试着切换到「局部失土」。',
    ],
    [
      '黏土紧贴探头，表上仍是 180 kPa。砂层那边的红箭头短，说明顶住它的力弱。',
      '青色箭头表示砂层也被顶住了。压力表仍是 180 kPa，跟另一种情况相同。',
    ],
    [
      '蓝色的水把沙粒带进机器。沙粒越流越多，原来埋着沙粒的地方就空了。',
      '这里没有额外的水和沙粒流进机器。记住砂层的边缘，再切换到「局部失土」。',
    ],
    [
      '机器多排出了水和沙，表上却没变。要判断是否流失了土，还得看排土量和其他测点。',
      '两次的表压一样，砂层的变化却不同。还得看排土量、地下水和其他测点。',
    ],
  ];
  return {
    chapters: ['探头读数', '支护差异', '水砂流失', '排土与复核'],
    // 各段留给观察的时长不同。机械转速与输送速度按同一物理时间独立计算。
    timing: { actions: [3400, 4200, 4900, 4100].map(stepMs => ({ type: 'motion', stepMs })) },
    span: 11.65,
    minHeight: 5.29,
    shots: [
      [0, -0.14, 0.04, 0, 1, -0.47, 0.27],
      [0.28, -0.14, 0.04, 0, 1, -0.47, 0.27],
      [0.66, 0.32, 0.44, 0.84, 1.98, -0.67, 0.18],
      [0.96, 0.32, 0.44, 0.84, 1.98, -0.67, 0.18],
      [1.32, -0.97, -0.28, 0.55, 1.65, -0.41, 0.13],
      [1.93, -0.97, -0.28, 0.55, 1.65, -0.41, 0.13],
      [2.32, -1.99, -0.44, 0.22, 1.83, -0.18, 0.12],
      [2.88, -1.99, -0.44, 0.22, 1.83, -0.18, 0.12],
      [3.27, 2.38, -0.38, 0.71, 1.61, -0.26, 0.27],
      [3.54, 2.38, -0.38, 0.71, 1.61, -0.26, 0.27],
      [3.88, -0.14, 0.04, 0, 1, -0.47, 0.27],
      [4, -0.14, 0.04, 0, 1, -0.47, 0.27],
    ],
    wire(refresh) {
      $('.big').firstChild.nodeValue = String(pressure);
      $('#flow').value = String(Math.round(100 * force));
      for (const id of ['even', 'loss'])
        $('#' + id).onclick = () => {
          erosion = id === 'loss';
          press('#even', !erosion);
          press('#loss', erosion);
          $('#flow').disabled = !erosion;
          setText($('#flowVal'), erosion ? Math.round(force * 100) + '%' : '—');
          refresh();
        };
      $('#flow').oninput = (e) => {
        force = +e.target.value / 100;
        setText($('#flowVal'), e.target.value + '%');
        e.target.style.setProperty('--val', e.target.value + '%');
        refresh();
      };
      $('#flow').dispatchEvent(new Event('input'));
    },
    update(t, j, z, dark, w, seconds) {
      const q = erosion ? force : 0,
        weak = erosion ? 0.53 + 0.34 * fade(0.55, 1.72, t) + 0.1 * force : 0;
      field(weak, dark);
      drum.rotation.x = -seconds * 0.55;
      rotor.rotation.x = -seconds * 2.4;
      const compact = erosion ? 1 + 0.16 * fade(0, 0.95, t) : 0.6;
      clay.scale.set(compact, compact, 0.89 * compact);
      clay.position.x = erosion ? 0.355 : 0.065;
      const lost = fade(0.98, 2.85, t),
        a = q * (0.32 + 0.98 * lost);
      pore.scale.set(1.3 * a, a, 1);
      pore.visible = a > 0.01;
      for (let k = 0; k < 4; k++) {
        arrows[k].scale.x = 1.34 - weak * (0.8 + 0.18 * sin(0.7 * k)) + 0.035 * sin(t * 7 + k);
        for (const part of arrows[k].children) part.material = erosion ? danger : sky;
      }
      const num = Math.round(q * (132 + 128 * fade(1.15, 2.73, t)));
      for (let i = 0; i < num; i++) {
        const [s, y, d] = offsets[i],
          sub = channels[i % 5],
          f = (s + seconds * (0.08 + 0.08 * force) * (1 + 0.09 * (i % 3))) % 1;
        let p = sub.spline.getPoint(f);
        grains.set(i, p.x + 0.048 * d, p.y + y * (0.045 + 0.11 * force), p.z + d * 0.074);
      }
      grains.show(num, Math.min(1.65, z) * clamp(w / 720, 0.71, 1.13) * Math.min(devicePixelRatio || 1, 2));
      channels.forEach(({ hose }, i) => {
        hose.visible = q > 0.02;
        hose.material.opacity = (0.26 + 0.44 * q) * (i === 2 ? 1 : 0.72);
      });
      const warm = dark ? '#ffcd85' : '#824e0f',
        blue = dark ? '#89e5ed' : '#006977',
        red = dark ? '#ff9c81' : '#a23518';
      const sensor = ['隔板测点', probe, [8, -80], warm],
        face = ['旋转刀盘', [-1.17, 1.59, 0.11], [-26, -37]],
        auger = ['螺旋输送机', [3.01, -0.34, 0.9], [23, 70]];
      const land = ['含水砂层', [-3.79, -1.37, front], [-9, 34], warm],
        clayTag = ['黏土层', [-3.9, 1.15, front], [-14, -34]];
      const voidTag = [q > 0.02 ? '局部失土' : '砂层轮廓', [-1.91, -0.62, 0], [-34, 52], q > 0.02 ? red : warm];
      let labels;
      if (t < 0.52 || t > 3.75) labels = [clayTag, land, sensor, auger, w < 520 ? null : face];
      else if (j === 0)
        labels = [
          ['测点 · ' + pressure + ' kPa', probe, [28, -52], warm],
          [erosion ? '黏土团包裹探头' : '探头附近的渣土', [0.17, 0.7, 1], [-48, -30]],
          ['隔板', [0.94, -0.47, 1.29], [45, 17]],
        ];
      else if (j === 1)
        labels = [
          sensor,
          [erosion ? '支护偏弱' : '支护连续', [-0.6, -0.63, 1.46], [21, 53], erosion ? red : blue],
          ['砂侧开挖面', [-1.4, -0.39, 0.43], [-55, -46]],
        ];
      else if (j === 2)
        labels = [
          voidTag,
          [q > 0.02 ? '渗流携砂' : '无额外流失', [-3.1, -0.64, -0.08], [-34, -46], blue],
          ['土舱', [-0.45, -0.37, 1.31], [15, -65]],
        ];
      else labels = [auger, [q > 0.02 ? '水砂排出' : '常规排土', [4.68, 0.09, 0.95], [-22, -65], blue], sensor];
      let caption = captions[j][erosion ? 0 : 1];
      if (erosion && q < 0.03 && j > 1)
        caption = '关掉水流，沙粒就不再被水带走。砂层那边顶得不够稳的问题还在。';
      const personal = options.captions?.[j];
      const original = erosion && q >= 0.03 && typeof personal === 'string' ? personal.trim() : '';
      // 保留针对本题写的说明，专业表述收进原讲解。
      if (original && !/断面|传力|局部接触|渗流|复核|水固比|支护/.test(original)) caption = original;
      const look = [
        '表压正常，整面土就都被顶住了吗？',
        '看箭头，哪一边的土被顶得更稳？',
        '看砂层，水有没有把沙粒带走？',
        '看排出的土，再对照压力表',
      ][j];
      const at = [probe, [-0.6, -0.63, 1.46], voidTag[1], auger[1]][j];
      return {
        tags: labels.filter(Boolean),
        caption: { look, quiz: {
          question: '隔板上的读数没变，能单凭它判断砂层也被稳稳顶住了吗？',
          options:['能，压力处处相同','不能，还得看砂和水怎样移动'], correct:1,
          reasons:['表只测到一个位置。水仍可能从别处带走沙粒。','局部读数相同，砂层仍可能流失。切换工况，观察水和出土量。']
        }, why: caption.replaceAll('180 kPa', pressure + ' kPa'), at, original: original !== caption ? original : '' },
      };
    },
  };
}
