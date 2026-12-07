import assert from 'assert';
import {
  actionBindKB,
  actionBindPad,
  actionEdge,
  ActionKey,
  actionRegister,
} from 'glov/client/actions';
import { autoResetSkippedFrames } from 'glov/client/auto_reset';
import { autoAtlas, autoAtlasSwap } from 'glov/client/autoatlas';
import { bindKB, bindLayerRegister } from 'glov/client/binds';
import { blend } from 'glov/client/blend';
import { cmd_parse } from 'glov/client/cmds';
import * as engine from 'glov/client/engine';
import { ClientEntityManagerInterface } from 'glov/client/entity_manager_client';
import {
  ALIGN,
  Font,
  fontStyleAlpha,
} from 'glov/client/font';
import {
  inputClick,
  inputPadMode,
  inputTouchMode,
  keyDownEdge,
  KEYS,
  mousePos,
} from 'glov/client/input';
import { markdownSetColorStyle } from 'glov/client/markdown_renderables';
import { musicSet, musicStartup } from 'glov/client/music';
import { ClientChannelWorker, netSubs } from 'glov/client/net';
import * as settings from 'glov/client/settings';
import {
  settingsRegister,
  settingsSet,
} from 'glov/client/settings';
import {
  SPOT_NAVTYPE_EXTENDED,
  SPOT_NAVTYPE_SIMPLE,
  spotSetNavtype,
  spotSuppressPad,
} from 'glov/client/spot';
import {
  Sprite,
  spriteCreate,
} from 'glov/client/sprites';
import { textureLoadCount, texturesDelayStreamingPostLoad } from 'glov/client/textures';
import * as transition from 'glov/client/transition';
import {
  ButtonStateString,
  drawBox,
  drawRect2,
  modalDialog,
  playUISound,
  uiGetFont,
  uiTextHeight,
} from 'glov/client/ui';
import { webFSAPI } from 'glov/client/webfs';
import {
  EntityID,
  TSMap,
} from 'glov/common/types';
import { clamp, easeIn, easeOut, ridx, spiralPos } from 'glov/common/util';
import {
  JSVec2,
  JSVec3,
  v3iAddScale,
  v3iNormalize,
  v3iScale,
  v3set,
  v4set,
  Vec2,
  Vec3,
  vec3,
  vec4,
} from 'glov/common/vmath';
import { CRAWLER_EVICT_OVERLAPPING_ENTS, CRAWLER_IS_ONLINE, CRAWLER_TURN_BASED } from '../common/crawler_config';
import {
  BLOCK_MOVE,
  CrawlerLevel,
  crawlerLoadData,
  dirMod,
  DirType,
} from '../common/crawler_state';
import { gameEntityTraitsCommonStartup } from '../common/game_entity_traits_common';
import {
  aiDoFloor,
  aiStepFloor,
  AIStepPayload,
  aiTraitsClientStartup,
} from './ai';
// import './client_cmds';
import {
  buildModeActive,
  crawlerBuildModeUI,
} from './crawler_build_mode';
import {
  crawlerCommStart,
  crawlerCommWant,
} from './crawler_comm';
import {
  controllerOnBumpEntity,
  CrawlerController,
  crawlerControllerTouchHotzonesAuto,
  shiftDown,
} from './crawler_controller';
import {
  crawlerEntFactory,
  crawlerEntityClientStartupEarly,
  crawlerEntityManager,
  crawlerEntityTraitsClientStartup,
  crawlerMyEnt,
  crawlerMyEntOptional,
} from './crawler_entity_client';
import {
  crawlerMapViewDraw,
  crawlerMapViewStartup,
  mapViewActive,
  mapViewSetActive,
  mapViewToggle,
} from './crawler_map_view';
import {
  crawlerBuildModeActivate,
  crawlerController,
  crawlerGameState,
  crawlerPlayBottomOfFrame,
  crawlerPlayInitOffline,
  crawlerPlayStartup,
  crawlerPlayTopOfFrame,
  crawlerPlayWantMode,
  crawlerPrepAndRenderFrame,
  crawlerSaveGame,
  crawlerScriptAPI,
  crawlerTurnBasedMovePreStart,
  crawlerTurnBasedScheduleStep,
  getScaledFrameDt,
  TurnBasedStepReason,
} from './crawler_play';
import {
  crawlerRenderViewportSet,
  renderSet3DOffset,
  renderSetScreenShake,
  renderViewportShear,
} from './crawler_render';
import {
  crawlerEntInFront,
  crawlerRenderEntitiesStartup,
  EntityDrawableSprite,
} from './crawler_render_entities';
import { crawlerScriptAPIDummyServer } from './crawler_script_api_client';
import { crawlerOnScreenButton } from './crawler_ui';
import { dialogNameRender } from './dialog_data';
import {
  dialogActive,
  dialogMoveLocked,
  dialogReset,
  dialogRun,
  dialogStartup,
} from './dialog_system';
import {
  entitiesAt,
  EntityClient,
  entityClientConstructor,
  entityManager,
} from './entity_game_client';
import {
  game_height,
  game_width,
  MOVE_BUTTON_H,
  MOVE_BUTTON_W,
  MOVE_BUTTON_XPAD,
  MOVE_BUTTON_YPAD,
  render_height,
  render_width,
  VIEWPORT_X0,
  VIEWPORT_Y0,
} from './globals';
import { levelGenTest } from './level_gen_test';
import { chatUI } from './main';
import { renderAppStartup } from './render_app';
import { GameSoundID } from './sound_data';
import {
  statusPush,
  statusSet,
  statusTick,
} from './status';
import {
  style_hotkey,
  style_incoming_damage,
  style_incoming_miss,
  style_text,
} from './styles';
import { uiActionClear, uiActionCurrent, uiActionTick } from './uiaction';
import { deadOpen } from './uiaction_dead';
import { pauseMenuActive, pauseMenuOpen } from './uiaction_pause_menu';

