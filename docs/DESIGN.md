# 设计

[English](./DESIGN.en.md) · 中文

状态：描述 `dsh-sbx` 0.3.x，最后更新 2026-12-14。
本文记录设计与背后的取舍。用户指南见 [README](../README.md)，版本历史见 [CHANGELOG](../CHANGELOG.md)。英文版见 [DESIGN.md](./DESIGN.md)，如有出入以英文版为准。

## 范围

`dsh-sbx` 让 Docker Sandboxes 成为 DeepSeek Harness（DSH）Session 的 **Host**。Session 的 Host 是沙箱时，agent 的 shell 和文件工具在那个沙箱的 microVM 里运行。

宿主继续运行 DSH 本身：agent 循环、模型请求、Session 存储、UI、插件代码，以及没有执行主机路由的工具。沙箱是 agent 命令和文件操作的边界，不是 DSH 所有行为的边界。

不在范围：

- 改变 `sbx` 策略。工作区挂载、出网、密钥和沙箱生命周期都归 `sbx` CLI。
- DSH-in-sandbox（headless profile、kit、模型请求从 VM 内发出）。
- 侧栏面板或面向模型的 `sbx_*` 工具。
- 可选的 dsh-remote 联动。它存在于 0.3.2 到 0.3.8，0.3.9 删除。

每次远程调用都会带上 Session 的沙箱策略，由 daemon 用 `bwrap` 执行。`danger-full-access` 时 daemon 不加限制，microVM 就是边界。无论哪种模式，宿主都不执行这条命令。

## 背景

DSH 已经带了执行主机栈；这个 bundle 是配置它，不是替换它。

| 组件 | 职责 |
|---|---|
| `@deepseek-ai/dsh-exec-host` | 执行主机注册表；把函数定义下发到 daemon 并执行 |
| `@deepseek-ai/dsh-exec-host-ssh` | SSH transport：连接、daemon bootstrap、帧协议 |
| `@deepseek-ai/dsh-exec-host-ssh-config` | 发现 OpenSSH 配置里的具体 `Host` 别名并注册；`ssh.node` 选择目标上的 Node 可执行文件 |
| `@deepseek-ai/dsh-tool-exec-host` | 把带执行主机路由的工具调用发到选中的 Host |
| `@deepseek-ai/dsh-client-ui-exec-host` | New Session 的 Host 选项 |
| `@deepseek-ai/dsh-tool-bash`、`tool-fs`、`fs-exec-host`、`fs-search` | 带 host 路由的工具及其文件、搜索实现 |
| `ctx.toolExecHosts` | 按 Session 的 Host 选择：`set(session, { host, cwd } | undefined)` |

`sbx` 提供另一半：

- microVM，独立内核和 Docker Engine。
- SSH 端点，沙箱内没有 sshd。`sbx setup ssh` 写一条 `Host *.sbx` 通配块和 `ProxyCommand`。
- 工作区挂在与宿主相同的绝对路径。
- `sbx ls --format json`，报告 name、status、`created_at`、workspace 和缺失挂载。
- 出网策略，由 `sbx` 管理。

两边之间有三个缺口：

