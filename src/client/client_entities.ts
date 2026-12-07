import { ClientEntityManagerInterface } from 'glov/client/entity_manager_client';
import { gameEntityTraitsCommonStartup } from '../common/game_entity_traits_common';
import { aiTraitsClientStartup } from './ai';
import {
  crawlerEntFactory,
  crawlerEntityManager,
  crawlerEntityTraitsClientStartup,
  crawlerMyEnt,
  crawlerMyEntOptional,
} from './crawler_entity_client';
import {
  EntityClient,
  entityClientConstructor,
} from './entity_game_client';
import { gameEntityTraitsClientStartup } from './game_entity_traits_client';


type Entity = EntityClient;

export function entityManager(): ClientEntityManagerInterface<Entity> {
  return crawlerEntityManager() as unknown as ClientEntityManagerInterface<Entity>;
}

export function myEnt(): Entity {
  return crawlerMyEnt() as Entity;
}

export function myEntOptional(): Entity | undefined {
  return crawlerMyEntOptional() as Entity | undefined;
}

export function clientEntitiesStartup(): void {
  let ent_factory = crawlerEntFactory<Entity>();
  aiTraitsClientStartup();
  gameEntityTraitsCommonStartup(ent_factory);
  gameEntityTraitsClientStartup(ent_factory);
  crawlerEntityTraitsClientStartup({
    name: 'EntityClient',
    Ctor: entityClientConstructor(),
  });
}
