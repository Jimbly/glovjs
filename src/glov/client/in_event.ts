// Portions Copyright 2019 Jimb Esser (https://github.com/Jimbly/)
// Released under MIT License: https://opensource.org/licenses/MIT

// System for registering callbacks to run in event handlers on the next frame
// Used to get around restrictions on APIs like pointer lock, fullscreen, or
// screen orientation.

import assert from 'assert';
import { unreachable } from 'glov/common/verify';
import { Box } from './geom_types';

export type InEventTypeKey = 'keydown' | 'keyup';
export type InEventTypeMouse = 'mouseup' | 'mousedown';
export type InEventEventKey = {
  code: number;
  mod: number;
};
export type InEventEventMouse = {
  x: number;
  y: number;
  button?: number;
};
export type InEventEvent = Partial<InEventEventKey & InEventEventMouse>;
export type InEventType = InEventTypeKey | InEventTypeMouse;
export type InEventCB = (type: InEventType, event: InEventEvent) => void;
export type ButtonBox = Box & { button: number };

let cbs: Partial<{
  keydown: InEventCB[];
  keyup: InEventCB[];
  mouseup: [ButtonBox, InEventCB][];
  mousedown: [ButtonBox, InEventCB][];
}> = {};
export function inEventTopOfFrame(): void {
  cbs = {};
}

function isKeyEvent(event_or_box: InEventEventKey | ButtonBox): event_or_box is InEventEventKey {
  return Boolean((event_or_box as InEventEventKey).code);
}

const MOD_SHIFT = 16;

export function inEventOn(type: InEventTypeKey, code: InEventEventKey, cb: InEventCB): void;
export function inEventOn(type: InEventTypeMouse, box: ButtonBox, cb: InEventCB): void;
export function inEventOn(type: InEventType, event_or_box: InEventEventKey | ButtonBox, cb: InEventCB): void {
  if (!cbs[type]) {
    cbs[type] = [];
  }
  if (type === 'keydown' || type === 'keyup') {
    assert(isKeyEvent(event_or_box));
    let idx = (event_or_box.mod << MOD_SHIFT) | event_or_box.code;
    cbs[type]![idx] = cb;
  } else {
    assert(!isKeyEvent(event_or_box));
    cbs[type]!.push([event_or_box, cb]);
  }
}

export function inEventHandle(type: InEventTypeKey, event: InEventEventKey): void;
export function inEventHandle(type: InEventTypeMouse, event: InEventEventMouse): void;
export function inEventHandle(type: InEventType, event: InEventEvent): void {
  if (!cbs[type]) {
    return;
  }
  switch (type) {
    case 'keydown':
    case 'keyup': {
      let list = cbs[type];
      let idx = (event.mod! << MOD_SHIFT) | event.code!;
      if (list[idx]) {
        list[idx](type, event);
      }
    } break;
    case 'mouseup':
    case 'mousedown': {
      let list = cbs[type];
      let x = event.x!;
      let y = event.y!;
      let button = event.button || 0;
      for (let ii = 0; ii < list.length; ++ii) {
        let elem = list[ii];
        let pos = elem[0];
        if (x >= pos.x && x < pos.x + pos.w &&
          y >= pos.y && y < pos.y + pos.h &&
          (pos.button < 0 || pos.button === button)
        ) {
          elem[1](type, event);
          break;
        }
      }
    } break;
    default:
      unreachable(type);
  }
}
