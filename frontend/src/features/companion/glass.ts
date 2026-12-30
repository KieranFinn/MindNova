import fragment from './glass.frag?raw';

type Point = { x:number; y:number };
export type GlassFrame = {
  body:Record<string,number>;
  center:Point & { vx:number; vy:number };
  orbit:Point;
  satellite:Point & { z:number };
  basis:number[];
  /** 画布中心对着世界里的哪一点。 */
  camera:Point; pixel:number; time:number;
  dark:boolean; reduced:boolean;
  squashAngle:number; squash:number;
  blink:number; eyes:number; energy:number; acting:boolean;
  tilt:number; ripple:number; face:number; ground:number; lining:number;
  paper:number[]; ink:number[]; accent:number[]; liquid:number[]; gem:number[]; shine:number[];
};

const vertex = 'attribute vec2 point; void main() { gl_Position = vec4(point, 0., 1.); }';
const clamp = (v:number, low=0, high=1) => Math.min(high, Math.max(low, v));

// 二维矩阵按 WebGL 列序存放。沿受力方向拉伸，垂直方向依体积守恒收缩。
function stretch(angle:number, amount:number) {
  const along = 1 + amount, across = 1 / Math.sqrt(along);
  const c = Math.cos(angle), s = Math.sin(angle), shear = (along - across) * c * s;
  return [along*c*c + across*s*s, shear, shear, along*s*s + across*c*c];
}

function multiply(a:number[], b:number[]) {
  return [
    a[0]*b[0] + a[2]*b[1], a[1]*b[0] + a[3]*b[1],
    a[0]*b[2] + a[2]*b[3], a[1]*b[2] + a[3]*b[3],
  ];
}

function inverseShape(frame:GlassFrame, roll:number) {
  const {vx, vy} = frame.center;
  const speed = frame.reduced ? 0 : clamp(.022 * Math.hypot(vx, vy) - .012, 0, .3);
  const movement = stretch(Math.atan2(vy, vx), speed);
  const press = stretch(frame.squashAngle, frame.squash);
  const pose = stretch(Math.PI/2 - roll, clamp(frame.body.s/10, -.55, .6));
  const [a,b,c,d] = multiply(movement, multiply(press, pose));
  const det = a*d - b*c;
  return [d/det, -b/det, -c/det, a/det];
}

function faceRotation(yaw:number, pitch:number, roll:number) {
  const cy = Math.cos(yaw), sy = Math.sin(yaw);
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  const cr = Math.cos(roll), sr = Math.sin(roll);
  return [
    cy*cr, -sp*sy*cr + cp*sr, cp*sy*cr + sp*sr,
    -cy*sr, sp*sy*sr + cp*cr, -cp*sy*sr + sp*cr,
    -sy, -sp*cy, cp*cy,
  ];
}

function attach(gl:WebGLRenderingContext, program:WebGLProgram, type:number, source:string) {
  const shader = gl.createShader(type);
  if (!shader) return false;
  try {
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    return true;
  } finally {
    // 已附着的着色器随 program 一同释放。
    gl.deleteShader(shader);
  }
}

/** 只管理当前画布的资源。上下文恢复后由宿主重新创建，失败时宿主仍可显示静态标志。 */
export function createGlass(canvas:HTMLCanvasElement) {
  try {
    const gl = canvas.getContext('webgl', { alpha:true, premultipliedAlpha:true, antialias:false, depth:false, powerPreference:'low-power' });
    return gl && renderer(canvas, gl);
  } catch {
    return null;
  }
}

