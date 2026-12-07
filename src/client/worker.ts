
const worker = require('glov/client/worker_thread');

worker.addHandler('test', function () {
  console.log('Worker Test!');
});
