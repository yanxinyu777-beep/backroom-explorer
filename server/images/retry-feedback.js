// Store only public, known defect codes, scoped to the exact scene binding.
const LABELS = Object.freeze({
  unauthorized_person_detected: '出现人物，违反无人配图要求',
  palette_warm_mismatch: '暖色不匹配', palette_cool_intrusion: '混入不符的冷色',
  palette_cool_mismatch: '冷色不匹配', required_material_mismatch: '材质不匹配',
  key_object_missing: '关键物件未呈现', space_type_not_indoor: '室内空间不匹配',
  space_type_water_missing: '水域未呈现', space_type_corridor_missing: '走廊结构未呈现',
  duplicate_pixels: '画面与已合格镜头重复',
  surface_detail_palette_conflict: '局部表面主色与已见材质冲突',
  joint_review_mismatch: '三张图片与正文或相互之间不一致',
  unauthorized_mirror: '无依据镜子', unauthorized_plant: '无依据盆栽', unauthorized_towel: '无依据毛巾', readable_text: '出现文字或标签',
  shot_focus_missing: '镜头主体错误',
  flat_water_mismatch: '静止水面被画成波浪',
  water_vantage_mismatch: '机位与正文水上站位不符',
  space_type_invented_city: '凭空添加城市楼群',
  visible_count_uncertain: '关键物件数量无法确认',
  scene_core_missing: '当前主要设施未呈现', shot_framing_mismatch: '镜头取景范围不符',
  unauthorized_shower_partition: '无依据淋浴隔断', unauthorized_window: '无依据窗户',
  physical_geometry_uncertain: '主体部件连接或支撑无法确认', malformed_geometry: '主体部件错误连接或畸变',
  shared_white_light_mismatch: '同场白色表面光照色调不一致',
});
const MATERIALS = { carpet: '地毯', tile: '瓷砖', water: '水面', metal: '金属', concrete: '混凝土', wood: '木板/木质' };
const OBJECTS = { window: '窗', carpet: '地毯', water: '水域', stairs: '楼梯/台阶', pipes: '管道/阀门' };
const feedback = new Map();
const OBSERVED_ISSUE_CODES = [
  [/镜面|镜子/u, 'unauthorized_mirror'],
  [/(?:植物或盆栽.{0,20}没有依据|额外.{0,16}(?:植物|盆栽|灌木)|无依据盆栽)/u, 'unauthorized_plant'],
  [/毛巾|浴巾/u, 'unauthorized_towel'], [/可读|标签|文字|水印/u, 'readable_text'],
  [/镜头主体/u, 'shot_focus_missing'], [/(?:波纹|波浪|海浪|涟漪).{0,30}(?:不符|不一致)/u, 'flat_water_mismatch'],
  [/水下或跨水线机位.{0,30}水上站位不符/u, 'water_vantage_mismatch'],
  [/城市楼群.{0,20}没有依据/u, 'space_type_invented_city'], [/(?:数量未确认|无法核对数量上限)/u, 'visible_count_uncertain'],
  [/环境全景取景太近|主体近景取景过远|表面特写取景过宽/u, 'shot_framing_mismatch'],
  [/三图均未实际呈现/u, 'scene_core_missing'], [/无依据淋浴区|玻璃隔断/u, 'unauthorized_shower_partition'],
  [/无依据窗户/u, 'unauthorized_window'],
  [/physical_geometry_uncertain|构造.{0,12}(?:无法确认|仍有|疑点)|未见连接或支撑/u, 'physical_geometry_uncertain'],
  [/malformed_geometry|实际畸变|错误连接/u, 'malformed_geometry'],
  [/共有白色表面.{0,20}色调|同一白光场景/u, 'shared_white_light_mismatch'],
];

export function clearImageRejection(binding, slot) {
  feedback.get(binding)?.delete(slot);
}

export function describeVisualMaterials(contract = {}) {
  return (contract.materials ?? []).map((id) => MATERIALS[id]).filter(Boolean).join('、');
}

export function imageRejectionCodes(issues = []) {
  const codes = Object.keys(LABELS).filter((code) => issues.some((issue) => String(issue).includes(code)));
  const observed = issues.map(String).join('；');
  codes.push(...OBSERVED_ISSUE_CODES.filter(([pattern]) => pattern.test(observed)).map(([, code]) => code));
  return [...new Set(codes)];
}

export function recordImageRejection(binding, slot, issues = []) {
  if (!binding || !Number.isInteger(slot)) return;
  const codes = imageRejectionCodes(issues);
  if (!codes.length) return;
  const slots = feedback.get(binding) ?? new Map();
  slots.set(slot, [...new Set([...(slots.get(slot) ?? []), ...codes])]);
  feedback.delete(binding);
  feedback.set(binding, slots);
  while (feedback.size > 120) feedback.delete(feedback.keys().next().value);
}

