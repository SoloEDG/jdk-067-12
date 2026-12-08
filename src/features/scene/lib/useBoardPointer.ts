import { useCallback, useRef, useState } from 'react';
import type { Point } from '../../../shared/document';
import type { GestureSample } from '../lib/gesture';

export type Stroke = Readonly<{
  origin: Point;
  release: Point;
  samples: readonly GestureSample[];
  /** 原始笔迹，用于在棋盘上实时画出拖笔轨迹。 */
  ink: readonly { x: number; y: number }[];
}>;

type Handlers = Readonly<{
  enabled: boolean;
  onStroke: (stroke: Stroke) => void;
  onTap: (point: Point) => void;
}>;

/**
 * 棋盘指针采集：
 * - pointerdown 落笔；pointermove 连续采样（可跨格、可擦过墙）；pointerup 抬笔；
 * - 起止格必须保住，因此直接采用落点/抬点所在格，不做吸附；
 * - 未越过格边界的短按视为点击，保留原来的点选自动寻路。
 */
export function useBoardPointer({ enabled, onStroke, onTap }: Handlers) {
  const boardRef = useRef<HTMLDivElement | null>(null);
  const drag = useRef<{
    origin: Point;
    samples: GestureSample[];
    ink: { x: number; y: number }[];
    moved: boolean;
    pointerId: number;
  } | null>(null);
  const [activeStroke, setActiveStroke] = useState<Stroke | null>(null);

  const locate = useCallback((event: React.PointerEvent): { cell: Point; fx: number; fy: number; board: HTMLDivElement } | null => {
    const board = boardRef.current;
    if (!board) return null;
    const rect = board.getBoundingClientRect();
    const cols = Number(board.style.getPropertyValue('--cols'));
    const rows = Number(board.style.getPropertyValue('--rows'));
    if (!cols || !rows) return null;
    const localX = event.clientX - rect.left;
    const localY = event.clientY - rect.top;
    const fx = Math.max(0, Math.min(cols - 1e-6, localX / rect.width * cols));
    const fy = Math.max(0, Math.min(rows - 1e-6, localY / rect.height * rows));
    return { cell: { x: Math.floor(fx), y: Math.floor(fy) }, fx, fy, board };
  }, []);

  const onPointerDown = useCallback((event: React.PointerEvent) => {
    if (!enabled || event.button !== 0) return;
    const located = locate(event);
    if (!located) return;
    event.preventDefault();
    located.board.setPointerCapture?.(event.pointerId);
    const sample = { cell: located.cell, fx: located.fx, fy: located.fy };
    drag.current = {
      origin: located.cell,
      samples: [sample],
      ink: [{ x: located.fx, y: located.fy }],
      moved: false,
      pointerId: event.pointerId,
    };
    setActiveStroke({
      origin: located.cell,
      release: located.cell,
      samples: [sample],
      ink: [{ x: located.fx, y: located.fy }],
    });
  }, [enabled, locate]);

  const onPointerMove = useCallback((event: React.PointerEvent) => {
    const current = drag.current;
    if (!current || event.pointerId !== current.pointerId) return;
    const located = locate(event);
    if (!located) return;
    event.preventDefault();
    const last = current.samples[current.samples.length - 1];
    const inkPoint = { x: located.fx, y: located.fy };
    if (!sameCell(last.cell, located.cell)) current.moved = true;
    // 同格内也保留笔迹点，保证画弧线时半格走廊连续；跨格时一次采样直接落到新格。
    current.samples.push({ cell: located.cell, fx: located.fx, fy: located.fy });
    current.ink.push(inkPoint);
    setActiveStroke({
      origin: current.origin,
      release: located.cell,
      samples: [...current.samples],
      ink: [...current.ink],
    });
  }, [locate]);

  const finish = useCallback((event: React.PointerEvent, cancelled: boolean) => {
    const current = drag.current;
    if (!current || event.pointerId !== current.pointerId) return;
    drag.current = null;
    setActiveStroke(null);
    if (cancelled) return;
    const located = locate(event);
    const release = located?.cell ?? current.samples[current.samples.length - 1].cell;
    if (!current.moved) {
      onTap(current.origin);
      return;
    }
    const samples = located
      ? [...current.samples, { cell: release, fx: located.fx, fy: located.fy }]
      : current.samples;
    onStroke({ origin: current.origin, release, samples, ink: current.ink });
  }, [locate, onStroke, onTap]);

  const onPointerUp = useCallback((event: React.PointerEvent) => finish(event, false), [finish]);
  const onPointerCancel = useCallback((event: React.PointerEvent) => finish(event, true), [finish]);

  return { boardRef, activeStroke, handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel } };
}

function sameCell(a: Point, b: Point) {
  return a.x === b.x && a.y === b.y;
}
