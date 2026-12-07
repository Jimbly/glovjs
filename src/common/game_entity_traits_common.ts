import { TraitFactory } from 'glov/common/trait_factory';
import { DataObject } from 'glov/common/types';
import { clone } from 'glov/common/util';

import type { EntityClient, StatsData } from '../client/entity_game_client';
// import type { EntityServer } from '../server/entity_game_server';


type Entity = EntityClient; // | EntityServer;

export function gameEntityTraitsCommonStartup(
  ent_factory: TraitFactory<EntityClient, DataObject> // | TraitFactory<EntityServer, DataObject>
): void {
  ent_factory.registerTrait<StatsData, undefined>('stats_default', {
    default_opts: {
      hp: 10,
      hp_max: 10,
    },
    alloc_state: function (opts: StatsData, ent: Entity) {
      // TODO: use a callback that doesn't actually need to allocate any state on the entity?
      if (!ent.data.stats) {
        const stats = ent.data.stats = clone(opts);
        stats.hp_max = stats.hp;
      }
      // fillInEnemyStats(ent);
      return undefined;
    }
  });
  ent_factory.extendTrait('enemy', {
    properties: {
      blocks_player: true,
    },
    alloc_state: function (opts: unknown, ent: Entity) {
      // fillInEnemyStats(ent);
    },
  });
}