export function applyImageRetryFeedback(spec, binding, retainedCodes = null) {
  const codes = retainedCodes ?? feedback.get(binding)?.get(spec.slot) ?? [];
  if (!codes.length) return spec;
  if (spec.slot === 1 && spec.visualSpec?.localSurfaceFrame === true) {
    // A close view cannot fix a stray city by describing an entire room,
    // the whole sea, or a list of objects to remove. Keep the original
    // field of view; express only changes visible inside that frame.
    const known=codes.filter(c=>Object.hasOwn(LABELS,c));
    if(!known.length)return spec;
    const material=spec.visualSpec.focusObject, color=spec.visualSpec.surfaceDetail?.color;
    const fix=new Set();
    if(known.includes('duplicate_pixels'))fix.add('在同一表面另取一处局部，保持垂直俯拍');
    if(known.some(c=>/palette|material|focus/u.test(c)))fix.add(`让${color||'所述光线下'}的${material}纹理清楚可辨`);
    if(known.some(c=>c==='readable_text'||c==='unauthorized_person_detected'))fix.add('取景框内仅有原有的无字表面');
    if(known.some(c=>c==='malformed_geometry'||c==='physical_geometry_uncertain'))fix.add('保留原表面连续的形状和纹理');
    if(!fix.size || known.some(c=>c.startsWith('space_type_')||c==='shot_framing_mismatch'))
      fix.add('镜头再靠近，只截取同一表面；四角与中央一样清晰');
    return {...spec,prompt:spec.prompt+' 本镜头定向修正：'+[...fix].join('；')+'。',visualSpec:{...spec.visualSpec}};
  }
  const contract = spec.visualSpec?.semanticContract ?? {};
  const directives = [];
  if(codes.includes('surface_detail_palette_conflict') && spec.visualSpec?.surfaceDetail) {
    const {material,color}=spec.visualSpec.surfaceDetail;
    directives.push(`重取${color}的${material}表面；可辨的材质纹理延伸至画面四边，画面只保留本次拍摄的表面`);
  }
  if (codes.includes('unauthorized_person_detected')) {
    directives.push('空无一人，不得出现人物或人物倒影');
  }
  if (codes.some((code) => code.startsWith('palette_')) && contract.colors?.length) {
    directives.push(`按正文对象各自颜色呈现：${contract.colors.join('、')}，不统一套用恐怖片滤镜`);
  }
  if (codes.includes('required_material_mismatch') && describeVisualMaterials(contract)) {
    directives.push(`清晰展示已有材质：${describeVisualMaterials(contract)}，不以阴影或其他材质替代`);
  }
  if (codes.includes('key_object_missing')) {
    const names = (contract.keyObjects ?? []).map((id) => OBJECTS[id]).filter(Boolean);
    if (names.length) directives.push(`让证据中的${names.join('、')}在构图内可辨识，不裁切出镜`);
  }
  if (codes.some((code) => code.startsWith('space_type_'))) directives.push('完整交代证据中的空间结构，不换成其他场所');
  if (codes.includes('duplicate_pixels')) directives.push('保留同一现场，改变取景范围，勿重复已完成镜头');
  if (codes.includes('joint_review_mismatch')) directives.push('保持相同地点、照明与设施外形');
  if (codes.includes('unauthorized_mirror')) directives.push('墙面完整覆盖所述材质，只有这种墙面，没有反射房间影像的表面');
  if (codes.includes('unauthorized_plant')) directives.push('只保留正文已有植物，不添加其他盆栽、绿植或灌木');
  if (codes.includes('unauthorized_towel')) directives.push('墙面洁净空白，不添加悬挂物');
  if (codes.includes('readable_text')) directives.push('所有表面无字，包装没有标签或商标');
  if (codes.includes('shot_focus_missing') && spec.visualSpec?.focusObject) directives.push(`镜头主体必须是${spec.visualSpec.focusObject}，只取该物件局部`);
  if (codes.includes('flat_water_mismatch')) directives.push('水面静止完全平整，不画波浪、涟漪或浪花');
  if (codes.includes('space_type_invented_city')) directives.push('只画已描述的地形，不添加城市建筑或城市天际线');
  if (codes.includes('visible_count_uncertain')) directives.push('关键物件边界清楚，不用模糊轮廓或相互重叠遮挡代替所述数量');
  if (codes.includes('scene_core_missing') && spec.visualSpec?.swimmingLandmark)
    directives.push(`保持水上站位及全景，让${spec.visualSpec.swimmingLandmark}露出水面的躯体可以辨认，不用孤立的尖端或反光代替它`);
  else if (codes.includes('scene_core_missing') && spec.visualSpec?.requiredSceneObjects?.length)
    directives.push(`拉远镜头，让${spec.visualSpec.requiredSceneObjects.join('、')}都在画面内可辨识`);
  if (codes.includes('shot_framing_mismatch')) directives.push(spec.slot === 0
    ? '拍摄整个现场全景，不拍成单一设施的中近景'
    : spec.slot === 1 ? '只拍所述表面局部，不拍成整件设施或整间房' : '取主体近景，不拍全景');
  if (codes.includes('unauthorized_shower_partition')) directives.push('原有墙面完整连续，空间封闭');
  if (codes.includes('unauthorized_window')) directives.push('完整的连续墙面，光线仅来自所述光源');
  if (codes.includes('physical_geometry_uncertain') || codes.includes('malformed_geometry'))
    directives.push('主体各部件的边界清楚，连接与支撑连续完整；相接位置完整可见，避免部件彼此遮挡或重叠');
  if (codes.includes('shared_white_light_mismatch')) directives.push('白色表面保持中性白色，均匀柔和白光，无金黄光斑或强烈定向投影');
  if (codes.includes('water_vantage_mismatch')) directives.push('保留正文已有站位，从水面上方拍摄，不做跨水线构图或水下剖面');
  if (!directives.length) return spec;
  // Replace, not append repeatedly: spec is always the immutable base prompt.
  const correction = `本镜头定向修正：${directives.join('；')}。`;
  // Preserve the photographed subject at the front. Abstract retry directives
  // before the scene made the weak generator lose the actual scene entirely.
  return { ...spec, prompt: `${spec.prompt} ${correction}`, visualSpec: { ...spec.visualSpec } };
}

export function incompleteImageSet(binding, verifiedCount) {
  const codes = [...new Set([...(feedback.get(binding)?.values() ?? [])].flat())];
  return Object.assign(new Error('scene_images_incomplete'), {
    code: 'SCENE_IMAGES_INCOMPLETE', verifiedCount,
    imageReasons: codes.map((code) => LABELS[code]).slice(0, 3),
  });
}
