// 时长只决定播放时如何推进 t。拖动、镜头和重播仍使用同一条可逆时间轴。
function sequence() {
  const actions = [];
  return {
    actions,
    highlight: () => actions.push('highlight'),
    compare: (a,b) => actions.push({type:'compare', equal:a !== undefined && a === b}),
    swap: (a,b) => actions.push({type:'swap', distance:Math.abs(a-b)}),
    focus: () => actions.push('focus'),
    explain: text => actions.push({type:'explain', text}),
    exception: () => actions.push('exception'),
    conclusion: () => actions.push('conclusion'),
    motion: stepMs => actions.push({type:'motion', stepMs}),
  };
}

function makeTempo(steps, delay, continuous) {
  const opts = delay && typeof delay === 'object' ? delay : {ms:delay};
  const positive = x => Number.isFinite(+x) && +x>0 ? +x : 0;
  const bound = x => Math.max(150,Math.min(60000,x));
  const legacy = positive(opts.ms);
  const fixed = positive(opts.stepMs);
  const total = positive(opts.totalMs);
  const units = Math.max(1,steps);
  // 兼容用旧 ms 传入整场时长的页面。明确的 stepMs 不做这种推断。
  const mistakenTotal = !fixed && !total && units >= 4 && legacy >= 8000 && legacy/units <= 5000;
  const recommended = continuous ? Math.max(450,Math.min(2400,21000/units)) : 1100;
  const base = bound(fixed || (total ? total/units : mistakenTotal ? legacy/units : legacy || recommended));
  const actions = Array.isArray(opts.actions) ? opts.actions : [];
  const many = !fixed && !total && units >= 10 && (!legacy || legacy*units >= 12000);
  const standard = many ? Math.min(base,recommended+150) : base;
  const uniform = {
    duration:() => standard, at:t=>t*standard, variable:false,
  };
  // 不按未经校验的模型步数分配任意长度数组。
  if (units > 10000 || (!actions.length && !many)) return uniform;
  const times = [0], seen = new Map();
  let varied = false;
  for (let i=0;i<units;i++) {
    const item = actions[i];
    const kind = typeof item === 'string' ? item : item?.type;
    const count = seen.get(kind) || 0;
    seen.set(kind, count+1);
    let ms = standard;
    if (positive(item?.stepMs)) ms = +item.stepMs;
    else switch (kind) {
      case 'highlight': ms = 180; break;
      case 'compare': ms = item?.equal ? 950 : count < 2 ? 500 : count < 5 ? 370 : 260; break;
      case 'swap': {
        const slots = positive(item?.distance) || 2;
        ms = Math.min(700,400+slots*60) * (count < 3 ? 1 : .8);
        break;
      }
      case 'focus': ms = 780; break;
      case 'explain': ms = Math.min(3000,1500+Math.min(45,String(item?.text || '').length)*34); break;
      case 'exception': ms = 1900; break;
      case 'conclusion': ms = 1500; break;
      case 'motion': break;
      default:
        if (many) ms *= i === units-1 ? 1.65 : i < units*.2 ? 1.35 : i < units*.5 ? 1 : .8;
    }
    ms = bound(ms);
    if (i && ms !== times[1]) varied = true;
    times.push(times[i]+ms);
  }
  // 指定总长时按动作权重分配。只在旧版没有动作信息时还原误传的整场时长。
  const budget = total || (!actions.length && many ? (mistakenTotal ? legacy : standard*units) : 0);
  if (budget) {
    const factor = budget/times[units];
    let previous = 0;
    for (let i=1;i<=units;i++) {
      const raw = times[i];
      times[i] = times[i-1]+bound((raw-previous)*factor);
      previous = raw;
    }
  }
  const average = times[units]/units;
  function duration(i, auto=true) {
    return auto ? times[i+1]-times[i] : average;
  }
  function at(t) {
    const i = Math.min(units-1,Math.floor(t));
    return times[i]+(t-i)*duration(i);
  }
  return {duration,at,variable:varied};
}
