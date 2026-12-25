/**
 * Nova：全项目最大的一个动作，用在最长的等待上。
 * 凝聚时，微粒打着旋落向中心，核越聚越亮；绽开时，光芒、冲击波和微粒一起甩出去。
 * 只管算和画，不管什么时候放。
 */

export interface Mote { angle: number; lane: number; size: number; pace: number; phase: number; tone: number }

export interface Palette { accent: string; ink: string; spark: string; ground: string }

export type Scene = { mode: 'idle' | 'gather'; energy: number } | { mode: 'burst'; since: number };

export const BURST_SECONDS = 1.25;
const TURN = Math.PI * 2;
/** 微尘大致聚成几条旋臂，转起来像星系，不是一团均匀的雾。 */
const ARMS = 3;
/** 拖尾分几段画，越往后越淡越细。 */
const TAIL = 4;

/** 固定的种子，每次打开都是同一片星尘，不会一闪一闪地换样子。 */
function dice(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
}

export function motes(count: number, seed = 7): Mote[] {
  const next = dice(seed);
  return Array.from({ length: count }, (_, index) => ({
    angle: ((index % ARMS) / ARMS) * TURN + (next() + next() - 1) * 1.15,
    lane: 0.3 + next() * 0.7, size: 0.6 + next() ** 2 * 2.4,
    pace: 0.15 + next() * 0.17, phase: next(), tone: next(),
  }));
}

/** 光芒长短、疏密都不一样，朝右上方最长，和标志同一个样子。 */
const RAYS = (() => {
  const next = dice(41);
  return Array.from({ length: 84 }, (_, index) => {
    const angle = ((index + next() * 0.8) / 84) * TURN;
    const lean = 0.22 + 0.78 * Math.max(0, Math.cos(angle + 0.9)) ** 1.6;
    return { angle, length: lean * (0.25 + next() ** 1.7 * 0.95), beat: 1.5 + next() * 3, spread: 0.022 + next() * 0.03 };
  });
})();

export const easeOut = (t: number) => 1 - (1 - Math.min(1, Math.max(0, t))) ** 4;

/** 一粒微尘在某一刻的极坐标。凝聚时从外圈一路落到核里，落完再从外圈来。 */
export function orbit(mote: Mote, time: number, scene: Scene, core: number, rim: number) {
  if (scene.mode === 'burst') {
    const out = easeOut(scene.since / BURST_SECONDS);
    return {
      radius: core + rim * 1.5 * mote.lane * out,
      angle: mote.angle + out * 0.5,
      alpha: Math.max(0, 1 - scene.since / BURST_SECONDS),
    };
  }
  if (scene.mode === 'idle') {
    return {
      radius: core * 1.7 + (rim - core * 1.7) * mote.lane + Math.sin(time * mote.pace * 2 + mote.phase * TURN) * 5,
      angle: mote.angle + time * mote.pace * 0.4 * (1.4 - mote.lane),
      alpha: 0.35 + 0.35 * Math.sin(time * mote.pace * 4 + mote.phase * TURN),
    };
  }
  const fall = (time * mote.pace * (1 + scene.energy * 1.3) + mote.phase) % 1;
  return {
    radius: core + (rim * mote.lane - core) * (1 - fall) ** 1.5,
    angle: mote.angle + fall * (3.4 + scene.energy * 2.4) + time * 0.2,
    alpha: Math.sin(Math.PI * fall) ** 0.6,
  };
}

