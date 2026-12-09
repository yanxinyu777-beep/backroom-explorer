// Standalone offline renderer. No CDN, image input, AI request or game state.
import { GLAZE_PROFILE_GLSL, GLAZE_PROFILE_VERSION } from './glaze-profile.js';
import { ROUNDED_BOX_GLSL, ROUNDED_BOX_VERSION, validateRoundedBox } from './rounded-box.js';
export const LIGHT_TRANSPORT_VERSION = 'matched-emitter-vndf-geometric-side-mis-v4';
export const NORMAL_SAMPLING_VERSION = 'heitz-2018-visible-ggx-reflection-pdf-v1';
export const CHROME_F0 = Object.freeze([0.550, 0.556, 0.554]);
export const MATERIAL_PARAMETER_VERSION = 'linear-chromium-f0-filtered-clean-glaze-v4';
const MATERIAL_PATTERNS = Object.freeze({ tile: 0, plain: 1, wallpaper: 2, carpet: 3 });

export function packMaterialOverrides(overrides = {}) {
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) throw new Error('MATERIAL_OVERRIDES_INVALID');
  const colours = [], parameters = [];
  for (const surface of ['floor', 'walls', 'ceiling']) {
    const value = overrides[surface];
    if (value === undefined) { colours.push([0, 0, 0, 0]); parameters.push([0, 0, 0, 0]); continue; }
    if (!value || !Array.isArray(value.albedo) || value.albedo.length !== 3
      || !value.albedo.every(x => Number.isFinite(x) && x >= 0 && x <= 1)
      || !Number.isFinite(value.roughness) || value.roughness < .06 || value.roughness > 1
      || !Number.isFinite(value.specular) || value.specular < 0 || value.specular > 1
      || !Object.hasOwn(MATERIAL_PATTERNS, value.pattern)) throw new Error('MATERIAL_OVERRIDE_INVALID');
    colours.push([...value.albedo, value.roughness]);
    parameters.push([value.specular, MATERIAL_PATTERNS[value.pattern], 1, 0]);
  }
  for (const key of Object.keys(overrides)) if (!['floor', 'walls', 'ceiling'].includes(key)) throw new Error('MATERIAL_SURFACE_UNKNOWN');
  return { colours, parameters };
}
export const validateMaterialOverrides = overrides => { packMaterialOverrides(overrides); return overrides; };

/** Deterministic generic acceleration only: exact objects/order identities
 * survive. Four-object leaves bound this balanced tree to 63 nodes at 128
 * objects, leaving ample space below Intel's 1024 fragment uniform vectors. */
