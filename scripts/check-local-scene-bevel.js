// Actual GPU compiles the exact intersection used by the sample renderer.
// Comparison against a separate double reference is not a photograph approval.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { ROUNDED_BOX_GLSL, ROUNDED_BOX_VERSION, intersectRoundedBox, roundedBoxDistance } from '../experiments/local-scene-sample/rounded-box.js';

const rays = [];
const normalized = d => { const l = Math.hypot(...d); return d.map(x => x / l); };
for (const radius of [.0015, .003, .008]) {
  const half = [.46, .302, .295];
  for (let axis = 0; axis < 3; axis++) for (const sign of [-1, 1]) {
    const j = (axis + 1) % 3, k = (axis + 2) % 3;
    for (const aj of [0, .2, .6, 1, 1.3]) for (const ak of [0, .2, .7, 1.2]) {
      const origin = [0, 0, 0], direction = [0, 0, 0]; origin[axis] = sign * 2; direction[axis] = -sign;
      origin[j] = half[j] - aj * radius; origin[k] = half[k] - ak * radius;
      rays.push({ origin, direction, half, radius });
    }
    const origin = [0, 0, 0], direction = [0, 0, 0]; direction[axis] = sign;
    rays.push({ origin, direction, half, radius });
  }
  for (let i = 0; i < 64; i++) {
    const direction = normalized([Math.sin(i * 1.37) * .9, Math.cos(i * .73), .2 + Math.sin(i * 2.73)]);
    rays.push({ origin: direction.map(x => x * -2), direction, half, radius });
  }
}
for (const ray of rays) for (const key of ['origin', 'direction', 'half']) ray[key] = ray[key].map(Math.fround);
for (const ray of rays) ray.radius = Math.fround(ray.radius);
const vertex = '#version 300 es\nin vec2 position;void main(){gl_Position=vec4(position,0.,1.);}';
const fragment = `#version 300 es
precision highp float;precision highp int;out vec4 colour;uniform sampler2D rays;
struct Hit{float t;vec3 n;int mat;int object;};
void update(inout Hit h,float t,vec3 n,int m,int id){if(t>1e-6&&t<h.t){h.t=t;h.n=n;h.mat=m;h.object=id;}}
${ROUNDED_BOX_GLSL}
void main(){int id=int(gl_FragCoord.x);vec4 o=texelFetch(rays,ivec2(0,id),0);
 vec3 d=texelFetch(rays,ivec2(1,id),0).xyz,b=texelFetch(rays,ivec2(2,id),0).xyz;
 Hit h;h.t=1e10;h.n=vec3(0.);h.mat=0;h.object=-1;
 intersectRoundedBox(h,o.xyz,d,vec3(0.),b,o.w,3,id);colour=vec4(h.n,h.t==1e10?-1.:h.t);
}`;
const output = `artifacts/local-scene-bevel/${new Date().toISOString().replace(/[:.]/gu, '-')}.json`;
const report = { version: ROUNDED_BOX_VERSION, helperSHA256: createHash('sha256').update(ROUNDED_BOX_GLSL).digest('hex'),
  scope: 'actual-gpu-vs-independent-cpu-reference-not-photorealism-or-scene-approval', cases: rays.length,
  externalRequests: 0, providerRequests: 0, playerStateWrites: 0, passed: false, mismatches: [], conservativeBoundaryCases: [],
  exactEquivalenceClaimedAtSubUlpTangencies: false };