// eslint-disable-next-line @typescript-eslint/no-unused-vars
const { atan2, exp, floor, max, min, random, round, PI } = Math;

declare module 'glov/client/settings' {
  export let ai_pause: 0 | 1; // TODO: move to ai.ts
  export let show_fps: 0 | 1;
  export let depixel: 0 | 1;
}

declare module 'glov/client/actions' {
  interface ActionRegistry {
    menu: 0;
    wait: 0;
    map: 0;
    build_mode: 0;
  }
}

// const ATTACK_WINDUP_TIME = 1000;
const MINIMAP_RADIUS = 3;
const MINIMAP_X = VIEWPORT_X0 + render_width + 2;
const MINIMAP_Y = 3;
const MINIMAP_W = 5+7*(MINIMAP_RADIUS*2 + 1);
const MINIMAP_H = MINIMAP_W;
const MINIMAP_STEP_SIZE = 6;
const MINIMAP_TILE_SIZE = MINIMAP_STEP_SIZE * 7/6;
const FULLMAP_STEP_SIZE = MINIMAP_STEP_SIZE;
const FULLMAP_TILE_SIZE = FULLMAP_STEP_SIZE * 7/6;
const COMPASS_X = MINIMAP_X;
const COMPASS_Y = MINIMAP_Y + MINIMAP_H;
const DO_COMPASS = true;
const DO_MOVEMENT_BUTTONS = true;

const DIALOG_RECT = {
  x: VIEWPORT_X0 + 8,
  w: render_width - 16,
  y: VIEWPORT_Y0,
  h: render_height + 4,
};

type Entity = EntityClient;

let font: Font;

let controller: CrawlerController;

let button_sprites: Record<ButtonStateString, Sprite>;
let button_sprites_down: Record<ButtonStateString, Sprite>;
let button_sprites_notext: Record<ButtonStateString, Sprite>;
let button_sprites_notext_down: Record<ButtonStateString, Sprite>;
type BarSprite = {
  min_width?: number;
  bg: Sprite;
  hp: Sprite;
  empty?: Sprite;
};
let bar_sprites: {
  healthbar: BarSprite;
};

export function myEnt(): Entity {
  return crawlerMyEnt() as Entity;
}

export function myEntOptional(): Entity | undefined {
  return crawlerMyEntOptional() as Entity | undefined;
}

export function queueTransition(): void {
  if (engine.isOutOfTick()) {
    return;
  }
  transition.queue(Z.TRANSITION_FINAL, transition.fade(200));
}

export function randInt(range: number): number {
  return floor(random() * range);
}

export function playSoundFromEnt(ent: Entity, sound_id: GameSoundID): void {
  let pos = ent.getData<JSVec3>('pos')!;

  playUISound(sound_id, {
    pos: [pos[0] + 0.5, pos[1] + 0.5, 0.5],
    volume: 1,
  });
}

export function playSound(sound_id: GameSoundID): void {
  playUISound(sound_id);
}

function aiStep(reason: TurnBasedStepReason): void {
  if (buildModeActive()) {
    return;
  }
  // playSound('button_click');
  let game_state = crawlerGameState();
  let script_api = crawlerScriptAPI();
  script_api.is_visited = true; // Always visited for AI
  let payload: AIStepPayload = {
    reason,
  };
  aiStepFloor({
    floor_id: game_state.floor_id,
    game_state,
    entity_manager: entityManager(),
    defines: engine.defines,
    ai_pause: Boolean(settings.ai_pause || engine.defines.LEVEL_GEN),
    script_api,
    distance_limit: 9,
    payload,
  });
}

function drawBar(
  bar: BarSprite,
  x: number, y: number, z: number,
  w: number, h: number,
  p: number,
): number {
  p = min(p, 1);
  const MIN_VIS_W = bar.min_width || 4;
  let full_w = round(p * w);
  if (p > 0 && p < 1) {
    full_w = clamp(full_w, MIN_VIS_W, w - MIN_VIS_W/2);
  }
  let empty_w = w - full_w;
  drawBox({
    x, y, z,
    w, h,
  }, bar.bg, 1);
  if (full_w) {
    drawBox({
      x, y,
      w: full_w, h,
      z: z + 1,
    }, bar.hp, 1);
  }
  if (empty_w && bar.empty) {
    let temp_x = x + full_w;
    if (full_w) {
      temp_x -= 2;
      empty_w += 2;
    }
    drawBox({
      x: temp_x, y,
      w: empty_w, h,
      z: z + 1,
    }, bar.empty, 1);
  }
  return full_w;
}

export function drawHealthBar(
  x: number, y: number, z: number,
  w: number, h: number,
  hp: number, hp_max: number,
  show_text: boolean
): void {
  drawBar(bar_sprites.healthbar, x, y, z, w, h, clamp(hp / hp_max, 0, 1));
  if (show_text) {
    font.drawSizedAligned(style_text, x, y + (settings.pixely > 1 ? 0.5 : 0), z+2,
      h*32/48, ALIGN.HVCENTERFIT,
      w, h, `${floor(hp)}`);
  }
}

