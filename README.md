# dsh-agent-desktop-mcp

把 [Vercel agent-desktop](https://github.com/vercel-labs/agent-desktop) 封装成 **DSH 插件**，让 DSH 可以直接调用桌面自动化工具（snapshot / click / type / scroll 等），无需截图、无需像素匹配、无需坐标。

## 功能

- 读取桌面 App 的无障碍树（macOS AX API / Windows UI Automation / Linux AT-SPI）
- 返回结构化 JSON，每个可交互元素带 `ref_id`（如 `@snapshot:e8`）
- 模型对 `ref` 执行 `click`、`type`、`scroll` 等操作，再 `snapshot` 验证，闭环自动化
- 跨 App 支持：Finder、VS Code、微信、飞书、终端、系统设置等
- 内置 MCP 服务器模式，通过 `dsh-mcp-client` 注册到 DSH
- 在此之上补了 4 个 agent-desktop 没暴露成 MCP 工具的能力（见下「补的四个工具」）

## 文件结构

```
dsh-agent-desktop-mcp/
├── package.json                 # dsh bundle 元数据
├── cordis.patch.yml            # dsh MCP 服务器注册补丁
├── README.md                   # 本说明
├── bin/
│   ├── mcp-proxy.mjs           # MCP 代理：原样转发 agent-desktop，再补 4 个工具
│   ├── launch-mcp.mjs          # 直连版启动器（不经代理时用）
│   ├── wait-for.mjs            # 等条件成立（元素出现/消失），可选等到就点
│   ├── see.mjs                 # 截图取证（窗口级优先，权限不足会明确报因）
│   ├── highlight.mjs + .swift  # 屏幕上画发光框（给人看的）
│   ├── human-click.mjs         # 像人一样移过去再点（弧线+过冲+抖动）
│   ├── wechat-send.mjs         # 微信发送（剪贴板 + ⌘V + ⏎）
│   └── _util.mjs               # 三个小工具共用的地基
└── vendor-agent-desktop/       # agent-desktop v1.4.0 真正程序（已打包，无需单独 npm install）
    ├── bin/agent-desktop*      # 各平台二进制
    ├── lib/
    └── scripts/
```

## 安装步骤

### 1. Clone 仓库

```bash
git clone https://github.com/fage45029704-lgtm/dsh-agent-desktop-mcp.git
cd dsh-agent-desktop-mcp
```

### 2. 放入 DSH 插件目录

把 `dsh-agent-desktop-mcp/` 放到 DSH 的 `dsh-bundles/` 目录下，或建立软链接到 DSH 的 `node_modules/@local/`：

```bash
# 示例（按你的 DSH 安装路径调整）
ln -s /path/to/dsh-agent-desktop-mcp ~/.dsh-src/profiles/web/node_modules/@local/agent-desktop-mcp
```

### 3. 重启 DSH

DSH 启动时会扫描 `dsh-bundles/`，发现 `agent-desktop-mcp` 后会通过 `dsh-mcp-client` 注册 MCP 服务器。重启后，`desktop_snapshot`、`desktop_click`、`desktop_type`、`desktop_scroll` 等工具即可在会话中调用。

### 4. macOS 辅助功能授权（必做）

macOS 下必须授予辅助功能权限，否则所有桌面操作命令都会返回 `PERM_DENIED`：

1. 打开「系统设置 → 隐私与安全性 → 辅助功能」
2. 把 DSH 宿主（Electron.app）或终端.app 加进列表并勾上
3. 勾上后，运行 `agent-desktop status` 确认 `permissions.accessibility.state = "granted"`

## 使用示例

重启 DSH 并授权后，你可以直接说：

> "帮我在 Finder 里打开桌面上的文件夹"

DSH 会自动：

1. `desktop_snapshot --app Finder` 抓取交互树
2. `desktop_click @xxx:e8` 点击目标元素
3. `desktop_snapshot --app Finder` 验证结果

## 前置条件

| 平台 | 要求 |
|------|------|
| macOS | macOS 13+，Intel 或 Apple Silicon，需辅助功能权限 |
| Windows | Windows 10 1809+，x64 或 ARM64 |
| Linux | Ubuntu 24.04+，x64/aarch64，X11 或 Wayland |

## 补的四个工具（MCP 里直接可用）

agent-desktop 本身只有 `snapshot / click / type / scroll / screenshot` 这一套「做动作」的工具，
少了两件模型真正需要的东西：**怎么确认动作生效**、**怎么等人回来**。这一层补的是这个。

| 工具 | 作用 | 为什么需要 |
| --- | --- | --- |
| `desktop_wait_for` | 轮询无障碍树，直到 role/name 匹配的元素出现（或消失），可选「等到就点」 | CLI 有 `--wait-for`，MCP 工具表里没有；只能干等 `sleep` 是瞎猜 |
| `desktop_see` | 截一张图、把文件路径交回来 | AX 只能证明「我按了」，截图才能证明「界面变了」 |
| `desktop_highlight` | 在屏幕上画一个发光框标出 agent 在看哪里，2 秒自动消失 | 这是唯一纯给「人」用的能力：让你一眼知道它在干嘛 |
| `desktop_click_human` | 贝塞尔弧线 + 过冲回调 + 抖动 + 每步时间随机 | 机械瞬移会打断悬浮菜单、拖拽起手、Canvas 应用的交互节奏 |

三条实现上的规矩（都是踩过的坑）：

1. **ref 只发给可操作节点**。`webarea`、`staticText` 这类没有 `ref_id` —— 命中它们时
   `desktop_wait_for` 会返回 `clickable: false` 并拒绝点击，而不是假装找到了可点的东西。
2. **`--interactive-only` 会剪掉非交互角色**。所以按 role 找不到时会自动退到全量树再找一遍，
   而不是直接报「没命中」让人自己猜。
3. **默认语义点击（AXPress），不默认物理输入**。`--headed` 要窗口真在前、要鼠标，
   被遮挡就失败（`occluded by combobox`）；简单按钮走语义点击才稳。

## 原理

模型调工具 → `dsh-mcp-client` → `agent-desktop mcp` (stdio) → agent-desktop CLI → OS 无障碍树 → 返回 JSON ref 树 → 模型对 ref 操作 → snapshot 验证。

不依赖截图像素匹配，不靠坐标，UI 变更会返回 `STALE_REF` 提示重新抓取。

## 许可证

agent-desktop 采用 Apache-2.0 许可证，详见 `vendor-agent-desktop/LICENSE`。
本插件配置文件（`package.json`、`cordis.patch.yml`）采用 MIT 许可证。

## macOS 辅助功能授权（最容易踩的坑）

现象：设置里明明勾着 agent-desktop / Electron / 终端，`agent-desktop status` 却一直返回
`accessibility: denied`，`snapshot` 报 `PERM_DENIED`。

原因：TCC 把 AX 请求归到**启动 DSH 的那个 App**名下（`DSH 启动.app`，
bundle id `local.dsh.web.launcher`），不是 node、也不是 agent-desktop 二进制。
DSH 重新构建后签名变了，旧授权里记录的 code requirement 就对不上了 ——
用 `log show --predicate 'subsystem == "com.apple.TCC"'` 能看到：

```
Failed to match existing code requirement for subject local.dsh.web.launcher
and service kTCCServiceAccessibility
```

修复：

```bash
tccutil reset Accessibility local.dsh.web.launcher
```

然后把 `DSH 启动.app` **重新**拖进「系统设置 → 隐私与安全性 → 辅助功能」
（必须重新添加才会录到新签名），再验证：

```bash
agent-desktop status   # accessibility 应为 granted
```

## 附：`bin/wechat-send.mjs`（微信发送）

```bash
node bin/wechat-send.mjs --text "早点睡，小红"          # 发
node bin/wechat-send.mjs --text "..." --dry-run         # 只贴草稿不发
```

前置：**你先用鼠标点开目标会话、把光标放进输入框**，再跑这条命令。

脚本只做三件事：`pbcopy` → `⌘V` → `⏎`。它**刻意不激活窗口、不点任何坐标**。

### 为什么不做得更「自动」

微信 Mac 版主窗口在无障碍树里几乎是空的：

```
snapshot --window-id w-120   →  refs: 3
  [window] 微信
    [button] Close / Full Screen / Minimize
```

聊天列表、消息气泡、输入框全都不暴露（这是微信自己没实现 AX，不是插件的问题）。
所以「自动打开某个会话」「点进输入框」只能退回坐标点击，而微信窗口尺寸一变
（宽窗 / 窄窗 / 工具栏行高不同），按窗口比例算出的坐标就会点到消息区、工具栏，
甚至弹出「发送文件」对话框 —— 这些模式实测不稳定，已从脚本里删掉。

菜单栏倒是有 AX（174 refs，含「搜索」、ref 可直接 click），但**搜索框里按 ⏎ 不会
打开会话**，必须点结果行 —— 又回到坐标问题。

所以：能确定的只有「⌘V + ⏎ 能送达微信输入框」，脚本就只做这一件事。
