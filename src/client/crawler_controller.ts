import assert from 'assert';
import {
  actionBindKB,
  actionBindPad,
  actionDown,
  ActionKey,
  actionRegister,
} from 'glov/client/actions';
import { bindLayerRegister } from 'glov/client/binds';
import * as engine from 'glov/client/engine';
import {
  debugDefineIsSet,
  getFrameTimestamp,
} from 'glov/client/engine';
import { ClientEntityManagerInterface } from 'glov/client/entity_manager_client';
import { fontStyle } from 'glov/client/font';
import { Box } from 'glov/client/geom_types';
import {
  inputTouchMode,
  keyDown,
  keyDownEdge,
  KEYS,
  PAD,
  padButtonDown,
} from 'glov/client/input';
import { Sprite } from 'glov/client/sprites';
import { textureLoadCount, textureSetIsLoading } from 'glov/client/textures';
import * as ui from 'glov/client/ui';
import {
  ButtonStateString,
  modalDialog,
  playUISound,
  uiHandlingNav,
  uiTextHeight,
} from 'glov/client/ui';
import { NetErrorCallback, VoidFunc } from 'glov/common/types';
import {
  clamp,
  easeIn,
  easeInOut,
  easeOut,
  lerp,
  lerpAngle,
  sign,
} from 'glov/common/util';
import {
  JSVec2,
  ROVec2,
  rovec3,
  v2add,
  v2addScale,
  v2copy,
  v2distSq,
  v2floor,
  v2iFloor,
  v2iRound,
  v2lerp,
  v2manhattanDist,
  v2same,
  v2sub,
  Vec2,
  vec2,
  Vec3,
  vec3,
} from 'glov/common/vmath';
import {
  crawlerScriptRunEvents,
  CrawlerScriptWhen,
  getEffWall,
} from '../common/crawler_script';
import {
  BLOCK_MOSTLY,
  BLOCK_MOVE,
  BLOCK_VIS,
  CellDesc,
  CrawlerCell,
  CrawlerLevel,
  CrawlerState,
  dirFromDelta,
  dirFromMove,
  dirMod,
  DirType,
  DX,
  DXY,
  DY,
  EAST,
  JSVec3,
  NORTH,
  SOUTH,
  VIS_PASSED_EAST,
  VIS_PASSED_NORTH,
  VIS_VISITED,
  WEST,
} from '../common/crawler_state';
import { pathFind } from '../common/pathfind';
import { enemyVacate } from './ai';
import { buildModeActive } from './crawler_build_mode';
import {
  crawlerEntitiesAt,
  entityBlocks,
  EntityCrawlerClient,
} from './crawler_entity_client';
import {
  crawlerScriptAPI,
  crawlerTurnBasedSkipStep,
  getScaledFrameDt,
} from './crawler_play';
import {
  crawlerRenderFrameIndex,
  crawlerRenderGameViewAngle,
  crawlerRenderGetPosOffs,
  crawlerRenderViewportGet,
  DIM,
  RenderPrepParam,
  renderViewportShearGet,
} from './crawler_render';
import { CrawlerScriptAPIClient } from './crawler_script_api_client';
import { crawlerOnScreenButton } from './crawler_ui';
import { statusPush } from './status';

const { PI, abs, cos, floor, max, min, random, round, sin } = Math;

declare module 'glov/client/actions' {
  interface ActionRegistry {
    run_forward: 0;
    move_mod: 0;
    turn_left: 0;
    turn_right: 0;
    move_left: 0;
    move_right: 0;
    move_forward: 0;
    move_back: 0;
  }
}

const WALK_TIME = 500; // 250-500
const ROT_TIME = 250; // 150-250
const FAST_TRAVEL_STEP_MIN_TIME = 200; // affects instant-step-ish controllers
const KEY_REPEAT_TIME_ROT = 500;
const KEY_REPEAT_TIME_MOVE_DELAY = 500;
const KEY_REPEAT_TIME_MOVE_RATE = 200;

const FORCE_FACE_TIME = ROT_TIME;

const half_vec = rovec3(0.5, 0.5, 0.5);
const pit_times = [150, 400];
const ladder_time = 400;

let temp_pos = vec2();
let temp_delta = vec2();

export type MoveBlocker = () => boolean;

type WallTransit = {
  pos: Vec2;
  dir: DirType;
};

type TickPositions = {
  dest_pos: Vec2; // Where the player is currently moving toward (already satisfied all checks / occupies in game logic)
  dest_rot: DirType;
  finished_pos: Vec2; // Where the player feels he is (not updated until after movement has finished)
  finished_rot: DirType;
  wall_transits: WallTransit[];
};
type TickParam = {
  dt: number;
};
type ControllerInputs = {
  forward: number;
  forward_zoom: number;
  left: number;
  back: number;
  right: number;
  turn_left: number;
  turn_right: number;
};
interface PlayerController {
  tickMovement(param: TickParam): TickPositions;
  allowRepeatImmediately(): boolean;

  effRot(): DirType;
  effPos(): ROVec2;
  isMoving(): boolean;
  isAnimating(threshold: number): boolean;
  hasUnfinishedMove(): boolean;
  startTurn(rot: DirType, double_time?: number): void;
  startMove(dir: DirType, double_time?: number): void;
  initPosSub(): void;
  autoStartMove(rot: DirType, offs: number): void;
  cancelAllMoves?(except_rotate: boolean): void;
  cancelQueuedMoves?(except_rotate: boolean): void;
  clearDoubleTime?(): void;
}

type Entity = EntityCrawlerClient;

let on_bump_entity: (ent: Entity) => void;
export function controllerOnBumpEntity<T extends Entity>(cb: (ent: T) => void): void {
  on_bump_entity = cb as (ent: Entity) => void;
}

let allow_overlap_via_door = false;

// Requires ai/enemyVacate to be functional (may need online support)
export function controllerAllowOverlapViaDoorToVacate(allow: boolean): void {
  allow_overlap_via_door = allow;
}

export function shiftDown(): boolean {
  return Boolean(actionDown('move_mod'));
}

type StartMoveData = {
  bumped_something: boolean;
  going_through_door: boolean;
  bumped_entity: boolean;
};
function startMove(
  parent: CrawlerController,
  dir: DirType,
  cur_pos: Vec2,
  new_pos: Vec2,
  new_rot: DirType,
): StartMoveData {
  const { game_state, script_api } = parent;
  const build_mode = buildModeActive();

  // check walls
  script_api.setLevel(game_state.level!);
  script_api.setPos(cur_pos);
  let blocked = game_state.level!.wallsBlock(cur_pos, dir, script_api);
  if ((blocked & BLOCK_MOVE) && build_mode) {
    if (!(blocked & BLOCK_VIS)) {
      blocked &= ~BLOCK_MOVE;
    }
    let wall_desc = game_state.level!.getCell(cur_pos[0], cur_pos[1])!.walls[dir];
    if (wall_desc.replace) {
      for (let ii = 0; ii < wall_desc.replace.length; ++ii) {
        let desc = wall_desc.replace[ii].desc;
        if (desc.open_move) {
          // Build mode, and the wall blocks movement, but has a replace that doesn't, allow going through
          blocked &= ~BLOCK_MOVE;
        }
      }
    }
    if (!(blocked & BLOCK_MOVE)) {
      statusPush('Build mode open_move bypassed').fade();
    }
  }
  let blocked_vis = Boolean(blocked & (BLOCK_VIS | BLOCK_MOSTLY));
  let bumped_something = false;
  let going_through_door = false;
  if (blocked & BLOCK_MOVE) {
    bumped_something = true;
    if (dir === new_rot && !parent.is_repeating) {
      script_api.status('move_blocked', 'MOVE_HIT_WALL');
    }
  } else if (blocked_vis) { // any door
    going_through_door = true;
    // cur.double_time = 0;
  }
  // check destination
  let blocked_ent;
  let bumped_entity = false;
  if (!bumped_something && !build_mode) {
    blocked_ent = entityBlocks(game_state.floor_id, new_pos, true);
    if (blocked_ent) {
      bumped_something = true;
      bumped_entity = true;
    }
  }
  if (bumped_entity) {
    // Do an attack if appropriate, or other default action
    let is_facing_ent = dir === new_rot;
    if (blocked_vis) {
      // Can't see through this wall, and there's a monster on the other side!
      if (allow_overlap_via_door) {
        bumped_something = bumped_entity = false;
      } else {
        bumped_entity = false;
        if (game_state.level!.isSecretDoor(cur_pos, dir, script_api)) {
          script_api.status('move_blocked', 'MOVE_HIT_SECRETDOOR');
        } else {
          script_api.status('move_blocked', 'MOVE_HIT_DOOR');
        }
      }
    } else if (!is_facing_ent) {
      script_api.status('move_blocked', 'MOVE_HIT_MONSTER');
    } else {
      on_bump_entity?.(blocked_ent!);
    }
  }
  return {
    bumped_something,
    going_through_door,
    bumped_entity,
  };
}


const ACTION_NONE = 0;
const ACTION_MOVE = 1;
const ACTION_ROT = 2;
const ACTION_BUMP = 3;
type ActionType = typeof ACTION_NONE | typeof ACTION_MOVE | typeof ACTION_ROT | typeof ACTION_BUMP;
class MoveState {
  pos: Vec2 | null; // Only null for ACTION_ROT
  rot: DirType;
  bump_pos?: Vec2;
  action_type: ActionType;
  action_dir: number | undefined;
  double_time = 0;
  constructor(pos: Vec2 | null, rot: DirType, action_type: ActionType, action_dir: number | undefined) {
    assert(action_dir !== null);
    if (action_type === ACTION_MOVE) {
      assert(pos);
      assert(typeof action_dir === 'number');
      assert(action_dir >= 0 && action_dir < 4);
    } else if (action_type === ACTION_ROT) {
      assert(action_dir === -1 || action_dir === 1);
    }
    this.pos = pos;
    this.rot = rot;
    this.action_type = action_type;
    this.action_dir = action_dir;
  }
}

type MoveStateActionMove = MoveState & {
  action_type: typeof ACTION_MOVE;
  action_dir: DirType;
  pos: Vec2;
};

// type MoveStateActionRot = MoveState & {
//   action_type: typeof ACTION_ROT;
//   action_dir: -1 | 1;
// };

type MoveStateActionBump = MoveState & {
  action_type: typeof ACTION_BUMP;
  action_dir: DirType;
  bump_pos: Vec2;
};

function isActionMove(move_state: MoveState): move_state is MoveStateActionMove {
  return move_state.action_type === ACTION_MOVE;
}

function isActionBump(move_state: MoveState): move_state is MoveStateActionBump {
  return move_state.action_type === ACTION_BUMP;
}

// function isActionRot(move_state: MoveState): move_state is MoveStateActionRot {
//   return move_state.action_type === ACTION_ROT;
// }

class CrawlerControllerQueued implements PlayerController {
  interp_queue: MoveState[] = [];
  impulse_queue: MoveState[] = [];
  move_offs!: number;

  constructor(public parent: CrawlerController) {
  }

  queueTail(): MoveState {
    return this.impulse_queue.length ?
      this.impulse_queue[this.impulse_queue.length - 1] :
      this.interp_queue[this.interp_queue.length - 1];
  }
  queueLength(): number {
    return this.interp_queue.length + this.impulse_queue.length;
  }
  pushImpulseState(
    delta: Vec2 | null,
    rot: DirType,
    action_type: ActionType,
    action_dir: (-1 | 1) | DirType
  ): MoveState {
    assert(action_type === ACTION_MOVE || action_type === ACTION_ROT);
    assert(rot >= 0 && rot <= 3);
    // console.log(
    //   getFrameIndex(), `pushImpulseState ${action_type === ACTION_MOVE ? 'move' : 'rot'} ` +
    //   `delta=${delta} rot=${rot} dir=${action_dir} ql=${this.interp_queue.length}+${this.impulse_queue.length}`,
    //   new Error()
    // );
    let tail = this.queueTail();
    let next = new MoveState(delta, rot, action_type, action_dir);
    this.impulse_queue.push(next);
    if (tail && tail.action_type === next.action_type && tail.action_dir === next.action_dir) {
      // They're the same
      let queue_length = this.queueLength();
      if (queue_length > 3 || queue_length === 3 && this.move_offs < 0.5) {
        tail.double_time = 1;
      }
    }
    return next;
  }
  pushInterpState(pos: Vec2, rot: DirType, action_type: ActionType, impulse_elem: MoveState | null): MoveState {
    let next = new MoveState(pos, rot, action_type, impulse_elem?.action_dir);
    if (impulse_elem) {
      next.double_time = impulse_elem.double_time;
    }
    this.interp_queue.push(next);
    return next;
  }
  effRot(): DirType {
    return this.queueTail().rot;
  }
  effPos(): ROVec2 {
    let cur = this.interp_queue[this.interp_queue.length - 1];
    assert(cur.pos);
    v2copy(temp_pos, cur.pos);
    for (let ii = 0; ii < this.impulse_queue.length; ++ii) {
      let elem = this.impulse_queue[ii];
      if (isActionMove(elem)) {
        v2add(temp_pos, temp_pos, elem.pos);
      }
    }
    return temp_pos;
  }

