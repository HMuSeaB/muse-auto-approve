// ==UserScript==
// @name         Muse 自动批准
// @namespace    slate.local.muse-auto-approve
// @version      1.4.0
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
 *        （拦截词是带语境的短语，不是裸词——中文没词边界，「推送提交」不该撞「推送」。）
 *     c) 优先走 muse 自己的 DOM 标记 data-testid="hatch-inline-approval-card"，
 *        文字启发式只在标记缺失时兜底。
 *     d) 同一张卡最多点一次（不因卡片残留而逐个走完所有正选项，避免权限升级）。
 *
 * 3.6 v1.4 修正（对着真实页面截图改的）：
 *     a) 按钮文字改取「按钮自身」而不是整块 textContent。muse 的「允许一次 ▾」是
 *        下拉选择器，整块取文字会把菜单里的「总是允许此站点」一起吞进来，永远匹配不上。
 *        现在跳过 role=menu/listbox/tooltip 和 aria-hidden 的子节点，并剥掉尾部箭头。
 *     b) 同一审批请求会在聊天内卡片和右侧面板各渲染一次，指纹（只看卡片正文、
 *        剔掉按钮文字与面板标签）命中就只批一次，不重复点。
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
    //
    // 注意：中文没有词边界，裸子串会误伤——「推送提交」撞「推送」、「通知我」撞「通知」。
    // 所以每条都是带语境的短语，而不是单个词。改这里时务必跑 test/safety.test.mjs。
    blocked: [
      // 浏览器权限：都是「是否允许…通知/摄像头」这种问句
      '接收通知', '允许通知', '开启通知', '发送通知', '桌面通知', '通知权限', '通知你',
      '访问摄像头', '使用摄像头', '打开摄像头', '摄像头权限',
      '访问麦克风', '使用麦克风', '麦克风权限',
      '获取你的位置', '访问你的位置', '使用你的位置', '位置信息', '地理位置', '精确定位',
      '读取剪贴板', '访问剪贴板', '剪贴板权限', '共享你的屏幕', '共享屏幕',
      // 营销 / 订阅
      '订阅我们的', '邮件订阅', '订阅邮件', '营销邮件', '营销信息', '接收推送',
      '推送通知',
      // 凭证 / Connector
      'Connector', 'API token', 'API key', '访问令牌', '粘贴令牌', '粘贴你的令牌',
      'access token', 'api_token',
      // 英文权限问句（有词边界，安全）
      'enable notifications', 'allow notifications', 'send notifications',
      'access your camera', 'use your camera', 'access your microphone', 'use your microphone',
      'access your location', 'use your location', 'clipboard access', 'read your clipboard',
      'share your screen', 'subscribe to our', 'newsletter', 'marketing email',
    ],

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
    // 同一个审批请求会在聊天内卡片和右侧面板各渲染一次。指纹 = 按钮文字 + 卡片正文，
    // 命中就说明是同一件事，不重复点。窗口内的重复呈现只批一次。
    fpMs: 15000,
    onlyPaired: true,
    dryRun: false,
    verbose: true,          // 跳过原因打 console.debug
    showBadge: true,
    hotkey: { alt: true, shift: true, key: 'm' },
  };

  const clicked = new WeakSet();
  const spots = new Map();
  const fingerprints = new Map(); // 审批请求指纹 → 上次点击时间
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

  // 尾部装饰：下拉箭头、菜单折角等。muse 的「允许一次 ▾」是个选择器，
  // 直接取 textContent 会把菜单里的「总是允许此站点」一起吞进来，永远匹配不上。
  const DECOR_TAIL = /[\s\u25be\u25b4\u2304\u2303\u02c5\u02c4\u2228\u2227\u203a\u00bb\u2192\u2325\u25bf\u25b5\u25b8\u25b9\u25bc\u25b2\u23f5\u23f4]+$/;

  // 按钮自己的文字：优先 aria-label，其次只取「直接子节点」里的文本，
  // 跳过嵌套的菜单/弹出层（下拉选项、tooltip 都挂在这类子节点里）。
  function ownText(el) {
    let s = '';
    for (const n of el.childNodes) {
      if (n.nodeType === 3) s += n.nodeValue;                       // 纯文本节点
      else if (n.nodeType === 1) {
        const role = n.getAttribute && n.getAttribute('role');
        // 跳过 popup / menu / listbox 这类下拉容器，它们不是按钮标签
        if (role === 'menu' || role === 'listbox' || role === 'tooltip') continue;
        if (n.getAttribute && (n.getAttribute('aria-hidden') === 'true')) continue;
        if (n.tagName === 'SVG' || n.tagName === 'svg') continue;    // 图标不算文字
        s += n.textContent || '';
      }
    }
    return s;
  }

  const label = (el) => {
    const al = el.getAttribute('aria-label');
    const raw = al || ownText(el) || el.textContent;
    return norm(raw).replace(DECOR_TAIL, '');
  };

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
  // 面板标签（「需要审核」「批准记录」）不是审批内容，去掉后两张卡才可比对。
  const PANEL_NOISE = /需要审核|批准记录|待审批|审批面板|Muse想在你|详情|展开/g;
  const cardText = (box) => norm(box ? String(box.textContent).replace(PANEL_NOISE, '') : '');

  // 审批请求本身：卡片正文里**剔掉所有按钮文字**后的部分。
  // 同一请求在聊天内卡片和右侧面板各渲染一次，两张卡的区别只在按钮布局
  // （「允许一次」vs「允许一次 ▾」），正文是同一句话——所以指纹只能看正文。
  function requestText(box) {
    if (!box) return '';
    let s = String(box.textContent || '');
    for (const b of box.querySelectorAll(SEL)) {
      const raw = norm(b.textContent);   // 原始文案（含 ▾ 等装饰）
      const lab = label(b);              // 剥掉装饰后的文案
      if (raw) s = s.split(raw).join('');
      if (lab && lab !== raw) s = s.split(lab).join('');
    }
    return norm(s.replace(PANEL_NOISE, '')).replace(new RegExp(DECOR_TAIL.source, 'g'), '').slice(0, 160);
  }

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

        // 同一审批请求的重复呈现（聊天内卡片 + 右侧面板）只批一次。
        // 指纹只看「正文」，不看按钮文字/布局，两张卡的正文是同一句话。
        const req = requestText(pair.box);
        const fp = req ? req.slice(0, 160) : '';
        if (fp && now - (fingerprints.get(fp) || 0) < CFG.fpMs) {
          noteSkip('fp:' + fp.slice(0, 40), `「${text}」是同一审批请求的重复呈现，已批过一次`);
          continue;
        }

        spots.set(sig, now);
        fingerprints.set(fp, now);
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