const HP_BAR_W = 60;
const HP_BAR_H = 12;
const HP_X = VIEWPORT_X0 + floor((render_width - HP_BAR_W)/2);
const HP_Y = VIEWPORT_Y0 + render_height - HP_BAR_H - 8;
let color_temp = vec4();
type IncomingDamage = {
  start: number;
  msg: string;
  from: number; // 0 = front, 1 = right, 2 = back, etc
  style: string;
  pos?: JSVec2;
};
let incoming_damage: IncomingDamage[] = [];
const DAMAGE_HEIGHT = floor(render_height / 16);
const DAMAGE_GRID_CELLS = 7;
const DAMAGE_GRID_CELL_W = render_width / DAMAGE_GRID_CELLS;
const DAMAGED_GRID_PREF: JSVec2[] = [
  [floor(DAMAGE_GRID_CELLS/2), 1],
  [DAMAGE_GRID_CELLS - 1, 2],
  [floor(DAMAGE_GRID_CELLS/2), 1],
  [0, 2],
];
let screen_shake = 0;
function drawStatsOverViewport(): void {
  let my_ent = myEnt();
  assert(my_ent.isMe());
  let { hp, hp_max } = my_ent.data.stats;
  drawHealthBar(HP_X, HP_Y, my_ent.isAlive() ? Z.UI : Z.CONTROLLER_FADE - 3,
    HP_BAR_W, HP_BAR_H, blend('myhp', hp), hp_max, true);

  // Draw damage "floaters" on us, but on the UI layer
  if (autoResetSkippedFrames('incoming_damage')) {
    incoming_damage.length = 0;
  }
  let blink = 1;
  let used_pos: undefined | TSMap<true>;
  for (let ii = incoming_damage.length - 1; ii >= 0; --ii) {
    let floater = incoming_damage[ii];
    const { from } = floater;
    let elapsed = engine.frame_timestamp - floater.start;
    const FLOATER_TIME = 750; // not including fade
    const FLOATER_FADE = 250;
    const BLINK_TIME = 250;
    let alpha = 1;
    if (elapsed > FLOATER_TIME) {
      alpha = 1 - (elapsed - FLOATER_TIME) / FLOATER_FADE;
      if (alpha <= 0) {
        ridx(incoming_damage, ii);
        continue;
      }
    }

    if (!floater.pos) {
      if (!used_pos) {
        used_pos = {};
        for (let jj = 0; jj < incoming_damage.length; ++jj) {
          let other = incoming_damage[jj];
          if (other.pos) {
            used_pos[other.pos.join(',')] = true;
          }
        }
      }
      let start_pos = DAMAGED_GRID_PREF[from];
      if (!used_pos[start_pos.join(',')]) {
        floater.pos = start_pos;
      } else {
        // choose an open position if something is already in the preferred spot
        let tries = 5;
        do {
          let pos: JSVec2;
          if (from === 0) {
            pos = [
              start_pos[0] + (randInt(5) - 2) / 2,
              start_pos[1] + randInt(2),
            ];
          } else if (from === 1 || from === 3) {
            pos = [
              start_pos[0],
              start_pos[1] - 2 + randInt(5),
            ];
          } else {
            pos = [
              start_pos[0] + (randInt(3) - 1)/2,
              start_pos[1] - randInt(2),
            ];
          }
          if (!used_pos[pos.join(',')] || --tries < 0) {
            floater.pos = pos;
            break;
          }
        } while (true);
      }
    }

    if (elapsed < BLINK_TIME && floater.style !== 'miss') {
      blink = min(blink, elapsed / BLINK_TIME);
    }
    let float = 0.5 + 0.5 * easeOut(min(elapsed / 250, 1), 2);
    let floaty = easeOut(elapsed / (FLOATER_TIME + FLOATER_FADE), 2) * 10;
    let posx = VIEWPORT_X0 + (floater.pos[0] + 0.5) * DAMAGE_GRID_CELL_W;
    let posy = VIEWPORT_Y0 + render_height - (floater.pos[1] + 0.5) * DAMAGE_HEIGHT;
    let damage_height = (floater.style === 'miss' || floater.style === 'whiff' ? 0.667 : 1) * DAMAGE_HEIGHT;
    let font_style = floater.style === 'miss' || floater.style === 'whiff' ?
      style_incoming_miss : style_incoming_damage;
    font.drawSizedAligned(fontStyleAlpha(font_style, alpha),
      posx - 400,
      posy + floaty, Z.FLOATERS,
      damage_height * float, ALIGN.HVCENTER | ALIGN.HWRAP,
      800, 0, floater.msg);
  }
  if (blink < 1) {
    let v = easeOut(blink, 2);
    v4set(color_temp, 1, 0, 0, 0.5 * (1 - v));
    drawRect2({
      x: VIEWPORT_X0,
      y: VIEWPORT_Y0,
      w: render_width,
      h: render_height,
      z: Z.UI - 5,
      color: color_temp,
    });
    screen_shake = 1 - v;
  }
}

let attack_surges: {
  delta: Vec3;
  start: number;
}[] = [];
export function attackSurgeAdd(dx: number, dy: number, strength: number): void {
  let delta = vec3(dx, dy, 0);
  v3iNormalize(delta);
  v3iScale(delta, strength);
  attack_surges.push({
    delta,
    start: engine.frame_timestamp,
  });
}

const ATTACK_TIME = 250;
const ATTACK_IN_PORTION = 0.3;
let attack_camera_offs = vec3();
function calcAttackCameraOffs(): Vec3 {
  if (autoResetSkippedFrames('attack_surges')) {
    attack_surges.length = 0;
  }
  let now = engine.frame_timestamp;
  v3set(attack_camera_offs, 0, 0, 0);
  for (let ii = attack_surges.length - 1; ii >= 0; --ii) {
    let surge = attack_surges[ii];
    let t = now - surge.start;
    if (t >= ATTACK_TIME) {
      ridx(attack_surges, ii);
      continue;
    }
    t /= ATTACK_TIME;
    if (t < ATTACK_IN_PORTION) {
      t /= ATTACK_IN_PORTION;
      t = easeOut(t, 2);
    } else {
      t = 1 - (t - ATTACK_IN_PORTION) / (1 - ATTACK_IN_PORTION);
      t = easeIn(t, 2);
    }
    v3iAddScale(attack_camera_offs, surge.delta, t * 0.22);
  }
  return attack_camera_offs;
}

