import type { DrawItem } from './device.ts';
import type { Palette } from '../contract.ts';
import { studio } from './appearance.ts';
import { type Basis, type Camera, cross, unit } from './space.ts';

/** 精确点选与软件绘制共用硬件版的相机和网格。只有点击时才为 GPU 场景做 CPU 投影。 */
function project(item:DrawItem,cam:Camera,out:Float32Array,sx:number,sy:number,light?:Basis,marker=1.32) {
  const {x,y,z,o}=item.matrix, v=item.mesh.vertices;
  for(let i=0,j=0;i<v.length;i+=6,j+=4) {
    const a=v[i],b=v[i+1],c=v[i+2];
    const depth=a*x[2]+b*y[2]+c*z[2]+o[2], k=cam.scale/Math.max(.45,1-depth*cam.perspective);
    out[j]=(cam.center[0]+k*(a*x[0]+b*y[0]+c*z[0]+o[0]))*sx;
    out[j+1]=(cam.center[1]-k*(a*x[1]+b*y[1]+c*z[1]+o[1]))*sy;
    out[j+2]=depth;
    if (light) {
      const p=v[i+3],q=v[i+4],r=v[i+5];
      const nx=p*light.x[0]+q*light.y[0]+r*light.z[0], ny=p*light.x[1]+q*light.y[1]+r*light.z[1],
        nz=p*light.x[2]+q*light.y[2]+r*light.z[2];
      const dot=(nz<0?-1:1)*(-.45*nx+.64*ny+.64*nz)/(Math.sqrt(nx*nx+ny*ny+nz*nz)||1);
      const mark=item.material>=4 && a>.11 && Math.abs(b-.17*c-.085*a)<.035;
      out[j+3]=mark?marker:item.material%4===2?1.08:.5+.60*Math.max(0,dot)+.12*Math.pow(Math.max(0,dot),12);
    }
  }
}

export function pickSolid(items:DrawItem[],cam:Camera,x:number,y:number) {
  let winner=-1,depth=-Infinity,near=-1,glass=-Infinity,nearest=8*8;
  let points=new Float32Array(0);
  for(const item of items) {
    const {vertices,indices}=item.mesh;
    if (points.length<vertices.length)points=new Float32Array(vertices.length);
    project(item,cam,points,1,1);
    for(let j=0;j<indices.length;j+=3) {
      const a=4*indices[j], b=4*indices[j+1], c=4*indices[j+2];
      const ax=points[a], ay=points[a+1], bx=points[b], by=points[b+1], cx=points[c],cy=points[c+1];
      const dist=(x-ax)**2+(y-ay)**2;
      if(dist<nearest) { nearest=dist;near=item.body; }
      if(x<Math.min(ax,bx,cx)||x>Math.max(ax,bx,cx)||y<Math.min(ay,by,cy)||y>Math.max(ay,by,cy)) continue;
      const det=(bx-ax)*(cy-ay)-(by-ay)*(cx-ax);
      if (Math.abs(det)<1e-8)continue;
      const u=((x-ax)*(cy-ay)-(y-ay)*(cx-ax))/det,v=((bx-ax)*(y-ay)-(by-ay)*(x-ax))/det;
      if(u<0||v<0||u+v>1)continue;
      const z=points[a+2]*(1-u-v)+points[b+2]*u+points[c+2]*v;
      if(item.opacity>=.52 && z>depth) { depth=z;winner=item.body; }
      else if(winner<0 && z>glass) {glass=z;near=item.body;nearest=0;}
    }
  }
  return winner>=0?winner:near;
}