  isMoving(): boolean {
    if (this.queueLength() === 1) {
      return false;
    }
    if (this.queueLength() === 2 && this.queueTail().action_type === ACTION_BUMP) {
      return false;
    }
    return true;
  }

  isAnimating(threshold: number): boolean {
    return this.queueLength() > 1;
  }

  hasUnfinishedMove(): boolean {
    // note: untested
    return this.isAnimating(1);
  }

  startTurn(rot: DirType, double_time?: number): void {
    let drot = rot - this.effRot();
    if (drot > 2) {
      drot -= 4; // 3 -> -1
    } else if (drot < -2) {
      drot += 4; // -3 -> 1
    }
    let elem = this.pushImpulseState(null, rot, ACTION_ROT, sign(drot));
    if (double_time) {
      elem.double_time = double_time;
    }
  }
  startMove(dir: DirType, double_time?: number): void {
    let elem = this.pushImpulseState(DXY[dir], this.effRot(), ACTION_MOVE, dir);
    if (double_time) {
      elem.double_time = double_time;
    }
  }


  startQueuedMove(): void {
    assert.equal(this.interp_queue.length, 1);
    assert(this.impulse_queue.length > 0);
    let cur = this.interp_queue[0];
    assert(cur.pos);
    let next = this.impulse_queue.splice(0, 1)[0];
    let action_type = next.action_type;
    if (isActionMove(next)) {
      let new_pos = v2add(vec2(), cur.pos, next.pos);
      assert(next.action_dir !== undefined);
      const {
        bumped_something,
        going_through_door,
      } = startMove(this.parent, next.action_dir, cur.pos, new_pos, cur.rot);
      if (bumped_something) {
        action_type = ACTION_BUMP;
      } else if (going_through_door) {
        cur.double_time = 0;
      }

      if (bumped_something) {
        // Clear any queued impulse
        this.impulse_queue.length = 0;
        next.double_time = 0;
        // Push the bump
        let next_elem = this.pushInterpState(cur.pos, cur.rot, action_type, next);
        next_elem.bump_pos = new_pos;
      } else {
        this.pushInterpState(new_pos, next.rot, action_type, next);
      }
    } else {
      // Rotation, just apply
      assert(next.rot >= 0 && next.rot <= 3);
      this.pushInterpState(cur.pos, next.rot, action_type, next);
    }
  }

  initPosSub(): void {
    this.interp_queue = [];
    this.impulse_queue = [];
    this.move_offs = 0;
    this.pushInterpState(this.parent.last_finished_pos, this.parent.last_finished_rot, ACTION_NONE, null);
  }

  autoStartMove(rot: DirType, offs: number) : void {
    this.startMove(rot);
    this.move_offs = offs;
  }

  cancelAllMoves(except_rotate: boolean): void {
    while (this.interp_queue.length > 1) {
      this.interp_queue.pop();
    }
    if (except_rotate) {
      this.impulse_queue = this.impulse_queue.filter((elem) => elem.action_type === ACTION_ROT);
    } else {
      this.impulse_queue = [];
    }
  }
  cancelQueuedMoves(): void {
    this.impulse_queue = [];
  }

  allowRepeatImmediately(): boolean {
    // Not currently doing any move
    // Or, we're continuing double-time movement
    return Boolean(this.queueLength() === 1 ||
      this.queueLength() === 2 && this.interp_queue[0].double_time ||
      this.queueLength() === 2 && this.move_offs > 0.45);
  }

  clearDoubleTime(): void {
    let cur = this.queueTail();
    cur.double_time = 0;
  }

  tickMovement(param: TickParam): TickPositions {
    let { dt } = param;
    let {
      interp_queue,
    } = this;
    // tick movement queue
    let easing = 2;
    let do_once = true;
    while (this.queueLength() > 1 && (dt || do_once)) {
      do_once = false;
      let cur = interp_queue[0];
      if (interp_queue.length === 1) {
        this.startQueuedMove();
      }
      let next = interp_queue[1];
      let tot_time = next.action_type === ACTION_MOVE ? WALK_TIME : ROT_TIME;
      if (next.double_time && this.move_offs > 0.5 || cur.double_time && this.move_offs < 0.5) {
        tot_time /= 2;
        easing = this.move_offs > 0.5 ? next.double_time : cur.double_time;
      }
      let cur_time = this.move_offs * tot_time;
      if (cur_time + dt >= tot_time) {
        dt -= tot_time - cur_time;
        this.move_offs = 0;
        interp_queue.splice(0, 1); // same as interp_queue = this.interp_queue = [interp_queue[1]];
        dt = 0; // Not completely sure: finish only one move per frame, end this frame exactly on this end of move
      } else {
        this.move_offs = (cur_time + dt) / tot_time;
        dt = 0;
      }
    }

    let { game_state } = this.parent;
    let cur = interp_queue[0];
    assert(cur.pos);
    let dest = cur;
    let wall_transits: WallTransit[] = [];
    if (interp_queue.length > 1) {
      let next = interp_queue[1];
      assert(next.pos);
      dest = next;
      assert(this.move_offs >= 0);
      assert(this.move_offs <= 1);
      let progress = easeInOut(this.move_offs, easing);
      v2lerp(game_state.pos, progress, cur.pos, next.pos);
      let cur_angle = cur.rot * PI / 2;
      let next_angle = next.rot * PI / 2;
      if (next_angle - cur_angle > PI) {
        next_angle -= PI * 2;
      } else if (cur_angle - next_angle > PI) {
        next_angle += PI * 2;
      }
      game_state.angle = lerp(progress, cur_angle, next_angle);
      if (isActionMove(next)) {
        wall_transits.push({
          pos: cur.pos,
          dir: next.action_dir,
        });
      } else if (isActionBump(next)) {
        let p = (1 - abs(1 - progress * 2)) * 0.024;
        v2lerp(game_state.pos, p, cur.pos, next.bump_pos);
      }
    } else {
      v2copy(game_state.pos, cur.pos);
      game_state.angle = cur.rot * PI/2;
    }
    param.dt = dt;

    return {
      dest_pos: dest.pos!,
      dest_rot: dest.rot,
      finished_pos: cur.pos,
      finished_rot: cur.rot,
      wall_transits,
    };
  }
}

class CrawlerControllerInstantStep implements PlayerController {
  protected pos: Vec2 = vec2();
  protected rot!: DirType;

  constructor(public parent: CrawlerController) {
  }

  initPosSub(): void {
    v2copy(this.pos, this.parent.last_finished_pos);
    this.rot = this.parent.last_finished_rot;
  }
  tickMovement(param: TickParam): TickPositions {
    let { game_state } = this.parent;

    v2copy(game_state.pos, this.pos);
    game_state.angle = this.rot * PI / 2;

    return {
      dest_pos: this.pos,
      dest_rot: this.rot,
      finished_pos: this.pos,
      finished_rot: this.rot,
      wall_transits: [],
    };
  }
  allowRepeatImmediately(): boolean {
    return false;
  }

  effRot(): DirType {
    return this.rot;
  }
  effPos(): ROVec2 {
    return this.pos;
  }
  isMoving(): boolean {
    return false;
  }
  isAnimating(threshold: number): boolean {
    return false;
  }
  hasUnfinishedMove(): boolean {
    return false;
  }
  startTurn(rot: DirType): void {
    assert(rot >= 0 && rot <= 3);
    this.rot = rot;
  }
  startMove(dir: DirType): void {
    let { script_api } = this.parent;
    let new_pos = v2add(vec2(), this.pos, DXY[dir]);
    const {
      bumped_something,
      bumped_entity,
    } = startMove(this.parent, dir, this.pos, new_pos, this.rot);

    if (bumped_something) {
      // TODO: animate a bump towards `new_pos`? play sound?
      if (!bumped_entity) {
        script_api.status('move_blocked', '*BUMP*');
      }
    } else {
      v2copy(this.pos, new_pos);
    }
  }
  autoStartMove(rot: DirType, offs: number): void {
    this.startMove(rot);
  }
}

const BLEND_POS_T = WALK_TIME;
const BLEND_ROT_T = ROT_TIME;
const BLEND_RATE: Record<ActionType, number> = {
  [ACTION_NONE]: 1,
  [ACTION_MOVE]: 1/BLEND_POS_T,
  [ACTION_BUMP]: 1/BLEND_POS_T,
  [ACTION_ROT]: 1/BLEND_ROT_T,
};
class CrawlerControllerInstantBlend extends CrawlerControllerInstantStep {
  pos_blend_from = vec2();
  rot_blend_from!: DirType;
  blends: {
    t: number; // 0...1
    action_type: ActionType;
    delta_pos?: Vec2;
    finish_pos?: Vec2;
    delta_rot?: number;
    finish_rot?: DirType;
    transit?: WallTransit;
  }[] = [];

  blend_pos = vec2();
  initPosSub(): void {
    v2copy(this.pos, this.parent.last_finished_pos);
    this.rot = this.parent.last_finished_rot;
    v2copy(this.pos_blend_from, this.pos);
    this.rot_blend_from = this.rot;
    this.blends = [];
  }

  isMoving(): boolean {
    return false;
  }
  isAnimating(threshold: number): boolean {
    return this.blends.length > 0 && this.blends[this.blends.length - 1].t <= threshold;
  }
  hasUnfinishedMove(): boolean {
    return false;
  }
  tickMovement(param: TickParam): TickPositions {
    let { dt } = param;
    let { game_state } = this.parent;
    let { blends } = this;

    let { blend_pos } = this;
    v2copy(blend_pos, this.pos_blend_from);
    let blend_rot = this.rot_blend_from;

    let wall_transits: WallTransit[] = [];

    for (let ii = 0; ii < blends.length; ++ii) {
      let blend = blends[ii];
      blend.t += dt * BLEND_RATE[blend.action_type];
      if (blend.t >= 1) {
        if (blend.action_type === ACTION_MOVE) {
          v2copy(this.pos_blend_from, blend.finish_pos!);
          v2copy(blend_pos, this.pos_blend_from);
        } else if (blend.action_type === ACTION_ROT) {
          this.rot_blend_from = blend.finish_rot!;
          blend_rot = this.rot_blend_from;
        }
        blends.splice(ii, 1);
        --ii;
        continue;
      }
      let t = easeInOut(blend.t, 2);
      if (blend.action_type === ACTION_MOVE) {
        v2addScale(blend_pos, blend_pos, blend.delta_pos!, t);
        wall_transits.push(blend.transit!);
      } else if (blend.action_type === ACTION_ROT) {
        blend_rot += blend.delta_rot! * t;
      } else if (blend.action_type === ACTION_BUMP) {
        let p = (1 - abs(1 - t * 2)) * 0.024;
        v2addScale(blend_pos, blend_pos, blend.delta_pos!, p);
      }
    }
    v2copy(game_state.pos, blend_pos);
    game_state.angle = blend_rot * PI / 2;

    return {
      dest_pos: this.pos,
      dest_rot: this.rot,
      // finished_pos: this.pos_blend_from,
      // finished_rot: this.rot_blend_from,
      finished_pos: this.pos,
      finished_rot: this.rot,
      wall_transits,
    };
  }

