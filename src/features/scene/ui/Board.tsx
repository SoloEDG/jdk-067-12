import { useMemo } from 'react';
import type { CSSProperties } from 'react';
import type { Gate, Level, Point, World } from '../../../shared/document';
import { samePoint } from '../../../shared/grid';
import type { FitCandidate, GestureSample, WaypointVisit } from '../lib/gesture';
import { useBoardPointer } from '../lib/useBoardPointer';
import { Cells } from './Cells';

const styles = (point: Point) => ({
  '--x': point.x + 1,
  '--y': point.y + 1,
} as CSSProperties);

export function Board({ level, world, active, interactive, route, waypoints, gestureChoice,
  onTile, onStroke, onChoose, onDismissGesture }: {
  level: Level;
  world: World;
  active: number;
  interactive: boolean;
  route: readonly Point[];
  waypoints: readonly Point[];
  gestureChoice: {
    origin: Point;
    release: Point;
    waypoints: readonly WaypointVisit[];
    candidates: readonly FitCandidate[];
  } | null;
  onTile: (point: Point) => void;
  onStroke: (origin: Point, release: Point, samples: readonly GestureSample[]) => void;
  onChoose: (candidate: FitCandidate) => void;
  onDismissGesture: () => void;
}) {
  const pointer = useBoardPointer({
    enabled: interactive && !gestureChoice,
    onTap: onTile,
    onStroke: stroke => onStroke(stroke.origin, stroke.release, stroke.samples),
  });
  const activeStroke = pointer.activeStroke;
  const cols = level.map[0].length;
  const rows = level.map.length;
  const inkPoints = useMemo(() => (activeStroke?.ink ?? [])
    .map(point => `${point.x.toFixed(2)},${point.y.toFixed(2)}`).join(' '),
    [activeStroke]);

  return <div className="board-wrap">
    <div className="board" ref={pointer.boardRef}
      style={{ '--cols': cols, '--rows': rows, touchAction: 'none' } as CSSProperties}
      aria-label="双门中继站地图"
      {...(interactive ? pointer.handlers : {})}>
      <Cells level={level} interactive={interactive && !gestureChoice} />
      {(['A', 'B'] as const).map(id => <PlateAndGate key={id} world={world} level={level} id={id} />)}
      <span className="marker spawn" style={styles(level.spawn)} aria-hidden="true"><i /></span>
      <span className="marker exit" style={styles(level.exit)} aria-hidden="true"><i>↗</i></span>
      {waypoints.map((point, index) => <i className="marker waypoint-flag" key={'w' + index}
        style={styles(point)}><b>{index + 1}</b></i>)}
      {route.map((point, index) => <i className="marker route" key={point.x + ':' + point.y + ':' + index}
        style={styles(point)}><b>{index + 1}</b></i>)}
      {'position' in world.beacon && <i className="marker beacon" style={styles(world.beacon.position)} aria-label="地面信标"><i /></i>}
      {activeStroke && <svg className="ink-layer" viewBox={`0 0 ${cols} ${rows}`} preserveAspectRatio="none" aria-hidden="true">
        <polyline points={inkPoints} fill="none" />
      </svg>}
      {world.actors.map(actor => {
        const overlap = world.actors.filter(other => samePoint(other.position, actor.position));
        const offset = (overlap.indexOf(actor) - (overlap.length - 1) / 2) * 23;
        const carrying = 'holder' in world.beacon && world.beacon.holder === actor.id;
        return <span key={actor.id} className={'marker actor ' + (actor.id === active ? 'present' : 'ghost') + ' actor-' + actor.id}
          style={{ ...styles(actor.position), '--offset': offset + '%' } as CSSProperties}
          aria-label={`第 ${actor.id} 轮位于 ${actor.position.x},${actor.position.y}${carrying ? '，手持信标' : ''}`}
          data-testid={'actor-' + actor.id} data-x={actor.position.x} data-y={actor.position.y} data-carrying={carrying}>
          <i>{actor.id}{carrying && <b />}</i>
        </span>;
      })}
    </div>
    {gestureChoice && <GestureChoicePanel level={level} choice={gestureChoice}
      onChoose={onChoose} onDismiss={onDismissGesture} />}
  </div>;
}

function GestureChoicePanel({ level, choice, onChoose, onDismiss }: {
  level: Level;
  choice: { origin: Point; release: Point; waypoints: readonly WaypointVisit[]; candidates: readonly FitCandidate[] };
  onChoose: (candidate: FitCandidate) => void;
  onDismiss: () => void;
}) {
  const order = choice.waypoints.map((visit, index) => `${index + 1}.${visit.label}`).join(' → ');
  return <div className="gesture-choice" role="dialog" aria-label="选择拖笔路线">
    <div className="gesture-choice-head">
      <strong>两条路线同样贴近笔迹</strong>
      <button type="button" className="ghost-icon" onClick={onDismiss} aria-label="关闭选择">×</button>
    </div>
    {order && <p className="gesture-order">手势经过：{order}</p>}
    <div className="gesture-options">
      {choice.candidates.map((candidate, index) => {
        const cols = level.map[0].length;
        const rows = level.map.length;
        const points = candidate.cells.map(point =>
          `${((point.x + 0.5) / cols * 100).toFixed(2)},${((point.y + 0.5) / rows * 100).toFixed(2)}`).join(' ');
        return <button type="button" className="gesture-option" key={index} onClick={() => onChoose(candidate)}>
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            <polyline className={'option-line option-' + index} points={points} fill="none" />
            {candidate.cells.map((point, step) => <text key={step} className={'option-text option-' + index}
              x={((point.x + 0.5) / cols * 100).toFixed(2)}
              y={((point.y + 0.62) / rows * 100).toFixed(2)}>{step + 1}</text>)}
          </svg>
          <span>路线 {index + 1} · {candidate.directions.length} 步</span>
        </button>;
      })}
    </div>
  </div>;
}

function PlateAndGate({ world, level, id }: { world: World; level: Level; id: Gate }) {
  return <>
    <span className={`marker plate circuit-${id} ${world.gates[id] ? 'powered' : ''}`} style={styles(level.plates[id])} aria-hidden="true"><i>{id}</i></span>
    <span className={`marker gate circuit-${id} ${world.gates[id] ? 'powered' : ''}`} style={styles(level.gates[id])} aria-hidden="true"><i /></span>
  </>;
}