export function buildSceneBVH(objects) {
  if (!Array.isArray(objects) || objects.length > 128) throw new Error('BVH_OBJECT_CAPACITY');
  const bounds = objects.map((object, index) => {
    if (![1, 2, 3, 4, 5, 6].includes(object.type) || ![...object.a, ...object.b, ...object.c].every(Number.isFinite)) throw new Error('BVH_OBJECT_INVALID');
    if (object.type === 6) validateRoundedBox(object.b, object.c[0]);
    const segment = object.type === 4 || object.type === 5;
    const low = [0, 1, 2].map(axis => segment
      ? Math.min(object.a[axis], object.b[axis]) - object.c[0]
      : object.a[axis] - object.b[axis]);
    const high = [0, 1, 2].map(axis => segment
      ? Math.max(object.a[axis], object.b[axis]) + object.c[0]
      : object.a[axis] + object.b[axis]);
    return { index, low, high, centre: low.map((value, axis) => (value + high[axis]) / 2) };
  });
  const nodes = [], order = [];
  const build = (items, depth) => {
    const low = [0, 1, 2].map(axis => Math.min(...items.map(item => item.low[axis])) - .00001);
    const high = [0, 1, 2].map(axis => Math.max(...items.map(item => item.high[axis])) + .00001);
    const id = nodes.length; const node = { low, high, depth }; nodes.push(node);
    if (items.length <= 4) { node.offset = order.length; node.count = items.length; order.push(...items.map(item => item.index)); }
    else {
      const extent = [0, 1, 2].map(axis => Math.max(...items.map(item => item.centre[axis])) - Math.min(...items.map(item => item.centre[axis])));
      const axis = extent.indexOf(Math.max(...extent));
      const sorted = [...items].sort((a, b) => a.centre[axis] - b.centre[axis] || a.index - b.index);
      const middle = Math.floor(sorted.length / 2);
      node.left = build(sorted.slice(0, middle), depth + 1); node.right = build(sorted.slice(middle), depth + 1);
    }
    return id;
  };
  if (bounds.length) build(bounds, 0);
  if (nodes.length > 64) throw new Error('BVH_NODE_CAPACITY');
  return { nodes, order, maxDepth: nodes.length ? Math.max(...nodes.map(node => node.depth)) : 0,
    low: nodes.map(node => [...node.low, node.count ? node.offset : node.left]),
    high: nodes.map(node => [...node.high, node.count ? -node.count : node.right]) };
}
// These exact helpers are also compiled by the isolated GPU energy check.
// Selection probabilities are importance sampling, never material strength.
export const LIGHT_TRANSPORT_GLSL = `
vec3 fresnel(float c,vec3 f0){return f0+(1.-f0)*pow(1.-clamp(c,0.,1.),5.);}
float powerHeuristic(float a,float b){float aa=a*a,bb=b*b;return aa/max(aa+bb,1e-20);}
float ggxDistribution(float nh,float alpha){float a2=alpha*alpha,d=nh*nh*(a2-1.)+1.;return a2/(PI*d*d);}
float smithG1(float nv,float alpha){return 2.*nv/max(nv+sqrt(alpha*alpha+(1.-alpha*alpha)*nv*nv),1e-7);}
float areaLightPdf(float distanceSquared,float cosLamp,float area){return distanceSquared/max(cosLamp*area,1e-8);}
float ggxReflectionPdf(float nv,float nh,float vh,float alpha,bool visible){
 float d=ggxDistribution(nh,alpha);
 // Visible-normal density G1(V)*dot(V,H)*D(H)/dot(n,V), followed
 // by the reflection Jacobian 1/(4*dot(V,H)). No material change.
 return visible?d*smithG1(nv,alpha)/(4.*nv):d*nh/(4.*vh);
}
vec3 opaqueBSDFForSampler(vec3 n,vec3 V,vec3 L,vec3 albedo,float rough,float metal,float chooseSpec,bool visible,out float pdf){
 float nv=dot(n,V),nl=dot(n,L);pdf=0.;if(nv<=0.||nl<=0.)return vec3(0);
 vec3 H=normalize(V+L);float nh=max(0.,dot(n,H)),vh=max(1e-7,dot(V,H));
 float alpha=max(.006,rough*rough),d=ggxDistribution(nh,alpha);
 float g=smithG1(nv,alpha)*smithG1(nl,alpha);
 vec3 F=fresnel(vh,mix(vec3(.04),albedo,metal));
 pdf=(1.-chooseSpec)*nl/PI+chooseSpec*ggxReflectionPdf(nv,nh,vh,alpha,visible);
 // Porcelain/polymer diffuse light passes through the dielectric coating
 // both on entry and exit. Half-vector Fresnel alone over-energizes grazing
 // views: the strong specular lobe otherwise keeps a full diffuse substrate.
 vec3 transmission=(1.-fresnel(nv,vec3(.04)))*(1.-fresnel(nl,vec3(.04)));
 return (1.-metal)*albedo*transmission/PI+F*d*g/(4.*nv*nl);
}
vec3 opaqueBSDF(vec3 n,vec3 V,vec3 L,vec3 albedo,float rough,float metal,float chooseSpec,out float pdf){
 return opaqueBSDFForSampler(n,V,L,albedo,rough,metal,chooseSpec,true,pdf);
}
vec3 ggxNormal(vec3 n,float rough,float u,float ph){
 float a=max(.006,rough*rough),c=sqrt((1.-u)/(1.+(a*a-1.)*u));
 vec3 t=normalize(cross(abs(n.y)<.99?vec3(0,1,0):vec3(1,0,0),n));
 float s=sqrt(max(0.,1.-c*c));return normalize(t*s*cos(ph)+cross(n,t)*s*sin(ph)+n*c);
}
vec3 ggxVisibleNormal(vec3 n,vec3 V,float rough,float u,float ph){
 // Heitz JCGT 2018: stretch the view, sample its projected hemisphere,
 // then transform the normal covector back. All input is in world space.
 float alpha=max(.006,rough*rough);
 vec3 tangent=normalize(cross(abs(n.y)<.99?vec3(0,1,0):vec3(1,0,0),n)),bitangent=cross(n,tangent);
 vec3 localView=vec3(dot(V,tangent),dot(V,bitangent),dot(V,n));
 vec3 stretched=normalize(vec3(alpha*localView.xy,localView.z));
 float lateral=dot(stretched.xy,stretched.xy);
 vec3 axis=lateral>1e-12?vec3(-stretched.y,stretched.x,0.)*inversesqrt(lateral):vec3(1,0,0);
 vec3 second=cross(stretched,axis);
 vec2 disk=sqrt(u)*vec2(cos(ph),sin(ph));float blend=.5*(1.+stretched.z);
 disk.y=mix(sqrt(max(0.,1.-disk.x*disk.x)),disk.y,blend);
 vec3 projected=disk.x*axis+disk.y*second+sqrt(max(0.,1.-dot(disk,disk)))*stretched;
 vec3 localNormal=normalize(vec3(alpha*projected.xy,max(0.,projected.z)));
 return normalize(tangent*localNormal.x+bitangent*localNormal.y+n*localNormal.z);
}
`;
const vertex = `#version 300 es
in vec2 position;
void main(){ gl_Position = vec4(position,0.,1.); }`;

