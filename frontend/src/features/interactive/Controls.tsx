import { memo, useState } from 'react';
import { isSubmitKey } from '../../shared/keyboard';
import type { Control, Definition, FigureSpec } from './contract';
import type { Player, Playback } from './player';
import { timelineFor } from './lessonPanel';
import { visibleControls } from './state';

function Parameter({ control: c, value, player }: { control: Control; value: number; player?: Player }) {
  const [draft, setDraft] = useState<string>();
  const label = c.label + (c.unit ? ' ' + c.unit : '');
  return <div className="figure-option" title={c.hint}>
    <span>{label}</span>
    <>
      <input aria-label={c.label} type="range" min={c.min} max={c.max} step={c.step} value={value}
        onChange={e => { setDraft(undefined); player?.parameter(c.key, e.target.valueAsNumber); }} />
      <input aria-label={c.label + '数值'} type="number" min={c.min} max={c.max} step={c.step}
        inputMode="decimal" value={draft ?? value}
        onChange={e => {
          setDraft(e.target.value);
          const next = e.target.valueAsNumber;
          if (next >= c.min && next <= c.max) player?.parameter(c.key, next);
        }}
        onBlur={e => {
          player?.parameter(c.key, e.target.valueAsNumber);
          setDraft(undefined);
        }}
        onKeyDown={e => { if (isSubmitKey(e.nativeEvent)) e.currentTarget.blur(); }} />
    </>
  </div>;
}
export const Parameters = memo(function Parameters({ spec, player, params, disabled }: {
  spec: FigureSpec; player?: Player; params: Record<string, number>; disabled: boolean;
}) {
  const controls = visibleControls(spec);
  if (!controls.length) return null;
  return <fieldset className="figure-options" disabled={disabled} aria-label="调节图示参数">
    {controls.map(control => <Parameter key={control.key} control={control} player={player} value={params[control.key]} />)}
  </fieldset>;
});

const icons = {
  start: 'M7 4 L19 12 L7 20 Z', pause: 'M8 5 V19 M16 5 V19',
  step: 'M5 5 L15 12 L5 19 Z M19 5 V19',
  back: 'M14.5 5 L7.5 12 L14.5 19', next: 'M9.5 5 L16.5 12 L9.5 19',
  restart:'M5 5 V19 M19 5 L8 12 L19 19 Z',
  forward:'M3 5 L12 12 L3 19 Z M12 5 L21 12 L12 19 Z',
  plus: 'M5 12 H19 M12 5 V19', minus: 'M5 12 H19',
  expand: 'M4 10 V4 H10 M14 4 H20 V10 M20 14 V20 H14 M10 20 H4 V14',
  shrink: 'M4 10 H10 V4 M14 4 V10 H20 M20 14 H14 V20 M10 20 V14 H4',
  home: 'M12 5 A7 7 0 1 0 12.01 5 Z M12 2 V7 M12 17 V22 M2 12 H7 M17 12 H22',
};
function Tool({ name, icon, run, primary, disabled }: {
  name: string; icon: keyof typeof icons; run: () => void; primary?: boolean; disabled?: boolean;
}) {
  return <button type="button" aria-label={name} title={name} disabled={disabled} onClick={() => run()}
    className={primary ? 'figure-go' : undefined} data-expand={['expand', 'shrink'].includes(icon) || undefined}>
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
      strokeLinejoin="round" strokeLinecap="round" aria-hidden="true"><path d={icons[icon]} /></svg>
  </button>;
}

export function Timeline({ player, value, def, full, expand, disabled, spec }: {
  player?: Player; value: Playback; def: Definition; full: boolean; expand: () => void; disabled: boolean; spec: FigureSpec;
}) {
  const { playing, state } = value;
  const clock = timelineFor(spec,def,state);
  return <div className="figure-timeline">
    <Tool name={playing ? '暂停' : clock.blocked ? '请先选择路径' : '播放'} icon={playing ? 'pause' : 'start'} primary
      disabled={disabled || clock.blocked} run={() => player?.toggle()} />
    <Tool name="从头播放" icon="restart" run={() => player?.restart()} disabled={disabled} />
    <Tool name={clock.raw ? '上一帧' : '上一步'} icon="back" run={() => player?.step(-1)} disabled={disabled || clock.first} />
    <Tool name={clock.raw ? '下一帧' : '下一步'} icon={clock.raw ? 'step' : 'next'}
      run={() => player?.step()} disabled={disabled || clock.last} />
    <Tool name="快进 10%" icon="forward" run={() => player?.forward()} disabled={disabled || clock.finished} />
    <select aria-label="播放倍速" title="播放倍速" value={state.view.rate ?? 1} disabled={disabled}
      onChange={event => player?.rate(Number(event.target.value))}>
      {[.25,.5,1,1.5,2,4].map(rate => <option key={rate} value={rate}>{rate}×</option>)}
    </select>
    <input type="range" aria-label="演示进度" aria-valuetext={clock.spoken} min={0} max={clock.max} step={1}
      disabled={disabled} value={clock.value} onChange={e => player?.jump(e.target.valueAsNumber)} />
    <span className="figure-count">{clock.count}</span>
    <Tool name="缩小" icon="minus" run={() => player?.zoom(1 / 1.25)} disabled={disabled} />
    <Tool name="视角复位" icon="home" run={() => player?.home()} disabled={disabled} />
    <Tool name="放大" icon="plus" run={() => player?.zoom(1.25)} disabled={disabled} />
    <Tool name={full ? '退出全屏' : '全屏查看'} icon={full ? 'shrink' : 'expand'} run={expand} />
  </div>;
}
