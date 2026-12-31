import { onPhone } from '../shared/shell';
import { Companion } from '../features/companion/Companion';

const mark = new URL('./MindNova.svg', import.meta.url).href;

export function Logo({open=false}:{open?:boolean}) {
  if (onPhone) return <Companion active={open}/>;
  return <img className="brand-mark" src={mark} alt="" width={28} height={28} />;
}
