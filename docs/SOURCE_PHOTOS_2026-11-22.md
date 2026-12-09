# 真实来源照片：11 月 22 日的取证与接入步骤

目标是让已归档的层级文章真正提供可用摄影原件，同时不把出处核对冒充“本回合三图合格”。不动随机层级、原存档、写作或已有请求账。

1. **取证。** 从同一份完整主源的原文行和链接提取整张作品的编号；将条目、页址、原文摘要绑定到当前来源版本。原图、页头装饰、合成图的单个元素、图标和音频不混用。C-1888 的原文明确按出现顺序署名，实际文件顺序为 3、2、4、5、1、6，不按文件名数字推断；Level 414 的第七图分别给出了立方体与背景，不能用其中一个的许可放行整图。[C-1888 著作信息](https://backrooms-wiki-cn.wikidot.com/level-c-1888) · [Level 414 图像鸣谢](https://backrooms-wiki-cn.wikidot.com/level-414)
2. **对摄影者核原件。** 只读作品页或 Commons 官方 imageinfo；须同时核对作品身份、作者与该项许可、明确的原件地址和尺寸。缩略图、带裁剪参数的社交预览不当原件，无法辨明的重命名不自动合并。摄影者原件与文章对应画面分开保存；不把摄影者的许可转贴到维基的二次加工图上。
3. **限额取图。** 只对符合 1024×932 且有场景价值的项目规划成对核验。每项先核全画幅、几何与可见对象，再判断是不是能用的环境照片。真正的图片 GET 需走单独的一次性账；旧来源账已用完，不借用或重开。原件、对照图和审查结果分开，保留失败项。文字元数据和原图 HTTP 各自计数。不调用写作、生图或审图模型。
4. **玩家端。** 只用已核对的摄影者原件，按 SHA 原字节交付，并提供摄影者、作品页、层级引用页、具体许可与改动说明。尺寸不合格、缺原件、来源版本变化、图文不符，一律不发布。入候选后仍须经过原有图文一致性、人物、文字、水印、三张独立镜头及正式提交检查。

首批排查：10 条整张作品引用。C-1888 的第二、四、五、六项，摄影者页面/元数据分别为 970×833、683×1024、678×870 和 768×510，均没有达到两个方向的门槛。Level 414 第一项作品标题明确有人，第三项文章署名与出版者当前页面不同；即使可能是改名，也不推定同一署名，暂不取图。[摄影者尺寸及许可复核](evidence/artifacts/source-validation/indexed-source-photographs-20261122/reparsed-metadata.json)

## 11 月 23 日：原件核验已结束

只访问计划中的 9 个免费公开地址，下载 11,396,479 字节：5 个文章对照文件、3 个摄影者原件成功，另 1 个原件返回 HTTP 429，没有重试。逐一看过 8 个文件的完整画幅，4 项作品 **0 项加入游戏候选**。没有调模型、改正文、改存档或重开旧账。[传输流水](evidence/artifacts/source-validation/indexed-source-photographs-20261122/originals/transfer.json) · [原像素对照](evidence/artifacts/source-validation/indexed-source-photographs-20261122/originals/comparison.json) · [逐项判断](evidence/artifacts/source-validation/indexed-source-photographs-20261122/originals/manual-decisions.json)

| 作品 | 实物给出的结论 |
|---|---|
| C-1888 的帐篷 | 只取到 1024×768 的文章图；不能把它当作 4032×3024 的摄影者原件。 |
| C-1888 的墓地 | 对上了 [Tim Evanson 的原片](https://www.flickr.com/photos/timevanson/6799326507)：全幅亮度相关 0.9966，四个象限最低 0.9880；但前景墓碑上的字肉眼能读，不符合现有规则。保留证据，不裁切、不擦字。 |
| Level 414 的花 | [摄影者原片](https://unsplash.com/photos/pink-petaled-flowers-inside-building-t6kr9bbHaVg)是竖幅的红花和叶子；实际核到的三张文章图分别是绣球花坡、穹顶瀑布与庭院，不是同张作品。 |
| Level 414 的庭院 | 树枝、门和花盆能认出[原作品](https://unsplash.com/photos/brown-wooden-table-and-chairs-Q0IrpWQIMR4)，但文章用了裁图，完整原件的前景还有桌面和猫。看得出同一作品，不等于能替换为同一游戏画面。 |

后续清单按精确来源版本识别已核过的编号，不重复安排同一批。遇到新许可、替换后的文件或新的主源版本，可以重新评估；不永久封禁整层。Level 3 的群组署名在标题下一行：第 1、2、4 图归同一摄影者，第 4 图注明有改动；不能把共享的作品集链接当作三张原件。[11 月 23 日含群组署名的完整清单](evidence/artifacts/source-validation/campaign-source-image-worklist-20261123-reviewed-queue.json)

## 11 月 26 日：按作品身份，而不是列表顺序找图

再次离线核读 201 份归档，识别 5 层的 22 个单件作品页。19 项仍可继续核查，1 项注明非商业限制，2 项同名有歧义。11 项能用作品编号或唯一题注关联到文章里的图：C-770 的 5 件靠编号核对，C-712 的 6 件靠题注核对；后者署名中的最后两件与文章顺序相反。Level 164 的三条具名链接则不能直接当成对应图的原件证明。此清单没有联网抓取，没有授予图像许可，原有 7 张本地候选没有增加。[逐件来源清单](evidence/artifacts/source-validation/campaign-source-image-worklist-20261126-work-pages.json) · [7 项回归](evidence/artifacts/service-validation/source-work-leads-20261126.log)
