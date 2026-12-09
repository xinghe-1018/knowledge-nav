export function Skeleton({ className }: { className?: string }) {
  return <div className={['animate-pulse-soft rounded-md bg-sunken', className ?? ''].join(' ')} />;
}

/** 内容骨架：标题 + 若干行 + 卡片占位（节点/术语生成中）。 */
export function ContentSkeleton() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="内容生成中">
      <Skeleton className="h-7 w-1/3" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-11/12" />
      <Skeleton className="h-4 w-4/5" />
      <div className="grid gap-3 pt-2 sm:grid-cols-2">
        <Skeleton className="h-20" />
        <Skeleton className="h-20" />
      </div>
    </div>
  );
}