const ENEMY_HP_BAR_W = render_width / 4;
const ENEMY_HP_BAR_X = VIEWPORT_X0 + (render_width - ENEMY_HP_BAR_W)/2;
const ENEMY_HP_BAR_Y = VIEWPORT_Y0 + 8;
const ENEMY_HP_BAR_H = HP_BAR_H * 0.75;
function drawEnemyStats(ent: Entity): void {
  let stats = ent.data.stats;
  if (!stats) {
    return;
  }
  let hp = ent.getData('stats.hp', 0);
  let hp_max = ent.getData('stats.hp_max', 0);
  let bar_h = ENEMY_HP_BAR_H;
  let show_text = true;
  drawHealthBar(ENEMY_HP_BAR_X, ENEMY_HP_BAR_Y, Z.UI, ENEMY_HP_BAR_W, bar_h,
    hp ? blend(`enemyhp${ent.id}`, hp) : 0, hp_max, show_text);
  if (ent.display_name) {
    font.drawSizedAligned(style_text, ENEMY_HP_BAR_X, ENEMY_HP_BAR_Y + bar_h, Z.UI,
      uiTextHeight(), ALIGN.HVCENTERFIT,
      ENEMY_HP_BAR_W, bar_h, ent.display_name);
  }
}

function doEngagedEnemy(): void {
  let game_state = crawlerGameState();
  let level = game_state.level;
  if (
    !level ||
    crawlerController().controllerIsAnimating(0.75) ||
    controller.transitioning_floor
  ) {
    return;
  }
  let target_ent = crawlerEntInFront<Entity>();
  if (target_ent && myEnt().isAlive()) {
    drawEnemyStats(target_ent);
  }
}

// TODO: move into crawler_play?
const MSG_STEP_DELAY = 200; // set to non-zero to delay multiple floaters added at the same time
export function addFloater(
  ent_id: EntityID,
  message: string | null,
  anim?: string,
  blink_good?: boolean,
  size_mult?: number
): void {
  let ent = crawlerEntityManager().getEnt(ent_id);
  if (ent) {
    if (message) {
      if (!ent.floaters) {
        ent.floaters = [];
      }
      let start = engine.frame_timestamp;
      let yoffs = 0;
      if (ent.floaters.length) {
        let last_start = ent.floaters[ent.floaters.length - 1].start;
        if (last_start >= start) {
          // happened on this frame, or was delayed until after it
          start = max(start, ent.floaters[ent.floaters.length - 1].start + MSG_STEP_DELAY);
          yoffs = ent.floaters.length;
        }
      }
      ent.floaters.push({
        start,
        msg: message,
        blink_good,
        yoffs,
        size_mult,
        xoffs: random() * 2 - 1,
      });
    }
    if (ent.triggerAnimation && anim) {
      ent.triggerAnimation(anim);
    }
  }
}

export function autosave(): void {
  if (engine.defines.NOAUTOSAVE) {
    if (engine.DEBUG) {
      statusPush('Skipped auto-save.').fade();
    }
    return;
  }
  crawlerSaveGame('auto');
  if (engine.DEBUG) {
    statusPush('Auto-saved.').fade();
  }
}

export function attackPlayer(source: Entity, target: Entity, style: string, message: string): void {
  assert.equal(myEnt(), target);
  let dx = source.data.pos[0] - target.data.pos[0];
  let dy = source.data.pos[1] - target.data.pos[1];
  let abs_angle = round(1 - atan2(dx, dy) / (PI/2));
  let rot = dirMod(-abs_angle + crawlerController().getEffRot() + 8);
  incoming_damage.push({
    start: engine.frame_timestamp,
    msg: message,
    from: rot,
    style,
  });

  let dss = (source as unknown as EntityDrawableSprite).drawable_sprite_state;
  dss.surge_at = engine.frame_timestamp;
  dss.surge_time = 250;
}

function bumpEntityCallback(target_ent: Entity): void {
  let me = myEnt();
  if (target_ent && target_ent.isAlive() && target_ent.isEnemy() && me.isAlive()) {
    addFloater(target_ent.id, 'POW!', '');
    attackSurgeAdd(target_ent.data.pos[0] - me.data.pos[0], target_ent.data.pos[1] - me.data.pos[1], 1);
    crawlerTurnBasedScheduleStep(250, 'attack');
  }
}

const MOVE_BUTTONS_X0 = MINIMAP_X;
const MOVE_BUTTONS_Y0 = 179;


function useNoText(): boolean {
  return Boolean(inputTouchMode() || inputPadMode());
}

function checkForAutoEvict(): void {
  let pos = controller.getEffPos();
  let game_state = crawlerGameState();
  let { level } = game_state;
  if (!level) {
    return;
  }
  let cur_cell = level.getCell(pos[0], pos[1]);
  if (!cur_cell || !cur_cell.desc.auto_evict) {
    return;
  }
  if (controller.forceMoveBackwards()) {
    return;
  }
  for (let dir = 0 as DirType; dir < 4; ++dir) {
    if (!(level.wallsBlock(pos, dir, crawlerScriptAPI()) & BLOCK_MOVE)) {
      controller.forceMove(dir);
      return;
    }
  }
  assert(false, 'on an auto_evict, but nowhere to go!');
}