  startTurn(rot: DirType): void {
    assert(rot >= 0 && rot <= 3);
    let drot = rot - this.rot;
    if (drot > 2) {
      drot -= 4; // 3 -> -1
    } else if (drot < -2) {
      drot += 4; // -3 -> 1
    }
    this.rot = rot;
    this.blends.push({
      t: 0,
      action_type: ACTION_ROT,
      delta_rot: drot,
      finish_rot: this.rot,
    });
  }
  startMove(dir: DirType): boolean {
    let { blends } = this;
    let delta_pos = DXY[dir];
    let new_pos = v2add(vec2(), this.pos, delta_pos);
    const {
      bumped_something,
      bumped_entity,
    } = startMove(this.parent, dir, this.pos, new_pos, this.rot);

    if (bumped_something) {
      if (!bumped_entity) {
        let tail = blends[blends.length - 1];
        if (tail && tail.action_type === ACTION_BUMP && tail.delta_pos === delta_pos) {
          // two identical bumps, just ignore, they may add up to penetrate a wall
        } else {
          blends.push({
            t: 0,
            action_type: ACTION_BUMP,
            delta_pos,
          });
        }
      }
      return false;
    } else {
      let transit: WallTransit = {
        pos: this.pos.slice(0) as Vec2,
        dir,
      };
      v2copy(this.pos, new_pos);
      blends.push({
        t: 0,
        action_type: ACTION_MOVE,
        delta_pos,
        finish_pos: this.pos.slice(0) as Vec2,
        transit,
      });
      return true;
    }
  }
  autoStartMove(rot: DirType, offs: number): void {
    if (this.startMove(rot)) {
      let tail = this.blends[this.blends.length - 1];
      tail.t += offs;
    }
  }
}

const BLEND2_POS_T = WALK_TIME;
const BLEND2_ROT_T = ROT_TIME;
const BLEND2_RATE: Record<ActionType, number> = {
  [ACTION_NONE]: 1,
  [ACTION_MOVE]: 1/BLEND2_POS_T,
  [ACTION_BUMP]: 1/BLEND2_POS_T,
  [ACTION_ROT]: 1/BLEND2_ROT_T,
};
type Blend2 = {
  t: number; // 0...1
  started: boolean;
  finished: boolean;
  uncancelable: boolean;
  action_type: ActionType;
  delta_pos?: Vec2;
  delta_rot?: number;
  finish_rot: DirType;
  transit?: WallTransit;

  // set after started:
  finish_pos?: Vec2;
};
class CrawlerControllerQueued2 extends CrawlerControllerInstantStep {
  pos_blend_from = vec2();
  rot_blend_from!: DirType;
  blends: Blend2[] = [];

  effRot(): DirType {
    let { blends } = this;
    if (!blends.length) {
      return this.rot;
    }
    return blends[blends.length - 1].finish_rot;
  }
  effPos(): ROVec2 {
    let { blends } = this;
    if (!blends.length) {
      return this.pos;
    }
    v2copy(temp_pos, this.pos);
    for (let ii = 0; ii < blends.length; ++ii) {
      let blend = blends[ii];
      if (!blend.started && blend.action_type === ACTION_MOVE) {
        v2add(temp_pos, temp_pos, blend.delta_pos!);
      }
    }
    return temp_pos;
  }

  blend_pos = vec2();
  initPosSub(): void {
    v2copy(this.pos, this.parent.last_finished_pos);
    this.rot = this.parent.last_finished_rot;
    v2copy(this.pos_blend_from, this.pos);
    this.rot_blend_from = this.rot;
    this.blends = [];
  }
  is_blend_stopped = false;
  isMoving(): boolean {
    return this.is_blend_stopped;
  }
  isAnimating(threshold: number): boolean {
    return this.blends.length > 0 && this.blends[this.blends.length - 1].t <= threshold;
  }
  hasUnfinishedMove(): boolean {
    return this.blends.length > 0 && !this.blends[this.blends.length - 1].finished;
  }
  startQueuedMove(blend: Blend2): boolean {
    if (blend.action_type === ACTION_MOVE) {
      let dir = dirFromDelta(blend.delta_pos!);
      let new_pos = v2add(vec2(), this.pos, blend.delta_pos!);
      const {
        bumped_something,
        bumped_entity,
      } = startMove(this.parent, dir, this.pos, new_pos, blend.finish_rot);

      if (bumped_something) {
        if (bumped_entity) {
          return false; // remove it
        }
        let { blends } = this;
        let predecessor = blends[blends.indexOf(blend) - 1];
        if (predecessor && predecessor.action_type === ACTION_BUMP && predecessor.delta_pos === blend.delta_pos) {
          // two identical bumps, remove it, they may add up to penetrate a wall
          return false;
        }
        // change it to a bump
        blend.finish_pos = this.pos.slice(0) as Vec2;
        blend.started = true;
        blend.action_type = ACTION_BUMP;
      } else {
        blend.transit = {
          pos: this.pos.slice(0) as Vec2,
          dir,
        };
        blend.finish_pos = new_pos;
        blend.started = true;
        v2copy(this.pos, new_pos);
      }
    } else if (blend.action_type === ACTION_ROT) {
      this.rot = blend.finish_rot;
      blend.started = true;
      blend.finish_pos = this.pos.slice(0) as Vec2;
    } else {
      assert(false);
    }
    return true;
  }
  cancelAllMoves(except_rotate: boolean): void {
    this.blends = this.blends.filter((blend) => blend.started || blend.uncancelable ||
      except_rotate && blend.action_type === ACTION_ROT);
    // also need to cancel un-finished blends?
  }
  cancelQueuedMoves(except_rotate: boolean): void {
    this.cancelAllMoves(except_rotate);
  }

  time_boost = 0;
  tickMovement(param: TickParam): TickPositions {
    let { dt } = param;
    let { game_state } = this.parent;
    let { blends, time_boost } = this;

    let had_blend_x = 0;
    let had_blend_y = 0;
    let { blend_pos } = this;
    v2copy(blend_pos, this.pos_blend_from);
    let blend_rot = this.rot_blend_from;
    let max_accel = dt * 0.015;
    if (this.is_blend_stopped) {
      // we previously blocked due to perpendicular blending, accelerate time
      time_boost = min(1.5, time_boost + max_accel);
    } else {
      time_boost = max(0, time_boost - max_accel);
    }
    this.time_boost = time_boost;
    this.is_blend_stopped = false;
    let did_start_finish = false;
    let finished_pos: Vec2 | null = null;
    let finished_rot: DirType = 0;
    let last_blend: Blend2 | null = null;
    let wall_transits: WallTransit[] = [];
    for (let ii = 0; ii < blends.length; ++ii) {
      let blend = blends[ii];
      if (blend.t < 0.667) {
        if (blend.action_type === ACTION_MOVE) {
          if (blend.delta_pos![0]) {
            if (had_blend_y || had_blend_x && had_blend_x !== blend.delta_pos![0]) {
              this.is_blend_stopped = true;
              break;
            }
            had_blend_x = blend.delta_pos![0];
          } else {
            if (had_blend_x || had_blend_y && had_blend_y !== blend.delta_pos![1]) {
              this.is_blend_stopped = true;
              break;
            }
            had_blend_y = blend.delta_pos![1];
          }
        }
      }
      if (!blend.started) {
        // !textureLoadCount() is maybe a hack - it ensures we don't step out of the stairs while
        //   the level art is still loading
        //   - yup, with new smoother/streaming texture loads, this causes long movement stalls
        //     maybe just enable this logic if we're in a cell that causes fade and/or have not
        //     done any movement since level loading finished?
        // if (textureLoadCount()) {
        //   this.is_blend_stopped = true;
        //   break;
        // }
        if (!last_blend || last_blend.finished) {
          if (did_start_finish) {
            this.is_blend_stopped = true;
            break;
          }
          if (!this.startQueuedMove(blend)) {
            this.cancelAllMoves(false);
            break;
          }
          did_start_finish = true;
        } else {
          this.is_blend_stopped = true;
          break;
        }
      }
      if (!blend.finished && !did_start_finish && ii !== blends.length - 1) {
        // have something after us, let's finish this (cause end-of-move events
        //   like pits to trigger) so we can start the next thing as soon as possible
        blend.finished = true;
        did_start_finish = true;
      }
      if (blend.finished) {
        finished_pos = blend.finish_pos!;
        finished_rot = blend.finish_rot;
      }
      blend.t = min(1, blend.t + dt * BLEND2_RATE[blend.action_type] * (1 + time_boost));
      if (blend.t === 1) {
        if (!blend.finished) {
          blend.finished = true;
          did_start_finish = true;
          finished_pos = blend.finish_pos!;
          finished_rot = blend.finish_rot;
        }
        if (ii === 0) {
          if (blend.action_type === ACTION_MOVE) {
            v2copy(this.pos_blend_from, blend.finish_pos!);
            v2copy(blend_pos, this.pos_blend_from);
          } else if (blend.action_type === ACTION_ROT) {
            this.rot_blend_from = blend.finish_rot!;
            blend_rot = this.rot_blend_from;
          }
          blends.splice(ii, 1);
          --ii;
          continue;
        }
      }
      let t = easeInOut(blend.t, 2);
      if (blend.action_type === ACTION_MOVE) {
        v2addScale(blend_pos, blend_pos, blend.delta_pos!, t);
        assert(blend.transit);
        wall_transits.push(blend.transit);
      } else if (blend.action_type === ACTION_ROT) {
        blend_rot += blend.delta_rot! * t;
      } else if (blend.action_type === ACTION_BUMP) {
        let p = (1 - abs(1 - t * 2)) * 0.024;
        v2addScale(blend_pos, blend_pos, blend.delta_pos!, p);
      }
      last_blend = blend;
    }
    v2copy(game_state.pos, blend_pos);
    game_state.angle = blend_rot * PI / 2;

    if (!finished_pos) {
      finished_pos = this.pos_blend_from;
      finished_rot = this.rot_blend_from;
    }

    return {
      dest_pos: this.pos,
      dest_rot: this.rot,
      finished_pos,
      finished_rot,
      wall_transits,
    };
  }

  startTurn(rot: DirType): void {
    assert(rot >= 0 && rot <= 3);
    let drot = rot - this.effRot();
    if (drot > 2) {
      drot -= 4; // 3 -> -1
    } else if (drot < -2) {
      drot += 4; // -3 -> 1
    }
    this.blends.push({
      t: 0,
      started: false,
      finished: false,
      uncancelable: false,
      action_type: ACTION_ROT,
      delta_rot: drot,
      finish_rot: rot,
    });
  }
  startMove(dir: DirType): boolean {
    this.blends.push({
      t: 0,
      started: false,
      finished: false,
      uncancelable: false,
      action_type: ACTION_MOVE,
      delta_pos: DXY[dir],
      finish_rot: this.effRot(),
    });
    return true;
  }
  autoStartMove(rot: DirType, offs: number): void {
    if (this.startMove(rot)) {
      let tail = this.blends[this.blends.length - 1];
      tail.uncancelable = true;
      tail.t += offs;
    }
  }
}

export type ControllerHotzones = Record<'left' | 'right' | 'forward' | 'back', Box> & {
  forward_zoom?: Box;
  touch_only: boolean;
};
let touch_hotzones: ControllerHotzones;
export function crawlerControllerTouchHotzonesAuto(): void {
  let viewport = crawlerRenderViewportGet();
  let leftright_w = floor(viewport.w * 0.24);
  let left = {
    ...viewport,
    w: leftright_w,
  };
  let right = {
    ...viewport,
    x: viewport.x + viewport.w - leftright_w,
    w: leftright_w,
  };
  let forward = {
    x: left.x + left.w,
    y: viewport.y,
    w: viewport.w - left.w - right.w,
    h: floor(viewport.h * 0.84),
  };
  // maybe: auto forward_zoom that's the middle 25%?
  let back = {
    ...forward,
    y: forward.y + forward.h,
    h: viewport.h - forward.h,
  };
  touch_hotzones = {
    left, right, forward, back,
    touch_only: true,
  };
}

export function crawlerControllerTouchHotzones(hotzones: ControllerHotzones): void {
  touch_hotzones = hotzones;
}

