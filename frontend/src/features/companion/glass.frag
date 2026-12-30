precision highp float;
uniform vec2 size;
uniform mat3 ringBasis, faceBasis;
uniform mat2 shape;
uniform vec4 state[8];
uniform vec3 colors[6];

// 画布透明，放在标题栏、节点和按钮上都看得到原来的底色。
#define camera state[0]
#define sphere state[1]
#define orbit state[2]
#define gem state[3]
#define expression state[4]
#define features state[5]
#define water state[6]
#define effects state[7]

float gaussian(float x, float w) { return exp(-x*x/(w*w)); }
float sat(float x) { return clamp(x, 0., 1.); }

// 只画自己的影子和卫星的光，其余留给页面。返回预乘颜色。
vec4 backdrop(vec2 q) {
  vec2 p = q*sphere.z + sphere.xy;
  float height = max(0.,sphere.y+.2);
  vec2 shadow = (p-vec2(sphere.x,-1.56))/vec2(1.05+height*.4,.085+height*.03);
  float dark = effects.z*(.17+.3*sphere.w)/(1.+height*1.6)*exp(-dot(shadow,shadow));
  vec2 m = (q-gem.xy)/gem.w;
  float light = sat(water.x)*.62*exp(-dot(m,m)*.3);
  return vec4(mix(colors[0],vec3(0),sphere.w)*dark,dark)*(1.-light) + vec4(colors[2]*light,light);
}

// 沿视线寻找与起伏的玻璃环的下一个交点。
float ring(vec2 q, float nearZ, out vec3 normal) {
  float radius = orbit.z;
  q -= orbit.xy;
  normal = vec3(0,0,1);
  if (dot(q,q) > (radius+.55)*(radius+.55)) return -9.;
  vec3 origin = ringBasis*vec3(q,0), direction = ringBasis*vec3(0,0,-1);
  float stepZ = -min(nearZ,radius+.4);
  bool outside = false;
  for (int i=0; i<44; i++) {
    vec3 p = origin + direction*stepZ;
    float r = length(p.xz) + 1e-4;
    float y = p.y - orbit.w*(p.x*p.x-p.z*p.z)/(r*r);
    float dist = length(vec2(r-radius,y))-.158;
    if (dist < .003 && outside) {
      vec3 n = vec3(p.xz/r*(r-radius),y).xzy;
      n.xz += y*orbit.w*4.*p.x*p.z/(r*r*r*r)*vec2(-p.z,p.x);
      normal = normalize(n)*ringBasis;
      return -stepZ;
    }
    if (dist > .01) outside = true;
    stepZ += abs(dist)*.92/(1.+abs(orbit.w)*1.3)+.003;
    if (stepZ > radius+.4) break;
  }
  return -9.;
}

// 曲面高光和吸光量。
vec2 glass(vec3 n, bool ball) {
  vec3 r = vec3(2.*n.z*n.xy,2.*n.z*n.z-1.);
  float edge = max(0.,1.-n.z), w = length(n.xy);
  float a = dot(r.xy,vec2(-.53,.85)), b = dot(r.xy,vec2(.85,.53));
  float angle = dot(n.xy,vec2(-.66,.75))/max(w,.01);
  float key = smoothstep(.735,.765,w)*(1.-smoothstep(.855,.885,w))*smoothstep(.83,.875,angle)
            + gaussian(w-.81,.032)*gaussian(angle-.72,.034)*step(n.x,-.5);
  float light = ball ? key*.8 + gaussian(a-.8,.3)*gaussian(b,.7)*.1
                     : gaussian(a-.7,.13)*gaussian(b,.9)*.75;
  light += gaussian(r.x+.94,.07)*gaussian(r.y,.45)*.5
         + gaussian(r.x-.93,.06)*gaussian(r.y+.15,.45)*.55
         + gaussian(a+.84,.14)*gaussian(b-.15,.5)*.4;
  light += pow(edge,2.6)*(.34+.4*abs(dot(n.xy,vec2(-.6,.8))))
         + gaussian(w-.955,.022)*(.25+.7*pow(abs(dot(n.xy,vec2(-.62,.78))),4.))
         + .035 + .05*sat(n.y);
  float absorption = .02+.05*sat(.4-n.y)
                   + gaussian(w-(ball ? .92 : .72),ball ? .055 : .15)*mix(.17,.24,sphere.w)
                   + gaussian(w-.995,.014)*mix(.5,.25,sphere.w);
  return vec2(sat(light),sat(absorption));
}

