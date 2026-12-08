import type { Actor, Direction, Level, Outcome, Point } from '../../../shared/document';
import { addDirection, samePoint } from '../../../shared/grid';
import { gatePower } from '../../mechanisms/lib/plates';
import { obstruction } from './movement';

/**
 * 拖笔路线拟合（纯函数，可单测）。
 *
 * 与需求的对应关系：
 * - 落笔格与抬笔格必须保住：搜索只能从 origin 出发、必须在 release 结束；
 * - 笔迹中点到的标记格按手势方向成为必经路点（允许同一格被多次绕到）；
 * - 采样擦到墙或一次采样跨过数格时，允许在离笔迹半格的走廊内补足逐格路线；
 * - 同一走廊里两个同样贴近笔迹的合法走法都保留，交给玩家选择；
 * - 闸门/踏板按当步演员位置重新计算，受阻即停在最后真实位置（执行端 turn.ts 落帧，
 *   这里的 simulateWalk 仅用于预览预测）。
 */

/** 格中心到笔迹的距离不超过半格，才允许纳入补线走廊。 */
export const inkTolerance = 0.5;
const corridorTolerance = inkTolerance + 1e-4;
/** 弧长回退容忍：笔迹在格边界抖动时允许极小回退，但不允许走回头路踱步。 */
const backtrackEpsilon = 1e-6;
const directions: readonly Direction[] = ['up', 'right', 'down', 'left'];

export type GestureSample = Readonly<{ cell: Point; fx: number; fy: number }>;

export type FitCandidate = Readonly<{
  /** 逐格行走方向，喂给录制队列。 */
  directions: readonly Direction[];
  /** 每一步结束后的格子（含起点），用于预览“拟执行的每一步”。 */
  cells: readonly Point[];
  /** 路线与笔迹的总偏差，越小越贴合；等偏差即“同样贴近”。 */
  deviation: number;
}>;

export type WaypointVisit = Readonly<{ point: Point; label: string; arc: number }>;

export type FitResult = Readonly<{
  origin: Point;
  release: Point;
  /** 按手势顺序需要经过的标记格。 */
  waypoints: readonly WaypointVisit[];
  /** 同样贴近笔迹的合法方案，按步数升序，最多两个。 */
  candidates: readonly FitCandidate[];
  /** 找不到完整路线时，笔迹走廊内能走到的最远前缀。 */
  partial?: FitCandidate;
  blockedAt?: Point;
  blockedOutcome?: Outcome;
}>;

type Marker = Readonly<{ point: Point; label: string }>;

function markersOf(level: Level): Marker[] {
  return [
    { point: level.plates.A, label: '踏板 A' },
    { point: level.plates.B, label: '踏板 B' },
    { point: level.gates.A, label: '闸门 A' },
    { point: level.gates.B, label: '闸门 B' },
    { point: level.beacon, label: '信标' },
    { point: level.exit, label: '出口' },
    { point: level.spawn, label: '起点' },
  ];
}

/** 笔迹各采样点对应的累计弧长。 */
function arcTable(samples: readonly GestureSample[]) {
  const arcs = [0];
  for (let i = 1; i < samples.length; i++) {
    arcs.push(arcs[i - 1] + Math.hypot(
      samples[i].fx - samples[i - 1].fx,
      samples[i].fy - samples[i - 1].fy,
    ));
  }
  return arcs;
}

/** 格中心到笔迹的最近距离，以及最近处沿笔迹的累计弧长。 */
function nearestOnInk(samples: readonly GestureSample[], arcs: readonly number[], fx: number, fy: number) {
  let bestDistance = Infinity;
  let bestArc = 0;
  for (let i = 0; i < samples.length - 1; i++) {
    const a = samples[i];
    const b = samples[i + 1];
    const dx = b.fx - a.fx;
    const dy = b.fy - a.fy;
    const length2 = dx * dx + dy * dy;
    const t = length2 === 0 ? 0 : Math.max(0, Math.min(1, ((fx - a.fx) * dx + (fy - a.fy) * dy) / length2));
    const px = a.fx + t * dx;
    const py = a.fy + t * dy;
    const distance = Math.hypot(fx - px, fy - py);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestArc = arcs[i] + t * (arcs[i + 1] - arcs[i]);
    }
  }
  if (samples.length === 1) {
    bestDistance = Math.hypot(fx - samples[0].fx, fy - samples[0].fy);
    bestArc = 0;
  }
  return { distance: bestDistance, arc: bestArc };
}