export type PlayerMotionParam = {
  button_x0: number;
  button_y0: number;
  no_visible_ui: boolean;
  show_buttons: boolean;
  show_debug: { x: number; y: number } | null;
  disable_move: boolean;
  but_allow_rotate: boolean; // if `disable_move` is true, still allow rotating
  on_disabled_action?: () => void;
  disable_player_impulse: boolean;
  button_w: number;
  button_sprites: Record<ButtonStateString, Sprite>;
  dt: number;
  do_debug_move: boolean;
  show_hotkeys: boolean;
};

function controllerFromType(type: string, parent: CrawlerController): PlayerController {
  switch (type) {
    case 'instant':
      return new CrawlerControllerInstantStep(parent);
    case 'instantblend':
      return new CrawlerControllerInstantBlend(parent);
    case 'queued2':
      return new CrawlerControllerQueued2(parent);
    case 'queued':
      return new CrawlerControllerQueued(parent);
    default:
      assert(false, type);
  }
}

const font_style_debug = fontStyle(null, {
  color: 0xFFFFFFff,
  outline_color: 0x000000ff,
  outline_width: 2.5,
});

export type CrawlerControllerConstructorParam = {
  game_state: CrawlerState;
  entity_manager: ClientEntityManagerInterface<EntityCrawlerClient>;
  script_api: CrawlerScriptAPIClient;
  on_init_level?: (floor_id: number) => void;
  on_pre_move?: () => void;
  on_player_move?: (old_pos: Vec2, new_pos: Vec2, move_dir: DirType) => void;
  on_move_start?: (pos: Vec2) => void;
  on_turn_start?: (target_dir: DirType) => void;
  on_enter_cell?: (pos: Vec2) => void;
  flush_vis_data?: (force: boolean) => void;
  repeat_hasher?: (pos: ROVec2) => string | null;
  controller_type?: string;
};

export class CrawlerController {
  game_state: CrawlerState;
  entity_manager: ClientEntityManagerInterface<EntityCrawlerClient>;
  script_api: CrawlerScriptAPIClient;
  on_init_level?: (floor_id: number) => void;
  on_pre_move?: () => void; // called immediately before _queuing_ a new movement
  on_player_move?: (old_pos: Vec2, new_pos: Vec2, move_dir: DirType) => void;
  on_move_start?: (pos: Vec2) => void;
  on_turn_start?: (target_dir: DirType) => void;
  on_enter_cell?: (pos: Vec2) => void;
  flush_vis_data?: (force: boolean) => void;
  repeat_hasher?: (pos: ROVec2) => string | null;
  player_controller!: PlayerController;
  controller_type!: string;
  constructor(param: CrawlerControllerConstructorParam) {
    this.game_state = param.game_state;
    this.entity_manager = param.entity_manager;
    this.script_api = param.script_api;
    this.flush_vis_data = param.flush_vis_data;
    this.repeat_hasher = param.repeat_hasher;
    this.on_init_level = param.on_init_level;
    this.on_pre_move = param.on_pre_move;
    this.on_player_move = param.on_player_move;
    this.on_move_start = param.on_move_start;
    this.on_turn_start = param.on_turn_start;
    this.on_enter_cell = param.on_enter_cell;
    this.setControllerType(param.controller_type || 'queued2');
    this.script_api.setController(this);
  }

  setOnTurnStart(fn: (target_dir: DirType) => void): void {
    this.on_turn_start = fn;
  }
  setOnPlayerMove(fn: (old_pos: Vec2, new_pos: Vec2, move_dir: DirType) => void): void {
    this.on_player_move = fn;
  }
  setOnEnterCell(fn: (new_pos: Vec2) => void): void {
    this.on_enter_cell = fn;
  }
  on_init_pos?: (pos: Vec2, rot: DirType) => void;
  setOnInitPos(fn: (pos: Vec2, rot: DirType) => void): void {
    this.on_init_pos = fn;
  }

  updateEntAfterBuildModeSwitch(): void {
    let my_online_ent = this.entity_manager.getMyEnt();
    if (my_online_ent.data.floor !== this.game_state.floor_id) {
      this.applyPlayerFloorChange([this.last_dest_pos[0], this.last_dest_pos[1], this.last_dest_rot],
        this.game_state.floor_id, undefined, () => {
          // ignore
        });
    } else {
      this.applyPlayerMove('move_debug', [this.last_dest_pos[0], this.last_dest_pos[1], this.last_dest_rot]);
    }
  }

  buildModeSwitch(param: {
    entity_manager: ClientEntityManagerInterface<EntityCrawlerClient>;
  }): void {
    this.entity_manager = param.entity_manager;
    if (this.entity_manager.hasMyEnt()) {
      this.updateEntAfterBuildModeSwitch();
    }
  }

  cam_pos_z_offs = 0.5;
  cam_pos: Vec3 = vec3(0, 0, 0);
  mode: 'modeCrawl' | 'modeFreecam' = 'modeCrawl';
  fade_override = 0; // from move_blockers
  move_blocker: MoveBlocker | null = null;
  transitioning_floor = false;
  fade_alpha = 0;
  fade_v = 0;
  prev_pos = vec2();
  last_dest_pos!: Vec2;
  last_dest_rot: DirType = 0;
  last_finished_pos!: Vec2;
  last_finished_rot: DirType = 0;
  last_type: CellDesc | undefined;
  path_to: Vec2 | null = null;
  path_to_set_this_frame = false;
  path_to_last_step = 0;
  last_action_time = 0;
  last_action_hash = 0; // dx + dy * 8 + rot * 64;
  is_repeating = false;
  map_update_this_frame: boolean = false;
  freecam_pos = vec3();
  freecam_angle = 0;
  freecam_pitch = 0;
  loading_level = false;

  setFadeOverride(v: number): void {
    this.fade_override = v;
  }

  setMoveBlocker(fn: MoveBlocker): void {
    this.move_blocker = fn;
  }
  hasMoveBlocker(): boolean {
    return Boolean(this.move_blocker);
  }

  canRun(): boolean {
    if (this.entity_manager.checkNet()) {
      return false;
    }
    return true;
  }

  myEnt(): EntityCrawlerClient {
    return this.entity_manager.getMyEnt();
  }

  load_level_unfade = 0;
  load_level_time = 0; // ms since it started
  load_level_fadeout_time = 500;
  isLoadingLevel(): number { // ms
    return this.load_level_time;
  }
  isLoadingLevelFadeout(): number { // 0-1
    if (this.load_level_unfade) {
      return this.load_level_unfade / this.load_level_fadeout_time;
    }
    return 0;
  }
  startLoadingLevel(): void {
    textureSetIsLoading(true);
    this.load_level_time = 1;
    this.setFadeOverride(1);
    this.setMoveBlocker(this.moveBlockLoadingLevel.bind(this));
    this.loading_level = true;
  }
  finishLoadingLevel(): void {
    textureSetIsLoading(false);
    this.setFadeOverride(0);
    this.load_level_time = 0;
  }
  moveBlockLoadingLevel(): boolean {
    // moraff: this whole system probably breaks smooth unfade coming out of stairs!
    let dt = getScaledFrameDt();
    this.load_level_time += dt;
    if (this.loading_level || textureLoadCount()) {
      this.load_level_unfade = 0;
      this.setFadeOverride(1);
      return true;
    }
    this.load_level_unfade += dt;
    let t = this.load_level_unfade / this.load_level_fadeout_time;
    if (t > 1) {
      this.finishLoadingLevel();
      return false;
    } else {
      this.setFadeOverride(1 - t);
      return true;
    }
  }
  initHaveLevel(floor_id: number, from_my_ent: boolean): void {
    this.game_state.setLevelActive(floor_id);
    this.initPos(from_my_ent);
    if (this.on_init_level) {
      this.on_init_level(floor_id);
    }
  }
  initFromMyEnt(): void {
    assert(this.entity_manager.hasMyEnt());
    let floor_id = this.myEnt().data.floor;
    assert.equal(typeof floor_id, 'number');
    this.startLoadingLevel();
    this.game_state.getLevelForFloorAsync(floor_id, () => {
      this.loading_level = false;
      this.initHaveLevel(floor_id, true);
    });
  }

  // For hybrid build transition
  reloadLevel(): void {
    let floor_id = this.game_state.floor_id;
    assert(floor_id >= 0);
    this.startLoadingLevel();
    this.game_state.getLevelForFloorAsync(floor_id, () => {
      this.loading_level = false;
      this.initHaveLevel(floor_id, false);
    });
  }

  post_floor_transition: VoidFunc | null = null;
  getTransitioningFloor(): boolean {
    return this.transitioning_floor;
  }
  onFloorChangeAck(): boolean {
    if (!this.transitioning_floor) {
      return false;
    }
    this.transitioning_floor = false;
    this.fade_override = 0;
    assert(this.entity_manager.hasMyEnt());
    this.initHaveLevel(this.myEnt().getData<number>('floor')!, true);
    let cb = this.post_floor_transition;
    this.post_floor_transition = null;
    cb?.();
    return true;
  }

  getFadeAlpha(): number {
    return this.applyFadeLate();
  }
  getFadeColor(): number {
    return this.fade_v;
  }

  controllerIsAnimating(threshold?: number): boolean {
    if (this.mode !== 'modeCrawl') {
      return false;
    }
    return this.player_controller.isAnimating(threshold || 1);
  }

  getControllerType(): string {
    return this.controller_type;
  }
  setControllerType(type: string): void {
    let reinit = Boolean(this.controller_type);
    this.controller_type = type;
    this.player_controller = controllerFromType(type, this);
    if (reinit) {
      this.initPos(false);
    }
  }

  teleport(new_pos: Vec2): void {
    this.applyPlayerMove('teleport', [new_pos[0], new_pos[1], this.last_dest_rot]);
    const { game_state } = this;
    let level = game_state.level!;
    this.playerMoveFinish(level, [new_pos[0], new_pos[1]]); // trigger events, like chutes
    this.initPos(true); // also needed, I guess
  }

  doPlayerMotion(param: PlayerMotionParam): void {
    this.fade_v = 0;
    this.fade_alpha = 0;
    this.last_tick_positions = null;

    if (!this.canRun()) {
      return;
    }

    if ((engine.DEBUG || engine.defines.FREECAM || buildModeActive()) && keyDownEdge(KEYS.F2)) {
      this.mode = this.mode === 'modeFreecam' ? 'modeCrawl' : 'modeFreecam';
      if (this.mode === 'modeCrawl') {
        v2floor(this.game_state.pos, this.freecam_pos);
        let eff_angle_idx = (round(this.freecam_angle / (PI/2)) + 1024) % 4;
        this.game_state.angle = eff_angle_idx * PI/2;
        this.initPos(false);
        this.applyPlayerMove('move_debug', [this.last_dest_pos[0], this.last_dest_pos[1], this.last_dest_rot]);
      } else {
        v2add(this.freecam_pos, this.game_state.pos, half_vec);
        this.freecam_pos[2] = 0.5;
        if (this.game_state.level) {
          this.freecam_pos[2] += this.game_state.level.getInterpolatedHeight(
            this.game_state.pos[0], this.game_state.pos[1]);
        }
        this.freecam_angle = this.game_state.angle;
        this.freecam_pitch = 0;
      }
    }

    if (this.move_blocker) {
      if (!this.move_blocker()) {
        this.move_blocker = null;
        this.fade_override = 0;
      }
    }

    this[this.mode](param);

    if (param.show_debug && !this.getTransitioningFloor()) {
      const { game_state, entity_manager } = this;
      let { x, y } = param.show_debug;
      let z = Z.DEBUG;
      const text_height = uiTextHeight();
      let my_ent = entity_manager.hasMyEnt() ? entity_manager.getMyEnt() : null;
      ui.print(font_style_debug, x, y, z, `Pos: ${game_state.pos[0]},${game_state.pos[1]}` +
        `  Floor: ${my_ent?.data.floor}`);
      y += text_height;
      ui.print(font_style_debug, x, y, z, `Angle: ${(game_state.angle / PI * 180).toFixed(0)}`);
      y += text_height;
      ui.print(font_style_debug, x, y, z, `Angle Idx: ${this.player_controller.effRot()}`);
      y += text_height;
    }
  }

  ignoreVisibility(): boolean {
    return this.mode === 'modeFreecam';
  }

  ignoreGameplay(): boolean {
    return this.mode === 'modeFreecam';
  }

