import { useId, useState } from 'react';
import { onPhone } from '../../shared/shell';
import { defaultSizes, increment, maximum, minimum, readSizes, saveSizes, zones } from '../../shared/textSizes';

const rows = {
  left: ['左栏', '思维脉络'],
  chat: ['中间对话', '从这里分支'],
  right: ['右栏', '知识图谱'],
  study: ['图解和题目', '讲解与选项'],
};
const choices = Array.from({length: (maximum - minimum) / increment + 1}, (_, i) => minimum + i * increment);
const phoneLabels = { left: '区域栏', chat: '对话', right: '图谱与记录', study: '图解和题目' };

export function TextSizePreferences() {
  const [sizes, setSizes] = useState(readSizes);
  const prefix = useId();
  function update(next: typeof sizes) {
    saveSizes(next);
    setSizes(next);
  }
  return <fieldset className="choice-group text-sizes">
    <legend>分区字号</legend>
    <button className="text-button" type="button" disabled={zones.every(zone => sizes[zone] === 100)}
      onClick={() => update(defaultSizes)}>重置字号</button>
    {zones.map(zone => {
      const [name, sample] = rows[zone];
      const label = onPhone ? phoneLabels[zone] : name;
      const value = sizes[zone];
      const change = (n: number) => update({...sizes, [zone]: n});
      return <div className="size-row" key={zone}>
        <label htmlFor={prefix + zone}>{label}</label>
        <span data-size-sample={zone} aria-hidden="true">{sample}</span>
        <input id={prefix + zone} type="range" aria-label={label + '字号'} aria-valuetext={value + '%'}
          min={minimum} max={maximum} step={increment} value={value} onChange={e => change(e.currentTarget.valueAsNumber)} />
        <select aria-label={label + '字号比例'} value={value} onChange={e => change(Number(e.currentTarget.value))}>
          {choices.map(n => <option key={n} value={n}>{n}%</option>)}
        </select>
      </div>;
    })}
  </fieldset>;
}
