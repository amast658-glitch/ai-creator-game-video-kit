# Remotion 帧驱动动画规范与自定义组件指南

## 1. 绝对禁止的模式
- ❌ `transition: 'all 0.3s ease'` 或任何 CSS `transition`
- ❌ CSS `@keyframes` 或 Tailwind `animate-bounce` / `animate-pulse`
- ❌ `setTimeout` / `setInterval` / `requestAnimationFrame`
- ❌ 在组件渲染体内直接调用 `Math.random()`（必须改用 Remotion 的 `random(seed)`，保证同一帧多次渲染结果 100% 一致）

## 2. 标准帧驱动模式
```tsx
import { interpolate, spring, useCurrentFrame, useVideoConfig } from 'remotion';

export const MyWidget: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  // 1) 弹性入场
  const enter = spring({
    frame,
    fps,
    config: { damping: 16, stiffness: 160 },
  });

  // 2) 线性/缓动插值（务必加 clamp 防越界）
  const opacity = interpolate(frame, [0, 15], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const translateY = interpolate(enter, [0, 1], [24, 0]);

  return (
    <div style={{ opacity, transform: `translateY(${translateY}px)` }}>
      ...
    </div>
  );
};
```

## 3. 多场景转场编排 (`@remotion/transitions`)
```tsx
import { TransitionSeries, linearTiming } from '@remotion/transitions';
import { fade } from '@remotion/transitions/fade';
import { slide } from '@remotion/transitions/slide';

<TransitionSeries>
  <TransitionSeries.Sequence durationInFrames={90}>
    <SceneA />
  </TransitionSeries.Sequence>
  <TransitionSeries.Transition
    presentation={slide({ direction: 'from-right' })}
    timing={linearTiming({ durationInFrames: 12 })}
  />
  <TransitionSeries.Sequence durationInFrames={90}>
    <SceneB />
  </TransitionSeries.Sequence>
</TransitionSeries>
```
**注意总时长计算**：`TransitionSeries` 的总帧数 = 各 `Sequence` 帧数之和 **减去** 所有 `Transition` 重叠帧数之和。务必在 `calculateMetadata` 中精确扣减，防止片尾黑屏或提前截断。

## 4. 新增自定义 Composition 步骤
1. 在 `D:\videoout\remotion_studio\src\compositions\<YourComp>.tsx` 创建组件并导出 `calculate<YourComp>Metadata`；
2. 在 `D:\videoout\remotion_studio\src\Root.tsx` 中注册 `<Composition id="YourComp" ... />`；
3. 运行 `npx.cmd tsc --noEmit` 验证类型无误；
4. 用 `render.cmd still --comp YourComp ...` 抽帧预览后再全量渲染。