  pathTo(target_x: number, target_y: number): void {
    this.path_to = [target_x, target_y];
    this.path_to_set_this_frame = true;
    if (this.repeat_hasher) {
      this.last_repeat_hash = this.repeat_hasher(this.last_dest_pos);
    }
  }

  pathToStraightAhead(): boolean {
    const { game_state, last_dest_pos, last_dest_rot: dir, script_api } = this;
    const { level } = game_state;
    assert(level);

    const dx = DX[dir];
    const dy = DY[dir];

    let target = [last_dest_pos[0], last_dest_pos[1]];
    do {
      let cell = level.getCell(target[0], target[1]);
      if (!cell) {
        break;
      }
      let wall = getEffWall(script_api, cell, dir);
      if (!wall.open_move || !wall.open_vis) {
        break;
      }
      target[0] += dx;
      target[1] += dy;
    } while (true);
    if (target[0] !== last_dest_pos[0] || target[1] !== last_dest_pos[1]) {
      this.pathTo(target[0], target[1]);
      return true;
    }
    return false;
  }

  canGoForward(): number {
    const { game_state, last_dest_pos, last_dest_rot: dir, script_api } = this;
    const { level, floor_id } = game_state;
    if (!level) {
      return 0;
    }

    const dx = DX[dir];
    const dy = DY[dir];

    let target: JSVec2 = [last_dest_pos[0], last_dest_pos[1]];
    do {
      let cell = level.getCell(target[0], target[1]);
      if (!cell) {
        break;
      }
      let wall = getEffWall(script_api, cell, dir);
      if (!wall.open_move || !wall.open_vis) {
        break;
      }
      target[0] += dx;
      target[1] += dy;
      if (entityBlocks(floor_id, target, true)) {
        target[0] -= dx;
        target[1] -= dy;
        break;
      }
    } while (true);
    return v2manhattanDist(target, last_dest_pos);
  }

  getEntInFront(include_non_blockers: boolean): Entity | null {
    if (this.player_controller.isMoving() && false) {
      return null;
    }
    if (buildModeActive()) {
      return null;
    }
    const { game_state, last_dest_pos, last_dest_rot, script_api } = this;
    const { level } = game_state;
    assert(level);
    script_api.setLevel(level);
    script_api.setPos(last_dest_pos);
    if (!level.wallsBlock(last_dest_pos, last_dest_rot, script_api)) {
      v2add(temp_pos, last_dest_pos, DXY[last_dest_rot]);
      if (include_non_blockers) {
        let ent_list = crawlerEntitiesAt(temp_pos, game_state.floor_id, false);
        if (!ent_list.length) {
          return null;
        }
        return ent_list[0];
      } else {
        return entityBlocks(game_state.floor_id, temp_pos, false) || null;
      }
    } else {
      return null;
    }
  }

  getCellInFront(): CrawlerCell | null {
    if (this.player_controller.isMoving()) {
      return null;
    }
    const { game_state, last_dest_pos, last_dest_rot, script_api } = this;
    const { level } = game_state;
    assert(level);
    script_api.setLevel(level);
    script_api.setPos(last_dest_pos);
    if (!(level.wallsBlock(last_dest_pos, last_dest_rot, script_api) & BLOCK_VIS)) {
      v2add(temp_pos, last_dest_pos, DXY[last_dest_rot]);
      return !buildModeActive() && level.getCell(temp_pos[0], temp_pos[1]) || null;
    } else {
      return null;
    }
  }

  // where we're (eventually) interpolating to
  getEffPos(): ROVec2 {
    return this.player_controller.effPos();
  }
  getEffRot(): DirType {
    return this.player_controller.effRot();
  }

  static PLAYER_MOVE_FIELD = 'seq_player_move';
  private applyPlayerMove(
    action_id: string,
    new_pos: JSVec3,
    resp_func?: NetErrorCallback
  ): void {
    this.myEnt().applyBatchUpdate({
      field: CrawlerController.PLAYER_MOVE_FIELD,
      action_id,
      data_assignments: {
        pos: new_pos,
      },
    }, resp_func);
  }

  applyPlayerFloorChange(
    new_pos: JSVec3,
    new_floor: number,
    reason: string | undefined,
    resp_func: NetErrorCallback
  ): void {
    this.myEnt().applyBatchUpdate({
      field: CrawlerController.PLAYER_MOVE_FIELD,
      action_id: 'floorchange',
      payload: {
        reason,
      },
      data_assignments: {
        pos: new_pos,
        floor: new_floor,
      },
    }, resp_func);
  }

  getMapUpdateThisFrame(): boolean {
    return this.map_update_this_frame;
  }
  initPos(from_my_ent: boolean): void {
    const { game_state, prev_pos } = this;
    this.map_update_this_frame = true;
    if (from_my_ent) {
      let my_ent = this.myEnt();
      let predicted_pos = my_ent.getData<JSVec3>('pos')!;
      v2copy(game_state.pos, predicted_pos);
      game_state.angle = predicted_pos[2] * PI/2;
    }
    let cur_rot = dirMod(round(game_state.angle / (PI/2)) + 4);
    let cur_pos = v2iFloor(game_state.pos.slice(0) as Vec2);
    this.last_dest_pos = cur_pos.slice(0) as Vec2;
    v2copy(prev_pos, this.last_dest_pos);
    this.last_dest_rot = cur_rot;
    this.last_finished_pos = cur_pos.slice(0) as Vec2;
    this.last_finished_rot = cur_rot;
    this.path_to = null;
    if (this.on_init_pos) {
      this.on_init_pos(cur_pos, cur_rot);
    }
    this.player_controller.initPosSub();
    let cur_cell = game_state.level!.getCell(cur_pos[0], cur_pos[1]);
    if (cur_cell) {
      this.last_type = cur_cell.desc;
      if (cur_cell.desc.auto_evict) {
        for (let ii = 0; ii < 4; ++ii) {
          let rot = dirMod(cur_rot + ii);
          if (cur_cell.walls[rot].open_move && from_my_ent &&
            game_state.level!.getCell(cur_pos[0] + DX[rot], cur_pos[1] + DY[rot])!.desc.open_move
          ) {
            crawlerTurnBasedSkipStep();
            this.player_controller.autoStartMove(rot, 0.5);
            break;
          }
        }
      }
    } else {
      this.last_type = undefined;
    }
  }

  initPosFromLevelDebug(): void {
    const { game_state } = this;
    let cur_level = game_state.level!;
    v2copy(game_state.pos, cur_level.special_pos.stairs_in);
    game_state.angle = cur_level.special_pos.stairs_in[2] * PI / 2;
    this.initPos(false);
  }

  resyncPosOnError(err: string | null): void {
    if (err) {
      this.script_api.predictionClear();
      this.initPos(true);
    }
  }

  goToFloor(
    new_floor_id: number,
    special_pos_key?: string,
    reason?: string,
    specific_pos?: JSVec3,
    keep_rot?: boolean,
  ): void {
    assert(!this.transitioning_floor);
    this.transitioning_floor = true;
    let runme: VoidFunc | null = null;
    let move_blocker = (): boolean => {
      if (!this.controllerIsAnimating()) {
        this.fade_override = 1;
      }
      runme?.();
      return this.transitioning_floor || this.move_blocker !== move_blocker;
    };
    this.setMoveBlocker(move_blocker);
    if (this.flush_vis_data) {
      this.flush_vis_data(true);
    }
    this.game_state.getLevelForFloorAsync(new_floor_id, (level: CrawlerLevel) => {
      let new_pos: JSVec3 = specific_pos ?
        specific_pos : level.special_pos[special_pos_key || 'stairs_in'] || level.special_pos.stairs_in;
      if (keep_rot) {
        let cur_rot = this.myEnt().data.pos[2];
        new_pos = [new_pos[0], new_pos[1], cur_rot];
      }

      let cell = level.getCell(new_pos[0], new_pos[1]); // may be -1 => null cell
      if (!cell || !cell.desc.open_vis) {
        // need initial position
        new_pos = level.special_pos.stairs_in;
      }
      // wait until this.controllerAnimating() is false before continuing
      runme = () => {
        if (this.controllerIsAnimating()) {
          return;
        }
        runme = null;
        this.applyPlayerFloorChange([new_pos[0], new_pos[1], new_pos[2]], new_floor_id, reason, (err) => {
          if (err) {
            this.transitioning_floor = false;
            this.fade_override = 0;
            this.post_floor_transition = null;
            throw err;
          }
          if (!this.entity_manager.isOnline()) {
            this.onFloorChangeAck();
          }
          // else: floorchange_ack will be delivered momentarily
        });
      };
    });
  }

  floorDelta(delta: number, special_pos_key: string, keep_rot: boolean): void {
    let floor_id = this.myEnt().data.floor;
    assert.equal(typeof floor_id, 'number');
    assert(floor_id + delta >= 0);
    this.goToFloor(floor_id + delta, special_pos_key, undefined, undefined, keep_rot);
  }

  floorAbsolute(floor_id: number, x: number, y: number, rot?: DirType): void {
    if (rot === undefined) {
      rot = this.myEnt().data.pos[2] as DirType;
    }
    this.goToFloor(floor_id, undefined, undefined, [x, y, rot]);
  }

  cancelQueuedMoves(except_rotate: boolean): void {
    this.player_controller.cancelQueuedMoves?.(except_rotate);
  }

  forceMove(dir: DirType): void {
    this.player_controller.cancelAllMoves?.(true);
    this.player_controller.startMove(dir);
  }

  // go back from whence you came
  forceMoveBackwards(): ROVec2 | null {
    this.player_controller.cancelAllMoves?.(false);
    let { last_dest_pos, prev_pos } = this;
    if (!v2same(last_dest_pos, prev_pos)) {
      this.player_controller.startMove(dirFromMove(last_dest_pos, prev_pos));
      return prev_pos;
    }
    return null;
  }

  pit_time!: number;
  pit_stage!: number;
  pit_target_floor!: number;
  pit_target_key?: string;
  pit_target_pos?: JSVec3;
  moveBlockPit(): boolean {
    textureSetIsLoading(true);
    this.pit_time += this.controllerIsAnimating() ? 0 : getScaledFrameDt();
    let pit_progress = this.pit_time / pit_times[this.pit_stage];
    if (pit_progress > 1) {
      pit_progress = 0;
      this.pit_time = 0;
      ++this.pit_stage;
    }
    if (this.pit_stage === 0) {
      // pit open
    } else if (this.pit_stage === 1) {
      // fall down
      this.cam_pos_z_offs = 0.5 - easeIn(pit_progress, 2);
      this.fade_override = clamp(pit_progress * 2 - 1, 0, 1);
    } else {
      this.cam_pos_z_offs = 0;
      this.post_floor_transition = () => {
        this.cam_pos_z_offs = 1;
        this.fade_override = 1;
        this.ladder_time = 0;
        this.ladder_stage = 0;
        this.ladder_is_up = false;
        this.setMoveBlocker(this.moveBlockLadderFinish.bind(this));
      };
      this.goToFloor(this.pit_target_floor, this.pit_target_key, 'pit', this.pit_target_pos);
      // still returning true, because move_blocker is modified in the above call
    }
    return true;
  }

  fallThroughPit(floor_id: number, pos_key?: string, x?: number, y?: number, rot?: number): void {
    this.pit_stage = 0;
    this.pit_time = 0;
    this.pit_target_floor = floor_id;
    this.pit_target_key = pos_key;
    if (x !== undefined) {
      if (rot === undefined) {
        rot = this.myEnt().data.pos[2] as DirType;
      }
      this.pit_target_pos = [x, y!, rot];
    } else {
      this.pit_target_pos = undefined;
    }
    this.setMoveBlocker(this.moveBlockPit.bind(this));
  }