export function draw(
  canvas: CanvasRenderingContext2D, dust: Mote[], palette: Palette, time: number, scene: Scene, width: number, height: number,
): void {
  const [cx, cy] = [width / 2, height / 2];
  const rim = Math.hypot(width, height) / 2.3;
  const energy = scene.mode === 'burst' ? 1 : scene.energy;
  const unit = Math.min(width, height);
  const core = unit * (0.05 + 0.055 * energy) * (1 + 0.03 * Math.sin(time * 3.2));
  const since = scene.mode === 'burst' ? scene.since : 0;
  const bang = scene.mode === 'burst';
  canvas.clearRect(0, 0, width, height);
  canvas.lineCap = 'round';

  // 核背后的光。不超出画布，边上才不会有一道方方的印子
  const glow = Math.min(unit / 2, bang ? core * (4 + 9 * easeOut(since * 2.4)) : core * (3 + energy * 2.4));
  const halo = canvas.createRadialGradient(cx, cy, 0, cx, cy, glow);
  halo.addColorStop(0, palette.accent);
  halo.addColorStop(1, 'transparent');
  canvas.globalAlpha = bang ? Math.max(0, 0.8 - since * 1.5) : 0.14 + 0.3 * energy;
  canvas.fillStyle = halo;
  canvas.fillRect(0, 0, width, height);

  // 微尘：拖一条渐渐淡掉的尾巴，才有流动的方向
  const shown = scene.mode === 'gather' ? Math.ceil(dust.length * (0.45 + 0.55 * energy)) : dust.length;
  const reach = bang ? 0.05 : scene.mode === 'gather' ? 0.05 + 0.03 * energy : 0.12;
  for (const mote of dust.slice(0, shown)) {
    canvas.strokeStyle = mote.tone > 0.88 ? palette.spark : mote.tone > 0.68 ? palette.ink : palette.accent;
    let from = orbit(mote, time, scene, core, rim);
    for (let part = 1; part <= TAIL; part += 1) {
      const ago = part * reach;
      const to = orbit(mote, time - (bang ? 0 : ago), bang ? { mode: 'burst', since: Math.max(0, since - ago) } : scene, core, rim);
      // 刚从核里回到外圈的那一下，尾巴会横穿整个画面，不画
      if (scene.mode === 'gather' && to.radius < from.radius) break;
      canvas.globalAlpha = from.alpha * (1 - (part - 1) / TAIL) ** 1.6;
      canvas.lineWidth = mote.size * (bang ? 1.4 : 1) * (1 - (part - 1) / (TAIL + 1));
      canvas.beginPath();
      canvas.moveTo(cx + Math.cos(from.angle) * from.radius, cy + Math.sin(from.angle) * from.radius);
      canvas.lineTo(cx + Math.cos(to.angle) * to.radius, cy + Math.sin(to.angle) * to.radius);
      canvas.stroke();
      from = to;
    }
  }

  // 冲击波，一强一弱
  if (bang) {
    for (const [late, weight] of [[0, 1], [0.13, 0.45]]) {
      const age = since - late;
      if (age <= 0) continue;
      canvas.globalAlpha = Math.max(0, 0.75 - age) * weight;
      canvas.strokeStyle = palette.accent;
      canvas.lineWidth = Math.max(0.4, 6 * weight * (1 - age));
      canvas.beginPath();
      canvas.arc(cx, cy, core + unit * 0.46 * easeOut(age * 0.95), 0, TURN);
      canvas.stroke();
    }
  }

  // 光芒：炸开时猛地伸长，很快收掉，不挡着后面出来的字
  canvas.fillStyle = palette.ink;
  const fade = bang ? Math.max(0, 1 - since * 1.7) : 0.35 + 0.6 * energy;
  const stretch = bang ? 1.4 + 11 * easeOut(since * 2.6) : 0.5 + 2.2 * energy;
  for (const ray of RAYS) {
    const angle = ray.angle + (scene.mode === 'idle' ? 0 : time * 0.05);
    const length = core * stretch * ray.length * (0.72 + 0.28 * Math.sin(time * ray.beat + ray.angle * 9));
    canvas.globalAlpha = fade;
    canvas.beginPath();
    canvas.moveTo(cx + Math.cos(angle - ray.spread) * core, cy + Math.sin(angle - ray.spread) * core);
    canvas.lineTo(cx + Math.cos(angle) * (core + length), cy + Math.sin(angle) * (core + length));
    canvas.lineTo(cx + Math.cos(angle + ray.spread) * core, cy + Math.sin(angle + ray.spread) * core);
    canvas.fill();
  }

  // 核：一个圆，挡在光前面
  canvas.globalAlpha = bang ? Math.max(0, 1 - since * 2.4) : 1;
  canvas.beginPath();
  canvas.arc(cx, cy, core * (bang ? 1 + easeOut(since * 2) * 0.9 : 1), 0, TURN);
  canvas.fillStyle = palette.ground;
  canvas.fill();
  canvas.strokeStyle = palette.ink;
  canvas.lineWidth = Math.max(1.2, core * 0.1);
  canvas.stroke();
  canvas.globalAlpha = 1;
}
