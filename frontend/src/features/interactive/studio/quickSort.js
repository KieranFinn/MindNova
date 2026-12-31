// 只随新架构的快速排序图装入。分区使用末尾暂存基准，首元素策略先做一次真实换位。
(() => {
  const { plot } = Studio;
  function plan({values, pivot}) {
    const n = values.length, first = pivot === 'first';
    const order = values.map((_,i)=>i), fixed = new Set(), steps = [];
    const ids = values.map((v,i)=>values.indexOf(v) === values.lastIndexOf(v) ? '' : String.fromCharCode(65+i));
    const name = id => values[id] + ids[id];
    let comparisons=0, swaps=0;
    function divide(lo,hi) {
      if (lo>hi) return;
      const key = order[first ? lo : hi];
      function add(action,look,why,id=key,a=-1,b=-1,settle=false) {
        const before = order.slice(), done = new Set(fixed);
        if (a>=0 && a!==b) {
          [order[a],order[b]] = [order[b],order[a]];
          swaps++;
          action = {type:'swap',distance:Math.abs(a-b)};
        }
        if (settle) fixed.add(b);
        steps.push({before,after:order.slice(),done,lo,hi,key,id,look,why,action,comparisons,swaps,settle});
      }
      if (lo===hi) {
        add('focus','这一组只剩 ' + name(key),'没有其他数需要和它比较，它的位置也就确定了。',key,-1,lo,true);
        return;
      }
      if (first) add('swap','先把最左边的 ' + name(key) + ' 移到末尾','用它当分界线。暂时把它放到一边，方便逐个检查其他数。',key,lo,hi);
      else add('focus','看最右边的 ' + name(key),'用它当分界线。先找出比它小或与它相等的数，放到左边。');
      let split=lo;
      for (let j=lo;j<hi;j++) {
        const id=order[j], equal=values[id]===values[key], left=values[id]<=values[key];
        comparisons++;
        const reason = equal ? '字母用来区分相同的数。这次约定相等的也放左边。' :
          '不大于 ' + values[key] + ' 的数放左边，比它大的先留在原地。';
        const look = equal ? '两个数都是 ' + values[key] : values[id] + ' 比 ' + values[key] + (left?' 小，往左放':' 大，先不动');
        add(equal?'exception':'compare',look,reason,id);
        if (left) {
          if (split!==j) add('swap','把 ' + name(id) + ' 换到左边','左边这一组又多了一个数。它们都不大于 ' + values[key] + '。',id,split,j);
          split++;
        }
      }
      add('focus','让 ' + name(key) + ' 回到两组之间','左边的数都不比它大，右边的数都比它大。它的位置确定了。',key,split,hi,true);
      divide(lo,split-1);
      divide(split+1,hi);
    }
    divide(0,n-1);
    for (const [i,step] of steps.entries()) {
      const next=steps[i+1];
      if (!next || !['compare','exception'].includes(next.action)) continue;
      const {id,key}=next, left=values[id]<=values[key];
      const reason=name(id)+(values[id]===values[key]?' 和基准相等，约定相等的归左组。':left?' 小于基准，归左组。':' 大于基准，暂时留在右组。');
      step.quiz={question:'以 '+name(key)+' 为基准，接下来检查的 '+name(id)+' 分到哪一组？',
        options:['左组','右组'],correct:left?0:1,reasons:[reason,reason]};
    }
    const min=Math.min(0,...values), max=Math.max(...values);
    return {
      title:'快速排序', height:310,
      intro:{quiz:steps[0].quiz,look:'怎样把这排数从小到大排好？',why:'先选' + (first?'最左':'最右') + '边的 ' + name(first?0:n-1) + ' 当分界线，把数分成两组。这个数叫“基准”。'},
      actions:steps.map(s=>s.action),
      draw(ctx,w,h,t,c) {
        const finished=t>=steps.length, idx=Math.min(steps.length-1,Math.floor(t)), s=steps[idx];
        const f=t-idx, u=f*f*(3-2*f), lift=Math.sin(Math.PI*u);
        const pad=10, dx=(w-2*pad)/n, width=Math.max(8,dx-Math.min(10,dx*.12)), base=h-34;
        const x=i=>pad+dx*(i+.5), height=id=>35+(values[id]-min)/Math.max(1,max-min)*(h-158);
        const counts=u<.5 && idx ? steps[idx-1] : s;
        ctx.textBaseline='middle';
        function text(str,px,py,size,color,align='center',limit=w) {
          ctx.fillStyle=color;
          ctx.font='600 '+size+'px system-ui,sans-serif';
          ctx.textAlign=align;
          ctx.fillText(str,px,py,limit);
        }
        text(finished?'全部排好':'第 '+(s.lo+1)+' 到 '+(s.hi+1)+' 个数',pad,16,14,c.ink,'left',w*.43);
        text('比较 '+counts.comparisons+' 次   交换 '+counts.swaps+' 次',w-pad,16,14,c.ink,'right',w*.53);
        if (!finished) {
          ctx.fillStyle=c.accentSoft;
          ctx.fillRect(x(s.lo)-dx/2,37,dx*(s.hi-s.lo+1),base-32);
        }
        let active;
        for (const id of s.before) {
          const a=s.before.indexOf(id), b=s.after.indexOf(id);
          const focus=id===s.id && !finished, isKey=id===s.key && !finished;
          const fixed=finished || s.done.has(a) || (s.settle && isKey && u>.88);
          const cx=x(a+(b-a)*u), rise=a===b ? (focus?6:0) : (a>b?25:-18);
          const top=base-height(id)-lift*rise;
          const color=fixed?c.second:isKey?c.warm:focus?c.ink:c.accent;
          ctx.fillStyle=color;
          ctx.globalAlpha=fixed || isKey || focus ? 1 : .40;
          ctx.beginPath();
          ctx.roundRect(cx-width/2,top,width,height(id),Math.min(6,width*.25)); ctx.fill();
          ctx.globalAlpha=1;
          const label=String(values[id]), size=Math.min(18,Math.max(12,width/(.67*label.length)));
          const rotate=label.length*size*.60>width-3;
          ctx.save();
          ctx.translate(cx,top+height(id)/2);
          if (rotate) ctx.rotate(-Math.PI/2);
          text(label,0,0,size,focus||fixed||isKey?c.bg:c.ink,'center',rotate?height(id)-3:width-2);
          ctx.restore();
          if (ids[id]) text(ids[id],cx,top+8,10,focus||fixed||isKey?c.bg:c.ink);
          if (isKey && !fixed && s.lo!==s.hi)
            text('基准',Math.max(20,Math.min(w-20,cx)),top-16,14,c.ink);
          if (focus) active=[cx,top+height(id)/2];
          if (fixed) text('✓',x(b),base+18,16,c.second);
        }
        if (active) {
          ctx.strokeStyle=c.ink;ctx.lineWidth=1.8;
          ctx.beginPath();ctx.roundRect(active[0]-width/2,active[1]-height(s.id)/2,width,height(s.id),Math.min(6,width*.25));ctx.stroke();
        }
        const label='快速排序，'+(finished?'已排好':'当前顺序')+' '+(u<.5?s.before:s.after).map(name).join('、')+'。比较 '+counts.comparisons+' 次，交换 '+counts.swaps+' 次。';
        if (ctx.canvas.getAttribute('aria-label')!==label) ctx.canvas.setAttribute('aria-label',label);
        return finished ? {look:'数字已经从小到大排好了',why:'每次先确定一个数的位置，再分别排好它两边的数。这就是快速排序。'} : s;
      },
    };
  }

  function quickSort({values,pivot='last'}) {
    return plot({
      fields:[
        {key:'values',label:'初始数列',value:values,integer:true,min:-999,max:999,minCount:2,maxCount:12},
        {key:'pivot',label:'基准',value:pivot,options:[
          {value:'last',label:'末尾元素'},{value:'first',label:'首元素'},
        ]},
      ],
      applyLabel:'重排演示',build:plan,
    });
  }

  // 老版分区图把数列只写在图例里。仅识别没有编辑器且明确按末元素二分的图。
  function compatiblePlot(opts) {
    const host=document.querySelector('main'), note=host?.querySelector(':scope > .note');
    const code=host?.querySelector(':scope > .code');
    if (!opts.fields && !host?.querySelector('input,select,button') && /末元素作\s*pivot/i.test(note?.textContent)
        && /分区不变量.*≤\s*pivot/i.test(code?.textContent) && !/降序|从大到小/.test(host.textContent)) {
      const raw=note.querySelector('b')?.textContent.trim() || '';
      const values=/^\[\s*-?\d+(?:\s*[,，]\s*-?\d+)+\s*\]$/.test(raw) ? raw.slice(1,-1).split(/[,，]/).map(Number) : [];
      if (values.length>=2 && values.length<=12 && values.every(v=>Math.abs(v)<=999)) {
        const saved=document.createElement('details'), summary=document.createElement('summary');
        summary.textContent='查看原讲解（初始示例）';
        saved.append(summary,note,code);
        const player=quickSort({values});
        host.append(saved);
        return player;
      }
    }
    return plot(opts);
  }
  window.Studio = Object.freeze({...Studio,plot:compatiblePlot,quickSort});
})();
