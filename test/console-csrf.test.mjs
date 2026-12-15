import assert from 'node:assert/strict';
import { test } from 'node:test';

const { bootConsole } = await import('./helpers/console-boot.mjs');

test('无令牌回环控制台拒绝跨站/同站 GET，允许同源请求', async (t) => {
  const { base } = await bootConsole(t, { token: '' });
  const cross = await fetch(`${base}/api/status`, {
    headers: { 'sec-fetch-site': 'cross-site' }
  });
  assert.equal(cross.status, 401, '恶意页面的 <img> GET 不能拿到管理员权限');
  const sameSite = await fetch(`${base}/api/status`, {
    headers: { 'sec-fetch-site': 'same-site' }
  });
  assert.equal(sameSite.status, 401, '兄弟子域也不能借 SameSite cookie 走 GET');
  const sameOrigin = await fetch(`${base}/api/status`, {
    headers: { 'sec-fetch-site': 'same-origin' }
  });
  assert.equal(sameOrigin.status, 200, '控制台自己的同源请求不能被误伤');
});