  ladder_time!: number;
  ladder_stage!: number;
  ladder_target_floor!: number;
  ladder_target_pos!: JSVec3;
  ladder_is_up!: boolean;
  moveBlockLadder(): boolean {
    textureSetIsLoading(true);
    this.ladder_time += this.controllerIsAnimating() ? 0 : getScaledFrameDt();
    let ladder_progress = this.ladder_time / ladder_time;
    if (ladder_progress > 1) {
      ladder_progress = 0;
      this.ladder_time = 0;
      ++this.ladder_stage;
    }
    if (this.ladder_stage === 0) {
      // move down/up
      this.cam_pos_z_offs = 0.5 + easeIn(ladder_progress, 1.5) * 0.5 *
        (this.ladder_is_up ? 1 : -1);
      this.fade_override = clamp(easeOut(ladder_progress, 1.1), 0, 1);
    } else {
      this.cam_pos_z_offs = this.ladder_is_up ? 1 : 0;
      this.post_floor_transition = () => {
        this.cam_pos_z_offs = this.ladder_is_up ? 0 : 1;
        this.fade_override = 1;
        this.ladder_time = 0;
        this.ladder_stage = 0;
        this.setMoveBlocker(this.moveBlockLadderFinish.bind(this));
      };
      this.goToFloor(this.ladder_target_floor, undefined, undefined, this.ladder_target_pos);
      // still returning true, because move_blocker is modified in the above call
    }
    return true;
  }
  moveBlockLadderFinish(): boolean {
    this.ladder_time += this.controllerIsAnimating() || textureLoadCount() ? 0 : getScaledFrameDt();
    let ladder_progress = this.ladder_time / ladder_time;
    if (ladder_progress > 1) {
      ladder_progress = 0;
      this.ladder_time = 0;
      ++this.ladder_stage;
    }
    if (this.ladder_stage === 0) {
      // move down/up
      this.cam_pos_z_offs = (this.ladder_is_up ? 0 : 1) + easeOut(ladder_progress, 1.5) * 0.5 *
        (this.ladder_is_up ? 1 : -1);
      this.fade_override = clamp(easeIn(1 - ladder_progress, 1.1), 0, 1);
      return true;
    } else {
      this.cam_pos_z_offs = 0.5;
      textureSetIsLoading(false);
      return false;
    }
  }

  ladderTransition(floor_id: number, is_up: boolean, x: number, y: number, rot?: DirType): void {
    if (rot === undefined) {
      rot = this.myEnt().data.pos[2] as DirType;
    }
    this.ladder_stage = 0;
    this.ladder_time = 0;
    this.ladder_is_up = is_up;
    this.ladder_target_floor = floor_id;
    this.ladder_target_pos = [x, y, rot];
    this.setMoveBlocker(this.moveBlockLadder.bind(this));
  }

  move_from_pos: Vec2 = vec2();
  move_from_dir: DirType = 0;
  getMoveFromPos(): Vec2 {
    return this.move_from_pos; // valid in cell enter (post) events
  }
  getMoveFromDir(): DirType {
    return this.move_from_dir; // valid in cell enter (post) events
  }
  playerMoveFinish(level: CrawlerLevel, finished_pos: Vec2): void {
    const { game_state, script_api, last_finished_pos } = this;
    let new_cell = level.getCell(finished_pos[0], finished_pos[1]);
    if (new_cell) {
      let prev_cell = level.getCell(last_finished_pos[0], last_finished_pos[1]);
      new_cell.visible_bits |= VIS_VISITED;
      if (last_finished_pos[0] === finished_pos[0] + 1 && (
        new_cell.walls[EAST].is_secret || prev_cell?.walls[WEST].is_secret
      )) {
        new_cell.visible_bits |= VIS_PASSED_EAST;
      } else if (last_finished_pos[1] === finished_pos[1] + 1 && (
        new_cell.walls[NORTH].is_secret || prev_cell?.walls[SOUTH].is_secret
      )) {
        new_cell.visible_bits |= VIS_PASSED_NORTH;
      }
      if (last_finished_pos[0] === finished_pos[0] - 1 && (
        new_cell.walls[WEST].is_secret || prev_cell?.walls[EAST].is_secret
      )) {
        let ncell = level.getCell(finished_pos[0] - 1, finished_pos[1]);
        if (ncell) {
          assert.equal(ncell, prev_cell);
          ncell.visible_bits |= VIS_PASSED_EAST;
        }
      } else if (last_finished_pos[1] === finished_pos[1] - 1 && (
        new_cell.walls[SOUTH].is_secret || prev_cell?.walls[NORTH].is_secret
      )) {
        let ncell = level.getCell(finished_pos[0], finished_pos[1] - 1);
        if (ncell) {
          assert.equal(ncell, prev_cell);
          ncell.visible_bits |= VIS_PASSED_NORTH;
        }
      }
    }
    v2copy(this.move_from_pos, last_finished_pos);
    this.move_from_dir = dirFromDelta([finished_pos[0] - last_finished_pos[0], finished_pos[1] - last_finished_pos[1]]);
    v2copy(last_finished_pos, finished_pos);
    let type = new_cell && new_cell.desc || level.default_open_cell;
    if (type !== this.last_type) {
      this.last_type = type;
      let msg = type.debug_msg || '';
      // These are all handled by events now:
      // if (type.code === 'CELL_STAIRS_IN' && game_state.floor_id === 0 || type.code === 'CELL_ENTRANCE') {
      //   msg = 'This is where you came in, try to find the stairs down instead.';
      // } else if (type.code === 'CELL_STAIRS_IN') {
      //   this.goToFloor(game_state.floor_id - 1, 'stairs_out');
      // } else if (type.code === 'CELL_STAIRS_OUT') {
      //   this.goToFloor(game_state.floor_id + 1, 'stairs_in');
      // } else if (type.code === 'CELL_PIT') {
      //   script_api.status('pit', 'A sinking feeling...');
      //   this.fallThroughPit();
      // }
      if (msg) {
        modalDialog({
          text: msg,
          buttons: {
            OK: null,
          }
        });
      }
    }
    if (new_cell && !buildModeActive()) {
      if (new_cell.events) {
        assert(new_cell.events.length);
        script_api.setLevel(game_state.level!);
        script_api.setPos(finished_pos);
        crawlerScriptRunEvents(script_api, new_cell, CrawlerScriptWhen.POST);
      }
      this.on_enter_cell?.(finished_pos);
    }
  }

  playerMoveStart(action_id: string, new_pos: Vec2, new_rot: DirType): void {
    const { game_state, script_api } = this;

    let old_pos = this.last_dest_pos;
    let pos_changed = !v2same(old_pos, new_pos);
    if (pos_changed) {
      let move_dir = dirFromMove(old_pos, new_pos);
      let level = game_state.level!;
      let cell1 = level.getCell(old_pos[0], old_pos[1]);
      let wall1 = cell1 && cell1.walls[move_dir];
      let cell2 = level.getCell(new_pos[0], new_pos[1]);
      let wall2 = cell2 && cell2.walls[dirMod(move_dir + 2)];
      if (wall1 && wall1.swapped.sound_id) {
        playUISound(wall1.swapped.sound_id);
      } else if (wall2 && wall2.swapped.sound_id) {
        playUISound(wall2.swapped.sound_id);
      } else if (wall1 && wall1.sound_id) {
        playUISound(wall1.sound_id);
      } else if (wall2 && wall2.sound_id) {
        playUISound(wall2.sound_id);
      }

      let sound_id = cell2 && cell2.desc.swapped.sound_id;
      if (sound_id === null) {
        // no sound
      } else {
        if (!sound_id) {
          sound_id = level.getProp('footstep') as string | undefined | null;
        }
        playUISound(sound_id || 'footstep');
      }

      if (this.on_player_move) {
        this.on_player_move(old_pos, new_pos, move_dir);
      }

      if (cell2 && cell2.events) {
        assert(cell2.events.length);
        if (action_id === 'move_debug') {
          script_api.status('build_event', `Note: no events run in ${buildModeActive() ? 'BUILD MODE' : 'debug'}`);
        } else {
          // TODO: if anything is predicted (keySet?) it should be cleared once the
          //   server has also run the event
          script_api.setLevel(game_state.level!);
          script_api.setPos(new_pos);
          crawlerScriptRunEvents(script_api, cell2, CrawlerScriptWhen.PRE);
        }
      }

      v2copy(this.prev_pos, this.last_dest_pos);
      v2copy(this.last_dest_pos, new_pos);
    }
    let dir_changed = new_rot !== this.last_dest_rot;
    if (dir_changed) {
      this.last_dest_rot = new_rot;
    }

    this.applyPlayerMove(action_id, [new_pos[0], new_pos[1], new_rot],
      pos_changed ? this.resyncPosOnError.bind(this) : undefined);

    if (!buildModeActive()) {
      if (pos_changed) {
        this.on_move_start?.(new_pos);
      }
      if (dir_changed) {
        this.on_turn_start?.(new_rot);
      }
    }
  }

  flagCellNextToUsVisible(pos: Vec2): void {
    let level = this.game_state.level!;
    this.script_api.setLevel(level);
    this.script_api.setPos(pos);
    // this is effectively the previous frame's index, since we haven't rendered yet this frame,
    //   which is what we want because that is what the map view expects,
    //   and should not actually cause it to be rendered this frame.
    let frame_idx = crawlerRenderFrameIndex();
    // Could just do behind us, but this makes the map a little more stable
    for (let dir = 0 as DirType; dir < 4; ++dir) {
      let blocks = level.wallsBlock(pos, dir, this.script_api);
      if (!(blocks & (BLOCK_VIS | BLOCK_MOSTLY))) {
        let cell = level.getCell(pos[0] + DX[dir], pos[1] + DY[dir]);
        if (cell) {
          cell.visible_frame = frame_idx;
        }
      }
    }
    let cell = level.getCell(pos[0], pos[1]);
    if (cell) {
      cell.visible_frame = frame_idx;
    }
  }

  applyForceFace(game_state: CrawlerState, dt: number): void {
    let ffw = this.forceFaceUpdateWeight(dt);
    if (ffw) {
      assert(typeof this.force_face_dir === 'number');
      game_state.angle = lerpAngle(ffw, game_state.angle, this.force_face_dir * PI/2);
    }
  }

  last_repeat_hash: string | null = null;
  startRelativeMove(dx: number, dy: number): void {
    if (this.repeat_hasher) {
      if (!this.player_controller.isMoving() && !this.player_controller.hasUnfinishedMove()) {
        this.last_repeat_hash = this.repeat_hasher(this.last_dest_pos);
      }
    }

    this.last_action_time = getFrameTimestamp();
    this.last_action_hash = dx + dy * 8;
    let impulse_idx = this.player_controller.effRot();
    if (abs(dx) > abs(dy)) {
      if (dx < 0) {
        impulse_idx--;
      } else {
        impulse_idx++;
      }
    } else {
      if (dy < 0) {
        impulse_idx += 2;
      }
    }
    impulse_idx = dirMod(impulse_idx + 4);
    this.player_controller.startMove(impulse_idx);
    this.path_to = null;
  }

  startTurn(target_dir: DirType): void {
    if (this.repeat_hasher) {
      if (!this.player_controller.isMoving() && !this.player_controller.hasUnfinishedMove()) {
        this.last_repeat_hash = this.repeat_hasher(this.last_dest_pos);
      }
    }
    this.last_action_time = getFrameTimestamp();
    this.last_action_hash = target_dir * 64;
    this.player_controller.startTurn(target_dir);
    this.path_to = null;
  }

