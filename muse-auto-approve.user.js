// ==UserScript==
// @name         Muse 自动批准
// @namespace    slate.local.muse-auto-approve
// @version      1.3.0
// @description  muse.ai 审批面板一出现就自动点「允许 / 批准」，刷新后自动展开审批面板；只点一次性授权，永不点常驻授权与权限/令牌类同意卡
// @match        https://muse.ai/*
// @match        https://*.muse.ai/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

/*
 * 设计要点（改之前先看这段）
 *
 * 1. 只认文字不认 class：muse 是 React + tailwind，class 随版本变，按钮上的字基本不变。
 *
 * 2. 「允许」必须和「拒绝」挨着才算审批按钮。判定两条，命中任一即可：
 *      a) 同一个祖先容器里（≤8 个按钮）有一个可见的「拒绝」，且两者在同一行（纵向差 ≤36px）
 *      b) 「允许」往上找到的第一个含「拒绝」的容器里，按钮总数 ≤3
 *    第二条兜住「按钮上下排布」的布局，第一条兜住「同一行很多按钮」的布局。
 *    两条都过不了 → 跳过，并在控制台记一条原因。
 *
 * 3. 永不点「拒绝 / 取消」，它们只用来做配对判断。
 *
 * 3.5 v1.3 安全模型（参考 BlueSkyz-Labs/muse-auto-allow 的红队结论）：
 *     a) 只点【一次性】授权。含「始终 / 总是 / 永久 / Always」的常驻授权**永不自动点**——
 *        一次自动点击就把授权升级成常驻，比多点几次糟糕得多，这种卡片留给人来点。
 *     b) 权限类 / 凭证类同意卡整块硬拦：通知、摄像头、麦克风、定位、剪贴板，
 *        以及 Connector / API token / 粘贴令牌。这些不是「审批」，是别人拿你账号的凭据。
 *     c) 优先走 muse 自己的 DOM 标记 data-testid="hatch-inline-approval-card"，
 *        文字启发式只在标记缺失时兜底。
 *     d) 同一张卡最多点一次（不因卡片残留而逐个走完所有正选项，避免权限升级）。
 *
 * 4. 纯 DOM 点击，不动鼠标，所以后台标签页也生效，你该干嘛干嘛。
 *
 * 5. 不确定的时候先开 dryRun：控制台里 window.MuseAutoApprove.dryRun = true
 */