function renderer(canvas:HTMLCanvasElement, gl:WebGLRenderingContext) {
  const program = gl.createProgram();
  if (!program) return null;
  const buffer = gl.createBuffer();
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    if (gl.isContextLost()) return;
    gl.useProgram(null);
    gl.deleteBuffer(buffer);
    gl.deleteProgram(program);
  };

  try {
    if (!buffer || !attach(gl,program,gl.VERTEX_SHADER,vertex) ||
        !attach(gl,program,gl.FRAGMENT_SHADER,fragment)) {
      dispose();
      return null;
    }
    gl.bindAttribLocation(program, 0, 'point');
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      dispose();
      return null;
    }
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 3,-1, -1,3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const uniform = (name:string) => gl.getUniformLocation(program, name);
    const size = uniform('size'), state = uniform('state[0]'), colors = uniform('colors[0]');
    const ring = uniform('ringBasis'), face = uniform('faceBasis'), shape = uniform('shape');

    const draw = (frame:GlassFrame) => {
      if (disposed || !canvas.width || !canvas.height) return;
      const {body:b, center, orbit, satellite, basis, ink, accent, liquid} = frame;
      const roll = b.r / 10, zoom = b.z / 10, lift = b.u / 10;
      const opening = 1 - .97 * Math.sin(clamp(frame.blink) * Math.PI);
      const eyeColor = frame.eyes === 1 ? [.92,.25,.42] : ink.map((v,i) => frame.dark
        ? .55*v + .25*accent[i] + .22 : .8*v + .12*liquid[i]);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(size, canvas.width, canvas.height);
      gl.uniform4fv(state, [
        -frame.camera.x, -frame.camera.y, frame.pixel, frame.time % 628,
        center.x, center.y, zoom, Number(frame.dark),
        (orbit.x - center.x)/zoom + basis[3]*lift, (orbit.y - center.y)/zoom + basis[4]*lift, 1.89*b.c/10, b.b/10,
        (satellite.x - center.x)/zoom, (satellite.y - center.y)/zoom, satellite.z/zoom, .267*(1 + .05*satellite.z),
        b.e/10 * opening, b.l/10, b.a/10, b.m/10,
        Math.max(.3,b.g/10), b.w/10, frame.eyes, b.$/10,
        frame.energy, b['&']/10 - .42 + (frame.acting ? .06 : 0), frame.tilt, frame.ripple,
        clamp(b.o/14), frame.face, frame.ground, frame.lining,
      ]);
      gl.uniformMatrix3fv(ring, false, [
        basis[0],basis[3],basis[6], basis[1],basis[4],basis[7], basis[2],basis[5],basis[8],
      ]);
      gl.uniformMatrix3fv(face, false, faceRotation(b.h/10, b.v/10, roll));
      gl.uniformMatrix2fv(shape, false, inverseShape(frame,roll));
      gl.uniform3fv(colors, [...ink,...liquid,...frame.gem,...frame.shine,...eyeColor,...frame.paper]);
      // 只算身子、卫星和影子占到的那一块，其余保持透明。
      const reach = 2.5*zoom*Math.max(1,b.c/10), moon = 1.4*zoom, ground = frame.ground > .01;
      const left = Math.min(center.x-reach, satellite.x-moon, orbit.x-reach);
      const right = Math.max(center.x+reach, satellite.x+moon, orbit.x+reach);
      const bottom = Math.min(center.y-reach, satellite.y-moon, orbit.y-reach, ground ? -2.1 : Infinity);
      const top = Math.max(center.y+reach, satellite.y+moon, orbit.y+reach);
      const toX = (x:number) => (x-frame.camera.x)/frame.pixel + canvas.width/2;
      const toY = (y:number) => (y-frame.camera.y)/frame.pixel + canvas.height/2;
      const x = Math.max(0,Math.floor(toX(left))), y = Math.max(0,Math.floor(toY(bottom)));
      gl.disable(gl.SCISSOR_TEST);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(x, y, Math.max(0,Math.ceil(toX(right))-x), Math.max(0,Math.ceil(toY(top))-y));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    // 换掉的画布立刻交还显存，不等垃圾回收。
    return {draw, dispose() { dispose(); gl.getExtension('WEBGL_lose_context')?.loseContext(); }};
  } catch {
    dispose();
    return null;
  }
}
