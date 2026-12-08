/* 端到端：拖笔拟合 → turn.ts 真实执行 → 逐帧留痕 的完整链路。
   node --experimental-strip-types --loader ./scripts/ts-loader.mjs scripts/check-session.ts */
import assert from 'node:assert/strict';
import { fitGesture } from '../src/features/scene/lib/gesture.ts';
import { advanceTurn, initialTurn } from '../src/app/turn.ts';
import { station } from '../src/features/scene/model/level.ts';
import type { GestureSample } from '../src/features/scene/lib/gesture.ts';
import type { Point } from '../src/shared/document.ts';

const stroke = (points: readonly Point[]): GestureSample[] =>
  points.map(point => ({ cell: point, fx: point.x + 0.5, fy: point.y + 0.5 }));

console.log('端到端：拖笔拟合结果交给 turn.ts 逐 tick 执行');
{
  // 第 1 轮，无历史分身
  let turn = initialTurn(1);
  const actors = turn.world.actors;
  const spawn = station.spawn;

  // 1. 拖笔从出生格向右 3 步
  const fit = fitGesture(station, actors, 1, spawn, { x: 4, y: 4 }, stroke([
    { x: 1, y: 4 }, { x: 2, y: 4 }, { x: 3, y: 4 }, { x: 4, y: 4 },
  ]));
  assert.equal(fit.candidates.length, 1);
  const queue = [...fit.candidates[0].directions];
  assert.deepEqual(queue, ['right', 'right', 'right']);
  console.log('✓ 拖笔拟合为', queue.join(','));

  // 2. 逐 tick 执行（与 sessionReducer.nextTick 相同的 advanceTurn 调用）
  for (const action of queue) {
    turn = advanceTurn(turn, [], action);
  }
  const actor = turn.world.actors[0];
  assert.deepEqual(actor.position, { x: 4, y: 4 });
  assert.equal(turn.recorded.length, 3);
  assert.ok(turn.recorded.every(frame => frame.outcome.kind === 'move'));
  console.log('✓ 3 个 tick 后到达 (4,4)，录制 3 帧且全部 move 留痕');

  // 3. 继续画撞向闭合闸门 A 的笔：完整路线不可达，且没有可走的前缀
  const blocked = fitGesture(station, turn.world.actors, 1, { x: 4, y: 4 }, { x: 6, y: 4 }, stroke([
    { x: 4, y: 4 }, { x: 5, y: 4 }, { x: 6, y: 4 },
  ]));
  assert.equal(blocked.candidates.length, 0, '关门时不存在完整路线');
  assert.ok(blocked.partial === undefined || blocked.partial.directions.length === 0, '门前不应产生移动前缀');
  console.log('✓ 闭合闸门使完整路线不可达，不生成误导性队列');

  // 4. 即便强行把撞门方向喂给执行器，turn.ts 也停在原地并落 gate 帧（录制留痕）
  const before = turn.world.actors[0].position;
  turn = advanceTurn(turn, [], 'right'); // (5,4) 是关闭的闸门 A
  assert.deepEqual(turn.world.actors[0].position, before, '受阻时位置不变');
  const lastFrame = turn.recorded.at(-1)!;
  assert.equal(lastFrame.outcome.kind, 'gate');
  assert.deepEqual(lastFrame.position, before, '帧记录停在最后真实位置');
  console.log('✓ 执行器受阻停在', before.x + ',' + before.y, '，录制帧 outcome = gate（留痕）');
}

console.log('端到端：分身踩板时当前角色穿门（当步机关状态）');
{
  // 分身 2 持续站在踏板 A；当前角色 1 沿走廊穿过开启的闸门 A
  const turn = initialTurn(2);
  const actors = turn.world.actors.map(actor =>
    actor.id === 2 ? { ...actor, position: { ...station.plates.A } } : actor);
  const seeded = { ...turn, world: { ...turn.world, actors } };
  const fit = fitGesture(station, actors, 1, { x: 3, y: 4 }, { x: 7, y: 4 }, stroke([
    { x: 3, y: 4 }, { x: 4, y: 4 }, { x: 5, y: 4 }, { x: 6, y: 4 }, { x: 7, y: 4 },
  ]));
  assert.equal(fit.candidates.length, 1);
  assert.deepEqual(fit.candidates[0].cells.at(-1), { x: 7, y: 4 });
  console.log('✓ 分身踩板开门，当前角色拟合路线直达 (7,4)，共', fit.candidates[0].directions.length, '步');
}

console.log('\n端到端链路全部通过。');
