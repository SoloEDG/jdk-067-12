import type { Action, Point, Tape } from '../shared/document';
import { roundLimit, roundTicks } from '../shared/clock';
import { makeTape, replaceInterval, type Interval } from '../features/recording';
import { fitGesture, routeTo, station } from '../features/scene';
import type { FitCandidate, GestureSample, WaypointVisit } from '../features/scene';
import { advanceTurn, initialTurn, runActions, type Turn } from './turn';

type Editing = Readonly<{ tape: Tape; interval: Interval }>;
type Recording = Readonly<{ active: number; turn: Turn; queue: readonly Action[]; paused: boolean; edit?: Editing }>;
type Review = Readonly<{ active: number; tick: number }>;
export type GestureChoice = Readonly<{
  origin: Point;
  release: Point;
  waypoints: readonly WaypointVisit[];
  candidates: readonly FitCandidate[];
}>;
export type Session = Readonly<{
  tapes: readonly Tape[];
  recording: Recording | null;
  review: Review | null;
  /** 两个同样贴近笔迹的合法走法，等待玩家选择。 */
  gestureChoice: GestureChoice | null;
  message: string;
}>;

type Command = { type: 'start' | 'reset' | 'cancel-edit' | 'tick' | 'wait-out' | 'pause' }
  | { type: 'queue'; action: Action }
  | { type: 'route'; point: Point }
  | { type: 'gesture'; origin: Point; release: Point; samples: readonly GestureSample[] }
  | { type: 'choose-gesture'; candidate: FitCandidate }
  | { type: 'dismiss-gesture' }
  | { type: 'select'; id: number }
  | { type: 'seek'; tick: number }
  | { type: 'edit'; id: number; interval: Interval };

export const initialSession: Session = {
  tapes: [], recording: null, review: null, gestureChoice: null, message: '',
};

export function sessionReducer(session: Session, command: Command): Session {
  const recording = session.recording;
  switch (command.type) {
    case 'reset': return initialSession;
    case 'start': {
      const active = session.tapes.length + 1;
      if (recording || active > roundLimit) return session;
      return { ...session, recording: { active, turn: initialTurn(active), queue: [], paused: false },
        review: null, gestureChoice: null, message: '' };
    }
    case 'cancel-edit':
      if (!recording?.edit) return session;
      return { ...session, recording: null, gestureChoice: null, message: '已取消重录' };
    case 'pause':
      return recording ? { ...session, recording: { ...recording, paused: !recording.paused } } : session;
    case 'queue':
      return recording && !recording.paused
        ? { ...session, recording: { ...recording, queue: [command.action] }, gestureChoice: null, message: '' }
        : session;
    case 'route': {
      if (!recording || recording.paused) return session;
      const world = recording.turn.world;
      const actor = world.actors[recording.active - 1];
      const path = routeTo(station, world.gates, actor.position, command.point);
      if (!path) return { ...session, recording: { ...recording, queue: [] }, gestureChoice: null,
        message: '路线受阻。请等分身开启闸门。' };
      return { ...session, recording: { ...recording, queue: path }, gestureChoice: null, message: '' };
    }
    case 'gesture':
      return recording && !recording.paused
        ? applyGesture(session, recording, command.origin, command.release, command.samples)
        : session;
    case 'choose-gesture': {
      if (!recording || recording.paused || !session.gestureChoice) return session;
      return {
        ...session,
        recording: { ...recording, queue: [...command.candidate.directions] },
        gestureChoice: null,
        message: `已采用拖笔路线，共 ${command.candidate.directions.length} 步。`,
      };
    }
    case 'dismiss-gesture':
      return session.gestureChoice ? { ...session, gestureChoice: null, message: '已取消该拖笔路线。' } : session;
    case 'tick':
      return recording && !recording.paused ? nextTick(session, recording) : session;
    case 'wait-out': {
      if (!recording) return session;
      let next: Session = { ...session, recording: { ...recording, queue: [], paused: false }, gestureChoice: null };
      while (next.recording) next = nextTick(next, next.recording);
      return next;
    }
    case 'select':
      return recording ? session : { ...session, review: { active: command.id, tick: roundTicks },
        gestureChoice: null, message: '' };
    case 'seek':
      return recording || !session.review ? session
        : { ...session, review: { ...session.review, tick: command.tick } };
    case 'edit': {
      const tape = session.tapes[command.id - 1];
      if (recording || !tape) return session;
      const prefix = tape.frames.slice(0, command.interval.start).map(frame => frame.action);
      const turn = runActions(session.tapes.slice(0, tape.id - 1), prefix).at(-1)!;
      return {
        ...session,
        recording: {
          active: tape.id, turn, queue: [], paused: false, edit: { tape, interval: command.interval },
        },
        gestureChoice: null,
        message: '正在重录选段。',
      };
    }
  }
}