function playCrawl(): void {
  profilerStartFunc();

  if (!controller.canRun()) {
    return profilerStopFunc();
  }

  let me = myEnt();
  const is_dead = !me.isAlive();
  // if (!controller.hasMoveBlocker() && is_dead) {
  //   controller.setMoveBlocker(moveBlockDead);
  // }
  if (!uiActionCurrent() && !dialogActive() && is_dead) {
    deadOpen();
  }

  let down = {
    menu: 0,
  };
  type ValidKeys = keyof typeof down;
  let up_edge: Record<ValidKeys, number> = {
    menu: 0,
  };
  let did_up_edge = false;

  let dt = getScaledFrameDt();

  if ((dialogMoveLocked() || uiActionCurrent()) && mapViewActive()) {
    mapViewSetActive(false);
  }
  const frame_map_view = mapViewActive();

  spotSetNavtype(uiActionCurrent()?.spot_simple_nav ?
    SPOT_NAVTYPE_SIMPLE : SPOT_NAVTYPE_EXTENDED);

  const is_fullscreen_ui = uiActionCurrent()?.is_fullscreen_ui;
  let dialog_viewport = {
    ...DIALOG_RECT,
    z: Z.STATUS,
    pad_top: 2,
    pad_bottom: 4,
    pad_bottom_with_buttons: 4,
    pad_lr: 4,
  };
  if (is_fullscreen_ui || frame_map_view) {
    dialog_viewport.x = 0;
    dialog_viewport.w = game_width;
    dialog_viewport.y = 0;
    dialog_viewport.h = game_height - 3;
    dialog_viewport.z = Z.MODAL + 100;
  }
  dialogRun(dt, dialog_viewport, false);

  const build_mode = buildModeActive();
  let locked_dialog = dialogMoveLocked();
  const overlay_menu_up = uiActionCurrent()?.is_overlay_menu || false;
  let minimap_display_h = build_mode ? MOVE_BUTTON_W : MINIMAP_H;
  let show_compass = !build_mode && DO_COMPASS;
  let compass_h = show_compass ? 11 : 0;

  if (build_mode && !controller.ignoreGameplay()) {
    let build_y = MINIMAP_Y + minimap_display_h + 2;
    crawlerBuildModeUI({
      x: MINIMAP_X,
      y: build_y,
      w: game_width - MINIMAP_X - 2,
      h: MOVE_BUTTONS_Y0 - build_y - 2,
      map_view: frame_map_view,
    });
  }

  if (engine.DEBUG) {
    texturesDelayStreamingPostLoad();
  }

  let button_x0: number;
  let button_y0: number;

  let disabled = controller.hasMoveBlocker() || locked_dialog;

  function crawlerButton(
    rx: number, ry: number,
    frame: number,
    // label_key: TextKey,
    key: ValidKeys,
    actions: ActionKey[],
    toggled_down?: boolean,
    tooltip?: string,
    double_bind?: [ActionKey, ActionKey],
  ): void {
    let z = Z.UI;
    let no_visible_ui = frame_map_view;
    let my_disabled = disabled;
    if (key === 'menu') {
      // always show this button
      no_visible_ui = false;
      if (frame_map_view) {
        z = Z.MAP + 1;
      } else if (pauseMenuActive()) {
        z = Z.MODAL + 1;
      } else {
        z = Z.MENUBUTTON;
      }
      if ((overlay_menu_up || is_fullscreen_ui) && !toggled_down) {
        my_disabled = true;
        no_visible_ui = true;
      }
    } else {
      if (overlay_menu_up && toggled_down) {
        no_visible_ui = true;
      } else {
        my_disabled = my_disabled || overlay_menu_up;
      }
    }

    let xx = button_x0 + (MOVE_BUTTON_W + MOVE_BUTTON_XPAD) * rx;
    let yy = button_y0 + (MOVE_BUTTON_H + MOVE_BUTTON_YPAD) * ry;
    // font.draw({
    //   style: style_text,
    //   x: button_x0 + (BUTTON_W + 2) * rx,
    //   y: button_y0 + (BUTTON_H + 2) * ry,
    //   z: z + 1,
    //   w: BUTTON_W, h: BUTTON_H,
    //   align: ALIGN.HVCENTERFIT | ALIGN.HWRAP,
    //   text: label,
    // });
    let ret = crawlerOnScreenButton({
      x: xx,
      y: yy,
      z,
      w: MOVE_BUTTON_W, h: MOVE_BUTTON_H,
      frame,
      actions,
      no_visible_ui,
      do_up_edge: true,
      disabled: my_disabled,
      button_sprites: useNoText() ?
        toggled_down ? button_sprites_notext_down : button_sprites_notext :
        toggled_down ? button_sprites_down : button_sprites,
      is_movement: false,
      show_hotkeys: false,
      key,
    });
    // down_edge[key] += ret.down_edge;
    down[key] += ret.down;
    if (ret.up_edge && !did_up_edge) {
      did_up_edge = true;
      up_edge[key] += ret.up_edge;
    }
  }


  // Escape / open/close menu button - *before* pauseMenu()
  button_x0 = 317;
  button_y0 = 3;
  let menu_up = frame_map_view || build_mode || overlay_menu_up;
  let menu_actions: ActionKey[] = ['menu'];
  if (menu_up) {
    menu_actions.push('cancel');
  }
  crawlerButton(0, 0, menu_up ? 10 : 6,
    'menu', menu_actions, pauseMenuActive());
  // if (!build_mode) {
  //   crawlerButton(0, 1, 7, 'inv', [KEYS.I], [PAD.Y], inventory_up);
  //   if (up_edge.inv) {
  //     inventory_up = !inventory_up;
  //   }
  // }

  uiActionTick(dt);

  // Note: moved earlier so player motion doesn't interrupt it
  if (!frame_map_view) {
    if (!build_mode) {
      // Do game UI/stats here
      drawStatsOverViewport();
      doEngagedEnemy();
      // crawlerButton(2, 0, inventory_frame, 'inventory', ['inv']);
    }
    // Do modal UIs here
  } else {
    if (inputClick({ button: 2 })) {
      mapViewToggle();
    }
  }

  button_x0 = MOVE_BUTTONS_X0;
  button_y0 = MOVE_BUTTONS_Y0;

  // Check for intentional events
  // if (!build_mode) {
  //   crawlerButton(2, -3, 7, 'inventory', [KEYS.I], [PAD.X], inventory_up);
  // }
  //
  // if (up_edge.inventory) {
  //   if (cur_action) {
  //     uiActionClear();
  //   } else {
  //     inventoryOpen();
  //   }
  // }

  if (!locked_dialog && !controller.controllerIsAnimating(1) && !menu_up && !controller.hasMoveBlocker()) {
    checkForAutoEvict();
  }

  profilerStart('doPlayerMotion');
  controller.doPlayerMotion({
    dt,
    button_x0: MOVE_BUTTONS_X0,
    button_y0: MOVE_BUTTONS_Y0,
    no_visible_ui: frame_map_view || build_mode || !DO_MOVEMENT_BUTTONS,
    button_w: MOVE_BUTTON_W,
    button_sprites: useNoText() ? button_sprites_notext : button_sprites,
    disable_move: overlay_menu_up,
    disable_player_impulse: Boolean(locked_dialog),
    show_buttons: !locked_dialog,
    do_debug_move: engine.defines.LEVEL_GEN || build_mode,
    show_debug: settings.show_fps ? { x: VIEWPORT_X0, y: VIEWPORT_Y0 + (build_mode ? 3 : 0) } : null,
    show_hotkeys: false,
    but_allow_rotate: false,
  });
  profilerStop();

  button_x0 = MOVE_BUTTONS_X0;
  button_y0 = MOVE_BUTTONS_Y0;

  let build_mode_allowed = engine.DEBUG || chatUI().getAccessObj().access?.sysadmin;
  if (build_mode_allowed) {
    if (actionEdge('build_mode')) {
      if (!netSubs().loggedIn()) {
        modalDialog({
          text: 'Cannot enter build mode - not logged in',
          buttons: { ok: null },
        });
      } else if (!build_mode_allowed) {
        modalDialog({
          text: 'Cannot enter build mode - access denied',
          buttons: { ok: null },
        });
      } else {
        crawlerBuildModeActivate(!build_mode);
        if (crawlerCommWant()) {
          return profilerStopFunc();
        }
        uiActionClear();
      }
    }
  }

  if (up_edge.menu) {
    if (menu_up) {
      if (build_mode && mapViewActive()) {
        mapViewSetActive(false);
        // but stay in build mode
      } else if (build_mode) {
        crawlerBuildModeActivate(false);
      } else if (uiActionCurrent()?.esc_cancels) {
        uiActionClear();
      } else {
        // close everything
        mapViewSetActive(false);
        // inventory_up = false;
      }
      if (pauseMenuActive()) {
        uiActionClear();
      }
    } else {
      pauseMenuOpen();
    }
  }

  if (!overlay_menu_up && actionEdge('map')) {
    playSound('button_click');
    mapViewToggle();
  }
  let game_state = crawlerGameState();
  let script_api = crawlerScriptAPI();
  if (frame_map_view) {
    if (engine.defines.LEVEL_GEN) {
      if (levelGenTest(game_state)) {
        controller.initPosFromLevelDebug();
      }
    }
    crawlerMapViewDraw({
      game_state,
      x: 0,
      y: 0,
      w: game_width,
      h: game_height,
      step_size: FULLMAP_STEP_SIZE,
      tile_size: FULLMAP_TILE_SIZE,
      compass_x: floor((game_width - MINIMAP_W)/2),
      compass_y: 2,
      compass_w: 0,
      compass_h: 0, // note: compass ignored, compass_h = 0
      z: Z.MAP,
      level_gen_test: engine.defines.LEVEL_GEN,
      script_api,
      button_disabled: overlay_menu_up,
    });
  } else {
    crawlerMapViewDraw({
      game_state,
      x: MINIMAP_X,
      y: MINIMAP_Y,
      w: MINIMAP_W,
      h: minimap_display_h,
      step_size: MINIMAP_STEP_SIZE,
      tile_size: MINIMAP_TILE_SIZE,
      compass_x: COMPASS_X,
      compass_y: COMPASS_Y,
      compass_w: 0,
      compass_h,
      z: Z.MAP,
      level_gen_test: false,
      script_api,
      button_disabled: overlay_menu_up,
    });
  }

  statusTick({
    ...dialog_viewport,
    z: overlay_menu_up ? Z.MODAL + 100 : Z.STATUS,
  });

  profilerStopFunc();
}

