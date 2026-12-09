// Exact closed Minkowski boundary: six faces, twelve quarter-cylinders,
// eight sphere octants. Dimensions are OUTER half extents, in metres.
// No ray marching, shading-only bevel or extra photograph processing.
export const ROUNDED_BOX_VERSION = 'analytic-closed-millimetre-bevel-v1';
const dot = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0);
const addRay = (o, d, t) => o.map((value, i) => value + d[i] * t);
const clamp = (x, b) => Math.max(-b, Math.min(b, x));

export function validateRoundedBox(half, radius) {
  if (!Array.isArray(half) || half.length !== 3 || !half.every(x => Number.isFinite(x) && x > 0)
    || !Number.isFinite(radius) || radius <= 0 || radius >= Math.min(...half)) throw new Error('ROUNDED_BOX_INVALID');
  return true;
}

export function roundedBoxDistance(point, half, radius) {
  validateRoundedBox(half, radius);
  const q = point.map((value, i) => Math.abs(value) - half[i] + radius);
  return Math.hypot(...q.map(value => Math.max(value, 0))) + Math.min(Math.max(...q), 0) - radius;
}

// Independent CPU double-precision reference for actual GPU intersections.
export function intersectRoundedBox(origin, direction, centre, half, radius) {
  validateRoundedBox(half, radius);
  if (![origin, direction, centre].every(v => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite))
    || dot(direction, direction) === 0) throw new Error('ROUNDED_BOX_RAY_INVALID');
  const o = origin.map((v, i) => v - centre[i]), core = half.map(x => x - radius);
  let best = null;
  const update = t => {
    if (!(t > 1e-6) || best && t >= best.t) return;
    const p = addRay(o, direction, t);
    const gradient = p.map((x, i) => x - clamp(x, core[i]));
    const length = Math.hypot(...gradient);
    best = { t, normal: gradient.map(x => x / length), point: addRay(origin, direction, t) };
  };
  for (let axis = 0; axis < 3; axis++) {
    const j = (axis + 1) % 3, k = (axis + 2) % 3;
    if (Math.abs(direction[axis]) > 1e-12) for (const sign of [-1, 1]) {
      const t = (sign * half[axis] - o[axis]) / direction[axis], p = addRay(o, direction, t);
      if (Math.abs(p[j]) <= core[j] + 1e-12 && Math.abs(p[k]) <= core[k] + 1e-12) update(t);
    }
    // Infinite cylinder roots use closest approach. Avoid subtracting two
    // room-scale squared distances to recover a millimetre radius squared.
    for (const sj of [-1, 1]) for (const sk of [-1, 1]) {
      // Subtract the OUTER extent before adding r. On an exactly tangent
      // outer face this retains r exactly instead of rounding (half-r)
      // first, which opens sub-ulp cracks on real float GPUs.
      const uj = sj * o[j] - half[j] + radius, uk = sk * o[k] - half[k] + radius;
      const dj = sj * direction[j], dk = sk * direction[k];
      const a = dj ** 2 + dk ** 2;
      if (a <= 1e-20) continue;
      const tc = -(uj * dj + uk * dk) / a;
      const cj = uj + tc * dj, ck = uk + tc * dk;
      const disc = radius ** 2 - cj ** 2 - ck ** 2;
      if (disc < 0) continue;
      for (const sign of [-1, 1]) {
        const t = tc + sign * Math.sqrt(disc / a), p = addRay(o, direction, t);
        if (Math.abs(p[axis]) <= core[axis] + 1e-12 && sj * p[j] >= core[j] - 1e-12 && sk * p[k] >= core[k] - 1e-12) update(t);
      }
    }
  }
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
    const signs = [sx, sy, sz], u = o.map((x, i) => signs[i] * x - half[i] + radius);
    const d = direction.map((x, i) => signs[i] * x);
    const a = dot(d, d), tc = -dot(u, d) / a;
    const closest = addRay(u, d, tc), disc = radius ** 2 - dot(closest, closest);
    if (disc < 0) continue;
    for (const sign of [-1, 1]) {
      const t = tc + sign * Math.sqrt(disc / a), p = addRay(o, direction, t);
      if (p.every((x, i) => signs[i] * x >= core[i] - 1e-12)) update(t);
    }
  }
  return best;
}

