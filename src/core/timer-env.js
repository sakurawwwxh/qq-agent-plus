import fs from 'node:fs';
import path from 'node:path';

const CARRIED_KEYS = [
  'QQ_AGENT_DIR', 'QQ_AGENT_DATA_DIR', 'QQ_AGENT_BACKUP_DIR',
  'QQ_AGENT_BACKUP_KEY_FILE', 'QQ_AGENT_KEEP', 'QQ_AGENT_SERVICE',
  'QQ_AGENT_ONEBOT_HTTP_PORT'
];

/**
 * install-timers 重装时保留已安装 unit 的自定义环境：升级不能把自定义备份目录/
 * 密钥/根目录悄悄换回默认值（下次周备份会写错地方并生成新密钥）。
 */
export function carryInstalledTimerEnv(unitDir) {
  const carried = {};
  for (const name of ['qq-agent-backup.service', 'qq-agent-health.service']) {
    try {
      const text = fs.readFileSync(path.join(unitDir, name), 'utf8');
      for (const match of text.matchAll(/^Environment="([A-Z0-9_]+)=(.*)"$/gm)) {
        carried[match[1]] = match[2];
      }
    } catch { /* 还没有已安装单元 */ }
  }
  for (const key of CARRIED_KEYS) {
    if (!process.env[key] && carried[key]) process.env[key] = carried[key];
  }
}