let last_tex_load_count = 0;

export function play(dt: number): void {
  profilerStartFunc();
  let game_state = crawlerGameState();
  if (crawlerCommWant()) {
    // Must have been disconnected?
    crawlerCommStart();
    return profilerStopFunc();
  }
  profilerStart('top');

  if (engine.DEBUG) {
    let tex_load_count = textureLoadCount();
    if (tex_load_count || last_tex_load_count) {
      let stat = statusSet('texload', `${tex_load_count} textures loading...`);
      if (!tex_load_count) {
        stat.fade();
      }
    }
    last_tex_load_count = tex_load_count;
  }

  screen_shake = 0;

  let overlay_menu_up = Boolean(uiActionCurrent()?.is_overlay_menu || dialogMoveLocked());
  // const is_fullscreen_ui = uiActionCurrent()?.is_fullscreen_ui;

  musicSet(game_state.level?.props.music as string || null); // || 'default_music'
  crawlerPlayTopOfFrame(overlay_menu_up, false);
  if (mapViewActive()) {
    spotSuppressPad();
  }

  profilerStopStart('mid');

  if (keyDownEdge(KEYS.F)) {
    settingsSet('filter', 1 - settings.filter);
  }
  if (keyDownEdge(KEYS.G)) {
    const types = ['instant', 'instantblend', 'queued', 'queued2'];
    let type_idx = types.indexOf(controller.getControllerType());
    type_idx = (type_idx + (shiftDown() ? -1 : 1) + types.length) % types.length;
    controller.setControllerType(types[type_idx]);
    statusPush(`Controller: ${types[type_idx]}`);
  }

  profilerStopStart('playCrawl');
  playCrawl();

  profilerStopStart('render');
  if (0) {
    let shear = clamp(mousePos()[0]/game_width* 2 - 1, -1, 1);
    renderViewportShear(shear);
    font.draw({
      x: 100, y: 100,
      z: 1000,
      text: `${shear}`,
    });
  } else {
    renderViewportShear(-0.2); // Game preference
  }

  renderSet3DOffset(calcAttackCameraOffs());
  renderSetScreenShake(screen_shake);
  crawlerPrepAndRenderFrame({
    is_last_viewport: true,
    is_main_viewport: true,
  });

  if (!buildModeActive() && game_state.floor_id >= 0 && !CRAWLER_TURN_BASED) {
    let script_api = crawlerScriptAPI();
    script_api.is_visited = true; // Always visited for AI
    aiDoFloor({
      floor_id: game_state.floor_id,
      game_state,
      entity_manager: entityManager(),
      defines: engine.defines,
      ai_pause: Boolean(settings.ai_pause || engine.defines.LEVEL_GEN || overlay_menu_up),
      script_api,
      distance_limit: Infinity,
      payload: {
        reason: 'realtime',
      },
    });
  }

  crawlerPlayBottomOfFrame();

  profilerStop();
  profilerStopFunc();
}

