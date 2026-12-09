// Isolated GPU arithmetic check of the exact rendering transport helpers.
// No scene acceptance, image AI request, asset download or player state.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { LIGHT_TRANSPORT_GLSL, LIGHT_TRANSPORT_VERSION, CHROME_F0 } from '../experiments/local-scene-sample/renderer.js';
import { GLAZE_PROFILE_GLSL, GLAZE_PROFILE_VERSION, evaluateGlazeProfile, evaluateWorldGlazeProfile } from '../experiments/local-scene-sample/glaze-profile.js';

const glazeCases = [
  { uv: [.003, .001], footprint: 0 }, { uv: [.049, .017], footprint: .00075 },
  { uv: [1.007, .992], footprint: .004 }, { uv: [2.23, 1.01], footprint: .001 },
];
const worldGlazeCases = [
  { point: [.75, .922, -1.145], footprint: .0001 }, { point: [.13, .17, -.3], footprint: 0 },
  { point: [2, -.3, 1], footprint: .0007 }, { point: [.73, .81, -1.3], footprint: .004 },
];

const vertex = `#version 300 es
in vec2 position;void main(){gl_Position=vec4(position,0.,1.);}`;
const fragment = `#version 300 es
precision highp float;precision highp int;out vec4 colour;
const float PI=3.141592653589793;
${LIGHT_TRANSPORT_GLSL}
${GLAZE_PROFILE_GLSL}
uint rng;float random(){rng^=rng<<13;rng^=rng>>17;rng^=rng<<5;return float(rng)/4294967296.;}
void main(){
 int id=int(gl_FragCoord.x),kind=id%8;bool visible=id<8; rng=uint(kind+1)*9277u+26699u;
 if(id>=24){
  ${worldGlazeCases.map((c, i) => `if(id==${i + 24}){colour=cleanWorldGlazeProfile(vec3(${c.point.join(',')}),${c.footprint.toFixed(8)});return;}`).join('\n')}
 }
 if(id>=20){
  ${glazeCases.map((c, i) => `if(id==${i + 20}){colour=cleanGlazeProfile(vec2(${c.uv.join(',')}),${c.footprint.toFixed(8)});return;}`).join('\n')}
 }
 if(id>=16){
  if(id==19){float eta=1./1.333;colour=vec4(eta*eta*1.333*1.333,0,0,1);return;}
  float a=id==16?.01:id==17?1.:100.,b=id==16?100.:id==17?1.:.01;
  colour=vec4(powerHeuristic(a,b)+powerHeuristic(b,a),powerHeuristic(a,b),0,1);return;
 }
 float nv=kind==1||kind==7?.2:kind==2||kind==5?.05:1.;
 float rough=kind==4||kind==5?.06:kind==6?.23:kind==7?.5:.12;
 float metal=kind==4||kind==5?1.:0.,q=metal>.5?.96:kind==3?.5:kind==6?.16:.2;
 vec3 albedo=metal>.5?vec3(${Math.max(...CHROME_F0)}):vec3(.78),n=vec3(0,0,1),V=vec3(sqrt(1.-nv*nv),0,nv);
 float sum=0.,squares=0.,maximum=0.,accepted=0.;
 for(int i=0;i<32768;i++){
  float choice=random(),u=random(),ph=2.*PI*random();vec3 L;
  if(choice<q)L=reflect(-V,visible?ggxVisibleNormal(n,V,rough,u,ph):ggxNormal(n,rough,u,ph));
  else L=vec3(sqrt(u)*cos(ph),sqrt(u)*sin(ph),sqrt(1.-u));
  float pdf;vec3 f=opaqueBSDFForSampler(n,V,L,albedo,rough,metal,q,visible,pdf);
  if(pdf<=0.)continue;float value=f.x*max(0.,dot(n,L))/pdf;
  sum+=value;squares+=value*value;maximum=max(maximum,value);accepted+=1.;
 }
 float mean=sum/32768.;colour=vec4(mean,maximum,accepted/32768.,max(0.,squares/32768.-mean*mean));
}`;
const output = `artifacts/local-scene-energy/${new Date().toISOString().replace(/[:.]/gu, '-')}.json`;
const report = { transportVersion: LIGHT_TRANSPORT_VERSION, exactHelperSHA256: createHash('sha256').update(LIGHT_TRANSPORT_GLSL).digest('hex'),
  glazeProfileVersion: GLAZE_PROFILE_VERSION, exactGlazeHelperSHA256: createHash('sha256').update(GLAZE_PROFILE_GLSL).digest('hex'),
  glazeFieldGPUChecks: [], worldGlazeFieldGPUChecks: [], glazeFieldChecksDoNotCertifyFullShadingNormalEnergy: true,
  chromeF0: [...CHROME_F0],
  scope: 'isolated-actual-gpu-white-furnace-and-mis-math-not-picture-acceptance', samplesPerMaterial: 32768,
  samplingComparison: 'visible-normal-and-full-ndf-same-brdf-same-seed',
  providerRequests: 0, externalRequests: 0, playerStateWrites: 0, rows: [], comparisons: [], passed: false };
