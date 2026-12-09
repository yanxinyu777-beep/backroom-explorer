// Observations of the whole, unaltered files (not of a filename, thumbnail,
// or crop). Camera scale is intrinsic to these pixels. The terms only rank
// alternatives; they are never sent to the writer or treated as level facts.
// No entry grants rights, quality approval, adjacency, or a game turn.
const rows = [
  ['1dae05d6281b865336b76e68ef097b25a06c19ff0b2e68e3257379eddef97f36',1748,2185,'wide',['圆柱','立柱','柱子','光斑']],
  ['a9f4f9eaec9db3ea774250d7944aa53d428ea3691ffbfd24f1ed9d0beb75fc37',1731,2289,'wide',['扶手','栏杆','过道','走廊']],
  ['6208684b459e9ab0bf401fc6cd9e7e9c9d2e94fc5aa143df4b5092a12fc9fc44',1748,2480,'wide',['圆拱','圆洞','拱门','台阶']],
  ['905a3935b8f37a21954e3c3ea7d0d3f02c073fa10ec6c8fb7eab87f2ddd5a325',1748,1996,'wide',['穹顶','池梯','泳池梯','弧形池厅']],
  ['d5364453dfb850379bfdccc324f3cf6ef86f33a1d2aaab9ad1f4d095411aa487',1920,1080,'wide',['交错','交叉','多层','白桥']],
  ['3c85ba8c29f568b500167692ed5a9daa4fb57033522e272adfc6015957c2d4a4',1920,1080,'medium',['门框','门洞','门口','白门','门扇','门']],
  ['ca15bfa60615c0b868fb726959f6a7389bcd80745a29891f8092a7ef8dcf0895',1920,1080,'wide',['顶梁','屋架','顶棚','长廊','横梁']],
];
const observed = new Map(rows.map(([hash,width,height,framing,terms]) =>
  [hash, Object.freeze({width,height,framing,terms:Object.freeze(terms)})]));
export const shotForOriginalHash = hash => observed.get(hash) ?? null;

// Only frame-independent, directly seen issues belong here. A cat missing
// from a particular article crop, for example, is NOT a universal veto.
const intrinsicHolds = new Map([
  ['16dd60e79b1c01c1bb70598f797f1357715d2d8581a04f0501538c53c2b9e83d','完整原件内有多处清晰可读的碑文'],
]);
export const originalPhotoHold = hash => intrinsicHolds.get(hash) ?? null;

export function originalShotObservation(image) {
  if (image?.source !== 'wiki' || image.originalPixelsVerified !== true || !image.assetHash
    || image.url !== '/api/images/source/'+image.assetHash) return null;
  const item = shotForOriginalHash(image.assetHash);
  return item && item.width === image.width && item.height === image.height ? item : null;
}