/** GPU 暂不可用时仍保留同一套三维坐标、深度遮挡和交互。缓冲区按像素上限复用。 */
export class Raster {
  private buf: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  constructor(page: Document) {
    this.buf=page.createElement('canvas');
    this.ctx=this.buf.getContext('2d')!;
  }
  private data?:ImageData;
  private depth=new Float32Array(0);
  private screen=new Float32Array(0);
  private coat=new Float32Array(3);
  draw(ctx:CanvasRenderingContext2D,items:DrawItem[],cam:Camera,palette:Palette) {
    const {width,height}=cam;
    const room=studio(palette);
    const scale=Math.min(1.4,Math.sqrt(460000/(width*height)));
    const w=Math.max(1,Math.round(width*scale)),h=Math.max(1,Math.round(height*scale));
    if (!this.data || this.buf.width!==w || this.buf.height!==h) {
      this.buf.width=w;this.buf.height=h;
      this.data=this.ctx.createImageData(w,h);this.depth=new Float32Array(w*h);
    }
    this.depth.fill(-Infinity);
    const px=this.data.data;
    px.fill(0);
    const list=items.slice().sort((a,b)=>Number(a.opacity<.99)-Number(b.opacity<.99)||a.depth-b.depth);
    let work=0;
    for (const item of list) {
      const {matrix:{x,y,z},mesh:{indices,vertices},opacity,color}=item;
      if(this.screen.length<vertices.length)this.screen=new Float32Array(vertices.length);
      const p=this.screen;
      const gray=color[0]*.21+color[1]*.72+color[2]*.07;
      project(item,cam,p,w/width,h/height,{x:unit(cross(y,z)),y:unit(cross(z,x)),z:unit(cross(x,y)),o:[0,0,0]},
        gray>.58?.35:1.52);
      // 软件路径复用同样的主题色。按物体把环境和选择色合到材质上，像素循环仍只做亮度插值。
      const focus=Math.max(0,item.selection)*.08,dim=Math.max(0,-item.selection)*.63;
      const coat=this.coat;
      for (let m=0;m<3;m++) {
        const lit=color[m]*(1+focus+(palette.dark?.06:0))+.03*room.key[m]+focus*room.focus[m];
        coat[m]=lit*(1-dim)+(.62*gray+.38*room.muted[m])*dim;
      }
      for(let j=0;j<indices.length;j+=3) {
        const a=4*indices[j], b=4*indices[j+1], c=4*indices[j+2];
        const ax=p[a],ay=p[a+1],bx=p[b],by=p[b+1],cx=p[c],cy=p[c+1];
        const x0=Math.max(0,Math.ceil(Math.min(ax,bx,cx))),x1=Math.min(w-1,Math.floor(Math.max(ax,bx,cx)));
        const y0=Math.max(0,Math.ceil(Math.min(ay,by,cy))),y1=Math.min(h-1,Math.floor(Math.max(ay,by,cy)));
        if(x0>x1||y0>y1)continue;
        const det=(bx-ax)*(cy-ay)-(by-ay)*(cx-ax);
        if(Math.abs(det)<1e-8)continue;
        work+=(x1-x0+1)*(y1-y0+1);
        if(work>15000000)break;
        const du=(cy-ay)/det,dv=(ay-by)/det;
        for(let yy=y0;yy<=y1;yy++) {
          let u=du*(x0-ax)-(cx-ax)*(yy-ay)/det,v=dv*(x0-ax)+(bx-ax)*(yy-ay)/det;
          for(let xx=x0;xx<=x1;xx++,u+=du,v+=dv) {
            const l=1-u-v;
            if(l<-.0001||u<-.0001||v<-.0001)continue;
            const k=yy*w+xx,d=l*p[a+2]+u*p[b+2]+v*p[c+2];
            if(this.depth[k]>=d)continue;
            this.depth[k]=d;
            const brightness=255*(l*p[a+3]+u*p[b+3]+v*p[c+3]);
            const q=k*4,prior=(1-opacity)*px[q+3]/255,alpha=opacity+prior;
            for(let m=0;m<3;m++)px[q+m]=(coat[m]*brightness*opacity+px[q+m]*prior)/alpha;
            px[q+3]=255*alpha;
          }
        }
      }
      if(work>15000000)break;
    }
    this.ctx.putImageData(this.data,0,0);ctx.drawImage(this.buf,0,0,width,height);
  }
  dispose() {this.buf.width=this.buf.height=1;this.data=undefined;}
}