// 用有符号距离场绘制螺旋眼、挤眼、星星眼、爱心眼与眼睑。
float eye(vec2 p, float side) {
  p = (p-vec2(side*.33,.04))/features.x/1.28;
  float openness = expression.x*(1.-sat(features.y*side)), mode = features.z;
  if (mode > 3.5) {
    float a = atan(p.y,p.x*side)/6.2832, r = length(p);
    return max(r-.165, (abs(fract(r*13.-a-camera.w*1.6)-.5)-.24)*.077);
  }
  if (mode > 2.5) {
    p.x *= -side;
    return max(abs(p.x-.07+abs(p.y)*1.1)*.67-.027,abs(p.y)-.13);
  }
  if (mode > 1.5) {
    p = abs(p)/.17;
    return (pow(pow(p.x,.7)+pow(p.y,.7),1.43)-1.)*.1;
  }
  if (mode > .5) {
    p = p/.27+vec2(0,.5);
    p.x = abs(p.x);
    vec2 a = p-vec2(.25,.75), b = p-vec2(0,1), c = p-.5*max(p.x+p.y,0.);
    return .27*(p.x+p.y > 1. ? length(a)-.3536 : sqrt(min(dot(b,b),dot(c,c)))*sign(p.x-p.y));
  }
  float openAmount = smoothstep(.05,.75,openness);
  p.y += expression.w*(mix(9.,2.2,openAmount)*p.x*p.x - .05*(1.-openAmount));
  float w = mix(.024,.079,openAmount);
  vec2 extent = vec2(mix(.115,.004,openAmount),.088*openness);
  vec2 q = abs(p)-extent;
  float d = length(max(q,0.))+min(max(q.x,q.y),0.)-w;
  float lid = (extent.y+w)*(1.-2.*expression.y)+.035-abs(expression.z)*.085;
  lid = dot(p-vec2(0,lid),normalize(vec2(-expression.z*side*1.15,1)))-(1.-openAmount)*.3;
  float h = max(.045-abs(d-lid),0.);
  return max(d,lid)+h*h*5.5;
}

void drawFace(vec3 p, float pixel, float coverage, inout vec3 color, inout vec3 transmission) {
  if (p.z <= 0.) return;
  vec2 cheek = (p.xy-vec2(.56,-.2))*vec2(1.,1.5);
  float blush = features.w*(gaussian(length(cheek),.17)
              + gaussian(length(cheek+vec2(1.12,0.)),.17))*.55;
  color += transmission*vec3(1.,.42,.46)*blush*coverage;
  transmission *= 1.-blush*coverage;
  float d = min(eye(p.xy,-1.),eye(p.xy,1.));
  float v = effects.y*sat(.5-d/pixel/1.2)*smoothstep(0.,.25,p.z);
  color += transmission*colors[4]*(v + sphere.w*.3*effects.y*exp(-max(d,0.)*13.)*(1.-v));
  transmission *= 1.-v;
  vec2 shine = vec2(abs(p.x)-.33+(p.x>0. ? .03 : -.03),
                    p.y-.04-(.1-.2*expression.y)*expression.x)/features.x;
  color += .95*v*(1.-sphere.w)*sat((.034-length(shine))/pixel+.5)*step(.5,expression.x)*step(features.z,.5);
}

// 由球体前后两点与起伏液面的相对位置计算液体厚度。
void drawWater(vec3 n, float coverage, inout vec3 color, inout vec3 transmission) {
  float z = n.z*.95, w = length(n.xy);
  vec3 normal = normalize(vec3(-water.z,1.,.3));
  float wave = water.w*(.05*sin(n.x*7.+camera.w*7.) + .03*sin(n.x*13.-camera.w*11.));
  float front = dot(vec3(n.xy,z),normal) - water.y - wave;
  float back = dot(vec3(n.xy,-z),normal) - water.y - wave;
  bool crossing = front*back < 0.;
  float depth = front<0. && back<0. ? 1. : crossing ? min(front,back)/(min(front,back)-max(front,back)) : 0.;
  float density = (1.-exp(-depth*z*2.*mix(.5,.62,sphere.w)))*sat((1.-w)*9.)*coverage*.8;
  vec3 liquid = mix(colors[1],vec3(1),.12+.25*sat(n.y+.3));
  color += transmission*liquid*density;
  transmission *= 1.-density;
  if (crossing) {
    float line = gaussian(min(abs(front),abs(back)),.022)*.5*coverage*sat((1.-w)*7.);
    color += transmission*mix(colors[1],vec3(1),.6)*line;
    transmission *= 1.-line;
  }
  color += transmission*mix(colors[1],vec3(1),.25)*gaussian(length(n.xy-vec2(.18,-.62)),.34)
         * (.1+.2*water.x)*coverage;
}

