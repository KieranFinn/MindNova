import { memo, useId } from 'react';
import type { Size } from './layout';

// 轨迹两端渐隐，不画完整的圈。位置跟随星图坐标，不随悬停改变。
const arcs=[
  [1,184,269],[1,17,105],[.815,249,345],[.815,92,169],
  [.617,141,231],[.617,-22,81],[.355,51,172],[.355,213,332],
];
const sparkles=[[.116,.21,4.6],[.82,.094,3.3],[.918,.795,5.1],[.355,.935,3.5],
  [.46,.31,2.8],[.231,.674,3.2],[.582,.59,2.95],[.048,.817,2.5]];

export const OrbitSky=memo(function OrbitSky({width,height}:Size){
  const prefix=useId().replace(/:/g,'');
  const rx=width/2-33,ry=height/2-38;
  const skew=Math.min(.22,ry/rx*.33);
  const ellipse=Math.sqrt(ry*ry-(skew*rx)**2);
  let seed=71;
  const random=()=>((seed=seed*16807%2147483647)/2147483647);
  return <svg className="orbital-sky" aria-hidden="true" width={width} height={height}>
    {Array.from({length:Math.min(520,Math.floor(width*height/1140))},(_,i)=>{
      const x=random()*width;
      return <circle key={i} cx={x} cy={random()*height} r={.29+random()*.67}
        fill={x<.36*width?'var(--cool)':'var(--warm)'} opacity={.08+random()*.32}/>;
    })}
    {sparkles.map(([x,y,r],i)=><path key={i} fill={x<.4?'var(--cool)':'var(--warm)'}
      d="M0 -1 Q.064 -.07 .78 0 Q.064 .07 0 1 Q-.064 .07 -.78 0 Q-.064 -.07 0 -1"
      style={{animationDelay:-i*1.34+'s'}} transform={'translate('+x*width+' '+y*height+') scale('+r+')'}/>)}
    {arcs.map(([r,start,end],i)=>{
      const point=(a:number)=>{
        const x=r*rx*Math.cos(a*Math.PI/180);
        return [width/2+x,height/2+r*ellipse*Math.sin(a*Math.PI/180)-skew*x];
      };
      const [x1,y1]=point(start),[x2,y2]=point(end);
      const path=Array.from({length:42},(_,j)=>point(start+(end-start)*j/41).join(' '));
      const tint=i%2?'var(--warm)':'var(--cool)';
      const id='orbit-'+prefix+'-'+i;
      return <g key={id} opacity=".14">
        <defs><linearGradient id={id} gradientUnits="userSpaceOnUse" x1={x1} y1={y1} x2={x2} y2={y2}>
          {[[0,0],[.13,.14],[.37,.94],[.5,1],[.7,.6],[.92,.06],[1,0]].map(([offset,k])=>
            <stop key={offset} offset={offset} stopColor={tint} stopOpacity={k}/>)}
        </linearGradient></defs>
        <path d={'M'+path.join('L')} stroke={'url(#'+id+')'} fill="none" strokeWidth=".86"/>
      </g>;
    })}
  </svg>;
});