(function () {
  'use strict';

  if (window.__museAutoApproveLoaded) return;   // SPA 路由切换时避免重复注入
  window.__museAutoApproveLoaded = true;

  const CFG = {
    // 一次性授权才点。「始终允许 / 总是允许 / Always allow」故意不在这里：
    // 那会把授权升级成常驻，交给人点（见 standing 列表）。
    allow: ['允许', '批准', '同意', '允许一次', '仅此一次', '确认允许',
            'Allow', 'Approve', 'Allow once', 'Allow this time'],
    deny:  ['拒绝', '取消', '不允许', 'Deny', 'Reject', 'Cancel', 'Decline'],

    // 常驻授权：出现这些字样就整卡跳过，绝不自动点。
    standing: ['始终允许', '总是允许', '永久允许', '一律允许', '不再询问',
               'Always allow', 'Always Allow', 'Allow always', 'Allow for this site',
               'Allow for this task'],

    // 权限 / 凭证类同意卡：整块硬拦，连成对判断都不做。
    // 通知、摄像头这些一旦点了就是给站方长期权限；Connector / token 是拿你账号的凭据。
    blocked: ['通知', '通知权限', '摄像头', '麦克风', '位置', '定位', '剪贴板', '屏幕共享',
              '订阅', '邮件订阅', '营销', '推送', 'Connector', 'API token', '访问令牌',
              '粘贴令牌', 'access token', 'API key',
              'notification', 'camera', 'microphone', 'location', 'clipboard',
              'subscribe', 'newsletter', 'marketing', 'push'],

    // muse 自己的审批卡标记。有标记就优先走它，比文字启发式可靠得多。
    cardSelector: '[data-testid="hatch-inline-approval-card"]',

    // 可选：如果你在 devtools 里确认了允许按钮的选择器，填进来可跳过成对检查。
    // 例：'button[class*="task-primary-action"]'。默认空 = 只用文字 + 成对判断。
    selector: '',

    // 刷新后要手动点一下才展开审批面板的那个「批准」开关（aria-label="批准" + aria-pressed）。
    // 它是开关不是审批按钮：每次进页面最多点一次，且只在面板没展开时点。
    panelToggle: {
      enabled: true,
      selector: 'button[aria-label="批准"][aria-pressed]',
      timeoutMs: 25000,
    },

    scanMs: 700,
    debounceMs: 150,
    minGapMs: 1200,
    sameSpotMs: 1000,
    onlyPaired: true,
    dryRun: false,
    verbose: true,          // 跳过原因打 console.debug
    showBadge: true,
    hotkey: { alt: true, shift: true, key: 'm' },
  };

  const clicked = new WeakSet();
  const spots = new Map();
  const toldSkip = new Map();     // 跳过原因去重，避免刷屏
  let enabled = true;
  let count = 0;
  let lastReason = '等待中';

  const norm = (s) => (s || '').replace(/\s+/g, '').trim();
  const ALLOW = new Set(CFG.allow.map(norm));
  const DENY = new Set(CFG.deny.map(norm));
  const STANDING = CFG.standing.map(norm);
  const BLOCKED = CFG.blocked.map((s) => s.toLowerCase());
  const log = (...a) => console.log('%c[Muse自动批准]', 'color:#7c5cff;font-weight:bold', ...a);

  // 常驻授权字样：按钮文案或卡片正文里出现，整卡放弃。
  const isStanding = (text) => {
    const t = norm(text).toLowerCase();
    return STANDING.some((s) => t.includes(s.toLowerCase()));
  };

  // 权限 / 凭证类：只看卡片正文（按钮文案本身一般不写这些词）。
  // 用子串匹配，因为中文没有词边界。
  const isBlockedCard = (text) => {
    const t = String(text || '').toLowerCase();
    return BLOCKED.some((k) => t.includes(k));
  };

  function noteSkip(key, msg) {
    if (!CFG.verbose) return;
    const now = Date.now();
    if (now - (toldSkip.get(key) || 0) < 5000) return;
    toldSkip.set(key, now);
    console.debug('%c[Muse自动批准] 跳过：' + msg, 'color:#8a8a99', key);
  }

  // ---------- 可见 / 可点 ----------
  function isVisible(el) {
    if (!el.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return false;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') return false;
    if (parseFloat(cs.opacity) < 0.05) return false;
    return true;
  }

  function isEnabled(el) {
    if (el.disabled) return false;
    if (el.getAttribute('aria-disabled') === 'true') return false;
    const dd = el.getAttribute('data-disabled');
    if (dd !== null && dd !== 'false') return false;
    if (el.classList.contains('disabled') || el.classList.contains('pointer-events-none')) return false;
    return true;
  }

  const label = (el) => norm(el.getAttribute('aria-label') || el.textContent);

  const SEL = 'button, [role="button"], a, input[type="button"]';

  // 工具栏的开关 / 折叠按钮不是审批按钮。
  // muse 那个 aria-label="批准" 的盾牌图标就是 aria-pressed 开关，
  // 名字正好撞上白名单，必须在这里挡掉，否则会被主循环反复点开/关。
  function isPanelToggle(el) {
    return el.hasAttribute('aria-pressed') ||
           el.hasAttribute('aria-expanded') ||
           el.getAttribute('data-slot') === 'tooltip-trigger';
  }

  // ---------- 根节点（页面 + shadow root + 同源 iframe），5 秒缓存 ----------
  let rootCache = [];
  let rootCacheAt = 0;
  function roots() {
    const now = Date.now();
    if (now - rootCacheAt < 5000 && rootCache.length) return rootCache;
    const out = [document];
    const seen = new Set();
    (function walk(node) {
      let els;
      try { els = node.querySelectorAll('*'); } catch { return; }
      for (const el of els) {
        if (el.shadowRoot && !seen.has(el.shadowRoot)) {
          seen.add(el.shadowRoot);
          out.push(el.shadowRoot);
          walk(el.shadowRoot);
        }
        if (el.tagName === 'IFRAME') {
          try {
            const d = el.contentDocument;
            if (d && !seen.has(d)) { seen.add(d); out.push(d); }
          } catch { /* 跨域 */ }
        }
      }
    })(document);
    rootCache = out;
    rootCacheAt = now;
    return out;
  }

  // ---------- 成对判定 ----------
  const GEO = { sameRowPx: 36, maxDxPx: 700 };

  function center(el) {
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, r };
  }

  function pairCheck(el) {
    const ac = center(el);
    let box = el.parentElement;
    let level = 0;

    for (; level < 5 && box && box !== document.body && box !== document.documentElement; level++, box = box.parentElement) {
      const cands = box.querySelectorAll(SEL);
      let total = 0;
      const denys = [];
      for (const c of cands) {
        total++;
        if (c !== el && DENY.has(label(c)) && isVisible(c)) denys.push(c);
      }
      if (!denys.length) continue;

      // b) 第一个含「拒绝」的容器，按钮很少 → 基本可以确认是审批气泡
      if (total <= 3) return { ok: true, box, why: `容器内仅 ${total} 个按钮` };

      // a) 同一行、水平方向不太远
      for (const d of denys) {
        const dc = center(d);
        const dy = Math.abs(dc.y - ac.y);
        const dx = Math.abs(dc.x - ac.x);
        if (dy <= GEO.sameRowPx && dx <= GEO.maxDxPx) {
          return { ok: true, box, why: `同行的「${label(d)}」在旁边 (dx=${Math.round(dx)}, dy=${Math.round(dy)})` };
        }
      }
      return { ok: false, why: `最近含「拒绝」的容器有 ${total} 个按钮，且「拒绝」不在同一行` };
    }
    return { ok: false, why: '往上 5 层都没找到「拒绝」，不是审批按钮' };
  }

  // 卡片正文：配对容器的文字。用来判断「常驻授权」和「权限/凭证卡」。
  const cardText = (box) => norm(box ? box.textContent : '');

  // 标记卡优先：muse 自己打的 data-testid 比文字启发式可靠。
  // 有标记就走这条路，卡片里必须有可点的「拒绝」才算真审批卡。
  function markedCardCheck(el) {
    if (!CFG.cardSelector) return null;
    const card = el.closest(CFG.cardSelector);
    if (!card) return null;
    const denys = [...card.querySelectorAll(SEL)].filter(
      (c) => c !== el && DENY.has(label(c)) && isVisible(c) && isEnabled(c)
    );
    if (!denys.length) return { ok: false, box: card, why: '标记卡里没有可点的「拒绝」' };
    return { ok: true, box: card, marked: true, why: 'muse 标记卡 (data-testid)' };
  }

  // ---------- 点击 ----------
  function fireClick(el) {
    try { el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch {}
    const r = el.getBoundingClientRect();
    const base = {
      bubbles: true, cancelable: true, composed: true, button: 0, buttons: 1,
      clientX: r.left + r.width / 2, clientY: r.top + r.height / 2,
      pointerId: 1, pointerType: 'mouse', isPrimary: true,
    };
    const fire = (Ctor, type) => { try { el.dispatchEvent(new Ctor(type, base)); } catch {} };
    fire(PointerEvent, 'pointerover'); fire(MouseEvent, 'mouseover');
    fire(PointerEvent, 'pointerdown');  fire(MouseEvent, 'mousedown');
    fire(PointerEvent, 'pointerup');    fire(MouseEvent, 'mouseup');
    try { el.click(); } catch (e) { log('click 调用失败', e); }
  }

  // ---------- 主扫描 ----------
  let lastClickAt = 0;

  function scan() {
    if (!enabled) return;

    for (const root of roots()) {
      let els;
      try { els = root.querySelectorAll(SEL); } catch { continue; }

      for (const el of els) {
        const text = label(el);
        const bySelector = CFG.selector && el.matches?.(CFG.selector);
        if (!ALLOW.has(text) && !bySelector) continue;
        if (clicked.has(el)) continue;
        if (isPanelToggle(el)) {
          noteSkip('toggle:' + text, `「${text}」是开关按钮（aria-pressed / tooltip-trigger），交给启动逻辑处理`);
          continue;
        }
        if (!isVisible(el) || !isEnabled(el)) continue;

        // —— 安全闸门（v1.3）：先判标记卡 / 成对，再判常驻授权与权限卡 ——
        let pair = { ok: true, box: null };
        if (CFG.onlyPaired && !bySelector) {
          pair = markedCardCheck(el) || pairCheck(el);
          if (!pair.ok) { noteSkip(text + '@' + Math.round(el.getBoundingClientRect().top), `「${text}」${pair.why}`); continue; }
        } else if (CFG.cardSelector) {
          const m = markedCardCheck(el);
          if (m && m.box) pair.box = m.box;
        }

        // 常驻授权：按钮自己就是「始终允许」之类 → 永不点。
        // 注意只拦这个按钮，不拦同卡片里的一次性「允许」——卡里同时有两个选项时，
        // 点一次性那个是安全的，也是最窄的授权。
        if (isStanding(text)) {
          noteSkip('standing:' + text, `「${text}」是常驻授权（始终/永久允许），留给人点`);
          continue;
        }

        // 权限 / 凭证类同意卡：整块硬拦。
        const scopeText = cardText(pair.box);
        if (scopeText && isBlockedCard(scopeText)) {
          noteSkip('blocked:' + text + ':' + scopeText.slice(0, 40), `「${text}」所在卡片含权限/凭证字样，不是审批卡，已拦下`);
          continue;
        }

        // 同一张卡最多点一次：卡片残留时不去点它的第二个正选项（避免权限升级）。
        if (pair.box && clicked.has(pair.box)) {
          noteSkip('carddone:' + text, `「${text}」所在卡片已经批准过一次，不再重复`);
          continue;
        }

        const now = Date.now();
        if (now - lastClickAt < CFG.minGapMs) return;

        const r = el.getBoundingClientRect();
        const sig = `${text}@${Math.round(r.left)},${Math.round(r.top)}`;
        if (now - (spots.get(sig) || 0) < CFG.sameSpotMs) continue;

        spots.set(sig, now);
        clicked.add(el);
        if (pair.box) clicked.add(pair.box);   // 整卡一次性：同一张卡只批一次
        lastClickAt = now;

        if (CFG.dryRun) {
          lastReason = `[dry-run] 命中「${text}」`;
          log(lastReason, el);
        } else {
          fireClick(el);
          count++;
          lastReason = `已点击「${text}」`;
          log(`第 ${count} 次：${lastReason}`, el);
        }
        updateBadge();
        return;  // 一次只点一个
      }
    }
  }

  // ---------- 状态条 ----------
  let badge, badgeText;
  function buildBadge() {
    badge = document.createElement('div');
    badge.id = '__muse_auto_approve_badge__';
    Object.assign(badge.style, {
      position: 'fixed', right: '14px', bottom: '14px', zIndex: '2147483647',
      padding: '6px 10px', borderRadius: '8px', cursor: 'pointer',
      font: '12px/1.5 ui-monospace, Consolas, monospace',
      background: 'rgba(20,20,26,.88)', color: '#e8e8f0',
      border: '1px solid rgba(255,255,255,.14)',
      boxShadow: '0 4px 16px rgba(0,0,0,.35)',
      userSelect: 'none', backdropFilter: 'blur(6px)',
    });
    badgeText = document.createElement('span');
    badge.appendChild(badgeText);
    badge.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); toggle(); });
    document.documentElement.appendChild(badge);
    updateBadge();
  }

  function updateBadge() {
    if (!badgeText) return;
    const color = enabled ? (CFG.dryRun ? '#f5a524' : '#3ecf8e') : '#8a8a99';
    const state = enabled ? (CFG.dryRun ? 'DRY' : 'ON') : 'OFF';
    badgeText.innerHTML = `<span style="color:${color}">●</span> Muse自动批准 ${state} · ${count} 次`;
    badge.title = `${lastReason}\nAlt+Shift+M 暂停 / 继续`;
  }

  function toggle() {
    enabled = !enabled;
    lastReason = enabled ? '已启用' : '已暂停';
    log(lastReason);
    updateBadge();
  }

  // ---------- 启动：刷新后自动展开审批面板 ----------
  // 关键：这是「开关」，所以只在面板确实没展开时点，而且每次进页面最多点一次。
  // 如果它能被主循环扫到，就会开一下关一下，所以上面 isPanelToggle 已经把它挡掉了。
  let panelTimer = null;

  function panelLooksOpen() {
    for (const root of roots()) {
      let els;
      try { els = root.querySelectorAll(SEL); } catch { continue; }
      for (const el of els) {
        if (!ALLOW.has(label(el)) || isPanelToggle(el) || !isVisible(el)) continue;
        if ((markedCardCheck(el) || pairCheck(el)).ok) return true;      // 已经能看到成对的审批按钮
      }
    }
    // innerText 只算可见文字，面板标题在但面板收起时不会命中
    const t = document.body ? document.body.innerText : '';
    return /需要审核|批准记录|待审批|审批面板/.test(t);
  }

  function openPanelOnce() {
    const cfg = CFG.panelToggle;
    if (!cfg || !cfg.enabled) return;
    clearInterval(panelTimer);
    const start = Date.now();
    panelTimer = setInterval(() => {
      if (Date.now() - start > cfg.timeoutMs) {
        clearInterval(panelTimer);
        log('展开面板：超时未处理（不影响审批按钮的自动点击）');
        return;
      }
      if (panelLooksOpen()) {
        clearInterval(panelTimer);
        lastReason = '审批面板已展开，无需点开关';
        updateBadge();
        return;
      }
      const btn = document.querySelector(cfg.selector);
      if (!btn || !isVisible(btn) || !isEnabled(btn)) return;
      if (btn.getAttribute('aria-pressed') === 'true') { clearInterval(panelTimer); return; }
      clearInterval(panelTimer);
      if (CFG.dryRun) { log('[dry-run] 本会点「批准」开关展开面板'); return; }
      fireClick(btn);
      lastReason = '已点「批准」开关展开审批面板';
      log(lastReason, btn);
      updateBadge();
    }, 600);
  }

  // ---------- 触发 ----------
  let timer = null;
  function schedule() {
    if (timer) return;
    timer = setTimeout(() => { timer = null; scan(); }, CFG.debounceMs);
  }

  new MutationObserver(schedule).observe(document.documentElement, {
    childList: true, subtree: true, characterData: true,
    attributes: true, attributeFilter: ['disabled', 'aria-disabled', 'class', 'style'],
  });

  setInterval(scan, CFG.scanMs);

  window.addEventListener('keydown', (e) => {
    const k = (e.key || '').toLowerCase();
    if (!!e.altKey === CFG.hotkey.alt && !!e.shiftKey === CFG.hotkey.shift && k === CFG.hotkey.key) {
      e.preventDefault();
      toggle();
    }
  }, true);

  function boot() {
    if (CFG.showBadge) buildBadge();
    scan();
    openPanelOnce();
    log('已启动｜文字白名单：' + CFG.allow.join(' / ') + '｜Alt+Shift+M 暂停');
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();

  // 控制台调试入口
  // 切换 thread 是 SPA 跳转不刷新页面，面板状态可能重置，重新武装一次
  let lastHref = location.href;
  setInterval(() => {
    if (location.href !== lastHref) { lastHref = location.href; openPanelOnce(); }
  }, 1500);

  window.MuseAutoApprove = {
    cfg: CFG, scan, toggle, openPanel: openPanelOnce,
    get count() { return count; },
    set dryRun(v) { CFG.dryRun = !!v; updateBadge(); log('dryRun =', CFG.dryRun); },
    set onlyPaired(v) { CFG.onlyPaired = !!v; log('onlyPaired =', CFG.onlyPaired); },
    set selector(v) { CFG.selector = v || ''; log('selector =', CFG.selector || '(空)'); },
    // 如果 muse 把「允许/拒绝」改成上下排布，把这个调大（例如 60）
    set sameRowPx(v) { GEO.sameRowPx = +v || 36; log('sameRowPx =', GEO.sameRowPx); },
    what: () => {
      for (const root of roots()) {
        for (const el of root.querySelectorAll(SEL)) {
          const t = label(el);
          if (!ALLOW.has(t)) continue;
          const pair = markedCardCheck(el) || pairCheck(el);
          const scope = cardText(pair.box);
          const verdict =
            !pair.ok ? '跳过：' + pair.why :
            isStanding(t) || isStanding(scope) ? '跳过：常驻授权，留给人点' :
            isBlockedCard(scope) ? '跳过：权限/凭证类卡片' :
            '会点';
          console.log(t, isVisible(el) ? '可见' : '不可见', verdict, pair, el);
        }
      }
    },
    // 看一眼当前页面哪些卡被判成常驻授权 / 权限卡，用来核对白名单
    blocked: () => {
      const out = [];
      for (const card of document.querySelectorAll(CFG.cardSelector || '[data-testid]')) {
        const t = cardText(card);
        if (!t) continue;
        if (isBlockedCard(t) || isStanding(t)) out.push({ standing: isStanding(t), blocked: isBlockedCard(t), text: t.slice(0, 120), card });
      }
      console.table(out.map(({ text, standing, blocked }) => ({ text, standing, blocked })));
      return out;
    },
  };
})();
