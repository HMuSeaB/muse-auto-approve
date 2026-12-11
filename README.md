# Muse 自动批准

muse.ai 的审批面板一出现就自动点「允许 / 批准」，省掉自测提 PR 时那一堆重复审核。
纯页面内点击，不动鼠标，后台标签页也生效。

```
muse-auto-approve.user.js   长期用，装进 Tampermonkey
console-snippet.js          一次性试，粘进控制台
test/safety.test.mjs        判定逻辑回归测试（真实 Chrome）
```

**v1.3 安全模型**：只点一次性授权，永不点「始终允许」；通知/摄像头/Connector 等权限与凭证卡硬拦。
详见 [第三节](#三它怎么判断该点哪个)。

## 一、先用控制台版试（30 秒）

在 muse.ai 页面按 `F12` → Console → 把 `console-snippet.js` 整段粘进去 → 回车。
看到 `[MAA] 已启动` 就成了，之后刷新页面即失效。

## 二、长期用：Tampermonkey

1. Edge 扩展商店装 **Tampermonkey**（篡改猴）。
2. 点扩展图标 → 添加新脚本 → 全选删掉模板 → 粘贴 `muse-auto-approve.user.js` → `Ctrl+S`。
3. 打开 muse.ai 页面，右下角出现 `● Muse自动批准 ON · 0 次` 就说明生效了。

之后每次审批自动点一次，右下角计数会涨。

## 二点五、刷新后自动展开审批面板（v1.2 新增）

右上面板那个盾牌图标（`aria-label="批准"`）是**开关**，不是审批按钮：
它有 `aria-pressed`，每进一次页面最多点一次就够，**不能**放进每秒扫描的循环，
否则会不停开 / 关面板。所以走的是单独的启动逻辑：

- 进页面后每 600ms 看一次，最多看 25 秒；
- 面板**已经展开**（能见到成对的审批按钮，或页面上有「需要审核 / 批准记录」的可见文字）→ 不点；
- 面板没展开、开关存在、且 `aria-pressed="false"` → 点一次，然后彻底停手；
- SPA 切换 thread（不刷新页面）时会重新武装一次。

同时主循环现在**一律跳过**带 `aria-pressed` / `aria-expanded` / `data-slot="tooltip-trigger"` 的按钮——
那个开关的名字正好叫「批准」，不挡住的话会被当成审批按钮误点。

不想要这个行为：`MuseAutoApprove.cfg.panelToggle.enabled = false`。
控制台版 `console-snippet.js` 只有审批点击，没有这段启动逻辑。

## 三、它怎么判断该点哪个

**v1.3 起改为「安全优先」模型**，参考 [BlueSkyz-Labs/muse-auto-allow](https://github.com/BlueSkyz-Labs/muse-auto-allow)
的红队结论。判定分四层，任何一层不通过就不点：

1. **标记卡优先**：muse 自己打的 `data-testid="hatch-inline-approval-card"` 最可靠，
   卡里必须有可点的「拒绝」才算真审批卡。没有标记才退回文字启发式。
2. **成对检查**：文字命中「允许 / 批准 / 同意 / Allow / Approve」之后，同一个容器里要有可见的「拒绝」，
   且两者在同一行（纵向差 ≤36px）；或往上第一个含「拒绝」的容器里按钮总数 ≤3。
3. **常驻授权永不点**：「始终允许 / 总是允许 / 永久允许 / Always allow」一律跳过——
   自动点一次就把授权升级成常驻，比多点几次糟糕得多。卡里同时有一次性和常驻两个选项时，
   只点**一次性**那个（最窄授权）。
4. **权限 / 凭证类同意卡整块硬拦**：通知、摄像头、麦克风、定位、剪贴板、订阅、营销推送，
   以及 Connector / API token / 粘贴令牌。这些不是「审批」，是给别人拿你账号的凭据。

另外同一张卡**最多点一次**：卡片残留时不逐个走完它的所有正选项，避免权限升级。
「拒绝 / 取消」永远不会被点，它只用来做配对判断。
再加三重限速：两次点击间隔 ≥1.2s、同一位置同一文案 1s 内不重复点、同一个 DOM 节点只点一次。

> 为什么不再认「始终允许」：v1.2 之前它在白名单里，一次自动点击会把单次授权
> 静默升级为常驻授权。这是真实的权限放大，v1.3 修掉了。

## 四、首次使用的正确姿势

1. 装上后先 `F12` 看 Console，触发一次审批，确认出现：
   ```
   [Muse自动批准] 第 1 次：已点击「允许」
   ```
2. 不放心就先开演练模式，只打日志不点：
   ```js
   window.MuseAutoApprove.dryRun = true
   ```
3. 发现该点的没点，跑一句看判定结果和原因：
   ```js
   window.MuseAutoApprove.what()
   ```
   它会列出页面上所有「允许」按钮的可见性、配对判定和具体节点。

## 五、可调项（都在控制台）

| 命令 | 作用 |
| --- | --- |
| `MuseAutoApprove.toggle()` | 暂停 / 继续（等同 `Alt+Shift+M`） |
| `MuseAutoApprove.dryRun = true` | 演练模式：只记日志不点击 |
| `MuseAutoApprove.what()` | 列出页面上所有「允许」按钮的判定结果：会点 / 常驻授权跳过 / 权限卡跳过 |
| `MuseAutoApprove.blocked()` | 表格列出当前页被判成常驻授权或权限/凭证卡的卡片，用来核对白名单 |
| `MuseAutoApprove.onlyPaired = false` | 关掉成对检查（**别轻易关**，会误点页面上别的「允许」） |
| `MuseAutoApprove.sameRowPx = 60` | 如果 muse 把两个按钮改成上下排布，把这个调大 |
| `MuseAutoApprove.selector = '...'` | 确认了允许按钮的选择器后填进来，命中即跳过成对检查 |
| `MuseAutoApprove.openPanel()` | 手动触发一次「展开审批面板」的启动逻辑 |
| `MuseAutoApprove.cfg` | 看 / 改全部配置（改文案白名单也在这；`cfg.standing` / `cfg.blocked` 是新增的两张拦截表） |

## 六、两点实话

- 这脚本批准的是**你 GitHub 账户上的写操作**（建分支、提 PR、改文件）。
  建议单独开一个 Edge 配置文件跑 Muse，别跟你日常浏览混在一起，用完就 `Alt+Shift+M` 关掉。
- 如果 muse 设置里本来就有「始终允许 / 不再询问」这类选项，那个比这脚本更干净，优先用那个。

## 附：判定逻辑的测试

`test/safety.test.mjs` 用真实 Chrome + CDP 跑（不装依赖，Windows 上 Chrome 在默认路径即可）：

```
node test/safety.test.mjs
```

当前 9 个场景全通过：

- 标准成对卡 → 点；孤立「允许」→ 不点；
- 「始终允许」在卡里但有一次性「允许」→ 只点一次性；只有常驻可选 → 一个都不点；
- 通知权限卡 / Connector+token 卡 → 硬拦不点；
- `data-testid` 标记卡 → 优先走标记；标记卡里正文提常驻字样但只有一次性按钮 → 点一次性；
- 同一张卡残留两个正选项 → 只点一次。

---

## 与 muse-auto-allow 的关系

[BlueSkyz-Labs/muse-auto-allow](https://github.com/BlueSkyz-Labs/muse-auto-allow) 是个完整的
MV3 扩展（约 7.7k 行：popup、统计页、六语言、Codex 引擎、自动追问、license 付费校验）。
本项目**不是它的替代品，也不是它的复刻**：

- 它的安全模型（标记卡优先、排除常驻授权、权限/凭证卡硬拦、每卡一次、30 次/分限速）是好的，
  v1.3 已把这套模型移植进本脚本；
- 但它的体积大头是产品化部分，与「自动点允许」这个核心无关。本项目坚持**单文件油猴脚本**，
  装一次就忘掉，没有构建步骤、没有额外权限、不碰 storage、不发任何网络请求；
- 它额外提供 Codex (chatgpt.com) 审批与自动追问——那是另一个问题域，本项目不做。