vec3 jewel(vec2 m) {
  float w = length(m);
  float a = dot(m,vec2(-.56,.83)), b = dot(m,vec2(.83,.56));
  float key = (1.-smoothstep(.1,.17,abs(a-.62+.2*b*b)))*(1.-smoothstep(.3,.5,abs(b)));
  float glow = gaussian(a+.62-.2*b*b,.24)*gaussian(b,.62);
  float tone = sat(.46+.36*a+.6*glow-.28*pow(w,5.));
  vec3 hue = mix(colors[2]*.5,mix(colors[2],colors[3],tone*.85),sat(tone*1.7+.12))
           + colors[3]*water.x*(.2+.3*glow);
  float shine = sat(key*.8 + gaussian(a-.45,.3)*gaussian(b,.5)*.25
              + gaussian(w-.94,.04)*(.1+.8*pow(abs(a),4.)));
  return mix(hue,vec3(1),shine);
}

// 由近到远逐层累积折射偏移和透光量。
void main() {
  float pixel = camera.z/sphere.z;
  vec2 origin = ((gl_FragCoord.xy-.5*size)*camera.z-camera.xy-sphere.xy)/sphere.z;
  vec2 q = origin, displacement = vec2(0);
  vec3 color = vec3(0), transmission = vec3(1);
  float nearZ = 9.;
  bool ballVisible = true, jewelVisible = true;
  float inside = 0.;
  for (int i=0; i<6; i++) {
    vec2 l = shape*q, m = (q-gem.xy)/gem.w;
    float x = 1.-dot(l,l), y = 1.-dot(m,m);
    float ballZ = ballVisible && x>0. && nearZ>0. ? min(nearZ,sqrt(x)) : -9.;
    float gemZ = jewelVisible && y>0. && nearZ>gem.z+.9 ? min(nearZ,gem.z+.9+sqrt(y)*gem.w) : -9.;
    vec3 n;
    float ringZ = ring(q,nearZ,n), hit = max(ringZ,max(ballZ,gemZ));
    if (hit < -8.) break;
    if (hit == ballZ) {
      ballVisible = false;
      n = vec3(l,sqrt(x));
      float w = length(l), coverage = sat((1.-w)/pixel);
      inside = coverage;
      vec2 surface = glass(n,true)*(dot(displacement,displacement)>1e-6 ? .4 : 1.);
      drawFace(faceBasis*n,pixel,coverage,color,transmission);
      drawWater(n,coverage,color,transmission);
      color += transmission*surface.x*coverage;
      transmission *= mix(1.,(1.-surface.x)*(1.-surface.y),coverage);
      vec2 shift = l*(.05+.09*pow(w,3.)+.2*pow(w,10.))*coverage;
      displacement -= shift;
      q -= shift;
      nearZ = min(hit,.2);
    } else if (hit == gemZ) {
      jewelVisible = false;
      float coverage = sat((1.-length(m))*gem.w/pixel);
      float opacity = coverage*(1.-.2*sqrt(y));
      color += transmission*jewel(m)*opacity;
      transmission *= 1.-opacity;
      q -= m*gem.w*.35*coverage;
      nearZ = gem.z;
    } else {
      float w = length(n.xy), coverage = sat(.158*(1.-w)/pixel*.85);
      vec2 surface = glass(n,false);
      color += transmission*surface.x*coverage;
      transmission *= mix(1.,(1.-surface.x)*(1.-surface.y),coverage);
      vec2 shift = n.xy*.158*(.15+.6*w*w)*coverage;
      displacement -= shift;
      q -= shift;
      nearZ = hit-.01;
    }
    if (transmission.x+transmission.y+transmission.z < .03) break;
  }
  // 站在节点或按钮上时球里衬一层底色，连线和文字不会穿过脸。
  float lining = inside*effects.w;
  color += transmission*colors[5]*lining;
  transmission *= 1.-lining;
  vec4 behind = backdrop(q);
  color += transmission*behind.rgb;
  float alpha = 1.-dot(transmission,vec3(1./3.))*(1.-behind.a);
  float halo = length(origin-gem.xy)/gem.w;
  float shine = gem.z>0. ? sat(water.x)*.34*exp(-halo*halo*.42)*sat(halo-.7) : 0.;
  gl_FragColor = vec4(mix(color,colors[2],shine),mix(alpha,1.,shine));
}
