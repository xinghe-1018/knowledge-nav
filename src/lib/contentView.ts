/**
 * 节点正文的「看起来在加载」判定（m08594）。
 *
 * 背景：进入一个**已经有正文**的节点时，如果正文过期（例子契约版本旧）会后台重新生成。
 * 旧逻辑在「loading 且还没有流式增量」时渲染内容骨架，于是页面上同时出现
 * 「上面一片骨架 + 下面已经读完的正文」，用户会问「已经加载了为什么还在加载」。
 *
 * 口径：只有**根本没有正文可看**时才用骨架占位；已有正文时用「更新中」状态提示，
 * 正文继续留在页面上（旧内容先看着），流式增量到了再整块替换。
 */
export function shouldShowContentSkeleton(input: {
  hasContent: boolean;
  contentLoading: boolean;
  streamingLength: number;
}): boolean {
  return !input.hasContent && input.contentLoading && input.streamingLength === 0;
}

/** 已有正文但正在重新生成：显示「更新中」而不是骨架。 */
export function isContentUpdating(input: { hasContent: boolean; contentLoading: boolean }): boolean {
  return input.hasContent && input.contentLoading;
}
