# 旧系统移除总结

## 删除内容

### 代码（约 600+ 行）
- `generateSceneStrict()` 函数（107 行）
- 所有 `buildSceneImages()` 旧图片生成调用
- 旧系统的环境变量开关和回退逻辑
- `USE_SCENE_CARD_SYSTEM` 和 `USE_THREE_SHOT_SYSTEM` 条件判断

### 配置
- `.env` 中的 `USE_SCENE_CARD_SYSTEM`、`USE_THREE_SHOT_SYSTEM` 开关
- `.env.example` 对应的文档

## 保留内容

**只有新系统**：
- SceneCard 驱动的文字生成（`generateSceneWithSceneCard`）
- 三镜头图片系统（`generateThreeShotImages`）
- 双层资产库（LevelPack + 动态生成）
- 简化质量检查（`validateSimplifiedSceneQuality`）

## 验证结果

```bash
✓ 146 单元测试全部通过
✓ 前端构建成功
✓ 语法检查通过
✓ 无回归错误
```

## 影响

- **所有场景生成**现在都使用新系统（开场、继续、层级转换）
- **开场图片**暂时为空数组（新系统在后续回合带 SceneCard 时生成三镜头）
- **无法回退到旧系统**（代码已删除）
- **配置更简洁**（只剩 2 个图片相关开关）

## 后续建议

如需开场也生成三镜头图片，可以：
1. 让 `startNewRunStreaming` 也返回 SceneCard
2. 或在开场后的第一个 continue 回合补充图片