/**
 * 笔迹实际扫到的标记格，按手势方向（弧长）排序；同一标记在不同弧长被绕到两次时保留两次访问。
 */
export function orderedWaypoints(level: Level, samples: readonly GestureSample[]): WaypointVisit[] {
  if (samples.length < 2) return [];
  const arcs = arcTable(samples);
  const visits: WaypointVisit[] = [];
  for (const marker of markersOf(level)) {
    const nearest = nearestOnInk(samples, arcs, marker.point.x + 0.5, marker.point.y + 0.5);
    if (nearest.distance <= inkTolerance) {
      visits.push({ point: marker.point, label: marker.label, arc: nearest.arc });
    }
  }
  return visits
    .sort((a, b) => a.arc - b.arc || a.point.y - b.point.y || a.point.x - b.point.x)
    .filter((visit, index, all) =>
      index === 0 || !(samePoint(all[index - 1].point, visit.point) &&
        Math.abs(all[index - 1].arc - visit.arc) < 1e-4));
}

type ArcHit = Readonly<{ arc: number; distance: number }>;

type CorridorCell = Readonly<{
  point: Point;
  /** 该格半格范围内的全部笔迹命中，按弧长升序；同一格被笔迹绕到两次时会有两段命中。 */
  hits: readonly ArcHit[];
}>;

function buildCorridor(level: Level, samples: readonly GestureSample[], arcs: readonly number[]) {
  const cells = new Map<string, CorridorCell>();
  for (let y = 0; y < level.map.length; y++) {
    for (let x = 0; x < level.map[0].length; x++) {
      const point = { x, y };
      if (level.map[y][x] !== '.') continue;
      const hits = hitsForCell(samples, arcs, x + 0.5, y + 0.5);
      if (hits.length === 0) continue;
      cells.set(key(point), { point, hits });
    }
  }
  return cells;
}

/** 枚举笔迹各采样段在该格半格范围内的命中（每段至多一个最近点），按弧长升序去重。 */
function hitsForCell(samples: readonly GestureSample[], arcs: readonly number[], fx: number, fy: number): ArcHit[] {
  const hits: ArcHit[] = [];
  for (let i = 0; i < samples.length - 1; i++) {
    const a = samples[i];
    const b = samples[i + 1];
    const dx = b.fx - a.fx;
    const dy = b.fy - a.fy;
    const length2 = dx * dx + dy * dy;
    const t = length2 === 0 ? 0 : Math.max(0, Math.min(1, ((fx - a.fx) * dx + (fy - a.fy) * dy) / length2));
    const px = a.fx + t * dx;
    const py = a.fy + t * dy;
    const distance = Math.hypot(fx - px, fy - py);
    if (distance <= corridorTolerance) {
      hits.push({ arc: arcs[i] + t * (arcs[i + 1] - arcs[i]), distance });
    }
  }
  if (samples.length === 1) {
    const distance = Math.hypot(fx - samples[0].fx, fy - samples[0].fy);
    if (distance <= corridorTolerance) hits.push({ arc: 0, distance });
  }
  return hits
    .sort((a, b) => a.arc - b.arc)
    .filter((hit, index, all) => index === 0 || Math.abs(all[index - 1].arc - hit.arc) > 1e-4);
}

type SearchState = Readonly<{
  point: Point;
  /** 下一个待完成的标记访问序号。 */
  pending: number;
  /** 当前位置沿笔迹推进到的弧长，单调不减。 */
  arc: number;
  cost: number;
  path: readonly Point[];
  directions: readonly Direction[];
}>;

/**
 * 拟合一整条拖笔。状态 = (格, 待完成路点)，每个状态按 (弧长, 代价) 保留 Pareto 前沿；
 * 弧长单调保证路线沿手势方向推进——绕圈回到同一格时，新位置的弧长更大，因此不会被去重抹掉，
 * 同时也杜绝了在同一段笔迹上来回踱步。
 */
