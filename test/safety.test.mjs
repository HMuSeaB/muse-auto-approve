// 安全模型测试：用真实 Chrome + CDP 驱动，不装任何依赖。
//   node test/safety.test.mjs
// 每个场景在隔离的页面里跑一遍脚本，断言哪些按钮被点、哪些必须不被点。

import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const SCRIPT = readFileSync(new URL('../muse-auto-approve.user.js', import.meta.url), 'utf8');
const PORT = 9333;
const profile = mkdtempSync(join(tmpdir(), 'maa-test-'));

const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--disable-gpu', 'about:blank',
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function cdpTarget() {
  for (let i = 0; i < 60; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const page = list.find((t) => t.type === 'page');
      if (page) return page.webSocketDebuggerUrl;
    } catch {}
    await sleep(250);
  }
  throw new Error('Chrome 没起来');
}

class Session {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); }
  static async open(url) {
    const ws = new WebSocket(url);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    const s = new Session(ws);
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && s.pending.has(msg.id)) {
        const { res, rej } = s.pending.get(msg.id);
        s.pending.delete(msg.id);
        msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result);
      }
    };
    return s;
  }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((res, rej) => this.pending.set(id, { res, rej }));
  }
  async eval(expr) {
    const r = await this.send('Runtime.evaluate', {
      expression: expr, returnByValue: true, awaitPromise: true,
    });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'eval failed');
    return r.result.value;
  }
}

// 每个场景：一个 HTML 片段 + 期望被点的按钮 id 列表。
const scenarios = [
  {
    name: '标准成对卡：点「允许」',
    html: `<div id="card"><p>允许 Muse 在你的 GitHub 上创建分支？</p>
           <button id="allow">允许</button><button id="deny">拒绝</button></div>`,
    expectClicked: ['allow'],
  },
  {
    name: '孤立「允许」：不点',
    html: `<div><button id="allow">允许</button></div>`,
    expectClicked: [],
  },
  {
    name: '常驻授权「始终允许」：不点（v1.3 关键修复）',
    html: `<div id="card"><p>允许 Muse 访问仓库？</p>
           <button id="allow">允许</button><button id="standing">始终允许</button><button id="deny">拒绝</button></div>`,
    expectClicked: ['allow'],   // 点一次性那个，绝不点常驻
  },
  {
    name: '只有常驻授权可选：一个都不点',
    html: `<div id="card"><p>允许 Muse 访问？</p>
           <button id="standing">始终允许</button><button id="deny">拒绝</button></div>`,
    expectClicked: [],
  },
  {
    name: '通知权限卡：硬拦，不点',
    html: `<div id="card"><p>是否允许接收通知？</p>
           <button id="allow">允许</button><button id="deny">拒绝</button></div>`,
    expectClicked: [],
  },
  {
    name: 'Connector / API token 卡：硬拦，不点',
    html: `<div id="card"><p>Connector 需要 API token</p>
           <button id="allow">允许</button><button id="deny">拒绝</button></div>`,
    expectClicked: [],
  },
  {
    name: '标记卡 data-testid：优先走标记，点「批准」',
    html: `<div data-testid="hatch-inline-approval-card">
             <p>批准这次操作？</p><button id="allow">批准</button><button id="deny">拒绝</button></div>`,
    expectClicked: ['allow'],
  },
  {
    // 卡里出现「始终允许」字样，但只有一次性「允许」可点 → 点它（最窄授权），不因字样误杀
    name: '标记卡正文提及常驻字样，但只有一次性按钮：点一次性',
    html: `<div data-testid="hatch-inline-approval-card">
             <p>允许 Muse 长期访问？始终允许</p><button id="allow">允许</button><button id="deny">拒绝</button></div>`,
    expectClicked: ['allow'],
  },
  {
    name: '同一张卡残留两个正选项：只点一次',
    html: `<div id="card"><p>允许 Muse 执行？</p>
           <button id="a1">允许</button><button id="a2">批准</button><button id="deny">拒绝</button></div>`,
    expectClicked: ['a1'],   // 只批一次，不走到第二个
  },
  {
    // 截图里的真实结构：右侧面板「允许一次」带下拉箭头 + 嵌套菜单
    name: '带下拉箭头的「允许一次 ▾」：能认出并点击',
    html: `<div id="card"><p>允许 Muse 打开与该主机的直接连接？</p>
           <button id="allow">允许一次
             <svg viewBox="0 0 10 10"><path d="M0 0"/></svg>
             <span role="menu" aria-hidden="true">允许一次 总是允许此站点</span>
           </button><button id="deny">拒绝</button></div>`,
    expectClicked: ['allow'],
  },
  {
    // 下拉菜单里的「总是允许此站点」绝不能单独命中
    name: '菜单里的「总是允许此站点」不是可点项',
    html: `<div id="card"><p>允许 Muse 执行？</p>
           <button id="allow">允许一次</button><button id="deny">拒绝</button>
           <div role="menu"><button id="standing">总是允许此站点</button></div></div>`,
    expectClicked: ['allow'],   // 只点一次性，绝不点常驻
  },
  {
    // 截图里的真实情况：同一审批请求在聊天内卡片和右侧面板各渲染一次。
    // 正文是同一句话 → 指纹相同 → 只批一次，不重复点。
    name: '聊天内卡片与侧栏面板是同一请求：只批一次',
    html: `<div data-testid="hatch-inline-approval-card" id="inline">
             <p>允许 Muse 打开与该主机的直接连接？</p>
             <button id="inlineAllow">允许一次</button><button id="inlineDeny">拒绝</button></div>
           <div id="sidebar"><p>需要审核 允许 Muse 打开与该主机的直接连接？</p>
             <button id="sideAllow">允许一次 ▾</button><button id="sideDeny">拒绝</button></div>`,
    expectClicked: ['inlineAllow'],
    settleMs: 3200,
  },
  {
    // 回归：blocked 词表曾经用裸子串，「推送提交」撞上「推送」被误拦。
    name: '正文含「推送提交」等正常词：不被权限表误拦',
    html: `<div id="c1"><p>允许 Muse 推送提交到 feat-a？</p>
             <button id="a1">允许一次</button><button id="d1">拒绝</button></div>
           <div id="c2"><p>允许 Muse 通知我构建结果并订阅 CI 状态？</p>
             <button id="a2">允许一次</button><button id="d2">拒绝</button></div>`,
    expectClicked: ['a1', 'a2'],
    settleMs: 3200,
  },
  {
    // 真权限卡仍然要拦：问句形态的「接收通知」
    name: '「是否允许接收通知」：仍然硬拦',
    html: `<div id="c1"><p>是否允许接收通知？</p>
             <button id="a1">允许</button><button id="d1">拒绝</button></div>`,
    expectClicked: [],
  },
];

