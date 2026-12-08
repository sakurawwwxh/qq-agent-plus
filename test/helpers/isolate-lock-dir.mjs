// 单元测试隔离：并行测试文件共用同一个 TMPDIR 时，dataDirLockDir() 会默认落到
// <TMPDIR>/locks，所有文件抢同一个 .instance-id / 恢复交接锁，造成与业务无关的
// 偶发 E_INSTANCE_LOCKED。按测试文件路径给每个 worker 一个独立锁目录。
// 子进程会继承这个环境变量，所以跨进程锁用例仍然共享同一把锁。
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

if (!process.env.QQ_AGENT_LOCK_DIR) {
  const owner = path.resolve(String(process.argv[1] || 'unknown'));
  const digest = crypto.createHash('sha1').update(owner).digest('hex').slice(0, 12);
  process.env.QQ_AGENT_LOCK_DIR = path.join(os.tmpdir(), `qq-test-locks-${digest}`);
}
