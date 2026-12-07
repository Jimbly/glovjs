const gb = require('glov-build');
// const ldtk = require('./ldtk');
const nodeSDL = require('./sdl-build');
const yamlproc = require('./yamlproc.js');

module.exports = function (config) {
  config.extra_index.push({
    // example .zip for itch.io publishing
    name: 'itch',
    defines: {
      ...config.default_defines,
      PLATFORM: 'web',
    },
    zip: true,
  });

  // Spine support
  // Note: Runtime requires a Spine license to use in any product.
  config.client_fsdata.push(
    'client/spine/**.atlas',
    'client/spine/**.skel',
    'client/spine/**.json',
  );

  config.client_static.push('client_json:client/levels/*.json');

  gb.task({
    name: 'walldefs',
    input: ['client/walls/**/*.walldef'],
    ...yamlproc({ auto_color: true }),
  });
  //config.extra_client_tasks.push('walldefs');
  config.client_fsdata.push('walldefs:**');
  config.server_fsdata.push('walldefs:**');
  config.fsdata_embed.push('.walldef');

  gb.task({
    name: 'celldefs',
    input: ['client/cells/**/*.celldef'],
    ...yamlproc({ auto_color: true }),
  });
  //config.extra_client_tasks.push('celldefs');
  config.client_fsdata.push('celldefs:**');
  config.server_fsdata.push('celldefs:**');
  config.fsdata_embed.push('.celldef');

  gb.task({
    name: 'entdefs',
    input: ['client/entities/**/*.entdef'],
    ...yamlproc({ auto_color: true }),
  });
  //config.extra_client_tasks.push('entdefs');
  config.client_fsdata.push('entdefs:**');
  config.server_fsdata.push('entdefs:**');
  config.fsdata_embed.push('.entdef');

  gb.task({
    name: 'vstyles',
    input: ['client/vstyles/**/*.vstyle'],
    ...yamlproc({ auto_color: true }),
  });
  //config.extra_client_tasks.push('vstyles');
  config.client_fsdata.push('vstyles:**');
  config.server_fsdata.push('vstyles:**');
  config.fsdata_embed.push('.vstyle');

  config.extra_index = [{
    name: 'itch',
    defines: {
      ...config.default_defines,
      PLATFORM: 'itch',
    },
    zip: true,
    wrapper: 'itchlaunch.html',
  }];
  config.extra_client_html = ['client/itchlaunch.html'];

  config.autoatlas_input.push('client/atlases-autogen/**/*.png');
  config.autoatlas_input.push('client/atlases-autogen/**/*.yaml');
  config.client_png.push('!client/atlases-autogen/**');
  config.client_fsdata.push('client/atlases/ignored.json');
  // config.client_fsdata.push('ldtkproc:**');
  // config.fsdata_embed.push('.ldtkl');

  // SDL native app support
  nodeSDL(config, {
    exe_name: 'sdltest',
    company_name: 'Company Name',
    native_mappings: [
      ['node_modules/alphafix/prebuilds', 'native/alphafix'],
      ['node_modules/console-api/prebuilds', 'native/console-api'],
    ],
  });
};