export function fitGesture(
  level: Level,
  actorsAtStart: readonly Actor[],
  activeId: number,
  origin: Point,
  release: Point,
  samples: readonly GestureSample[],
): FitResult {
  const arcs = arcTable(samples);
  const waypoints = orderedWaypoints(level, samples);
  const corridor = buildCorridor(level, samples, arcs);
  const originCell = corridor.get(key(origin));
  const releaseCell = corridor.get(key(release));
  if (!originCell || !releaseCell) {
    return { origin, release, waypoints, candidates: [] };
  }
  const buckets = new Map<string, SearchState[]>();
  const stateId = (point: Point, pending: number) => key(point) + '|w' + pending;

  const pushState = (state: SearchState): boolean => {
    const id = stateId(state.point, state.pending);
    const list = buckets.get(id) ?? [];
    // 只在“同一笔迹命中弧长”上比较：不同弧长代表笔迹后段的回访（绕圈回同一格），
    // 绝不互相支配，否则闭环路线会被误删。
    const sameArc = list.find(entry => Math.abs(entry.arc - state.arc) <= backtrackEpsilon);
    if (sameArc) {
      if (state.cost < sameArc.cost) {
        buckets.set(id, list.map(entry => (entry === sameArc ? state : entry)));
        return true;
      }
      // 同弧长同代价的不同走法全部保留（含对称的另一方向），踱步在目标筛选阶段统一淘汰。
      if (state.cost === sameArc.cost) {
        if (list.some(entry => Math.abs(entry.arc - state.arc) <= backtrackEpsilon && samePath(entry, state))) {
          return false;
        }
        list.push(state);
        return true;
      }
      return false;
    }
    list.push(state);
    buckets.set(id, list);
    return true;
  };

  const consumeVisits = (point: Point, arc: number, pending: number) => {
    let next = pending;
    while (waypoints[next] && samePoint(waypoints[next].point, point) &&
           waypoints[next].arc <= arc + backtrackEpsilon) {
      next++;
    }
    return next;
  };

  const startHit = originCell.hits[0];
  const startState: SearchState = {
    point: origin,
    pending: consumeVisits(origin, startHit.arc, 0),
    arc: startHit.arc,
    cost: startHit.distance,
    path: [origin],
    directions: [],
  };
  pushState(startState);

  const queue: SearchState[] = [startState];
  const goals: SearchState[] = [];
  const explored: SearchState[] = [];
  let guard = 0;
  const guardLimit = corridor.size * (waypoints.length + 1) * 16 + 128;
  const releaseArc = releaseCell.hits.at(-1)!.arc;

  while (queue.length > 0 && guard++ < guardLimit) {
    const state = queue.shift()!;
    explored.push(state);
    if (samePoint(state.point, release) && state.pending >= waypoints.length &&
        state.arc >= releaseArc - backtrackEpsilon) {
      // 闭合笔迹（首尾同格）必须真的走动过；纯原地自推进不算一条路线。
      if (!(samePoint(origin, release) && state.directions.length === 0)) {
        goals.push(state);
      }
      continue;
    }
    // 零步自推进：笔在当前格内继续滑动而人不动（笔迹穿过同一格的后半段）。
    // 这让闭环笔迹能“等”笔绕回来，且不产生行走步数、不改变落点。
    for (const hit of corridor.get(key(state.point))!.hits) {
      if (hit.arc <= state.arc + backtrackEpsilon) continue;
      const selfState: SearchState = {
        ...state,
        arc: hit.arc,
        cost: state.cost + hit.distance,
        pending: consumeVisits(state.point, hit.arc, state.pending),
      };
      if (pushState(selfState)) queue.push(selfState);
    }
    const liveGates = gatesAlong(level, actorsAtStart, activeId, state.path);
    for (const direction of directions) {
      const next = addDirection(state.point, direction);
      const cell = corridor.get(key(next));
      if (!cell || obstruction(level, liveGates, next)) continue;
      // 枚举该格所有不早于当前弧长的命中：允许沿笔迹“前跳”，
      // 对称走廊里两条等距走法会在相同弧长上各自展开。
      for (const hit of cell.hits) {
        if (hit.arc + backtrackEpsilon < state.arc) continue;
        const pending = consumeVisits(next, hit.arc, state.pending);
        const nextState: SearchState = {
          point: next,
          pending,
          arc: hit.arc,
          cost: state.cost + hit.distance,
          path: [...state.path, next],
          directions: [...state.directions, direction],
        };
        // pushState 在同 (格, 路点, 弧长) 上做去重与等距并列，跨弧长回访保留，天然有界。
        if (pushState(nextState)) queue.push(nextState);
      }
    }
  }

  const toCandidate = (s: SearchState): FitCandidate => ({
    directions: s.directions,
    cells: s.path,
    deviation: s.cost,
  });

  if (goals.length > 0) {
    const bestCost = Math.min(...goals.map(goal => goal.cost));
    const tied = goals
      .filter(goal => goal.cost <= bestCost + 1e-9)
      .filter(goal => !hasImmediateBacktrack(goal.path))
      .filter((goal, index, all) => all.findIndex(other => sameWalk(other, goal)) === index)
      .sort((a, b) => a.directions.length - b.directions.length)
      .slice(0, 2)
      .map(toCandidate);
    return { origin, release, waypoints, candidates: tied };
  }

  const furthest = explored
    .slice()
    .sort((a, b) => b.arc - a.arc || b.pending - a.pending || a.cost - b.cost)[0];
  if (!furthest || furthest.path.length <= 1) {
    return { origin, release, waypoints, candidates: [] };
  }
  const liveGates = gatesAlong(level, actorsAtStart, activeId, furthest.path);
  let blockedAt: Point | undefined;
  let blockedOutcome: Outcome | undefined;
  for (const direction of directions) {
    const neighbor = addDirection(furthest.point, direction);
    const cell = corridor.get(key(neighbor));
    // 只把“笔迹走廊内、沿手势方向的下一步”受阻算作路线受阻；走廊外的墙本就不属于补线范围。
    if (!cell || !cell.hits.some(hit => hit.arc + backtrackEpsilon >= furthest.arc)) continue;
    const outcome = obstruction(level, liveGates, neighbor);
    if (outcome) {
      blockedAt = neighbor;
      blockedOutcome = outcome;
      break;
    }
  }
  return {
    origin, release, waypoints,
    candidates: [],
    partial: toCandidate(furthest),
    blockedAt,
    blockedOutcome,
  };
}