// Compiled verbatim by renderer AND standalone CPU/GPU check. The host
// provides Hit/update; all returned normals are geometric, not painted.
export const ROUNDED_BOX_GLSL = `
void roundedBoxUpdate(inout Hit h,float t,vec3 ro,vec3 rd,vec3 p,vec3 core,int mat,int id){
 vec3 q=ro+rd*t-p;vec3 gradient=q-clamp(q,-core,core);
 update(h,t,normalize(gradient),mat,id);
}
void intersectRoundedBox(inout Hit h,vec3 ro,vec3 rd,vec3 p,vec3 halfSize,float radius,int mat,int id){
 vec3 o=ro-p,core=halfSize-vec3(radius);
 // A ray point and the independently subtracted core are float rounded.
 // Four ulps of the enclosing half-extent close only the analytic patch
 // seams; the implicit faces/cylinders/spheres themselves do not expand.
 float seamTol=4.*1.1920929e-7*max(max(halfSize.x,halfSize.y),halfSize.z);
 for(int axis=0;axis<3;axis++){
  int j=(axis+1)%3,k=(axis+2)%3;
  if(abs(rd[axis])>1e-12)for(int side=0;side<2;side++){
   float s=side==0?-1.:1.;float t=(s*halfSize[axis]-o[axis])/rd[axis];vec3 q=o+rd*t;
   if(abs(q[j])<=core[j]+seamTol&&abs(q[k])<=core[k]+seamTol)roundedBoxUpdate(h,t,ro,rd,p,core,mat,id);
  }
  for(int sideJ=0;sideJ<2;sideJ++)for(int sideK=0;sideK<2;sideK++){
   float sj=sideJ==0?-1.:1.,sk=sideK==0?-1.:1.;
   vec2 u=vec2(sj*o[j]-halfSize[j]+radius,sk*o[k]-halfSize[k]+radius),d=vec2(sj*rd[j],sk*rd[k]);
   float a=dot(d,d);if(a<1e-20)continue;float tc=-dot(u,d)/a;vec2 closest=u+tc*d;
   float disc=radius*radius-dot(closest,closest);
   float discTolerance=2.*radius*seamTol+2.*seamTol*seamTol;
   if(disc<0.){if(disc < -discTolerance)continue;disc=0.;}
   for(int root=0;root<2;root++){
    float t=tc+(root==0?-1.:1.)*sqrt(disc/a);vec3 q=o+rd*t;
    if(abs(q[axis])<=core[axis]+seamTol&&sj*q[j]>=core[j]-seamTol&&sk*q[k]>=core[k]-seamTol)roundedBoxUpdate(h,t,ro,rd,p,core,mat,id);
   }
  }
 }
 float a=dot(rd,rd);
 for(int ix=0;ix<2;ix++)for(int iy=0;iy<2;iy++)for(int iz=0;iz<2;iz++){
  vec3 s=vec3(ix==0?-1.:1.,iy==0?-1.:1.,iz==0?-1.:1.),u=s*o-halfSize+vec3(radius),d=s*rd;
  float tc=-dot(u,d)/a;vec3 closest=u+tc*d;float disc=radius*radius-dot(closest,closest);
  float discTolerance=2.*radius*seamTol+3.*seamTol*seamTol;
  if(disc<0.){if(disc < -discTolerance)continue;disc=0.;}
  for(int root=0;root<2;root++){
   float t=tc+(root==0?-1.:1.)*sqrt(disc/a);vec3 q=o+rd*t;
   if(all(greaterThanEqual(s*q,core-vec3(seamTol))))roundedBoxUpdate(h,t,ro,rd,p,core,mat,id);
  }
 }
}
`;