const trace = (ceramicRim = '') => `#version 300 es
precision highp float;
precision highp int;
out vec4 colour;
uniform sampler2D previous;
uniform int sampleIndex;
uniform int objectCount;
uniform vec4 A[128];
uniform vec4 B[128];
uniform vec4 C[128];
uniform vec4 D[128];
uniform vec4 NodeLow[64];
uniform vec4 NodeHigh[64];
uniform ivec4 ObjectOrder[32];
uniform int bvhNodeCount;
uniform bool useBVH;
uniform bool useVisibleNormals;
uniform bool useGlazeDetail;
uniform uint randomSequenceSeed;
uniform vec4 SurfaceColourRough[3];
uniform vec4 SurfaceParameters[3];
uniform vec3 cameraPos;
uniform mat3 cameraBasis;
uniform float fovScale;
uniform vec3 room;
uniform vec3 lightCentre;
uniform vec2 lightHalf;
uniform vec3 lightRadiance;
const float PI=3.141592653589793;
const float INF=1e10;
uint rng;
float random(){rng^=rng<<13;rng^=rng>>17;rng^=rng<<5;return float(rng)/4294967296.;}
float hash(vec3 p){p=fract(p*.1031);p+=dot(p,p.yzx+33.33);return fract((p.x+p.y)*p.z);}
struct Hit { float t; vec3 n; int mat; int object; };
void update(inout Hit h,float t,vec3 n,int m,int obj){if(t>.000001&&t<h.t){h.t=t;h.n=n;h.mat=m;h.object=obj;}}
vec2 roots(vec3 ro,vec3 rd,vec3 centre,vec3 radius){
 vec3 p=(ro-centre)/radius;vec3 d=rd/radius;
 float a=dot(d,d),b=dot(p,d),c=dot(p,p)-1.;float disc=b*b-a*c;
 if(disc<0.)return vec2(INF);float s=sqrt(disc);return vec2((-b-s)/a,(-b+s)/a);
}
void intersectBox(inout Hit h,vec3 ro,vec3 rd,vec3 p,vec3 s,int m,int id){
 vec3 inv=1./rd;vec3 t0=(p-s-ro)*inv,t1=(p+s-ro)*inv;
 vec3 lo=min(t0,t1),hi=max(t0,t1);float tn=max(max(lo.x,lo.y),lo.z),tf=min(min(hi.x,hi.y),hi.z);
 if(tf<max(tn,0.))return;float t=tn>.000001?tn:tf;if(t>=h.t)return;
 vec3 q=(ro+rd*t-p)/s;vec3 aq=abs(q);vec3 n;
 if(aq.x>aq.y&&aq.x>aq.z)n=vec3(sign(q.x),0,0);else if(aq.y>aq.z)n=vec3(0,sign(q.y),0);else n=vec3(0,0,sign(q.z));
 // The existing luminaire's lower face is the emitter. A ceiling patch
 // hidden behind its solid bezel is NOT the sampled light source.
 vec3 qWorld=ro+rd*t;
 if(m==6&&n.y<-.5&&abs(qWorld.x-lightCentre.x)<lightHalf.x&&abs(qWorld.z-lightCentre.z)<lightHalf.y)m=9;
 update(h,t,n,m,id);
}
void intersectEllipsoid(inout Hit h,vec3 ro,vec3 rd,vec3 p,vec3 r,int m,int id){
 vec2 rt=roots(ro,rd,p,r);float t=rt.x>.000001?rt.x:rt.y;
 update(h,t,normalize((ro+rd*t-p)/(r*r)),m,id);
}
${ceramicRim}
void intersectBowl(inout Hit h,vec3 ro,vec3 rd,vec3 p,vec3 outer,vec3 inner,int id){
 vec2 rt=roots(ro,rd,p,outer);
 for(int k=0;k<2;k++){float t=rt[k];vec3 q=ro+rd*t-p;if(q.y<=0.&&dot(q/inner,q/inner)>=1.)update(h,t,normalize(q/(outer*outer)),0,id);}
 rt=roots(ro,rd,p,inner);
 for(int k=0;k<2;k++){float t=rt[k];vec3 q=ro+rd*t-p;if(q.y<=0.&&dot(q/outer,q/outer)<=1.001)update(h,t,-normalize(q/(inner*inner)),0,id);}
 ${ceramicRim ? 'intersectCeramicRim(h,ro-p,rd,inner.xz,outer.xz,id);' : `float t=(p.y-ro.y)/rd.y;vec3 q=ro+rd*t-p;
 float a=q.x*q.x/(outer.x*outer.x)+q.z*q.z/(outer.z*outer.z);
 float b=q.x*q.x/(inner.x*inner.x)+q.z*q.z/(inner.z*inner.z);
 if(a<=1.&&b>=1.)update(h,t,vec3(0,1,0),0,id);`}
}
void intersectCapsule(inout Hit h,vec3 ro,vec3 rd,vec3 pa,vec3 pb,float r,int m,int id){
 vec3 ba=pb-pa,oa=ro-pa;float baba=dot(ba,ba),bard=dot(ba,rd),baoa=dot(ba,oa);
 float aa=baba-bard*bard,bb=baba*dot(rd,oa)-baoa*bard;
 float cc=baba*dot(oa,oa)-baoa*baoa-r*r*baba;float disc=bb*bb-aa*cc;
 if(disc>=0.&&abs(aa)>1e-10){float t=(-bb-sqrt(disc))/aa;float y=baoa+t*bard;
  if(y>0.&&y<baba)update(h,t,normalize(oa+t*rd-ba*y/baba),m,id);}
 // Hemispherical endcaps only: internal sphere boundaries are not geometry.
 vec2 ra=roots(ro,rd,pa,vec3(r)),rb=roots(ro,rd,pb,vec3(r));
 for(int k=0;k<2;k++){
  vec3 p=ro+rd*ra[k];if(dot(p-pa,ba)<=0.)update(h,ra[k],normalize(p-pa),m,id);
  p=ro+rd*rb[k];if(dot(p-pb,ba)>=0.)update(h,rb[k],normalize(p-pb),m,id);
 }
}
void intersectCylinder(inout Hit h,vec3 ro,vec3 rd,vec3 pa,vec3 pb,float r,int m,int id){
 vec3 ba=pb-pa,oa=ro-pa;float baba=dot(ba,ba),bard=dot(ba,rd),baoa=dot(ba,oa);
 float aa=baba-bard*bard,bb=baba*dot(rd,oa)-baoa*bard;
 float cc=baba*dot(oa,oa)-baoa*baoa-r*r*baba;float disc=bb*bb-aa*cc;
 if(disc>=0.&&abs(aa)>1e-10){
  vec2 ts=vec2((-bb-sqrt(disc))/aa,(-bb+sqrt(disc))/aa);
  for(int k=0;k<2;k++){float t=ts[k],y=baoa+t*bard;if(y>0.&&y<baba)update(h,t,normalize(oa+t*rd-ba*y/baba),m,id);}
 }
 if(abs(bard)>1e-10)for(int end=0;end<2;end++){
  float target=end==0?0.:baba;float t=(target-baoa)/bard;vec3 q=oa+rd*t-ba*target/baba;
  if(dot(q,q)<=r*r)update(h,t,normalize(ba)*(end==0?-1.:1.),m,id);
 }
}
${ROUNDED_BOX_GLSL}
void intersectObject(inout Hit h,vec3 ro,vec3 rd,int i){
 int typ=int(A[i].w),mat=int(D[i].x);vec3 mn,mx;
 if(typ==4||typ==5){mn=min(A[i].xyz,B[i].xyz)-C[i].xxx;mx=max(A[i].xyz,B[i].xyz)+C[i].xxx;}
 else{mn=A[i].xyz-B[i].xyz;mx=A[i].xyz+B[i].xyz;}
 vec3 t0=(mn-ro)/rd,t1=(mx-ro)/rd;vec3 lo=min(t0,t1),hi=max(t0,t1);
 float tn=max(max(lo.x,lo.y),lo.z),tf=min(min(hi.x,hi.y),hi.z);
 if(tf<max(tn,0.)||tn>h.t)return;
 if(typ==1)intersectBox(h,ro,rd,A[i].xyz,B[i].xyz,mat,i);
 else if(typ==2)intersectEllipsoid(h,ro,rd,A[i].xyz,B[i].xyz,mat,i);
 else if(typ==3)intersectBowl(h,ro,rd,A[i].xyz,B[i].xyz,C[i].xyz,i);
 else if(typ==4)intersectCapsule(h,ro,rd,A[i].xyz,B[i].xyz,C[i].x,mat,i);
 else if(typ==5)intersectCylinder(h,ro,rd,A[i].xyz,B[i].xyz,C[i].x,mat,i);
 else intersectRoundedBox(h,ro,rd,A[i].xyz,B[i].xyz,C[i].x,mat,i);
}
bool nodeHit(int id,vec3 ro,vec3 rd,float maxT,out float nearT){
 float low=-INF,high=INF;
 for(int axis=0;axis<3;axis++){
  if(abs(rd[axis])<1e-12){if(ro[axis]<NodeLow[id][axis]||ro[axis]>NodeHigh[id][axis])return false;}
  else{float a=(NodeLow[id][axis]-ro[axis])/rd[axis],b=(NodeHigh[id][axis]-ro[axis])/rd[axis];low=max(low,min(a,b));high=min(high,max(a,b));}
 }
 nearT=max(low,0.);return high>=nearT&&low<=maxT;
}
Hit scene(vec3 ro,vec3 rd){
 Hit h;h.t=INF;h.n=vec3(0);h.mat=0;h.object=-1;
 // Camera is inside a closed room; all planes face inwards.
 float t=-ro.y/rd.y;vec3 p=ro+rd*t;
 if(abs(p.x)<=room.x*.5&&abs(p.z)<=room.z*.5)update(h,t,vec3(0,1,0),7,-1);
 t=(room.y-ro.y)/rd.y;p=ro+rd*t;
 if(abs(p.x)<=room.x*.5&&abs(p.z)<=room.z*.5){
  update(h,t,vec3(0,-1,0),8,-2);
 }
 for(int side=0;side<2;side++){
  float s=side==0?-1.:1.;t=(s*room.x*.5-ro.x)/rd.x;p=ro+rd*t;
  if(p.y>=0.&&p.y<=room.y&&abs(p.z)<=room.z*.5)update(h,t,vec3(-s,0,0),10,-3-side);
  t=(s*room.z*.5-ro.z)/rd.z;p=ro+rd*t;
  if(p.y>=0.&&p.y<=room.y&&abs(p.x)<=room.x*.5)update(h,t,vec3(0,0,-s),10,-5-side);
 }
 if(!useBVH){for(int i=0;i<128;i++){if(i>=objectCount)break;intersectObject(h,ro,rd,i);}}
 else if(bvhNodeCount>0){
  int stack[16];int top=0;stack[top++]=0;
  for(int visit=0;visit<128;visit++){
   if(top<=0)break;int id=stack[--top];float nearT;
   if(!nodeHit(id,ro,rd,h.t,nearT))continue;
   int marker=int(NodeHigh[id].w);
   if(marker<0){int offset=int(NodeLow[id].w);for(int k=0;k<4;k++){if(k>=-marker)break;int slot=offset+k;int i=ObjectOrder[slot/4][slot%4];intersectObject(h,ro,rd,i);}}
   else{int left=int(NodeLow[id].w),right=marker;float a,b;bool hl=nodeHit(left,ro,rd,h.t,a),hr=nodeHit(right,ro,rd,h.t,b);
    if(hl&&hr){if(a<b){stack[top++]=right;stack[top++]=left;}else{stack[top++]=left;stack[top++]=right;}}
    else if(hl)stack[top++]=left;else if(hr)stack[top++]=right;
   }
  }
 }
 return h;
}
vec3 basisSample(vec3 n,vec3 local){vec3 t=normalize(cross(abs(n.y)<.99?vec3(0,1,0):vec3(1,0,0),n));return normalize(t*local.x+cross(n,t)*local.y+n*local.z);}
vec3 cosineSample(vec3 n){float u=random(),p=2.*PI*random();return basisSample(n,vec3(sqrt(u)*cos(p),sqrt(u)*sin(p),sqrt(1.-u)));}
${GLAZE_PROFILE_GLSL}
void material(Hit h,vec3 p,inout vec3 n,out vec3 albedo,out float rough,out float metal,out float specular){
 albedo=vec3(.77,.782,.777);rough=.12;metal=0.;specular=.20;
 // Measured chromium linear reflectance, not the near-aluminium .9 preset.
 if(h.mat==1){albedo=vec3(${CHROME_F0.join(',')});rough=.06;metal=1.;specular=1.;}
 else if(h.mat==2){albedo=vec3(.83);rough=.23;specular=.16;}
 else if(h.mat==3){albedo=vec3(.78,.79,.783);rough=.30;specular=.12;}
 else if(h.mat==4){albedo=vec3(.065);rough=.34;specular=.14;}
 else if(h.mat==6){albedo=vec3(.85);rough=.20;specular=.12;}
 else if(h.mat==8){albedo=vec3(.81);rough=.65;specular=.07;}
 else if((h.mat==7||h.mat==10)&&(SurfaceParameters[h.mat==7?0:1].z<.5||SurfaceParameters[h.mat==7?0:1].y<.5)){
  vec2 uv=h.mat==7?p.xz:abs(n.x)>.5?p.zy:p.xy;
  vec2 cell=floor((uv+.15)/.30);vec2 f=fract((uv+.15)/.30)*.30;
  float edge=min(min(f.x,.30-f.x),min(f.y,.30-f.y));
  float grout=1.-smoothstep(.0008,.0028,edge);
  float variation=hash(vec3(cell,h.object))-.5;
  albedo=mix(vec3(.78+variation*.018,.792+variation*.018,.785+variation*.018),vec3(.57,.584,.57),grout);
  rough=mix(.12,.67,grout);specular=mix(.22,.04,grout);
  // Keep the previous average glaze roughness, without discontinuous
  // subpixel random cells that appear as photograph noise.
  rough+=.007*(1.-grout);
  if(edge<.005&&edge>.001){
   vec2 grad=vec2(f.x<.15?1.:-1.,f.y<.15?1.:-1.);
   if(min(f.x,.30-f.x)>min(f.y,.30-f.y))grad.x=0.;else grad.y=0.;
   vec3 tangent=h.mat==7?vec3(grad.x,0,grad.y):abs(n.x)>.5?vec3(0,grad.y,grad.x):vec3(grad.x,grad.y,0);
   n=normalize(n+tangent*.08*sin((edge-.001)/.004*PI));
  }
 }
 if(h.mat==7||h.mat==10||h.mat==8){
  int surface=h.mat==7?0:h.mat==10?1:2;vec4 parameters=SurfaceParameters[surface];
  if(parameters.z>.5){
   vec4 base=SurfaceColourRough[surface];albedo=base.rgb;rough=base.a;specular=parameters.x;
   vec2 uv=h.mat==7||h.mat==8?p.xz:abs(n.x)>.5?p.zy:p.xy;int pattern=int(parameters.y);
   if(pattern==0){vec2 f=fract((uv+.15)/.30)*.30;float edge=min(min(f.x,.30-f.x),min(f.y,.30-f.y));
    float grout=1.-smoothstep(.0008,.0028,edge);albedo=mix(albedo,albedo*.73,grout);rough=mix(rough,.67,grout);}
   else if(pattern==2){
    // A source-permitted repeated geometric wallpaper, not an added picture,
    // symbol, writing, stain or source claim about an exact historical motif.
    vec2 q=fract(uv/vec2(.22,.28))-.5;float oval=abs(length(q*vec2(1.8,1.5))-.54);
    float ink=1.-smoothstep(.022,.035,oval);albedo*=1.-.11*ink;
   }else if(pattern==3){
    // Sub-millimetre fibre density modulates material, never image noise.
    float fibres=hash(floor(p*1800.));albedo*=.98+.04*fibres;rough=clamp(rough+.02*(fibres-.5),.06,1.);
   }
  }
 }
 bool tile=h.mat==7||h.mat==10;
 if(tile){int surface=h.mat==7?0:1;tile=SurfaceParameters[surface].z<.5||SurfaceParameters[surface].y<.5;}
 if(useGlazeDetail&&(h.mat==0||tile)){
  vec3 baseNormal=n;
  // This is a conservative primary-ray footprint, not an invented painted
  // spot. Tiny waves filter out with distance; colour/albedo never changes.
  float footprint=length(p-cameraPos)*2.*fovScale/1024.;
  vec4 glaze=cleanWorldGlazeProfile(p,footprint);
  vec3 surfaceGradient=glaze.yzw-baseNormal*dot(glaze.yzw,baseNormal);
  n=normalize(baseNormal-surfaceGradient);
  rough=clamp(rough+.006*glaze.x/.00000445,.06,1.);
 }
}
${LIGHT_TRANSPORT_GLSL}
vec3 integrate(vec3 ro,vec3 rd){
 vec3 energy=vec3(1),result=vec3(0);
 vec3 previousScatter=ro;float previousPdf=0.;bool previousDelta=true;
 int opaqueBounces=0;
 for(int bounce=0;bounce<12;bounce++){
  Hit h=scene(ro,rd);if(h.t==INF)break;vec3 p=ro+rd*h.t,n=h.n;
  if(h.mat==9){
   float w=1.;if(!previousDelta){float d2=dot(p-previousScatter,p-previousScatter);
    float pl=areaLightPdf(d2,max(0.,rd.y),4.*lightHalf.x*lightHalf.y);w=powerHeuristic(previousPdf,pl);}
   result+=energy*lightRadiance*w;break;
  }
  if(h.mat==5){
   bool entering=dot(rd,n)<0.;vec3 nn=entering?n:-n;float eta=entering?1./1.333:1.333;
   float fr=.0203+.9797*pow(1.-max(0.,dot(-rd,nn)),5.);
   vec3 refracted=refract(rd,nn,eta);
   bool reflected=random()<fr||dot(refracted,refracted)<.01;
   rd=reflected?reflect(rd,nn):normalize(refracted);
   if(!reflected)energy*=eta*eta;
   // A delta refraction/reflection is not an alternative straight NEE path.
   previousDelta=true;
   // A millimetre water bead touches a wall. A room-scale epsilon would jump
   // behind that wall on exit and incorrectly paint the drop's centre black.
   ro=p+rd*.000002;continue;
  }
  if(opaqueBounces++>=5)break;
  if(dot(n,rd)>0.)n=-n;vec3 geometricNormal=n;
  vec3 albedo;float rough,metal,specular;material(h,p,n,albedo,rough,metal,specular);
  // Bump mapping cannot turn the opposite side of a closed surface into
  // visible reflective geometry, or move a shadow ray through that surface.
  if(dot(n,-rd)<=0.)n=geometricNormal;
  vec3 V=-rd;float chooseSpec=metal>.5?.96:specular;
  vec3 lightPos=lightCentre+vec3((random()*2.-1.)*lightHalf.x,0,(random()*2.-1.)*lightHalf.y);
  vec3 L=lightPos-p;float dist=length(L);L/=dist;
  float cosNL=max(0.,dot(n,L));float cosLamp=max(0.,L.y);
  if(cosNL>0.&&cosLamp>0.&&dot(geometricNormal,L)>0.){
   Hit shadow=scene(p+geometricNormal*.00025,L);
   if(shadow.t>=dist-.001||shadow.mat==9){
    float pb;vec3 brdf=opaqueBSDFForSampler(n,V,L,albedo,rough,metal,chooseSpec,useVisibleNormals,pb);
    float pl=areaLightPdf(dist*dist,cosLamp,4.*lightHalf.x*lightHalf.y);
    result+=energy*brdf*lightRadiance*cosNL*powerHeuristic(pl,pb)/pl;
   }
  }
  vec3 next;
  if(random()<chooseSpec){
   float u=random(),ph=2.*PI*random();
   vec3 H=useVisibleNormals?ggxVisibleNormal(n,V,rough,u,ph):ggxNormal(n,rough,u,ph);next=reflect(rd,H);
  }else next=cosineSample(n);
  float pb;vec3 brdf=opaqueBSDFForSampler(n,V,next,albedo,rough,metal,chooseSpec,useVisibleNormals,pb);
  if(pb<=0.||dot(n,next)<=0.||dot(geometricNormal,next)<=0.)break;
  energy*=brdf*dot(n,next)/pb;rd=next;
  previousScatter=p;previousPdf=pb;previousDelta=false;
  ro=p+geometricNormal*.0003;
  if(opaqueBounces>=3){float q=clamp(max(max(energy.x,energy.y),energy.z),.10,.9);if(random()>q)break;energy/=q;}
 }
 return result;
}
void main(){
 ivec2 pixel=ivec2(gl_FragCoord.xy);rng=uint(pixel.x)*1973u+uint(pixel.y)*9277u+uint(sampleIndex+1)*26699u+89173u+randomSequenceSeed*273326509u;
 if(sampleIndex<0){
  vec2 centreUV=gl_FragCoord.xy/1024.*2.-1.;vec3 centreRD=normalize(cameraBasis*vec3(centreUV*fovScale,-1.));
  Hit guide=scene(cameraPos,centreRD);colour=vec4(guide.n,guide.t);return;
 }
 vec2 uv=(gl_FragCoord.xy+vec2(random()-.5,random()-.5))/1024.*2.-1.;
 vec3 rd=normalize(cameraBasis*vec3(uv*fovScale,-1.));
 vec3 value=integrate(cameraPos,rd);
 vec3 old=texelFetch(previous,pixel,0).rgb;
 colour=vec4((old*float(sampleIndex)+value)/float(sampleIndex+1),1.);
}`;

