import { onPhone } from '../shared/shell';

const mark = onPhone ? new URL('./Orbit.svg', import.meta.url).href : new URL('./MindNova.svg', import.meta.url).href;

export function Logo() {
  return <img className="brand-mark" src={mark} alt="" width={28} height={28} />;
}