  last_tick_positions: TickPositions | null = null;
  applyFadeEarly(positions: TickPositions): void {
    this.last_tick_positions = positions;
  }
  applyFadeLate(): number {
    let max_alpha = max(this.fade_override, this.fade_alpha);
    let { game_state, script_api, last_tick_positions } = this;
    if (!last_tick_positions) {
      return max_alpha;
    }
    let level = game_state.level!;
    let { pos } = game_state;
    let { wall_transits } = last_tick_positions;
    let angle = crawlerRenderGameViewAngle();
    let pos_offs = crawlerRenderGetPosOffs();
    let cur_angle_as_rot = angle / (PI/2);
    const znear = engine.ZNEAR / DIM;
    for (let ii = 0; ii < wall_transits.length; ++ii) {
      let transit = wall_transits[ii];
      let cur_cell = level.getCell(transit.pos[0], transit.pos[1]);
      if (!cur_cell) {
        continue;
      }
      // let cur_angle = cur.rot * PI / 2;
      let wall_type = getEffWall(script_api, cur_cell, transit.dir).swapped;
      if (wall_type.open_vis) {
        continue;
      }
      let pos_through_door_angle = dirMod(cur_angle_as_rot - transit.dir + 4);
      let cutoff0 = (1 - pos_offs[1]) / 2 - znear;
      let cutoff1 = (1 - pos_offs[0]) / 2;
      let cutoff2 = (1 + pos_offs[1]) / 2 + znear;
      let cutoff3 = (1 + pos_offs[0]) / 2;
      let cutoff;
      if (pos_through_door_angle < 1) {
        cutoff = lerp(pos_through_door_angle, cutoff0, cutoff1);
      } else if (pos_through_door_angle < 2) {
        cutoff = lerp(pos_through_door_angle - 1, cutoff1, cutoff2);
      } else if (pos_through_door_angle < 3) {
        cutoff = lerp(pos_through_door_angle - 2, cutoff2, cutoff3);
      } else {
        cutoff = lerp(pos_through_door_angle - 3, cutoff3, cutoff0);
      }
      let progress;
      if (transit.dir === EAST) {
        progress = pos[0] - transit.pos[0];
      } else if (transit.dir === NORTH) {
        progress = pos[1] - transit.pos[1];
      } else if (transit.dir === WEST) {
        progress = transit.pos[0] - pos[0];
      } else /* SOUTH */ {
        progress = transit.pos[1] - pos[1];
      }
      progress = clamp(progress, 0, 1);
      let alpha;
      if (progress < cutoff) {
        alpha = progress/cutoff;
      } else {
        alpha = 1 - (progress - cutoff) / (1 - cutoff);
      }
      max_alpha = max(max_alpha, alpha);

      // let next_cell = level.getCell(next.pos[0], next.pos[1]);
      // this.fade_v = next_cell.type === CellType.STAIRS_IN || cur_cell.type === CellType.STAIRS_IN ? 1 : 0;
      // this.fade_v = next_cell.type === CellType.STAIRS_IN || next_cell.type === CellType.STAIRS_OUT ||
      //   cur_cell.type === CellType.STAIRS_IN || cur_cell.type === CellType.STAIRS_OUT ? 1 : 0;
    }
    return max_alpha;
  }

  checkRepeatHash(force: boolean): boolean {
    if (!this.repeat_hasher) {
      return true;
    }

    if (!force && this.player_controller.hasUnfinishedMove()) {
      return true;
    }

    let repeat_hash = this.repeat_hasher(this.last_dest_pos);
    let ret = !(repeat_hash !== null && repeat_hash !== this.last_repeat_hash);
    return ret;
  }

  was_at_rest = false;
  approx_pos = vec2();
  modeCrawl(param: PlayerMotionParam): void {
    const frame_timestamp = getFrameTimestamp();
    const {
      button_x0,
      button_y0,
      no_visible_ui,
      button_w,
      button_sprites,
      show_buttons,
      disable_move,
      but_allow_rotate,
      on_disabled_action,
      disable_player_impulse,
      show_hotkeys,
    } = param;
    let dt = param.dt;
    const {
      last_dest_pos,
      last_finished_pos,
      prev_pos,
      game_state,
    } = this;
    const build_mode = buildModeActive();

    let no_move = this.hasMoveBlocker() || disable_move || disable_player_impulse;
    let no_rotate = this.hasMoveBlocker() || disable_player_impulse || disable_move && !but_allow_rotate;
    let soft_disable = no_move && !(this.hasMoveBlocker() || disable_player_impulse) && on_disabled_action;

    if (no_move) { // was: disable_player_impulse
      this.path_to = null;
    }
    if (this.path_to) {
      // cancel for cancelling of zoom-forward, etc
      if (actionDown('cancel') || actionDown('accept') || actionDown('wait')) {
        if (this.path_to_set_this_frame) {
          // don't clear it until these are released
        } else {
          this.path_to = null;
        }
      } else {
        this.path_to_set_this_frame = false;
      }
    }

    let down: ControllerInputs = {
      forward: 0,
      forward_zoom: 0,
      left: 0,
      back: 0,
      right: 0,
      turn_left: 0,
      turn_right: 0,
    };
    type ValidKeys = keyof ControllerInputs;
    let down_edge = {
      forward: 0,
      forward_zoom: 0,
      left: 0,
      back: 0,
      right: 0,
      turn_left: 0,
      turn_right: 0,
    } as Record<ValidKeys, number>;

    const disabled_move = no_move || disable_player_impulse;
    const disabled_rotate = no_rotate || disable_player_impulse;
    function button(
      rx: number, ry: number,
      frame: number,
      disabled: boolean,
      key: ValidKeys,
      action: ActionKey,
      no_vis_ui_override: boolean,
      toggled_down: boolean,
      touch_hotzone: Box | undefined,
    ): void {
      let z;
      let ret = crawlerOnScreenButton({
        x: button_x0 + (button_w + 2) * rx,
        y: button_y0 + (button_w + 2) * ry,
        z,
        w: button_w, h: button_w,
        frame,
        actions: [action],
        no_visible_ui: no_visible_ui || no_vis_ui_override,
        do_up_edge: false,
        disabled,
        button_sprites,
        touch_hotzone,
        is_movement: !(key === 'turn_left' || key === 'turn_right'),
        show_hotkeys,
        key,
      });
      down_edge[key] += ret.down_edge;
      down[key] += ret.down;
      // up_edge[key] += ret.up_edge;
    }

    // Check for intentional events
    // v2add(temp_pos, last_dest_pos, DXY[this.last_dest_rot]);
    // Old: forward attacks: let forward_frame = entityBlocks(game_state.floor_id, temp_pos, true) ? 11 : 1;
    let forward_frame = 1;
    if (show_buttons) {
      let left_hotzone: Box | undefined;
      let forward_hotzone: Box | undefined;
      let forward_zoom_hotzone: Box | undefined;
      let back_hotzone: Box | undefined;
      let right_hotzone: Box | undefined;
      if (!uiHandlingNav() && !build_mode &&
        // By default, only do touch hotzone on touch devices - except always in development
        //   so we catch any subtle bugs with input even ordering in dialogs and such
        (!touch_hotzones.touch_only || (inputTouchMode() || engine.DEBUG))
      ) {
        // do touch controls on the viewport
        if (disabled_move && !disabled_rotate) {
          ({ left: left_hotzone, right: right_hotzone } = touch_hotzones);
        } else if (!disabled_move && !disabled_rotate) {
          ({
            left: left_hotzone,
            right: right_hotzone,
            forward: forward_hotzone,
            back: back_hotzone,
            forward_zoom: forward_zoom_hotzone,
          } = touch_hotzones);
        }
      }

      button(0, 0, 0, disabled_rotate, 'turn_left', 'turn_left', false, false, left_hotzone);
      let shift_down = shiftDown();
      button(-1, 0, forward_frame, soft_disable ? false : disabled_move, 'forward_zoom',
        shift_down ? 'move_forward' : 'run_forward', true, false, forward_zoom_hotzone);
      button(1, 0, forward_frame, soft_disable ? false : disabled_move, 'forward',
        'move_forward', false, false, forward_hotzone);
      button(2, 0, 2, disabled_rotate, 'turn_right', 'turn_right', false, false, right_hotzone);
      button(0, 1, 3, soft_disable ? false : disabled_move, 'left', 'move_left', false, false, undefined);
      button(1, 1, 4, soft_disable ? false : disabled_move, 'back', 'move_back', false, false, back_hotzone);
      button(2, 1, 5, soft_disable ? false : disabled_move, 'right', 'move_right', false, false, undefined);
    }

    let level = game_state.level!;

    if (no_move || no_rotate) {
      this.player_controller.cancelQueuedMoves?.(but_allow_rotate && !no_rotate);
    }
    if (this.loading_level) {
      return;
    }
    if (!no_move || !no_rotate || soft_disable) {
      let eff_rot = this.player_controller.effRot();
      if (!no_rotate) {
        let drot = down_edge.turn_left;
        drot -= down_edge.turn_right;
        while (drot) {
          let s = sign(drot);
          eff_rot = dirMod(eff_rot + s + 4);
          this.startTurn(eff_rot);
          drot -= s;
        }
      }

      if (!no_move || soft_disable) {
        let dx = 0;
        dx += down_edge.left;
        dx -= down_edge.right;
        let dy = 0;
        dy += down_edge.forward + down_edge.forward_zoom;
        dy -= down_edge.back;
        if (dx || dy) {
          if (frame_timestamp - this.last_action_time < KEY_REPEAT_TIME_MOVE_RATE &&
            this.last_action_hash === (dx + dy * 8)
          ) {
            // Pressed the same action again within the repeat period, double-tap, start repeating if held
            this.is_repeating = true;
          }
          if (soft_disable) {
            soft_disable();
          } else {
            if (down_edge.forward_zoom) {
              // Shift + move = go to end
              this.on_pre_move?.();
              if (!this.pathToStraightAhead()) {
                this.startRelativeMove(dx, dy);
              }
            } else {
              this.on_pre_move?.();
              this.startRelativeMove(dx, dy);
            }
          }
        }
      }

      if (!no_rotate &&
        !this.player_controller.isMoving() &&
        frame_timestamp - this.last_action_time >= KEY_REPEAT_TIME_ROT
      ) {
        // Not currently doing any move
        // Check for held rotation inputs
        let drot = 0;
        drot += down.turn_left;
        drot -= down.turn_right;
        let drot2 = sign(drot);
        if (drot2) {
          eff_rot = dirMod(eff_rot + drot2 + 4);
          this.startTurn(eff_rot);
        }
      }

      let kb_repeat_rate = this.is_repeating ? KEY_REPEAT_TIME_MOVE_RATE : KEY_REPEAT_TIME_MOVE_DELAY;
      if (!no_move &&
        (!this.player_controller.isMoving() && frame_timestamp - this.last_action_time >= kb_repeat_rate ||
        this.player_controller.allowRepeatImmediately())
      ) {
        // Check for held movement inputs
        let dx = 0;
        dx += down.left;
        dx -= down.right;
        let dy = 0;
        dy += down.forward;
        dy -= down.back;
        if (dx || dy) {
          if (this.checkRepeatHash(false)) {
            this.is_repeating = true;
            this.on_pre_move?.();
            this.startRelativeMove(dx, dy);
          }
        }
      }
      if (!down.forward && !down.back && !down.left && !down.right) {
        this.is_repeating = false;
      }

      let blocked_ent;
      if (!no_move &&
        !this.player_controller.isMoving() && !build_mode &&
        (blocked_ent = entityBlocks(game_state.floor_id, last_dest_pos, true)) &&
        !v2same(last_dest_pos, prev_pos)
      ) {
        if (allow_overlap_via_door) {
          // We're standing over a blocking entity!  Move them somewhere else!
          enemyVacate(blocked_ent);
        } else {
          // We're standing over a blocking entity!  Move to where we were before
          this.player_controller.startMove(dirFromMove(last_dest_pos, prev_pos));
        }
      }

      if (!no_move && !no_rotate &&
        !this.player_controller.isMoving() && this.path_to &&
        frame_timestamp - this.path_to_last_step > FAST_TRAVEL_STEP_MIN_TIME
      ) {
        this.on_pre_move?.();
        let { w } = level;
        let cur = {
          pos: last_dest_pos,
          rot: eff_rot,
        };
        let path = pathFind(level, cur.pos[0], cur.pos[1], cur.rot,
          this.path_to[0], this.path_to[1], true, crawlerScriptAPI());
        if (!path || path.length === 1) {
          this.path_to = null;
        } else {
          this.path_to_last_step = frame_timestamp;
          let next = path[1];
          let nx = next % w;
          let ny = (next - nx) / w;
          let next_pos = [nx, ny] as const;
          assert.equal(v2distSq(next_pos, cur.pos), 1);
          v2sub(temp_delta, next_pos, cur.pos);
          let need_dir = dirFromDelta(temp_delta);
          if (need_dir !== cur.rot) {
            // rotate
            let drot = need_dir - cur.rot;
            if (drot < -2) {
              drot += 4;
            } else if (drot > 2) {
              drot -= 4;
            }
            if (drot === -2 || drot === 2) {
              drot = random() > 0.5 ? -1 : 1;
            }
            assert(drot === -1 || drot === 1);
            this.player_controller.startTurn(dirMod(cur.rot + drot + 4), 2);
          } else {
            if (!build_mode && entityBlocks(game_state.floor_id, next_pos, true) || !this.checkRepeatHash(true)) {
              this.player_controller.clearDoubleTime?.();
              this.path_to = null;
            } else {
              // move
              this.player_controller.startMove(cur.rot, path.length > 2 ? 1 : 0);
            }
          }
        }
      }
    }

    let tick_param = {
      dt,
    };
    let positions = this.player_controller.tickMovement(tick_param);
    dt = tick_param.dt;

    this.applyFadeEarly(positions);

    this.applyForceFace(game_state, dt);

    let { approx_pos } = this;
    v2copy(approx_pos, game_state.pos);
    let ca = cos(game_state.angle) * 0.5;
    let sa = sin(game_state.angle) * 0.5;
    let pos_offs = crawlerRenderGetPosOffs();
    approx_pos[0] += pos_offs[1] * ca + pos_offs[0] * sa;
    approx_pos[1] += pos_offs[1] * sa - pos_offs[0] * ca;
    v2iRound(approx_pos);
    let approx_cell = level.getCell(approx_pos[0], approx_pos[1]);
    if (approx_cell && approx_cell.desc.auto_evict) {
      // this.fade_v = approx_cell.type === STAIRS_IN ? 1 : 0;
      // this.fade_v = 1;
      this.fade_alpha = 1;
    }

    if (positions.dest_rot !== this.last_dest_rot || !v2same(positions.dest_pos, last_dest_pos)) {
      let action_id = param.do_debug_move ? 'move_debug' : 'move';
      this.playerMoveStart(action_id, positions.dest_pos, positions.dest_rot);
    }

    if (!v2same(positions.finished_pos, last_finished_pos)) {
      this.playerMoveFinish(level, positions.finished_pos);
      if (no_move) { // was: disable_player_impulse
        this.player_controller.cancelAllMoves?.(but_allow_rotate && !no_rotate);
      } else if (this.is_repeating) {
        if (!this.checkRepeatHash(true)) {
          this.player_controller.cancelAllMoves?.(but_allow_rotate && !no_rotate);
        }
      }
      // note: if this move was finished because of queuing another move, we will
      //   not yet be in the right spot, but it's better than nothing?
      this.map_update_this_frame = true;
    }
    if (positions.finished_rot !== this.last_finished_rot) {
      this.last_finished_rot = positions.finished_rot;
      this.map_update_this_frame = true;
    }
    let at_rest = !this.player_controller.isAnimating(1);
    if (at_rest && !this.was_at_rest) {
      // This catches when the above update fires prematurely due to a move being
      //   finished and then blending into a bump (which never triggers a change
      //   in finished_pos)
      this.map_update_this_frame = true;
    }
    this.was_at_rest = at_rest;

    this.flagCellNextToUsVisible(temp_pos);
  }