const display = `#version 300 es
precision highp float;
uniform sampler2D frame;
uniform sampler2D guide;
out vec4 colour;
vec3 aces(vec3 x){return clamp((x*(2.51*x+.03))/(x*(2.43*x+.59)+.14),0.,1.);}
void main(){
 ivec2 pixel=ivec2(gl_FragCoord.xy);vec3 centre=texelFetch(frame,pixel,0).rgb;vec4 geometry=texelFetch(guide,pixel,0);
 vec3 sum=vec3(0);float total=0.;
 // Full native-resolution, geometry-guided radiance denoising. No resizing,
 // generative repainting or copying pixels between the three cameras.
 for(int y=-2;y<=2;y++)for(int x=-2;x<=2;x++){
  ivec2 q=clamp(pixel+ivec2(x,y),ivec2(0),ivec2(1023));vec3 c=texelFetch(frame,q,0).rgb;vec4 g=texelFetch(guide,q,0);
  vec3 delta=c-centre;float normal=pow(max(0.,dot(geometry.xyz,g.xyz)),32.);
  float weight=exp(-float(x*x+y*y)/5.)*normal*exp(-abs(g.w-geometry.w)*60.)*exp(-dot(delta,delta)/.007);
  sum+=c*weight;total+=weight;
 }
 vec3 c=total>.01?sum/total:centre;colour=vec4(pow(aces(c*.66),vec3(1./2.2)),1.);
}`;

