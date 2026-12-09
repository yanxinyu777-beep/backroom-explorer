// Artistic clean glaze profile, NOT measured wiki material data. Metre-scale
// coordinates and micron height bounds prevent procedural "dirt" or sanding.
export const GLAZE_PROFILE_VERSION = 'continuous-world-gradient-clean-glaze-v2';
export const GLAZE_WAVES = Object.freeze([
  Object.freeze({ wavelength: .006, amplitude: .0000035, direction: Object.freeze([.8, .6]), phase: .29 }),
  Object.freeze({ wavelength: .0023, amplitude: .00000075, direction: Object.freeze([-.6, .8]), phase: 1.13 }),
  Object.freeze({ wavelength: .0009, amplitude: .0000002, direction: Object.freeze([12 / 13, 5 / 13]), phase: 2.54 }),
]);
const smoothstep = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
// A world-space scalar field has no tangent-frame seam on a curved bowl.
// Each unit direction preserves the original micron-height/slope bounds.
export const GLAZE_WORLD_DIRECTIONS = Object.freeze([
  Object.freeze([.8, .36, .48]), Object.freeze([-.6, .64, .48]), Object.freeze([12 / 13, 3 / 13, 4 / 13]),
]);

export function evaluateWorldGlazeProfile(point, footprint) {
  if (!Array.isArray(point) || point.length !== 3 || !point.every(Number.isFinite)
    || !Number.isFinite(footprint) || footprint < 0) throw new Error('GLAZE_PROFILE_INPUT_INVALID');
  let height = 0; const gradient = [0, 0, 0];
  for (const [index, wave] of GLAZE_WAVES.entries()) {
    const direction = GLAZE_WORLD_DIRECTIONS[index];
    const pass = 1 - smoothstep(wave.wavelength * .25, wave.wavelength * .5, footprint);
    const k = 2 * Math.PI / wave.wavelength;
    const phase = k * direction.reduce((sum, value, axis) => sum + value * point[axis], 0) + wave.phase;
    const amplitude = wave.amplitude * pass; height += amplitude * Math.sin(phase);
    for (let axis = 0; axis < 3; axis++) gradient[axis] += amplitude * k * direction[axis] * Math.cos(phase);
  }
  return { height, gradient, roughnessDelta: .006 * height / .00000445 };
}

export function evaluateGlazeProfile(uv, footprint) {
  if (!Array.isArray(uv) || uv.length !== 2 || !uv.every(Number.isFinite)
    || !Number.isFinite(footprint) || footprint < 0) throw new Error('GLAZE_PROFILE_INPUT_INVALID');
  let height = 0; const slope = [0, 0];
  for (const wave of GLAZE_WAVES) {
    // Conservative spatial low pass. A subpixel wave disappears rather than
    // turn into aliased image grain. No picture is blurred or repainted.
    const pass = 1 - smoothstep(wave.wavelength * .25, wave.wavelength * .5, footprint);
    const k = 2 * Math.PI / wave.wavelength;
    const phase = k * (uv[0] * wave.direction[0] + uv[1] * wave.direction[1]) + wave.phase;
    const amplitude = wave.amplitude * pass;
    height += amplitude * Math.sin(phase);
    for (let axis = 0; axis < 2; axis++) slope[axis] += amplitude * k * wave.direction[axis] * Math.cos(phase);
  }
  return { height, slope, roughnessDelta: .006 * height / .00000445 };
}

// Compiled verbatim by both the real renderer and the isolated GPU probe;
// the JS reference above lets tests check analytic derivatives and limits.
export const GLAZE_PROFILE_GLSL = `
vec4 cleanGlazeProfile(vec2 uv,float footprint){
 vec4 value=vec4(0.);
 ${GLAZE_WAVES.map(w => `{
  float k=6.283185307179586/${w.wavelength};vec2 direction=vec2(${w.direction.join(',')});
  float pass=1.-smoothstep(${w.wavelength * .25},${w.wavelength * .5},footprint);
  float phase=k*dot(uv,direction)+${w.phase};float a=${w.amplitude}*pass;
  value.x+=a*sin(phase);value.yz+=a*k*direction*cos(phase);
 }`).join('\n')}
 value.w=.006*value.x/.00000445;return value;
}
vec4 cleanWorldGlazeProfile(vec3 p,float footprint){
 vec4 value=vec4(0.);
 ${GLAZE_WAVES.map((w, index) => `{
  float k=6.283185307179586/${w.wavelength};vec3 direction=vec3(${GLAZE_WORLD_DIRECTIONS[index].join(',')});
  float pass=1.-smoothstep(${w.wavelength * .25},${w.wavelength * .5},footprint);
  float phase=k*dot(p,direction)+${w.phase};float a=${w.amplitude}*pass;
  value.x+=a*sin(phase);value.yzw+=a*k*direction*cos(phase);
 }`).join('\n')}
 return value;
}
`;
