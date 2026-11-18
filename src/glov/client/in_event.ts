// Portions Copyright 2019 Jimb Esser (https://github.com/Jimbly/)
// Released under MIT License: https://opensource.org/licenses/MIT

// System for registering callbacks to run in event handlers on the next frame
// Used to get around restrictions on APIs like pointer lock, fullscreen, or
// screen orientation.

import assert from 'assert';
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

export function inEventOn(type: InEventTypeKey, code: number, cb: InEventCB): void;
export function inEventOn(type: InEventTypeMouse, pos: ButtonBox, cb: InEventCB): void;
export function inEventOn(type: InEventType, code_or_pos: number | ButtonBox, cb: InEventCB): void {
  if (!cbs[type]) {
    cbs[type] = [];
  }
  if (type === 'keydown' || type === 'keyup') {
    assert(typeof code_or_pos === 'number');
    cbs[type]![code_or_pos] = cb;
  } else {
    assert(typeof code_or_pos !== 'number');
    cbs[type]!.push([code_or_pos, cb]);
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
      if (list[event.code!]) {
        list[event.code!](type, event);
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
      assert(false);
  }
}
