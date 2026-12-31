import { LiveComposer, useLamp } from '../companion/signals';
import { Perch } from '../companion/Companion';
import { sendKey, shoo } from '../companion/roam';
import { useContext, useEffect, useRef } from 'react';
import { singlePress } from '../../shared/keyboard';
import { onPhone } from '../../shared/shell';
import { useIntentOption } from '../intent/preferences';
import { driftStage, lightStyle, useLights, type Stage, type Light } from '../intent/lights';
import './composerAction.css';

const actions = {
  send: { name: '发送', icon: <path d="M12 20V4m-7 7 7-7 7 7" /> },
  branch: { name: '分支提问', icon: <>
    <path d="M9 20V4m-5 5 5-5 5 5M9 18c0-5 9-1 9-8" />
    <circle cx="18" cy="8" r="2" />
  </> },
  fill: { name: '补全', icon: <path d="M3.5 12H16m-5.5-5.5L16 12l-5.5 5.5M20 5.5v13" /> },
  stop: { name: '停止', icon: <rect x="5.5" y="5.5" width="13" height="13" rx="3" stroke="none" fill="currentColor" /> },
  predict: { name: '停止预测', icon: <path d="M4 10v4m4-8v12m4-15v18m4-14v10m4-7v4" /> },
};
type Action = keyof typeof actions;
const signals = {
  off: '', idle: '意图识别待机', working: '正在识别意图', ready: '已有建议', failed: '部分预测未完成，可直接提问',
};
type Signal = keyof typeof signals;

export function ActionIcon({ action }: { action: Action }) {
  return <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.05" aria-hidden="true">
    {actions[action].icon}
  </svg>;
}

/** 设置里的样灯与真实发送键共用相同的图层。 */
export function Ring({ stage, light }: { stage:Stage; light:Light }) {
  if (!light.enabled) return null;
  const pulse = stage === 'first' ? 1 : stage === 'second' ? 2 : undefined;
  return <span className={pulse ? 'drift-light' : 'intent-light'} data-stage={pulse}
    data-motion={light.motion} style={lightStyle(light)} aria-hidden="true" />;
}

/** 中心表示操作，独立的灯环表示当前输入框的预测进度。关闭灯效无需接触推理任务。 */
export function ComposerAction({ action, state, disabled, warning, run, pulse }: {
  pulse?: 1|2;
  action: Action; state: Signal; disabled: boolean; warning?: string; run: () => void;
}) {
  const light = useIntentOption('light');
  const lights = useLights();
  const phase = action === 'stop' ? 'answering' : state;
  const visible = light && phase !== 'off' && lights[phase].enabled ? phase : 'off';
  const overlay = light && pulse ? driftStage(pulse) : undefined;
  useLamp('base', visible === 'off' ? undefined : visible, visible === 'off' ? undefined : lights[visible]);
  useLamp('drift', overlay, overlay && lights[overlay]);
  const live = useContext(LiveComposer);
  // 桌宠只顶替发送。停止、补全和停止预测要一下就生效，它不过来挡着。
  const sending = live && (action === 'send' || action === 'branch');
  const hover = sending && !onPhone;
  useEffect(() => hover ? sendKey.onPointerLeave : undefined, [hover]);
  const shooed = useRef(false);
  const pressed = useRef<Action>();
  const { name } = actions[action];
  const help = action === 'fill' ? '补全到输入框，仍可修改' : action === 'stop' ? '停止回答 (Esc)' : name;
  const signal = state === 'failed' && warning ? warning : signals[state];
  const label = [signal, help].filter(Boolean).join(' · ');
  return <div className="composer-action" data-signal={visible} title={label} {...(hover ? sendKey : undefined)}>
    {visible !== 'off' && <Ring key={visible} stage={visible} light={lights[visible]} />}
    {overlay && <Ring key={pulse} stage={overlay} light={lights[overlay]} />}
    {visible === 'failed' && <span className="prediction-warning" aria-hidden="true">!</span>}
    <button type="button" className="send-button" data-action={action}
      aria-label={name} aria-description={signal || undefined} title={label} disabled={disabled} onKeyDown={singlePress}
      onPointerDown={() => { pressed.current = action; }} onPointerCancel={() => { pressed.current = undefined; }}
      onClick={event => {
        // 预测恰在按下与松开间返回时不替用户点新动作。补全后的第二击也不能发送。
        const changed = pressed.current !== undefined && pressed.current !== action;
        pressed.current = undefined;
        // 桌宠顶替发送键时，第一下请它回去，再点一下才发送。连着点两下也算，键盘按下不受影响。
        const again = shooed.current;
        shooed.current = !!event.detail && sending && shoo();
        if (shooed.current) return;
        if (event.detail && (event.detail > (again ? 2 : 1) || changed)) return;
        run();
      }}>
      <ActionIcon key={action} action={action} />
      {sending && <Perch place="send"/>}
    </button>
  </div>;
}

/** 已有草稿或可补全的首问时，主按钮留给用户。取消剩余预测不影响输入。 */
export function DismissPrediction({ stop, onClick }: { stop?: boolean; onClick: () => void }) {
  const name = stop ? '停止预测' : '忽略';
  return <button type="button" className="icon-button intent-dismiss" title={name} aria-label={name} onClick={onClick}>
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
      {stop ? <rect x="3" y="3" width="10" height="10" rx="2" /> : <path d="M4 4l8 8m0-8-8 8" />}
    </svg>
  </button>;
}