function program(gl, vs, fs) {
  const compile = (kind, source) => {
    const shader = gl.createShader(kind); gl.shaderSource(shader, source); gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
    return shader;
  };
  const p = gl.createProgram(); gl.attachShader(p, compile(gl.VERTEX_SHADER, vs)); gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  return p;
}
const subtract = (a, b) => a.map((v, i) => v - b[i]);
const normal = (v) => { const l = Math.hypot(...v); return v.map((x) => x / l); };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

export function validateEmitterSurface(world) {
  const { centre, halfSize } = world.recipe.light;
  const fixtures = world.objects.filter(o => o.type === 1 && o.mat === 6
    && Math.abs(centre[1] - (o.a[1] - o.b[1])) < 1e-8
    && Math.abs(centre[0] - o.a[0]) + halfSize[0] <= o.b[0]
    && Math.abs(centre[2] - o.a[2]) + halfSize[1] <= o.b[2]);
  if (fixtures.length !== 1 || halfSize.some(x => !(x > 0))) throw new Error('UNMATCHED_ACTUAL_AREA_EMITTER');
  return { object: fixtures[0].name, centre: [...centre], halfSize: [...halfSize], lowerFace: true };
}

export async function createRenderer(canvas, world, { accelerator = 'bvh', normalSampling = 'vndf', glazeDetail = true } = {}) {
  if (!['bvh', 'linear'].includes(accelerator)) throw new Error('ACCELERATOR_UNKNOWN');
  if (!['vndf', 'ndf'].includes(normalSampling)) throw new Error('NORMAL_SAMPLING_UNKNOWN');
  if (typeof glazeDetail !== 'boolean') throw new Error('GLAZE_DETAIL_INVALID');
  const emitter = validateEmitterSurface(world);
  const acceleration = buildSceneBVH(world.objects);
  const materials = packMaterialOverrides(world.materialOverrides);
  const rimStudy=world.recipe.interpretation.ceramicRimStudy;
  let ceramicRim='';
  if(rimStudy){
    const { CERAMIC_RIM_GLSL, CERAMIC_RIM_VERSION, ceramicRimHeight }=await import('./ceramic-rim.js');
    const bowls=world.objects.filter(o=>o.type===3);
    if(rimStudy.version!==CERAMIC_RIM_VERSION || !bowls.length || rimStudy.bowls!==bowls.length)
      throw Error('CERAMIC_RIM_STUDY_INVALID');
    for(const b of bowls)ceramicRimHeight(b.b,b.c);
    ceramicRim=CERAMIC_RIM_GLSL;
  }
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
  if (!gl || !gl.getExtension('EXT_color_buffer_float')) throw new Error('WebGL2 浮点累积不可用，不可降级为低质图片。');
  if (world.objects.length > 128) throw new Error('geometry capacity exceeded');
  const traceProgram = program(gl, vertex, trace(ceramicRim)), displayProgram = program(gl, vertex, display);
  const verts = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, verts);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const frames = [0, 1, 2].map(() => {
    const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 1024, 1024, 0, gl.RGBA, gl.FLOAT, null);
    const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('float framebuffer incomplete');
    return { tex, fb };
  });
  const loc = (p, name) => gl.getUniformLocation(p, name);
  const use = (p) => { gl.useProgram(p); gl.bindBuffer(gl.ARRAY_BUFFER, verts); const a = gl.getAttribLocation(p, 'position'); gl.enableVertexAttribArray(a); gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0); };
  use(traceProgram);
  for (const [key, array] of Object.entries({ A: world.objects.map(o => [...o.a, o.type]), B: world.objects.map(o => [...o.b, 0]), C: world.objects.map(o => [...o.c, 0]), D: world.objects.map(o => [o.mat, 0, 0, 0]) })) gl.uniform4fv(loc(traceProgram, `${key}[0]`), new Float32Array(array.flat()));
  if (acceleration.nodes.length) {
    gl.uniform4fv(loc(traceProgram, 'NodeLow[0]'), new Float32Array(acceleration.low.flat()));
    gl.uniform4fv(loc(traceProgram, 'NodeHigh[0]'), new Float32Array(acceleration.high.flat()));
    const order = [...acceleration.order]; while (order.length % 4) order.push(0);
    gl.uniform4iv(loc(traceProgram, 'ObjectOrder[0]'), new Int32Array(order));
  }
  gl.uniform1i(loc(traceProgram, 'bvhNodeCount'), acceleration.nodes.length);
  gl.uniform1i(loc(traceProgram, 'useBVH'), accelerator === 'bvh' ? 1 : 0);
  gl.uniform1i(loc(traceProgram, 'useVisibleNormals'), normalSampling === 'vndf' ? 1 : 0);
  gl.uniform1i(loc(traceProgram, 'useGlazeDetail'), glazeDetail ? 1 : 0);
  gl.uniform4fv(loc(traceProgram, 'SurfaceColourRough[0]'), new Float32Array(materials.colours.flat()));
  gl.uniform4fv(loc(traceProgram, 'SurfaceParameters[0]'), new Float32Array(materials.parameters.flat()));
  gl.uniform1i(loc(traceProgram, 'objectCount'), world.objects.length);
  gl.uniform3fv(loc(traceProgram, 'room'), world.recipe.interpretation.room);
  gl.uniform3fv(loc(traceProgram, 'lightCentre'), world.recipe.light.centre);
  gl.uniform2fv(loc(traceProgram, 'lightHalf'), world.recipe.light.halfSize);
  gl.uniform3fv(loc(traceProgram, 'lightRadiance'), world.recipe.light.radiance);
  const debug = gl.getExtension('WEBGL_debug_renderer_info');
  const check = (stage) => { const error = gl.getError(); if (error !== gl.NO_ERROR) throw new Error(`WebGL ${stage}: ${error}`); };
  check('initialisation');
  let currentFrame = 0, sampleIndex = 0;
  function setCamera(camera, { seed = 0 } = {}) {
    if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new Error('RANDOM_SEQUENCE_SEED_INVALID');
    const back = normal(subtract(camera.position, camera.target)), right = normal(cross([0, 1, 0], back)), up = cross(back, right);
    use(traceProgram); gl.uniform3fv(loc(traceProgram, 'cameraPos'), camera.position);
    gl.uniformMatrix3fv(loc(traceProgram, 'cameraBasis'), false, new Float32Array([...right, ...up, ...back]));
    gl.uniform1f(loc(traceProgram, 'fovScale'), Math.tan(camera.fov * Math.PI / 360));
    gl.uniform1ui(loc(traceProgram, 'randomSequenceSeed'), seed);
    sampleIndex = 0; currentFrame = 0;
    for (const f of frames) { gl.bindFramebuffer(gl.FRAMEBUFFER, f.fb); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); }
    gl.bindFramebuffer(gl.FRAMEBUFFER, frames[2].fb); gl.bindTexture(gl.TEXTURE_2D, frames[0].tex);
    gl.uniform1i(loc(traceProgram, 'previous'), 0); gl.uniform1i(loc(traceProgram, 'sampleIndex'), -1); gl.drawArrays(gl.TRIANGLES, 0, 3);
    check('camera setup');
  }
  async function batch(count) {
    use(traceProgram); gl.viewport(0, 0, 1024, 1024);
    for (let i = 0; i < count; i++) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, frames[1 - currentFrame].fb);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, frames[currentFrame].tex);
      gl.uniform1i(loc(traceProgram, 'previous'), 0); gl.uniform1i(loc(traceProgram, 'sampleIndex'), sampleIndex++);
      check('sample uniforms');
      gl.drawArrays(gl.TRIANGLES, 0, 3); currentFrame = 1 - currentFrame;
      check('sample draw');
      // Explicit completion prevents minutes of queued work / driver timeouts.
      gl.finish();
      if (gl.isContextLost()) throw new Error('render context lost; no partial image qualifies');
    }
    return { samples: sampleIndex };
  }
  function present() {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); use(displayProgram);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, frames[currentFrame].tex); gl.uniform1i(loc(displayProgram, 'frame'), 0);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, frames[2].tex); gl.uniform1i(loc(displayProgram, 'guide'), 1);
    gl.drawArrays(gl.TRIANGLES, 0, 3); gl.finish();
    check('display draw');
    const err = gl.getError(); if (err !== gl.NO_ERROR) throw new Error(`WebGL error ${err}`);
    return { samples: sampleIndex };
  }
  return { setCamera, batch, present, cameras: world.recipe.cameras,
    readGeometry: () => { const pixels = new Float32Array(1024 * 1024 * 4); gl.bindFramebuffer(gl.FRAMEBUFFER, frames[2].fb);
      gl.readPixels(0, 0, 1024, 1024, gl.RGBA, gl.FLOAT, pixels); check('geometry read'); return pixels; },
    readRadiance: () => { const pixels = new Float32Array(1024 * 1024 * 4); gl.bindFramebuffer(gl.FRAMEBUFFER, frames[currentFrame].fb);
      gl.readPixels(0, 0, 1024, 1024, gl.RGBA, gl.FLOAT, pixels); check('radiance read'); return pixels; },
    transport: { version: LIGHT_TRANSPORT_VERSION, emitter,
      normalSamplingVersion: NORMAL_SAMPLING_VERSION, normalSampling,
      materialParameterVersion: MATERIAL_PARAMETER_VERSION, chromeF0: [...CHROME_F0], accelerator,
      glazeProfileVersion: GLAZE_PROFILE_VERSION, glazeDetail,
      roundedBoxVersion: ROUNDED_BOX_VERSION,
      glazeProfileIsArtInterpretation: true,
      bvh: { objects: world.objects.length, nodes: acceleration.nodes.length, maxDepth: acceleration.maxDepth },
      ...(rimStudy?{ceramicRimStudy:rimStudy, cameraAndLightSettingsUnchanged:true}:{}),
      emissionAndNextEventSamplingShareSurface: true, geometryAndCamerasUnchanged: !rimStudy,
      completeMixtureBRDFAndPDF: true, multipleImportanceSampling: true, radianceClipping: false },
    device: { vendor: debug ? gl.getParameter(debug.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR), renderer: debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER), maxFragmentUniformVectors: gl.getParameter(gl.MAX_FRAGMENT_UNIFORM_VECTORS) },
    png: () => canvas.toDataURL('image/png').split(',')[1],
  };
}