1. 发现器读 OpenSSH 配置，只接受具体 `Host` 别名；`sbx setup ssh` 写的是 `Host *.sbx`。
2. transport 只在固定指纹或 `confirm` 回调下接受未知 host key；内置工具都不传，第一次远程调用会以 `EXEC_HOST_SSH_HOST_KEY_UNTRUSTED` 失败。
3. DSH Desktop 的 Host 跑在 Electron 的 V8 里，把 `node:v8` 帧序列化为 `0xff10`。执行 daemon 跑官方 Node，只读 `0xff0f`，会拒绝握手。这是 [discussion #15441](https://github.com/deepseek-ai/deepseek-harness/discussions/15441)；CLI 的 Host 跑官方 Node，不受影响。

## 架构

```mermaid
flowchart TB
  subgraph HOST["宿主：DSH Desktop"]
    UI["会话窗口<br/>New Session → Host 行"]
    SEL["ctx.toolExecHosts<br/>按会话记录 host 与 cwd"]
    TOOLS["可路由工具<br/>bash · read · write · edit · apply_patch · glob · grep"]
    TEH["tool-exec-host"]
    REG["exec-host 注册表"]
    DISC["exec-host-ssh-config"]
    TR["exec-host-ssh transport"]
    PLUGIN["dsh-sbx：sbx-configgen"]
    STATE["$DSH_HOME/state/sbx/<br/>ssh_config · trusted.json · node-shim.json"]
    KNOWN["$DSH_HOME/state/exec-host-ssh/known_hosts"]
  end

  subgraph VM["Docker Sandbox：microVM"]
    SHIM["ssh.node shim<br/>只在 daemon 启动时"]
    DAEMON["exec-host daemon<br/>Node 24"]
    DEFS["工具定义<br/>shell · 文件 I/O · 搜索"]
  end

  SBX["sbx CLI"]

  UI --> SEL
  SEL -.->|"每次调用读取"| TEH
  TOOLS --> TEH --> REG --> TR
  PLUGIN -->|"sbx ls"| SBX
  PLUGIN -->|"写入"| STATE
  PLUGIN -->|"记录"| KNOWN
  PLUGIN -->|"安装进运行中的沙箱"| SHIM
  STATE -->|"ssh_config"| DISC
  DISC -->|"注册"| REG
  KNOWN --> TR
  TR -->|"ssh NAME.sbx<br/>ProxyCommand: sbx"| SHIM --> DAEMON --> DEFS
```

插件只写状态和安装 shim；它不路由工具调用。连接、协议、工具路由都是官方栈。

模型请求、web 工具、Session 存储和 UI 留在宿主。没有执行主机路由的工具在远程 Host 上不会运行：调用会被以 "runs only on the local host" 拒绝。

## 插件生命周期

```mermaid
sequenceDiagram
  autonumber
  participant SBX as sbx CLI
  participant CFG as sbx-configgen（插件）
  participant FS as $DSH_HOME/state
  participant SSH as ssh
  participant DISC as exec-host-ssh-config
  participant REG as exec-host 注册表
  participant UI as Host 行

  loop 每 refreshMs（默认 5 秒）
    CFG->>SBX: sbx ls --format json
    SBX-->>CFG: name · status · created_at · workspace
    CFG->>FS: 写 ssh_config（每个可用沙箱一条具体的 Host）
    alt 沙箱在运行，或 trust 为 all
      CFG->>SSH: 探测 NAME.sbx
      SSH->>FS: 记录主机密钥到 known_hosts（按 created_at）
      CFG->>SSH: 安装 dsh-sbx-node 和过滤器（PATH 上要有 Node）
    end
  end

  DISC->>FS: 读 ssh_config 和 known_hosts
  DISC->>REG: 注册 sbx-NAME.sbx
  REG->>UI: 出现 Host 条目
  Note over CFG,UI: trust 为 running 时不会启动沙箱。第一次连接会启动停着的沙箱 —— 那次调用可能失败一次，等下次刷新记录密钥并安装 shim 后重试即可。
```

源码在 `src/`：`index.ts` 是 `sbx-configgen`，`sandbox.ts` 是备选的 sandbox mode provider，`sandbox-list.ts` 校验 `sbx ls` 输出，`tools/` 放 doctor 和包内容检查。TypeScript 编译成提交在仓库里的 `lib/`。

插件写的文件：

| 路径 | 用途 |
|---|---|
| `$DSH_HOME/state/sbx/ssh_config` | 每个可用沙箱一条具体的 `Host <name>.sbx`，带 `ProxyCommand` |
| `$DSH_HOME/state/sbx/trusted.json` | 已记录的主机密钥属于哪个沙箱实例（`created_at`） |
| `$DSH_HOME/state/sbx/node-shim.json` | 哪个沙箱实例已装帧 shim |
| `$DSH_HOME/state/exec-host-ssh/known_hosts` | transport 校验的主机密钥 |
| `/home/agent/.local/bin/dsh-sbx-node`、`/home/agent/.local/bin/dsh-sbx-filter.mjs`（沙箱内） | 帧 shim |

### 配置

`sbx-configgen` 行接受这些 key：

| Key | 默认 | 含义 |
|---|---|---|
| `refreshMs` | `5000` | 多久重读一次 `sbx ls` |
| `trust` | `running` | 只对运行中的沙箱记录密钥、安装 shim，不会启动沙箱。`all` 也启动停着的沙箱，所以第一次调用就能成功。`none` 把信任交给固定指纹，不装 shim |
| `sandboxes.include` / `sandboxes.exclude` | `[]` | 白名单 / 黑名单；include 为空表示所有工作区和挂载仍在的沙箱 |
| `nodeShim` | `true` | 把帧 shim 装进运行中的沙箱 |

包内 `exec-host-ssh-config` 行把 `ssh.node` 指向 shim。profile patch 如果覆盖了那一行，必须重写 `ssh.node`，否则 Desktop 的修复就丢了。去掉它就是退回 transport 自己管理的 Node 安装：CLI 的 Host 能用，Desktop 的 Host 不行。

## 一次工具调用

```mermaid
sequenceDiagram
  autonumber
  participant A as Agent
  participant TH as tool-exec-host
  participant REG as exec-host 注册表
  participant TR as exec-host-ssh transport
  participant SSH as ssh（经 sbx proxy）
  participant SHIM as ssh.node shim（VM 内）
  participant D as exec-host daemon（VM 内）
  participant DEF as 工具定义（VM 内）

  A->>TH: 工具调用（bash、read、write 等带路由的工具）
  Note over TH: 会话的 Host 和 cwd 来自 ctx.toolExecHosts
  TH->>REG: run(definition, handle, args)
  REG->>TR: 取得 handle 的通道
  TR->>SSH: ssh -F ssh_config NAME.sbx
  SSH->>SHIM: 启动 ssh.node ... serve --stdio
  Note over SHIM: 只在 daemon 启动时：host→daemon 帧以 0xff10 开头，第 2 个字节改成 0xff0f
  SHIM->>D: 真正的 Node，stdin 经过过滤
  TR->>SSH: 运行请求（带长度前缀的 node:v8 帧）
  SSH->>SHIM: 字节
  SHIM->>D: 字节（帧版本已修正）
  D->>DEF: 按会话的沙箱策略执行
  DEF-->>D: 结果
  D-->>SHIM: 结果帧（0xff0f）
  SHIM-->>SSH: 透传
  SSH-->>TR: 结果
  TR-->>REG: 结果
  REG-->>TH: 结果
  TH-->>A: 工具结果
  Note over TH,DEF: 没有执行主机路由的工具在远程 Host 上会被拒绝。
```

Session 选择里的 `cwd` 是命令的起始目录，在沙箱侧解析，必须存在。工作区挂载在同一绝对路径时，它就是用户看到的那个目录。文件工具用执行主机的文件系统实现，所以操作的是沙箱看到的挂载。

## 帧 shim

问题是一个 `node:v8` 序列化的版本字节。Electron 的 V8（Desktop 的 Host）写出的载荷以 `ff 10` 开头；官方 Node（daemon）只接受 `ff 0f`，另一种会被拒绝。对这个协议会发送的消息来说，载荷其余部分兼容。

shim 由两部分组成，只为修正这一条连接上的一个方向的一个字节：

- `dsh-sbx-node` 是一个当作 `ssh.node` 使用的 shell 包装脚本。daemon 启动（`serve --stdio`）时，它让真正的 Node 的 stdin 经过 `dsh-sbx-filter.mjs`；其他调用——版本探测、bootstrap 脚本——直接 exec 真正的 Node。
- 过滤器按协议 4 字节大端长度切帧，把每个 host→daemon 帧的第 2 个字节从 `0x10` 改成 `0x0f`。daemon 发回的帧本来就是 `0xff0f`，Electron 能读，所以反方向不动。

插件把 shim 装进运行中的沙箱，并把沙箱实例记在 `node-shim.json`；重建后的沙箱会重新装。包装脚本嵌入的是安装时通过 `command -v node` 解析到的路径，所以沙箱的 `PATH` 上必须有 Node。用 kit 预装是最原生的办法；新建的 `shell` 沙箱没有。

等 [discussion #15441](https://github.com/deepseek-ai/deepseek-harness/discussions/15441) 在上游修好后，设 `nodeShim: false` 并去掉 `ssh.node`，transport 就会自己下载并运行 Node 24.22.3。

## 决策与备选方案

- **用官方执行主机栈，不写自定义 provider 或 transport。** 注册表、SSH transport、daemon、工具路由和 Host 行都来自 DSH。插件只补发现、信任和帧三个缺口。早期考虑过自定义 provider，那只会重复路由，没有收益。
- **在 DSH 状态里自动记录主机密钥，而不是固定指纹。** 插件用与 `sbx setup ssh` 相同的免认证探测，把 key 记进 `$DSH_HOME/state/exec-host-ssh/known_hosts`；不读也不改 `~/.ssh`。重建的沙箱会换新 key，所以记录按 `created_at` 区分。
- **用帧 shim，而不是要求走 CLI Host。** Desktop 才是执行主机栈有价值的地方；要求另开 CLI profile 就等于放弃桌面窗口。代价是沙箱要有 Node，以及一个上游协议 bug 的绕过。
- **删除 dsh-remote。** 它是另一套工具层（`rw_*`）和自己的 SSH 栈，不是 DSH 自己的工具。0.3.2 作为可选互通加入，0.3.9 删除。
- **sandbox mode 保留为窄备选。** `dsh-sbx/sandbox` 用 `sbx exec NAME -- <argv>` 回应 `ctx.sandbox.confine`，把整个 profile 的每条 bash 都放进一个沙箱。它只覆盖 bash，文件工具仍在宿主；它是给不想要按会话选 Host 的人用的。配置见 README。
- **未实现：** DSH 放进沙箱（headless + kit + secret 注入）、侧栏面板、面向模型的 `sbx_*` 工具。它们不在当前范围；kit 仍然可以作为给沙箱预装 Node 的办法。

## 限制与兼容性

- 只有带执行主机路由的工具会跑在远程；其他工具在远程 Host 上按设计失败。
- SSH 不转发环境变量。
- 远程命令受 Session 的沙箱策略约束，由 daemon 的 `bwrap` 限制；没有 `bwrap` 的目标会拒绝受限命令。
- 执行 daemon、transport 和 Host 选项都是上游实验性能力。`engines.dsh` 固定在 `>=0.3.0-rc.1 <0.4.0-0`。
- sbx 不是 DSH 官方支持的对象，反过来也一样。这是集成，不是支持承诺。
- DSH Desktop 需要帧 shim，shim 需要沙箱里有 Node；两者都依赖上游的帧修复。
- Windows 未测。
- 模型请求和没有执行主机路由的工具仍在宿主上运行。

## 验证

在 DSH Desktop 0.3.0-rc.1、macOS arm64、sbx 0.54.0 上测过，沙箱内 Node 试过 24.22.3 和 24.24.0：

- `execHosts.capabilities()` 返回 `platform: linux`、工作区作为 `cwd`、`sandbox.runners: ["bwrap"]`、`enforcement: full`。
- `execHosts.define()` 发出到 daemon 的定义执行后返回 `Linux ... aarch64`、用户 `agent`、工作区路径。
- Host 是沙箱的 Session 里，`bash` 在沙箱中运行，`read`、`write`、`grep` 在沙箱文件系统上工作；只在宿主存在的路径对 `read` 和 `grep` 不可见。
- 清空 `node-shim.json` 并启动沙箱后，插件在下一次刷新中重新安装 shim。
- `npm test` 通过。

上述检查没有覆盖：从 Desktop UI 点选 Host（实际调用的是同一个 `toolExecHosts.set` 服务）、`edit`、`apply_patch`、`glob` 单独验证、`danger-full-access` 的 Session、Windows。

要复现核心检查：运行 `npm run doctor`，在 Session 里选沙箱 Host，执行 `uname -a`；它应该报出沙箱的 Linux 内核、用户 `agent`、工作区路径。只在宿主存在的路径用 `read` 应该读不到。

## 参考

- DSH 帧/编解码问题：[discussion #15441](https://github.com/deepseek-ai/deepseek-harness/discussions/15441)
- 仓库：https://github.com/jasonz-ncc42/dsh-sbx
