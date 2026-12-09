// Explain an already authorized object's framing, not a new world fact.
// Object types are global; no level-number exceptions or fixture removal.
export function photographicFocusHint(focus, evidence = '') {
  if (/洗手台|洗手池|洗手盆|台盆/u.test(focus)
    && !/(?:没有|无|不设).{0,8}(?:台盆|洗手盆|水槽)/u.test(evidence))
    return '洗手台是画面主体，台盆完整轮廓及盆内部分同时清楚入镜；背景墙只占小部分，部件连接位置可见。';
  if (/浴缸/u.test(focus)) return '浴缸是画面主体，缸沿及内部形状清楚入镜，连接部件完整可辨。';
  if (/楼梯|台阶/u.test(focus)) return '台阶的连续排列和与所在通道的连接清楚可见，主体不被边缘截断。';
  if (/柱子|支柱|立柱|木柱/u.test(focus)) return '柱体近景交代其形状及可见支撑位置，材质细节清楚。';
  return '';
}

export function photographicSceneCoreHint(objects = []) {
  if (objects.includes('洗手台') && objects.includes('浴缸'))
    return '同框清楚呈现两件独立设施：洗手台和浴缸；每件设施各有完整可辨的轮廓，镜头包含它们之间的房间空间。';
  if (objects.length > 1) return '各主要对象分别可辨，镜头交代它们与所在环境的关系。';
  return '';
}
