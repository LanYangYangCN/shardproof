#!/usr/bin/env node
// bin 入口。必须被测试覆盖（否则「测试全绿」可能只是没跑到入口）。
//
// 两处细节：
//   · 用 process.exitCode 而不是 process.exit()：管道场景下 exit() 会丢掉未 flush 的 stdout
//   · 必须挂 EPIPE 处理器：`shardproof analyze | head -5` 会触发 EPIPE，
//     不处理就是一条未捕获异常（而且输出越小越测不出来）

import { main } from '../src/cli.mjs';

process.stdout.on('error', (err) => {
  if (err && err.code === 'EPIPE') process.exit(0);
  throw err;
});

try {
  process.exitCode = main(process.argv.slice(2));
} catch (err) {
  process.stderr.write(`shardproof: ${err.message}\n`);
  process.exitCode = 2;
}