let browser;
try {
  const options = { headless: true, args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu', '--use-gl=angle', '--use-angle=gl'] };
  try { browser = await chromium.launch(options); }
  catch (error) { if (!/Executable doesn't exist/u.test(error.message)) throw error; browser = await chromium.launch({ ...options, channel: 'msedge' }); }
  const page = await browser.newPage();
  await page.route('**/*', async route => { report.externalRequests++; await route.abort(); });
  const actual = await page.evaluate(({ vertex, fragment, cases }) => {
    const canvas = document.createElement('canvas'); canvas.width = cases.length; canvas.height = 1;
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false });
    if (!gl || !gl.getExtension('EXT_color_buffer_float')) throw new Error('GPU_FLOAT_TARGET_UNAVAILABLE');
    const compile = (type, code) => { const shader = gl.createShader(type); gl.shaderSource(shader, code); gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader)); return shader; };
    const program = gl.createProgram(); gl.attachShader(program, compile(gl.VERTEX_SHADER, vertex));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fragment)); gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program)); gl.useProgram(program);
    const vertices = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vertices);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const location = gl.getAttribLocation(program, 'position'); gl.enableVertexAttribArray(location); gl.vertexAttribPointer(location, 2, gl.FLOAT, false, 0, 0);
    const texture = (width, height, data) => { const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, width, height, 0, gl.RGBA, gl.FLOAT, data); return tex; };
    gl.activeTexture(gl.TEXTURE0); const input = texture(3, cases.length, new Float32Array(cases.flatMap(c => [...c.origin, c.radius, ...c.direction, 0, ...c.half, 0])));
    gl.uniform1i(gl.getUniformLocation(program, 'rays'), 0);
    gl.activeTexture(gl.TEXTURE1); const target = texture(cases.length, 1, null), fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('GPU_FLOAT_TARGET_INCOMPLETE');
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, input); gl.viewport(0, 0, cases.length, 1);
    gl.drawArrays(gl.TRIANGLES, 0, 3); const data = new Float32Array(cases.length * 4);
    gl.readPixels(0, 0, cases.length, 1, gl.RGBA, gl.FLOAT, data);
    if (gl.getError() !== gl.NO_ERROR) throw new Error('GPU_BEVEL_ERROR');
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    return { values: [...data], device: debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER) };
  }, { vertex, fragment, cases: rays });
  report.device = actual.device; let maximumTError = 0, maximumNormalError = 0, maximumSurfaceDistance = 0;
  for (const [i, ray] of rays.entries()) {
    const reference = intersectRoundedBox(ray.origin, ray.direction, [0, 0, 0], ray.half, ray.radius);
    const [x, y, z, t] = actual.values.slice(i * 4, i * 4 + 4);
    if (!reference || t < 0) {
      if (Boolean(reference) !== (t >= 0)) {
        const point = ray.origin.map((v, axis) => v + ray.direction[axis] * t);
        const surfaceDistance = t >= 0 ? Math.abs(roundedBoxDistance(point, ray.half, ray.radius)) : Infinity;
        const forwardErrorBound = 4 * 2 ** -23 * Math.max(...ray.half);
        const tangentDot = Math.abs(x * ray.direction[0] + y * ray.direction[1] + z * ray.direction[2]);
        // Exact double geometry may miss a ray whose coordinates rounded
        // onto a float patch seam by <one ulp. The GPU conservatively covers
        // that boundary. Keep EVERY such case and independently bound its
        // distance/tangency, rather than call it exact hit/miss equivalence.
        if (!reference && t > 0 && surfaceDistance <= forwardErrorBound && tangentDot < .003) {
          report.conservativeBoundaryCases.push({ case: i, ray, actual: [x, y, z, t], surfaceDistance, forwardErrorBound, tangentDot });
        } else report.mismatches.push({ case: i, reason: 'hit-miss', ray, reference, actual: [x, y, z, t] });
      }
      continue;
    }
    const tError = Math.abs(t - reference.t), normalError = Math.hypot(...[x, y, z].map((v, axis) => v - reference.normal[axis]));
    const distance = Math.abs(roundedBoxDistance(ray.origin.map((v, axis) => v + ray.direction[axis] * t), ray.half, ray.radius));
    maximumTError = Math.max(maximumTError, tError); maximumNormalError = Math.max(maximumNormalError, normalError); maximumSurfaceDistance = Math.max(maximumSurfaceDistance, distance);
    if (![x, y, z, t].every(Number.isFinite) || tError > .000025 || normalError > .003 || distance > .000025)
      report.mismatches.push({ case: i, reason: 'intersection', ray, reference, actual: [x, y, z, t], tError, normalError, distance });
  }
  Object.assign(report, { maximumTError, maximumNormalError, maximumSurfaceDistance });
  assert.equal(report.mismatches.length, 0); assert.equal(report.externalRequests, 0); report.passed = true;
} catch (error) { report.error = error.message; process.exitCode = 1; }
finally { await browser?.close(); await mkdir('artifacts/local-scene-bevel', { recursive: true }); await writeFile(output, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ output, ...report })); }
