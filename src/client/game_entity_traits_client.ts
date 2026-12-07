import { TraitFactory } from 'glov/common/trait_factory';
import { DataObject } from 'glov/common/types';

import type { HunterOpts, HunterState } from '../client/ai';
import type { DrawableOpts, DrawableSpriteOpts, DrawableSpriteState } from '../client/crawler_render_entities';
import type { EntityClient } from './entity_game_client';

// type Entity = EntityClient;

export function gameEntityTraitsClientStartup(
  ent_factory: TraitFactory<EntityClient, DataObject>
): void {
  ent_factory.extendTrait<HunterOpts, HunterState>('hunter', {
    default_opts: {
      radius: 5,
      see_through_walls: true,
      player_blocks: true,
    },
  });
  ent_factory.extendTrait<DrawableOpts>('drawable', {
    default_opts: {
      // lod_bias: [0,0],
      // biasL: [-0.2,0.45],
      // biasF: [-0.25,0],
      // biasR: [-0.2,0.45],
      // biasIn: [0, 0, 0],
    },
  });

  ent_factory.extendTrait<DrawableSpriteOpts, DrawableSpriteState>('drawable_sprite', {
    default_opts: {
      hflip_random: true,
    },
  });
}
