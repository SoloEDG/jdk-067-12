/* 节点直跑：node --experimental-strip-types scripts/check-gesture.ts */
import assert from 'node:assert/strict';
import { fitGesture, orderedWaypoints, simulateWalk, type GestureSample } from '../src/features/scene/lib/gesture.ts';
import { station } from '../src/features/scene/model/level.ts';
import type { Actor, Direction, Point } from '../src/shared/document.ts';

const level = station;
const actors = (): Actor[] => [{ id: 1, position: { ...level.spawn } }];

/** 以格中心为采样点，按给定格序列生成笔迹；允许插入墙格/跳格来模拟擦墙与跨格采样。 */
function stroke(points: readonly Point[], fractional: readonly { fx: number; fy: number }[] = []): GestureSample[] {
  if (fractional.length > 0) {
    return fractional.map(p => ({ cell: { x: Math.floor(p.fx), y: Math.floor(p.fy) }, fx: p.fx, fy: p.fy }));
  }
  return points.map(point => ({ cell: point, fx: point.x + 0.5, fy: point.y + 0.5 }));
}

function cellsOf(directions: readonly Direction[], origin: Point): Point[] {
  const cells = [origin];
  let current = origin;
  for (const d of directions) {
    const v = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }[d];
    current = { x: current.x + v[0], y: current.y + v[1] };
    cells.push(current);
  }
  return cells;
}

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed++;
  console.log('  ✓', name);
}

console.log('1) 落笔/抬笔格保住 + 标记格按手势顺序经过');
{
  const origin = level.spawn; // (1,4)
  // 绕踏板 A（2,2）一圈后回到起点：上、上、右、下、下、左
  const loopA: Point[] = [
    { x: 1, y: 4 }, { x: 1, y: 3 }, { x: 1, y: 2 }, { x: 2, y: 2 },
    { x: 2, y: 3 }, { x: 2, y: 4 }, { x: 1, y: 4 },
  ];
  check('首尾同为出生格的闭环可被拟合', () => {
    const fit = fitGesture(level, actors(), 1, origin, origin, stroke(loopA));
    assert.equal(fit.candidates.length, 1);
    const candidate = fit.candidates[0];
    assert.deepEqual(candidate.cells[0], origin);
    assert.deepEqual(candidate.cells.at(-1), origin);
    assert.ok(candidate.cells.some(p => p.x === 2 && p.y === 2), '必须经过踏板 A');
    assert.deepEqual(candidate.directions, ['up', 'up', 'right', 'down', 'down', 'left']);
  });
  check('踏板 A 被识别为按序路点', () => {
    const waypoints = orderedWaypoints(level, stroke(loopA));
    assert.ok(waypoints.some(w => w.point.x === 2 && w.point.y === 2 && w.label === '踏板 A'));
  });
}

console.log('2) 两笔首尾相同、绕圈顺序不同 → 路线按各自手势区分');
{
  const origin = level.spawn;
  // 顺时针：先上绕 A 侧，再向右穿过走廊回来
  const clockwise: Point[] = [
    { x: 1, y: 4 }, { x: 1, y: 3 }, { x: 1, y: 2 }, { x: 2, y: 2 },
    { x: 3, y: 2 }, { x: 3, y: 3 }, { x: 3, y: 4 }, { x: 2, y: 4 }, { x: 1, y: 4 },
  ];
  // 逆时针：先向右下绕 B 侧（2,6 踏板 B），再从走廊回来
  const counter: Point[] = [
    { x: 1, y: 4 }, { x: 2, y: 4 }, { x: 3, y: 4 }, { x: 3, y: 5 },
    { x: 3, y: 6 }, { x: 2, y: 6 }, { x: 1, y: 6 }, { x: 1, y: 5 }, { x: 1, y: 4 },
  ];
  let clockwiseDirections: Direction[] = [];
  let counterDirections: Direction[] = [];
  check('顺时针手势先经过踏板 A', () => {
    const fit = fitGesture(level, actors(), 1, origin, origin, stroke(clockwise));
    assert.equal(fit.candidates.length, 1);
    clockwiseDirections = [...fit.candidates[0].directions];
    const plateIndex = fit.candidates[0].cells.findIndex(p => p.x === 2 && p.y === 2);
    assert.ok(plateIndex > 0);
    const labels = fit.waypoints.map(w => w.label);
    const aIndex = labels.indexOf('踏板 A');
    const bIndex = labels.indexOf('踏板 B');
    assert.ok(aIndex >= 0);
    assert.ok(bIndex === -1 || aIndex < bIndex, '踏板 A 必须早于踏板 B');
  });
  check('逆时针手势先经过踏板 B，且两笔首尾相同但走法不同', () => {
    const fit = fitGesture(level, actors(), 1, origin, origin, stroke(counter));
    assert.equal(fit.candidates.length, 1);
    counterDirections = [...fit.candidates[0].directions];
    const plateBIndex = fit.candidates[0].cells.findIndex(p => p.x === 2 && p.y === 6);
    assert.ok(plateBIndex > 0);
    const labels = fit.waypoints.map(w => w.label);
    assert.ok(labels.indexOf('踏板 B') >= 0);
    assert.ok(labels.indexOf('踏板 A') === -1 ||
      labels.indexOf('踏板 B') < labels.indexOf('踏板 A'), '踏板 B 必须早于踏板 A');
    assert.notDeepEqual(clockwiseDirections, counterDirections);
    assert.deepEqual(fit.candidates[0].cells[0], origin);
    assert.deepEqual(fit.candidates[0].cells.at(-1), origin);
  });
}

