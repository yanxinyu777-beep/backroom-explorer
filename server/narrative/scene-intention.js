// Retired prose is kept only for detecting cached/template copies. Never send
// these mini-essays to the writer: they taught repeated nostalgia and doubt.
const EXAMPLES = [
  {
    match: /便利店|商店|超市|售货|收银/u,
    intention: '眼前的商店既亲切又疏离；让日常物件逐步显出这种矛盾，并落到人物的实际处境。',
    example: '最初吸引我的是便利。等那个念头褪去，才发现自己真正想要的，不过是一次普通的交易：拿走什么，付出什么，事情就此两清。最后四个字尤其诱人。我曾经嫌日子太乏味，嫌明天与今天没有分别。如今，竟开始羡慕那种乏味。熟悉的外表摆在面前，却没有哪一样熟悉，肯替接下来的决定负责。',
  },
  {
    match: /草地|庄园|森林|花园/u,
    intention: '人物可能想在这份平静的外表里歇会儿；根据实际所见表达，不保证安全，也不强造危险。',
    example: '愿意相信，不等于已经相信。两者之间只隔着一点犹豫，却足够把一个疲于提防的人分成两半。一半急着说，到这里就好了；另一半仍想问，好到什么时候？这个问题并不勇敢，甚至有些扫兴。但第一次，我希望自己的谨慎是多余的。',
  },
  {
    match: /水|泳池|瓷砖/u,
    intention: '水与白瓷空间安静甚至美丽；让美感与深处的风险在同一幅现场里彼此牵制。',
    example: '认得眼前的东西，竟比什么都不认得更难受。陌生原本是一种痛快的拒绝，现在却有了商量的余地。我很想从那些熟悉里讨一点好处，又不愿承认，所谓熟悉，只是自己还舍不得丢掉的旧习惯。',
  },
];

export function buildSceneIntention(card = {}) {
  const action = String(card.action || '');
  const intention = /方向|走向|连接|路线|寻找出口/u.test(action)
    ? '路线选择基于本轮已确认的空间关系；未到达的地方不能写成眼前所见。'
    : /休息|休整|等候|等待/u.test(action)
      ? '是否获得片刻喘息由实际结算决定；只写这次停留确实带来的所见和影响。'
      : '让当前需要与眼前可用条件相遇；只写来源或实际结算确有的便利与限制，不预设熟悉、恐惧或危险。';
  return { intention, example: '', development: '写本轮动作带来的具体所见，不再围绕“谨慎、确认、意义”兜圈。看懂了就承认看懂；没有新线索就停在现场，不制造一个需要下回合确认的谜团。' };
}

export const RETIRED_STYLE_EXAMPLES = Object.freeze(EXAMPLES.map(({ example }) => example));
