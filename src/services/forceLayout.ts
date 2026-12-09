/**
 * 力导向布局（m03813 / m03939 用户：「做成类似 Obsidian 的关系图谱的样式」）。
 *
 * 为什么自己写而不是装 d3-force：项目只需要「小图稳定摆放」这一件事，
 * 一个纯函数 120 行就能确定性复现（同样的输入永远给同样的坐标，e2e 才能断言），
 * 不用为一张小图再加一个运行时依赖。
 *
 * 做法：弹簧-电荷模型（节点互斥 + 边当弹簧 + 轻微向心）跑固定轮数，最后再做一遍
 * 矩形去重叠——知识树的标签必须互不压住（e2e「任意两张卡片不重叠」就是这条）。
 */

export interface ForceNode {
  id: string;
  /** 标签宽度按字数估（调用方给现成宽高，布局只负责摆位置）。 */
  width: number;
  height: number;
  /** 层级序号（0=根）：给了就把节点往「越深越靠下」的横带上拉（m05288 顺带修图太散）。 */
  level?: number;
}

export interface ForceLink {
  source: string;
  target: string;
  /** 期望长度（像素）。 */
  length: number;
  /** 弹簧强度（0–1）。 */
  strength: number;
}

export interface ForcePosition {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ForceLayoutResult {
  positions: Record<string, ForcePosition>;
  width: number;
  height: number;
}

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

/**
 * 确定性力导向布局：无随机数，固定轮数，坐标保留 2 位小数。
 * - repulsion 用 1/d²，节点越近推得越狠；
 * - 边按 length/strength 拉；
 * - 最后做矩形分离，保证任意两个节点不重叠（标签可读）。
 */
export function forceLayoutGraph(
  nodes: readonly ForceNode[],
  links: readonly ForceLink[],
  options: { iterations?: number; padding?: number; levelGap?: number } = {},
): ForceLayoutResult {
  const count = nodes.length;
  if (count === 0) {
    // 空图也要给一个能放下 React Flow 控件的最小画布（0×0 会让 fitView 抖）
    const padding = Math.max(0, options.padding ?? 48);
    return { positions: {}, width: padding * 2, height: padding * 2 };
  }
  const iterations = Math.max(20, options.iterations ?? 420);
  const padding = Math.max(0, options.padding ?? 48);

  // 用斐波那契螺旋当初始位：确定性、不堆在原点
  const xs = new Array<number>(count);
  const ys = new Array<number>(count);
  let index = 0;
  for (const node of nodes) {
    const radius = 30 * Math.sqrt(index + 0.5);
    const angle = index * GOLDEN_ANGLE;
    xs[index] = Math.cos(angle) * radius + (node.width - 120) * 0;
    ys[index] = Math.sin(angle) * radius;
    index += 1;
  }
  const vx = new Array<number>(count).fill(0);
  const vy = new Array<number>(count).fill(0);

  const indexOf = new Map<string, number>(nodes.map((node, i) => [node.id, i]));
  const springs = links
    .map((link) => ({ a: indexOf.get(link.source), b: indexOf.get(link.target), length: link.length, strength: link.strength }))
    .filter((spring): spring is { a: number; b: number; length: number; strength: number } => spring.a !== undefined && spring.b !== undefined && spring.a !== spring.b);

  const REPULSION = 24000;
  const CENTER_PULL = 0.0022;
  // 层级横带：给了 level 的图（知识树）按深度排上下，父在上、子在下，
  // 否则力导向会把根甩到图的中下部，父子线乱穿（用户 m05256「线又乱又连不对」）。
  const levelGap = options.levelGap ?? 100;
  const hasLevels = nodes.some((node) => node.level !== undefined);
  const levelTargetY = hasLevels ? nodes.map((node) => (node.level ?? 0) * levelGap) : null;
  const LEVEL_PULL = 0.05;
  // 有了上下横带以后，兄弟节点只能靠横向斥力散开；不加力会挤成一条竖线（实测整图宽 120px）。
  const repulsion = hasLevels ? 62000 : REPULSION;

  for (let step = 0; step < iterations; step += 1) {
    const fx = new Array<number>(count).fill(0);
    const fy = new Array<number>(count).fill(0);

    for (let i = 0; i < count; i += 1) {
      for (let j = i + 1; j < count; j += 1) {
        const dx = xs[i]! - xs[j]!;
        const dy = ys[i]! - ys[j]!;
        const distanceSq = dx * dx + dy * dy + 60;
        const distance = Math.sqrt(distanceSq);
        const force = repulsion / distanceSq;
        const ux = dx / distance;
        const uy = dy / distance;
        fx[i]! += ux * force;
        fy[i]! += uy * force;
        fx[j]! -= ux * force;
        fy[j]! -= uy * force;
      }
    }

    for (const spring of springs) {
      const dx = xs[spring.b]! - xs[spring.a]!;
      const dy = ys[spring.b]! - ys[spring.a]!;
      const distance = Math.sqrt(dx * dx + dy * dy) + 0.01;
      const delta = (distance - spring.length) * spring.strength;
      const ux = dx / distance;
      const uy = dy / distance;
      fx[spring.a]! += ux * delta;
      fy[spring.a]! += uy * delta;
      fx[spring.b]! -= ux * delta;
      fy[spring.b]! -= uy * delta;
    }

    for (let i = 0; i < count; i += 1) {
      fx[i]! -= xs[i]! * CENTER_PULL * 40;
      // 有层级时纵向不再往中心拉（会和横带打架），改由横带决定上下
      if (levelTargetY === null) {
        fy[i]! -= ys[i]! * CENTER_PULL * 40;
      } else {
        fy[i]! += (levelTargetY[i]! - ys[i]!) * LEVEL_PULL;
      }
      vx[i] = (vx[i]! + fx[i]!) * 0.82;
      vy[i] = (vy[i]! + fy[i]!) * 0.82;
      const speed = Math.hypot(vx[i]!, vy[i]!);
      const cap = 18;
      if (speed > cap) {
        vx[i] = (vx[i]! / speed) * cap;
        vy[i] = (vy[i]! / speed) * cap;
      }
      xs[i]! += vx[i]!;
      ys[i]! += vy[i]!;
    }
  }

  // 矩形分离：布局只负责「不重叠」，压线比散开更影响读图
  const boxes = nodes.map((node, i) => ({ x: xs[i]!, y: ys[i]!, width: node.width, height: node.height }));
  for (let round = 0; round < 240; round += 1) {
    let moved = false;
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        const a = boxes[i]!;
        const b = boxes[j]!;
        const gap = 14;
        const overlapX = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) + gap;
        const overlapY = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) + gap;
        if (overlapX <= 0 || overlapY <= 0) continue;
        moved = true;
        if (overlapX < overlapY) {
          const shift = (a.x < b.x ? -1 : 1) * (overlapX / 2);
          a.x += shift;
          b.x -= shift;
        } else {
          const shift = (a.y < b.y ? -1 : 1) * (overlapY / 2);
          a.y += shift;
          b.y -= shift;
        }
      }
    }
    if (!moved) break;
  }

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const box of boxes) {
    minX = Math.min(minX, box.x);
    minY = Math.min(minY, box.y);
    maxX = Math.max(maxX, box.x + box.width);
    maxY = Math.max(maxY, box.y + box.height);
  }

  const positions: Record<string, ForcePosition> = {};
  boxes.forEach((box, i) => {
    positions[nodes[i]!.id] = {
      x: Math.round((box.x - minX + padding) * 100) / 100,
      y: Math.round((box.y - minY + padding) * 100) / 100,
      width: box.width,
      height: box.height,
    };
  });
  return { positions, width: Math.round(maxX - minX + padding * 2), height: Math.round(maxY - minY + padding * 2) };
}
