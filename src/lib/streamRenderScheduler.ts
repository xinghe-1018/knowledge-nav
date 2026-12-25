/**
 * 流式正文的显示节流：模型只产出「当前累计文本快照」，中间快照对最终结果没有意义。
 * 把高频 onDelta 合并成最多约 10 次/秒的 React 提交，UI 仍按当前累计文本渐进显示。
 * 只合并显示，不缓存或改写正文；完成时调用方仍用网关校验后的完整结果。
 */
export const STREAM_RENDER_INTERVAL_MS = 100;

export interface StreamRenderScheduler {
  /** 记下最新快照；若没有待触发的计时器则安排一次。 */
  schedule(text: string): void;
  /** 丢弃待显示快照（完成、失败、切换目标或卸载时调用）。 */
  cancel(): void;
}

export function createStreamRenderScheduler(
  emit: (text: string) => void,
  intervalMs: number = STREAM_RENDER_INTERVAL_MS,
): StreamRenderScheduler {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: string | null = null;
  let lastEmitAt = Number.NEGATIVE_INFINITY;

  const onTimer = (): void => {
    timer = null;
    if (pending === null) return;
    const text = pending;
    pending = null;
    lastEmitAt = Date.now();
    emit(text);
  };

  return {
    schedule(text: string): void {
      pending = text;
      if (timer !== null) return;
      const elapsed = Date.now() - lastEmitAt;
      const delay = Math.max(0, intervalMs - elapsed);
      timer = setTimeout(onTimer, delay);
    },
    cancel(): void {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      pending = null;
      lastEmitAt = Number.NEGATIVE_INFINITY;
    },
  };
}
