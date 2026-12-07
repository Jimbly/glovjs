import { setStoragePrefix } from 'glov/client/local_storage';

// This is run before requiring anything else that might load from local storage

let ls_key = 'crawler';
setStoragePrefix(ls_key);

import { platformRegister } from 'glov/common/platform';

platformRegister('discord', {
  devmode: 'off',
  reload: true,
  reload_updates: true,
  random_creation_name: true,
  exit: false,
});

platformRegister('itch', {
  devmode: 'off',
  reload: false,
  reload_updates: false,
  random_creation_name: true,
  exit: false,
});
