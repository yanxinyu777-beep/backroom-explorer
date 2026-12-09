// Fully original experimental geometry, not a measured article fact.
// A half-ellipse closes the ring between the original inner/outer shells.
// Colours, lighting, camera, full native resolution and publication gates
// are not part of this experiment.
export const CERAMIC_RIM_VERSION='elliptic-rolled-ceramic-rim-study-v1';
const maxHeight=.006;
const scale=.22;
const radius=(xz,r)=>Math.hypot(xz[0]/r[0],xz[1]/r[1]);
export function ceramicRimHeight(outer,inner){
  if(![outer,inner].every(v=>Array.isArray(v)&&v.length===3&&v.every(x=>Number.isFinite(x)&&x>0))
    ||inner.some((n,i)=>n>=outer[i]))throw Error('CERAMIC_SHELL_INVALID');
  return Math.min(maxHeight,scale*Math.min(outer[0]-inner[0],outer[2]-inner[2]));
}
export function ceramicRimSurface(xz,outer,inner){
  const ri=radius(xz,[inner[0],inner[2]]),ro=radius(xz,[outer[0],outer[2]]);
  if(ri<1-1e-10||ro>1+1e-10)return null;
  const u=Math.max(0,Math.min(1,(ri-1)/(ri-ro))), w=2*u-1, height=ceramicRimHeight(outer,inner);
  return {u, rise:height*Math.sqrt(Math.max(0,1-w*w))};
}

export function withCeramicRimStudy(base){
  const world=structuredClone(base), bowls=world.objects.filter(o=>o.type===3);
  if(!bowls.length||world.recipe.interpretation.ceramicRimStudy)throw Error('CERAMIC_STUDY_REQUIRES_BOWLS');
  const mounts=new Map();
  for(const bowl of bowls){
    ceramicRimHeight(bowl.b,bowl.c);
    // The prototype builds a bottle from multiple primitives. Lift only an
    // existing base that actually sat on the old horizontal annulus; all its
    // attached primitives travel together. No floating cap, new prop or light.
    for(const base of world.objects){
      if(base.type!==5||base.mat!==2||!base.name.endsWith('-body')||Math.abs(base.a[1]-bowl.a[1])>1e-8)continue;
      const profile=ceramicRimSurface([base.a[0]-bowl.a[0],base.a[2]-bowl.a[2]],bowl.b,bowl.c);
      if(!profile)continue;
      const prefix=base.name.slice(0,-4);
      if(mounts.has(prefix))throw Error('CERAMIC_MOUNT_AMBIGUOUS');
      // A flat base crosses some of the cap's arc. Rest on its crest rather
      // than move through it or guess from a point at the bottle's centre.
      if(profile.u<.32||profile.u>.68)throw Error('CERAMIC_MOUNT_NOT_ON_CREST');
      mounts.set(prefix,ceramicRimHeight(bowl.b,bowl.c));
    }
  }
  for(const [prefix,rise] of mounts)for(const part of world.objects.filter(o=>o.name.startsWith(prefix))){
    part.a[1]+=rise;if(part.type===4||part.type===5)part.b[1]+=rise;
  }
  world.recipe.interpretation.ceramicRimStudy={
    version:CERAMIC_RIM_VERSION,
    scope:'Independent manufacturing-detail study; closed shell geometry, not an additional source fact.',
    bowls:bowls.length, liftedExistingMounts:mounts.size,
  };
  if(world.recipe.interpretation.fixtureDisclosure)
    world.recipe.interpretation.fixtureDisclosure='盆口沿内外壳加入相连的圆润上沿。瓷器和所承托洗护瓶的毫米级制造造型属于取景美术，不是来源新增事实。';
  return world;
}

export const CERAMIC_RIM_GLSL=`
vec2 rimCylinderInterval(vec2 origin,vec2 dir,vec2 radius){
 vec2 o=origin/radius,d=dir/radius;float a=dot(d,d),b=dot(o,d),c=dot(o,o)-1.;
 if(a<1e-12)return c<=0.?vec2(-INF,INF):vec2(INF,-INF);
 float disc=b*b-a*c;if(disc<0.)return vec2(INF,-INF);
 float v=sqrt(disc);return vec2((-b-v)/a,(-b+v)/a);
}
float rimValue(vec3 p,vec2 ri,vec2 ro,float height){
 float inner=length(p.xz/ri),outer=length(p.xz/ro);
 float u=(inner-1.)/max(1e-7,inner-outer);
 float s=2.*u-1.,y=p.y/height;return s*s+y*y-1.;
}
float rimSpan(vec3 o,vec3 d,vec2 ri,vec2 ro,float height,float low,float high){
 if(high<=low)return INF;
 float fl=rimValue(o+d*low,ri,ro,height),fh=rimValue(o+d*high,ri,ro,height);
 if(fl>0.&&fh>0.){
  // Both sides can be outside on an oblique ray. Refine the local minimum
  // only within the appropriate clipped half-ring, then bisect entry.
  float a=low,b=high;
  for(int i=0;i<10;i++){
   float x=mix(a,b,.33),y=mix(a,b,.67);
   if(rimValue(o+d*x,ri,ro,height)<rimValue(o+d*y,ri,ro,height))b=y;else a=x;
  }
  high=(a+b)*.5;fh=rimValue(o+d*high,ri,ro,height);if(fh>0.)return INF;
 }
 if(fl<0.&&fh<0.)return INF;
 if(abs(fl)<1e-7)return low;
 if(abs(fh)<1e-7)return high;
 for(int i=0;i<13;i++){
  float mid=(low+high)*.5;float f=rimValue(o+d*mid,ri,ro,height);
  if((f<0.)==(fl<0.))low=mid;else high=mid;
 }
 return (low+high)*.5;
}
void intersectCeramicRim(inout Hit h,vec3 o,vec3 d,vec2 ri,vec2 ro,int id){
 float height=min(${maxHeight},${scale}*min(ro.x-ri.x,ro.y-ri.y));
 if(height<=0.)return;
 float low=.0000011,high=h.t;
 if(abs(d.y)<1e-8){if(o.y<0.||o.y>height)return;}
 else{
  float x=-o.y/d.y,y=(height-o.y)/d.y;
  low=max(low,min(x,y));high=min(high,max(x,y));
 }
 if(high<=low)return;
 vec2 outerSpan=rimCylinderInterval(o.xz,d.xz,ro);
 low=max(low,outerSpan.x);high=min(high,outerSpan.y);if(high<=low)return;
 vec2 innerSpan=rimCylinderInterval(o.xz,d.xz,ri);float t=INF;
 if(innerSpan.x<innerSpan.y){
  t=rimSpan(o,d,ri,ro,height,low,min(high,innerSpan.x));
  if(t==INF)t=rimSpan(o,d,ri,ro,height,max(low,innerSpan.y),high);
 }else t=rimSpan(o,d,ri,ro,height,low,high);
 if(t>=h.t||t==INF)return;
 vec3 p=o+t*d;
 float inner=length(p.xz/ri),outer=length(p.xz/ro),delta=max(1e-7,inner-outer);
 float u=clamp((inner-1.)/delta,0.,1.);
 vec2 gi=p.xz/(ri*ri*inner),go=p.xz/(ro*ro*outer);
 vec2 grad=4.*(2.*u-1.)*mix(gi,go,u)/delta;
 update(h,t,normalize(vec3(grad.x,2.*p.y/(height*height),grad.y)),0,id);
}
`;