console.log('3) 两个同样贴近的合法走法 → 给出两个候选');
{
  // 水平笔迹压在 y=2 分界上：上行 (x,1) 与下行 (x,2) 格中心到笔迹等距（半格）。
  // 于是“尽早回到上行”和“沿下行多走一格再回去”两条贯穿路线对笔迹等距、等长，
  // 都从 (1,1) 落笔、(4,1) 抬笔，应同时保留交给玩家选择。
  const origin = { x: 1, y: 1 };
  const release = { x: 4, y: 1 };
  const samples = stroke([], [
    { fx: 1.5, fy: 1.5 }, { fx: 2.5, fy: 2.0 },
    { fx: 3.5, fy: 2.0 }, { fx: 4.5, fy: 2.0 }, { fx: 4.5, fy: 1.5 },
  ]);
  check('贴分界笔迹产生两条等偏差、无踱步的候选，且都保住落笔/抬笔格', () => {
    const fit = fitGesture(level, withActorAt(origin), 1, origin, release, samples);
    assert.equal(fit.candidates.length, 2, '应保留两条同样贴近的路线');
    const deviations = fit.candidates.map(c => c.deviation);
    assert.ok(Math.abs(deviations[0] - deviations[1]) < 1e-9, '两条路线偏差必须相同');
    fit.candidates.forEach(c => {
      assert.deepEqual(c.cells[0], origin);
      assert.deepEqual(c.cells.at(-1), release);
      // 四连通且无即时折返
      for (let i = 1; i < c.cells.length; i++) {
        const a = c.cells[i - 1];
        const b = c.cells[i];
        assert.equal(Math.abs(a.x - b.x) + Math.abs(a.y - b.y), 1);
        if (i >= 2) assert.ok(!(b.x === c.cells[i - 2].x && b.y === c.cells[i - 2].y), '不得踱步');
      }
    });
    const walks = new Set(fit.candidates.map(c => c.directions.join(',')));
    assert.equal(walks.size, 2, '两条候选必须是不同走法');
  });
}

console.log('4) 连续采样跨数格 / 偶尔擦到墙 → 半格走廊内补足逐格路线');
{
  const origin = { x: 1, y: 4 };
  const release = { x: 4, y: 4 };
  // 只采三个点（一次跨过 2、3 两格），笔迹沿走廊 y≈4.4 行走，
  // 使 (1,4)(2,4)(3,4)(4,4) 中心都在笔迹半格内，但采样点本身很稀疏。
  const samples = stroke([], [
    { fx: 1.5, fy: 4.4 }, { fx: 2.6, fy: 4.45 }, { fx: 4.5, fy: 4.4 },
  ]);
  check('稀疏跨格采样仍补出连续逐格路线且不踩墙', () => {
    const fit = fitGesture(level, withActorAt(origin), 1, origin, release, samples);
    assert.ok(fit.candidates.length >= 1, '应在半格走廊内补出路线');
    const candidate = fit.candidates[0];
    assert.equal(candidate.cells.length, candidate.directions.length + 1);
    candidate.cells.forEach(p => assert.equal(level.map[p.y][p.x], '.', '每一步都在地板上'));
    for (let i = 1; i < candidate.cells.length; i++) {
      const a = candidate.cells[i - 1];
      const b = candidate.cells[i];
      assert.equal(Math.abs(a.x - b.x) + Math.abs(a.y - b.y), 1, '相邻格必须四连通');
    }
    assert.deepEqual(candidate.cells[0], origin);
    assert.deepEqual(candidate.cells.at(-1), release);
  });
  check('笔迹擦过墙格时，墙不进入走廊、路线仍只走地板', () => {
    // (1,3) 是地板；其上方 (1,0) 是墙。让笔迹轻微上探贴近墙但不越过半格走廊地板。
    const brushWall = stroke([], [
      { fx: 1.5, fy: 4.5 }, { fx: 1.5, fy: 3.55 }, { fx: 2.5, fy: 3.55 }, { fx: 2.5, fy: 4.5 },
    ]);
    const fit = fitGesture(level, withActorAt({ x: 1, y: 4 }), 1, { x: 1, y: 4 }, { x: 2, y: 4 }, brushWall);
    const candidate = fit.candidates[0] ?? fit.partial;
    assert.ok(candidate);
    candidate!.cells.forEach(p => assert.equal(level.map[p.y][p.x], '.'));
  });
}

