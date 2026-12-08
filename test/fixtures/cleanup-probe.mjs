// test-suite 清理语义探针：等外部测试创建完兄弟目录并写入 release 文件后退出。
// 不放在 test/*.test.mjs，避免被单元测试发现器单独执行。
import fs from 'node:fs';

const release = String(process.env.QQ_AGENT_TEST_SUITE_RELEASE || '');
const deadline = Date.now() + 15_000;
while (!release || !fs.existsSync(release)) {
  if (Date.now() > deadline) process.exit(3);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
}