function applyGesture(
  session: Session,
  recording: Recording,
  origin: Point,
  release: Point,
  samples: readonly GestureSample[],
): Session {
  const world = recording.turn.world;
  const actor = world.actors[recording.active - 1];
  if (actor.position.x !== origin.x || actor.position.y !== origin.y) {
    return { ...session, gestureChoice: null,
      message: '拖笔必须从角色当前所在格落笔，路线未采用。' };
  }
  const fit = fitGesture(station, world.actors, recording.active, origin, release, samples);
  if (fit.candidates.length >= 2) {
    return {
      ...session,
      gestureChoice: { origin, release, waypoints: fit.waypoints, candidates: fit.candidates },
      message: '检测到两条同样贴近笔迹的路线，请选择一条。',
    };
  }
  if (fit.candidates.length === 1) {
    const candidate = fit.candidates[0];
    return {
      ...session,
      recording: { ...recording, queue: [...candidate.directions] },
      gestureChoice: null,
      message: `已按拖笔生成 ${candidate.directions.length} 步路线。`,
    };
  }
  if (fit.partial && fit.partial.directions.length > 0) {
    const reason = fit.blockedOutcome?.kind === 'gate'
      ? `闸门 ${fit.blockedOutcome.gate} 尚未开启`
      : '前方被墙挡住';
    return {
      ...session,
      recording: { ...recording, queue: [...fit.partial.directions] },
      gestureChoice: null,
      message: `拖笔路线${reason}，先录制可通行的 ${fit.partial.directions.length} 步，受阻处会原地留痕。`,
    };
  }
  return {
    ...session,
    gestureChoice: null,
    message: '拖笔没有可通行的逐格路线（落笔与抬笔格已保留），请重新画一次。',
  };
}

export function reviewTurns(tapes: readonly Tape[], active: number) {
  const tape = tapes[active - 1];
  return runActions(tapes.slice(0, active - 1), tape.frames.map(frame => frame.action), tape);
}

function nextTick(session: Session, recording: Recording): Session {
  const past = session.tapes.slice(0, recording.active - 1);
  const turn = advanceTurn(recording.turn, past, recording.queue[0] ?? 'wait');
  const outcome = turn.recorded.at(-1)?.outcome.kind;
  const stop = recording.edit?.interval.end ?? roundTicks;
  if (turn.world.tick < stop) {
    const queue = outcome === 'gate' || outcome === 'wall' ? [] : recording.queue.slice(1);
    return { ...session, recording: { ...recording, turn, queue }, gestureChoice: null };
  }

  let tape = makeTape(recording.active, turn.recorded);
  if (recording.edit) {
    const { interval } = recording.edit;
    const updated = replaceInterval(recording.edit.tape, interval, turn.recorded.slice(interval.start));
    const replayed = runActions(past, updated).at(-1)!;
    tape = makeTape(recording.active, replayed.recorded);
  }
  const tapes = [...session.tapes];
  tapes[recording.active - 1] = tape;
  return {
    tapes, recording: null, review: { active: tapes.length, tick: roundTicks },
    gestureChoice: null,
    message: recording.edit ? '已替换选段，并重新回放后续分身。' : '本轮已保存。',
  };
}