console.log('5) 逐格使用当步机关状态，受阻停在真实位置并留痕');
{
  // 闸门 A 在 (5,4)，初始关闭。从 (3,4) 直接画向 (7,4)，应在闸门前停下。
  const origin = { x: 3, y: 4 };
  const release = { x: 7, y: 4 };
  const samples = stroke([
    { x: 3, y: 4 }, { x: 4, y: 4 }, { x: 5, y: 4 }, { x: 6, y: 4 }, { x: 7, y: 4 },
  ]);
  check('闭合闸门阻断，返回最远前缀与受阻点', () => {
    const fit = fitGesture(level, withActorAt(origin), 1, origin, release, samples);
    assert.equal(fit.candidates.length, 0);
    assert.ok(fit.partial);
    assert.deepEqual(fit.partial!.cells.at(-1), { x: 4, y: 4 });
    assert.deepEqual(fit.blockedAt, { x: 5, y: 4 });
    assert.equal(fit.blockedOutcome?.kind, 'gate');
  });
  check('simulateWalk 受阻即停，最后一帧记录 gate outcome（对应录制留痕）', () => {
    const steps = simulateWalk(level, withActorAt(origin), 1, ['right', 'right', 'right', 'right']);
    const last = steps.at(-1)!;
    assert.deepEqual(last.point, { x: 4, y: 4 });
    assert.equal(last.outcome.kind, 'gate');
  });
  check('分身持续踩板时闸门按当步状态开启，当前角色可穿过', () => {
    // 接力规则：踏板需有人持续站立。分身 2 站在踏板 A 上，闸门 A 保持开启；
    // 当前角色（id 1）沿走廊画直线穿过 (5,4) 的闸门 A。
    const origin = { x: 3, y: 4 };
    const target = { x: 7, y: 4 };
    const samples = stroke([
      { x: 3, y: 4 }, { x: 4, y: 4 }, { x: 5, y: 4 }, { x: 6, y: 4 }, { x: 7, y: 4 },
    ]);
    const actors: Actor[] = [
      { id: 1, position: { ...origin } },
      { id: 2, position: { ...level.plates.A } },
    ];
    const fit = fitGesture(level, actors, 1, origin, target, samples);
    assert.equal(fit.candidates.length, 1, '闸门保持开启时应能走完整条路线');
    assert.deepEqual(fit.candidates[0].cells.at(-1), target);
    assert.ok(fit.candidates[0].cells.some(p => p.x === 5 && p.y === 4), '路线确实穿过闸门 A');
  });
}

console.log('6) 预览给出拟执行的每一步（含起点、连续编号、四连通）');
{
  const origin = level.spawn;
  const target = { x: 4, y: 4 };
  const samples = stroke([
    { x: 1, y: 4 }, { x: 2, y: 4 }, { x: 3, y: 4 }, { x: 4, y: 4 },
  ]);
  check('candidate.cells 即逐步预览，起点到终点每步可达', () => {
    const fit = fitGesture(level, actors(), 1, origin, target, samples);
    const candidate = fit.candidates[0];
    assert.deepEqual(candidate.cells[0], origin);
    assert.deepEqual(candidate.cells.at(-1), target);
    const rebuilt = cellsOf(candidate.directions, origin);
    assert.deepEqual(rebuilt, candidate.cells);
  });
}

function withActorAt(point: Point): Actor[] {
  return [{ id: 1, position: { ...point } }];
}

console.log(`\n全部 ${passed} 组检查通过。`);