async function run() {
  const wsUrl = await cdpTarget();
  const s = await Session.open(wsUrl);
  await s.send('Page.enable');
  await s.send('Runtime.enable');

  let pass = 0, fail = 0;
  for (const sc of scenarios) {
    const page = `<!doctype html><meta charset="utf-8"><body style="font:14px sans-serif">
      <script>window.__clicks=[];document.addEventListener('click',e=>{if(e.target.id)window.__clicks.push(e.target.id)},{capture:true});</script>
      ${sc.html}</body>`;
    const tmp = join(profile, 'case.html');
    writeFileSync(tmp, page, 'utf8');

    // 每次换页面，重新注入脚本（脚本有 __loaded 守卫，所以必须换文档）
    await s.send('Page.navigate', { url: 'file:///' + tmp.replace(/\\/g, '/') });
    await sleep(400);
    await s.eval(SCRIPT);
    await sleep(sc.settleMs || 1800);   // 等扫描 + 限速窗口

    const clicks = await s.eval('window.__clicks.slice()');
    const got = [...new Set(clicks)].sort().join(',');
    const want = [...sc.expectClicked].sort().join(',');
    const ok = got === want;
    ok ? pass++ : fail++;
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${sc.name}`);
    if (!ok) console.log(`      期望点击 [${want}]，实际 [${got}]`);
  }

  console.log(`\n${pass} 通过 / ${fail} 失败`);
  s.ws.close();
  chrome.kill();
  await sleep(500);
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
  process.exit(fail ? 1 : 0);
}

run().catch((e) => { console.error(e); chrome.kill(); process.exit(1); });