function onPlayerMove(old_pos: Vec2, new_pos: Vec2): void {
  if (buildModeActive()) {
    return;
  }
  // let game_state = crawlerGameState();
  // aiOnPlayerMoved(game_state, myEnt(), old_pos, new_pos,
  //   settings.ai_pause || engine.defines.LEVEL_GEN, script_api);
  let level = crawlerGameState().level;
  // let cell = level?.getCell(new_pos[0], new_pos[1]);
  // let target_is_event = cell && cell.props && cell.props.noai;
  let cell = level?.getCell(old_pos[0], old_pos[1]);
  let source_is_autoevict = cell && cell.desc.auto_evict;

  if (source_is_autoevict) {
    // no AI ticking, etc
  } else {
    crawlerTurnBasedMovePreStart();
  }
}

function onInitPos(): void {
  // autoAttackCancel();
}

function playInitShared(online: boolean): void {
  controller = crawlerController();

  // controller.setOnTurnStart(onTurnStart);
  controller.setOnPlayerMove(onPlayerMove);
  controller.setOnInitPos(onInitPos);

  uiActionClear();
}


function playOfflineLoading(): void {
  // TODO
}

function playInitOffline(): void {
  playInitShared(false);
}

function playInitEarly(room: ClientChannelWorker): void {
  // let room_public_data = room.getChannelData('public') as { seed: string };
  // game_state.setSeed(room_public_data.seed);

  playInitShared(true);
}

export function restartFromLastSave(): void {
  crawlerPlayWantMode('recent');
  crawlerPlayInitOffline();
}

settingsRegister({
  ai_pause: {
    access_show: CRAWLER_IS_ONLINE ? ['sysadmin'] : undefined,
    default_value: 0,
    type: cmd_parse.TYPE_INT,
    range: [0, 1],
  },
  depixel: {
    is_toggle: true,
    default_value: 0,
    type: cmd_parse.TYPE_INT,
    range: [0, 1],
    on_change: function (is_startup: boolean): void {
      if (!is_startup) {
        applyAtlasSwaps(); // eslint-disable-line @typescript-eslint/no-use-before-define
      }
    },
  },
});

cmd_parse.register({
  cmd: 'save',
  help: 'Immediately trigger an auto-save',
  func: function (str, resp_func) {
    crawlerSaveGame('auto');
    if (engine.DEBUG) {
      statusPush('Auto-saved.').fade();
    }
    resp_func();
  },
});

function applyAtlasSwaps(): void {
  let suffix = settings.depixel ? '-depixel' : '';
  [
    'demo',
    'utumno',
  ].forEach(function (base_name) {
    autoAtlasSwap(base_name, `${base_name}${suffix}`);
  });
}

function levelSolid(level: CrawlerLevel, x: number, y: number): boolean {
  return !level.getCell(x, y)?.desc.open_move;
}

function posIsEmpty(x: number, y: number): boolean {
  let game_state = crawlerGameState();
  let level = game_state.level!;
  if (levelSolid(level, x, y)) {
    return false;
  }
  if (entitiesAt([x, y], game_state.floor_id, true).length) {
    return false;
  }
  let cell = level.getCell(x, y);
  assert(cell);
  if (cell.events) {
    for (let ii = 0; ii < cell.events.length; ++ii) {
      // let event = cell.events[ii];
      // if (event.id === 'teleporter' || event.id === 'shop') {
      //   return false;
      // }
    }
  }
  return true;
}

function findEmptyPos(): JSVec2 {
  let level = crawlerGameState().level!;
  let retries = 0;
  while (true) {
    let x = floor(random() * level.w);
    let y = floor(random() * level.h);
    if (posIsEmpty(x, y)) {
      return [x, y];
    }
    ++retries;
    assert(retries < 10000);
  }
}

function relocate(): void {
  let pos = findEmptyPos();
  crawlerController().teleport(pos);
}


function initLevel(cem: ClientEntityManagerInterface<Entity>, floor_id: number, level: CrawlerLevel): void {
  applyAtlasSwaps();
  if (buildModeActive()) {
    return;
  }

  let me = myEnt();
  assert.equal(me.data.floor, floor_id);

  if (!level.getCell(me.data.pos[0], me.data.pos[1])?.desc.open_move) {
    // presumably loaded an old save game and there's now a solid cell here
    let oldx = me.data.pos[0];
    let oldy = me.data.pos[1];
    relocate();
    entityManager().actionListFlush();
    assert(oldx !== me.data.pos[0] || oldy !== me.data.pos[1]);
  }

  if (CRAWLER_EVICT_OVERLAPPING_ENTS) {
    // teleport entities overlapping me to a random nearby location (happens
    // during normal gameplay when entering on a different ladder)
    let ents = entitiesAt(me.data.pos, floor_id, true);
    ents.forEach((ent) => {
      if (ent === me) {
        return;
      }
      if (!ent.is_enemy) {
        return;
      }
      // teleport away nearby
      // find empty spot
      let pos = ent.data.pos;
      for (let ii = 1; ii < 1000; ++ii) {
        let delta = spiralPos(ii);
        let new_pos: JSVec3 = [pos[0] + delta[0], pos[1] + delta[1], pos[2]];
        let cell = level.getCell(new_pos[0], new_pos[1]);
        if (cell && cell.desc.open_move) {
          if (entitiesAt(new_pos, floor_id, true).length) {
            continue;
          }
          ent.moveTo(new_pos);
          return;
        }
      }
      assert(false); // no place to send them?!
    });
  }
  dialogReset();
}

