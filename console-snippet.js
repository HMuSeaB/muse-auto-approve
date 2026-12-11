/*
 * Muse 自动批准 —— 一次性控制台版
 * 用法：在 muse.ai 页面按 F12 → Console → 整段粘贴 → 回车。
 * 特点：不装扩展、刷新即失效；只有最核心的点击逻辑。
 * 想长期用请装 muse-auto-approve.user.js。
 */
(() => {
  if (window.__maa) { console.log('[MAA] 已经在跑了'); return; }
  const ALLOW = new Set(['允许', '批准', '同意', '始终允许', 'Allow', 'Approve']);
  const DENY  = new Set(['拒绝', '取消', 'Deny', 'Reject', 'Cancel']);
  const norm = s => (s || '').replace(/\s+/g, '').trim();
  const vis = el => {
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return false;
    const cs = getComputedStyle(el);
    return cs.display !== 'none' && cs.visibility !== 'hidden' && parseFloat(cs.opacity) > 0.05;
  };
  const near = el => {
    let b = el.parentElement;
    for (let i = 0; i < 5 && b && b !== document.body; i++, b = b.parentElement) {
      for (const c of b.querySelectorAll('button,[role="button"],a')) {
        if (c !== el && DENY.has(norm(c.getAttribute('aria-label') || c.textContent)) && vis(c)) return true;
      }
    }
    return false;
  };
  let n = 0, last = 0;
  const tick = () => {
    if (Date.now() - last < 1200) return;
    for (const el of document.querySelectorAll('button,[role="button"],a')) {
      const t = norm(el.getAttribute('aria-label') || el.textContent);
      if (!ALLOW.has(t) || el.__maaDone || !vis(el) || el.disabled) continue;
      if (!near(el)) continue;
      el.__maaDone = 1; last = Date.now(); n++;
      const r = el.getBoundingClientRect();
      const o = { bubbles: true, cancelable: true, composed: true, button: 0,
                  clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
      ['pointerdown', 'mousedown', 'pointerup', 'mouseup'].forEach(ty =>
        el.dispatchEvent(new (ty.startsWith('pointer') ? PointerEvent : MouseEvent)(ty, o)));
      el.click();
      console.log(`%c[MAA] 第 ${n} 次点了「${t}」`, 'color:#7c5cff;font-weight:bold');
      return;
    }
  };
  window.__maa = setInterval(tick, 600);
  console.log('%c[MAA] 已启动（600ms 轮询）。停止：clearInterval(window.__maa)', 'color:#3ecf8e');
})();