  modeFreecam(param: PlayerMotionParam): void {
    let speed = 0.001 * (keyDown(KEYS.SHIFT) ? 3 : 1);
    let drot = 0;
    if (!uiHandlingNav()) {
      drot += keyDown(KEYS.LEFT) + padButtonDown(PAD.LEFT);
      drot -= keyDown(KEYS.RIGHT) + padButtonDown(PAD.RIGHT);
    }
    drot += keyDown(KEYS.Q);
    drot -= keyDown(KEYS.E);
    this.freecam_angle += drot * 0.004;
    let cp = cos(this.freecam_pitch);
    let sp = sin(this.freecam_pitch);
    let dx = 0;
    dx += keyDown(KEYS.A) + padButtonDown(PAD.LEFT_BUMPER);
    dx -= keyDown(KEYS.D) + padButtonDown(PAD.RIGHT_BUMPER);
    this.freecam_pos[0] += cos(this.freecam_angle + PI/2) * dx * speed;
    this.freecam_pos[1] += sin(this.freecam_angle + PI/2) * dx * speed;
    let dy = 0;
    dy += keyDown(KEYS.W);
    dy -= keyDown(KEYS.S);
    if (!uiHandlingNav()) {
      dy += padButtonDown(PAD.UP);
      dy -= padButtonDown(PAD.DOWN);
    }
    this.freecam_pos[0] += cos(this.freecam_angle) * dy * speed * cp;
    this.freecam_pos[1] += sin(this.freecam_angle) * dy * speed * cp;
    this.freecam_pos[2] += dy * sp * speed;
    let dz = 0;
    if (!uiHandlingNav()) {
      dz += keyDown(KEYS.SPACE);
    }
    dz -= keyDown(KEYS.C) + keyDown(KEYS.Z);
    this.freecam_pos[0] += cos(this.freecam_angle) * dz * speed * -sp;
    this.freecam_pos[1] += sin(this.freecam_angle) * dz * speed * -sp;
    this.freecam_pos[2] += dz * cp * speed;
    let dp = 0;
    if (!uiHandlingNav()) {
      dp += keyDown(KEYS.UP);
      dp -= keyDown(KEYS.DOWN);
    }
    this.freecam_pitch += dp * 0.004;
    this.freecam_pitch = clamp(this.freecam_pitch, -PI/2 + 0.001, PI/2 - 0.001);
  }

  turnTo(dir: DirType): void {
    let cur_rot = this.getEffRot();
    if (cur_rot !== dir) {
      this.startTurn(dir);
    }
  }

  force_face_dir: DirType | null = null;
  force_face_counter: number = 0;
  force_face_starting = false;
  forceFaceDir(dir: DirType | null): void {
    if (dir !== null) {
      if (dir !== this.force_face_dir) {
        if (this.force_face_dir !== null && this.force_face_counter) {
          // let it finish first
        } else if (this.force_face_dir !== null && this.force_face_starting) {
          // fade out first
          this.force_face_counter = FORCE_FACE_TIME;
          this.force_face_starting = false;
        } else {
          this.force_face_dir = dir;
          this.force_face_counter = FORCE_FACE_TIME;
          this.force_face_starting = true;
        }
      }
    } else if (this.force_face_dir !== null) {
      if (!this.force_face_starting) {
        // already fading out
      } else if (this.force_face_counter) {
        // let it finish first
      } else {
        // Start fading out
        this.force_face_counter = FORCE_FACE_TIME;
        this.force_face_starting = false;
      }
    }
  }
  forceFaceUpdateWeight(dt: number): number {
    this.force_face_counter = max(0, this.force_face_counter - dt);
    if (this.force_face_dir === null) {
      return 0;
    } else if (this.force_face_starting) {
      return 1 - this.force_face_counter / FORCE_FACE_TIME;
    } else {
      if (!this.force_face_counter) {
        this.force_face_dir = null;
        return 0;
      } else {
        return this.force_face_counter / FORCE_FACE_TIME;
      }
    }
  }

  getRenderPrepParam(): RenderPrepParam {
    if (this.mode === 'modeFreecam') {
      return {
        game_state: this.game_state,
        script_api: this.script_api,
        cam_pos: this.freecam_pos,
        angle: this.freecam_angle,
        pitch: this.freecam_pitch,
        ignore_vis: true,
        map_update_this_frame: false,
      };
    } else {
      const { game_state } = this;
      v2add(this.cam_pos, game_state.pos, half_vec);
      const { level } = game_state;
      if (level) {
        let shear = renderViewportShearGet();
        // map shear from -0.7...0.7 to -0.5...0.5
        shear *= 5/7;
        // normal: map 0..0.5..1
        // shear=0.5 (camera effectively on floor): map 0.5..0.5..1
        // shear=-0.5 (camera effectively on ceiling): map 0..0.5..0.5
        let vs = [clamp(0 + shear, 0, 0.5), 0.5, clamp(1 + shear, 0.5, 1)];
        let zoffs = this.cam_pos_z_offs < 0.5 ?
          lerp(this.cam_pos_z_offs / 0.5, vs[0], vs[1]) :
          lerp((this.cam_pos_z_offs - 0.5) / 0.5, vs[1], vs[2]);
        this.cam_pos[2] = zoffs + level.getInterpolatedHeight(game_state.pos[0], game_state.pos[1]);
      }
      return {
        game_state: this.game_state,
        script_api: this.script_api,
        cam_pos: this.cam_pos,
        angle: this.game_state.angle,
        pitch: 0,
        ignore_vis: false,
        map_update_this_frame: this.map_update_this_frame,
      };
    }
  }

  flushMapUpdate(): boolean {
    if (this.map_update_this_frame) {
      this.map_update_this_frame = false;
      if (this.flush_vis_data) {
        this.flush_vis_data(false);
      }
      return true;
    }
    return false;
  }
}

export function crawlerControllerCreate(param: CrawlerControllerConstructorParam): CrawlerController {
  return new CrawlerController(param);
}

export function crawlerControllerStartup(): void {
  bindLayerRegister('movement', 5);
  actionRegister('run_forward', { prevent_down_trickle: true });
  actionRegister('turn_left', { prevent_down_trickle: false });
  actionRegister('turn_right', { prevent_down_trickle: false });
  actionRegister('move_left', { prevent_down_trickle: false });
  actionRegister('move_right', { prevent_down_trickle: false });
  actionRegister('move_forward', { prevent_down_trickle: false });
  actionRegister('move_back', { prevent_down_trickle: false });

  actionRegister('move_mod');
  actionBindKB('SHIFT', 'move_mod');
  actionBindPad('RIGHT_TRIGGER', 'move_mod');
  actionBindPad('LEFT_TRIGGER', 'move_mod');

  // actionBindKB('UP', 'run_forward', MOD_SHIFT);
  // actionBindKB('W', 'run_forward', MOD_SHIFT);
  // actionBindKB('NUMPAD8', 'run_forward', MOD_SHIFT);

  actionBindPad('UP', 'move_forward');
  actionBindPad('DOWN', 'move_back');
  actionBindPad('LEFT', 'turn_left');
  actionBindPad('RIGHT', 'turn_right');
  actionBindPad('LSTICK_UP', 'move_forward');
  actionBindPad('LSTICK_LEFT', 'turn_left');
  actionBindPad('LSTICK_DOWN', 'move_back');
  actionBindPad('LSTICK_RIGHT', 'turn_right');
  actionBindPad('RSTICK_UP', 'move_forward');
  actionBindPad('RSTICK_LEFT', 'turn_left');
  actionBindPad('RSTICK_DOWN', 'move_back');
  actionBindPad('RSTICK_RIGHT', 'turn_right');
  actionBindPad('LEFT_BUMPER', 'move_left');
  actionBindPad('RIGHT_BUMPER', 'move_right');

  actionBindKB('W', 'move_forward', 0);
  actionBindKB('A', 'move_left', 0);
  actionBindKB('S', 'move_back', 0);
  actionBindKB('D', 'move_right', 0);
  actionBindKB('Q', 'turn_left', 0);
  actionBindKB('E', 'turn_right', 0);

  actionBindKB('UP', 'move_forward', 0);
  actionBindKB('DOWN', 'move_back', 0);
  actionBindKB('LEFT', 'turn_left', 0);
  actionBindKB('RIGHT', 'turn_right', 0);

  actionBindKB('NUMPAD7', 'turn_left', 0);
  actionBindKB('NUMPAD9', 'turn_right', 0);
  actionBindKB('NUMPAD8', 'move_forward', 0);
  actionBindKB('NUMPAD4', 'move_left', 0);
  actionBindKB('NUMPAD5', 'move_back', 0);
  actionBindKB('NUMPAD2', 'move_back', 0);
  actionBindKB('NUMPAD6', 'move_right', 0);

  if (debugDefineIsSet('IJKL')) {
    // convenient set for checking if any hardcoded arrows/wasd/enter/space/etc is used
    actionBindKB('I', 'move_forward', 0);
    actionBindKB('J', 'turn_left', 0);
    actionBindKB('K', 'move_back', 0);
    actionBindKB('L', 'turn_right', 0);
  }
  if (debugDefineIsSet('YGHJ')) {
    // second set for checking if any hardcoded arrows/wasd/enter/space/etc is used
    actionBindKB('Y', 'move_forward', 0);
    actionBindKB('G', 'turn_left', 0);
    actionBindKB('H', 'move_back', 0);
    actionBindKB('J', 'turn_right', 0);
  }
}
