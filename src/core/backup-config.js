// 备份/恢复共用的 config.json 预检：必须是普通文件、可解析的 JSON 对象。
// 放在独立模块里，避免 ops.js 继续膨胀。
import fs from 'node:fs';
import path from 'node:path';

export function verifyBackupConfig(dataRoot) {
  const file = path.join(dataRoot, 'config.json');
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) return { ok: false, message: `config.json 不是普通文件：${file}` };
  } catch {
    return { ok: false, message: `归档缺少 config.json：${file}` };
  }
  try {
    let text = fs.readFileSync(file, 'utf8');
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, message: 'config.json 不是 JSON 对象' };
    }
  } catch (error) {
    return { ok: false, message: `config.json 无法解析：${error?.message ?? error}` };
  }
  return { ok: true, message: '' };
}