/** 按当前角色已经走过的格子，重放全场演员位置推导出的当步闸门状态。 */
function gatesAlong(
  level: Level,
  actorsAtStart: readonly Actor[],
  activeId: number,
  activePath: readonly Point[],
): Record<'A' | 'B', boolean> {
  const activePosition = activePath.length === 0
    ? actorsAtStart.find(actor => actor.id === activeId)!.position
    : activePath[activePath.length - 1];
  const actors = actorsAtStart.map(actor =>
    actor.id === activeId ? { ...actor, position: activePosition } : actor,
  );
  return gatePower(level, actors);
}

/** 按当步机关状态重放候选路线，返回每一步的真实落点与结果，受阻即停（供预览）。 */
export function simulateWalk(
  level: Level,
  actorsAtStart: readonly Actor[],
  activeId: number,
  directions: readonly Direction[],
) {
  const steps: { point: Point; outcome: Outcome; direction: Direction }[] = [];
  const path: Point[] = [];
  for (const direction of directions) {
    const gates = gatesAlong(level, actorsAtStart, activeId, path);
    const current = path.length === 0
      ? actorsAtStart.find(actor => actor.id === activeId)!.position
      : path[path.length - 1];
    const target = addDirection(current, direction);
    const blocked = obstruction(level, gates, target);
    if (blocked) {
      steps.push({ point: current, outcome: blocked, direction });
      break;
    }
    path.push(target);
    steps.push({ point: target, outcome: { kind: 'move' }, direction });
  }
  return steps;
}

function samePath(a: SearchState, b: SearchState) {
  return a.path.length === b.path.length && a.path.every((point, index) => samePoint(point, b.path[index]));
}

function sameWalk(a: SearchState, b: SearchState) {
  return a.directions.length === b.directions.length &&
    a.directions.every((direction, index) => direction === b.directions[index]);
}

/**
 * 踱步检测：任意相邻三步出现 A→B→A（立刻折返两格前的位置）。
 * 沿单调笔迹的合法绕行不需要即时折返；真正的环会沿新笔迹段前进，不触发此规则。
 */
function hasImmediateBacktrack(path: readonly Point[]) {
  for (let i = 2; i < path.length; i++) {
    if (samePoint(path[i], path[i - 2])) return true;
  }
  return false;
}

export function key(point: Point) {
  return point.y + ':' + point.x;
}