let browser;
try {
  const options = { headless: true, args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-gpu', '--use-gl=angle', '--use-angle=gl'] };
  try { browser = await chromium.launch(options); }
  catch (error) { if (!/Executable doesn't exist/u.test(error.message)) throw error; browser = await chromium.launch({ ...options, channel: 'msedge' }); }
  const page = await browser.newPage();
  await page.route('**/*', async route => { report.externalRequests++; await route.abort(); });
  const result = await page.evaluate(({ vertex, fragment }) => {
    const canvas = document.createElement('canvas'); canvas.width = 28; canvas.height = 1;
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false });
    if (!gl || !gl.getExtension('EXT_color_buffer_float')) throw new Error('GPU_FLOAT_TARGET_UNAVAILABLE');
    const compile = (type, source) => {
      const shader = gl.createShader(type); gl.shaderSource(shader, source); gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
      return shader;
    };
    const program = gl.createProgram(); gl.attachShader(program, compile(gl.VERTEX_SHADER, vertex));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fragment)); gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
    gl.useProgram(program); const vertices = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vertices);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const attribute = gl.getAttribLocation(program, 'position'); gl.enableVertexAttribArray(attribute);
    gl.vertexAttribPointer(attribute, 2, gl.FLOAT, false, 0, 0);
    const texture = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 28, 1, 0, gl.RGBA, gl.FLOAT, null);
    const framebuffer = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('GPU_FLOAT_TARGET_INCOMPLETE');
    gl.viewport(0, 0, 28, 1); gl.drawArrays(gl.TRIANGLES, 0, 3);
    const values = new Float32Array(112); gl.readPixels(0, 0, 28, 1, gl.RGBA, gl.FLOAT, values);
    const error = gl.getError(); if (error !== gl.NO_ERROR) throw new Error(`GPU_ENERGY_ERROR_${error}`);
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    return { values: [...values], device: debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER) };
  }, { vertex, fragment });
  report.device = result.device;
  const materialNames = ['porcelain-normal', 'porcelain-grazing-0.2', 'porcelain-grazing-0.05', 'porcelain-alternative-selection-0.5',
    'metal-normal', 'metal-grazing-0.05', 'white-polymer-normal', 'rough-porcelain-grazing-0.2'];
  const names = [...materialNames, ...materialNames.map(name => `${name}-ndf-control`),
    'mis-rare-bsdf', 'mis-equal', 'mis-rare-light', 'water-air-water-eta-cancellation'];
  for (let index = 0; index < names.length; index++) {
    const values = result.values.slice(index * 4, index * 4 + 4);
    assert.ok(values.every(Number.isFinite)); report.rows.push({ name: names[index], values });
    if (index < 16) assert.ok(values[0] > 0 && values[0] <= 1.025, `${names[index]} creates or loses all energy: ${values[0]}`);
    else assert.ok(Math.abs(values[0] - 1) < 1e-5, `${names[index]} is not normalized`);
  }
  for (let index = 0; index < 8; index++) {
    const current = report.rows[index].values, control = report.rows[index + 8].values;
    const meanDifference = current[0] - control[0];
    const combinedStandardError = Math.sqrt((current[3] + control[3]) / report.samplesPerMaterial);
    const threshold = Math.max(.005, combinedStandardError * 6);
    report.comparisons.push({ material: materialNames[index], meanDifference, combinedStandardError, threshold,
      varianceRatio: control[3] > 0 ? current[3] / control[3] : null });
    assert.ok(Math.abs(meanDifference) <= threshold, `${materialNames[index]} estimator mean changed beyond measured sampling uncertainty`);
  }
  assert.ok(Math.abs(report.rows[0].values[0] - report.rows[3].values[0]) < .025, 'Sampling probability changed physical porcelain strength');
  for (const [index, c] of glazeCases.entries()) {
    const actual = result.values.slice((20 + index) * 4, (21 + index) * 4);
    const js = evaluateGlazeProfile(c.uv, c.footprint), reference = [js.height, ...js.slope, js.roughnessDelta];
    const maximumDifference = Math.max(...actual.map((value, axis) => Math.abs(value - reference[axis])));
    assert.ok(actual.every(Number.isFinite)); assert.ok(maximumDifference < .00003);
    report.glazeFieldGPUChecks.push({ ...c, actual, reference, maximumDifference,
      clearArtInterpretation: true, passed: true });
  }
  for (const [index, c] of worldGlazeCases.entries()) {
    const actual = result.values.slice((24 + index) * 4, (25 + index) * 4);
    const js = evaluateWorldGlazeProfile(c.point, c.footprint), reference = [js.height, ...js.gradient];
    const maximumDifference = Math.max(...actual.map((value, axis) => Math.abs(value - reference[axis])));
    assert.ok(actual.every(Number.isFinite)); assert.ok(maximumDifference < .00003);
    report.worldGlazeFieldGPUChecks.push({ ...c, actual, reference, maximumDifference, clearArtInterpretation: true, passed: true });
  }
  assert.equal(report.externalRequests, 0); report.passed = true;
} catch (error) { report.error = error.message; process.exitCode = 1; }
finally { await browser?.close(); await mkdir('artifacts/local-scene-energy', { recursive: true });
  await writeFile(output, JSON.stringify(report, null, 2)); console.log(JSON.stringify({ output, ...report })); }