function playActionsInit(): void {
  bindLayerRegister('non_user_bind', 20);

  actionRegister('menu');
  actionBindKB('ESC', 'menu');
  actionBindPad('START', 'menu');

  actionRegister('wait');
  // actionBindKB('Z', 'wait');
  // actionBindPad('B', 'wait');

  actionRegister('map');
  actionBindKB('M', 'map');
  actionBindKB('X', 'map');
  actionBindPad('BACK', 'map');

  if (engine.DEBUG) {
    bindKB({
      key: 'F3',
      action: 'cmd',
      cmd: 'fps',
      layer: 'non_user_bind',
    });
  }

  actionRegister('build_mode');
  actionBindKB('B', 'build_mode', 0, 'non_user_bind');
}

function musicDimmer(): number {
  let dim_music = uiActionCurrent()?.dim_music;
  if (typeof dim_music !== 'number' && uiActionCurrent()?.is_fullscreen_ui) {
    dim_music = 0.7;
  }
  return dim_music || 0;
}

export function playStartup(): void {
  font = uiGetFont();
  crawlerScriptAPIDummyServer(true); // No script API running on server
  crawlerPlayStartup({
    // on_broadcast: onBroadcast,
    play_init_online: playInitEarly,
    play_init_offline: playInitOffline,
    turn_based_step: CRAWLER_TURN_BASED ? aiStep : undefined,
    offline_data: {
      new_player_data: {
        type: 'player',
        pos: [0, 0, 0],
        floor: 0,
        stats: { hp: 10, hp_max: 10 },
      },
      loading_state: playOfflineLoading,
    },
    play_state: play,
    on_init_level_offline: initLevel,
    on_init_level_online: initLevel,
    default_vstyle: 'demo',
    allow_offline_console: engine.DEBUG,
    chat_ui_param: {
      x: 3,
      y_bottom: game_height,
      border: 2,
      scroll_grow: 2,
      cuddly_scroll: true,
    },
    chat_ui_param_build_mode: {
      x: 3,
      y_bottom: game_height,
      border: 2,
      scroll_grow: 2,
      cuddly_scroll: true,
    },
    chat_as_message_log: false,
    do_repeat_hasher: CRAWLER_TURN_BASED,
  });
  crawlerEntityClientStartupEarly();
  let ent_factory = crawlerEntFactory<Entity>();
  aiTraitsClientStartup();
  gameEntityTraitsCommonStartup(ent_factory);
  crawlerEntityTraitsClientStartup({
    name: 'EntityClient',
    Ctor: entityClientConstructor(),
  });
  crawlerRenderEntitiesStartup({
    font
  });
  crawlerRenderViewportSet({
    x: VIEWPORT_X0,
    y: VIEWPORT_Y0,
    w: render_width,
    h: render_height,
  });
  crawlerControllerTouchHotzonesAuto();
  // crawlerRenderSetUIClearColor(dawnbringer.colors[14]);

  musicStartup({
    dimmer: musicDimmer,
    base_volume: 0.3, // moraff
  });

  let button_param = {
    filter_min: gl.NEAREST,
    filter_mag: gl.NEAREST,
    ws: [26, 26, 26],
    hs: [26, 26, 26, 26],
  };
  button_sprites = {
    regular: spriteCreate({
      name: 'crawler_buttons/buttons',
      ...button_param,
    }),
    down: spriteCreate({
      name: 'crawler_buttons/buttons_down',
      ...button_param,
    }),
    rollover: spriteCreate({
      name: 'crawler_buttons/buttons_rollover',
      ...button_param,
    }),
    disabled: spriteCreate({
      name: 'crawler_buttons/buttons_disabled',
      ...button_param,
    }),
  };
  button_sprites_down = {
    regular: button_sprites.down,
    down: button_sprites.regular,
    rollover: button_sprites.rollover,
    disabled: button_sprites.disabled,
  };
  button_sprites_notext = {
    regular: spriteCreate({
      name: 'crawler_buttons/buttons_notext',
      ...button_param,
    }),
    down: spriteCreate({
      name: 'crawler_buttons/buttons_notext_down',
      ...button_param,
    }),
    rollover: spriteCreate({
      name: 'crawler_buttons/buttons_notext_rollover',
      ...button_param,
    }),
    disabled: spriteCreate({
      name: 'crawler_buttons/buttons_notext_disabled',
      ...button_param,
    }),
  };
  button_sprites_notext_down = {
    regular: button_sprites_notext.down,
    down: button_sprites_notext.regular,
    rollover: button_sprites_notext.rollover,
    disabled: button_sprites_notext.disabled,
  };

  let bar_param = {
    filter_min: gl.NEAREST,
    filter_mag: gl.NEAREST,
    ws: [2, 4, 2],
    hs: [2, 4, 2],
  };
  let healthbar_bg = spriteCreate({
    name: 'crawler_healthbar_bg',
    ...bar_param,
  });
  bar_sprites = {
    healthbar: {
      bg: healthbar_bg,
      hp: spriteCreate({
        name: 'crawler_healthbar_hp',
        ...bar_param,
      }),
      empty: spriteCreate({
        name: 'crawler_healthbar_empty',
        ...bar_param,
      }),
    },
  };

  controllerOnBumpEntity(bumpEntityCallback);

  renderAppStartup();
  dialogStartup({
    font,
    // text_style_cb: dialogTextStyle,
    name_render_cb: dialogNameRender,
  });
  crawlerLoadData(webFSAPI());
  crawlerMapViewStartup({
    allow_pathfind: true,
    // color_rollover: dawnbringer.colors[8],
    build_mode_entity_icons: {},
    // style_map_name: fontStyle(...)
    compass_border_w: 6,
  });

  markdownSetColorStyle('hotkey', style_hotkey);

  applyAtlasSwaps();

  // pre-load
  autoAtlas('map', 'def');

  playActionsInit();
}
