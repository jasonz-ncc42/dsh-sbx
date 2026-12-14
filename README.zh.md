<div align="center">
  <img src="./icon.svg" width="64" alt="dsh-sbx icon" />
  <h1>dsh-sbx</h1>
  <p><b>把 Docker Sandboxes 变成 DeepSeek Harness 的执行主机——命令和文件读写跑在 microVM 里，界面仍然是你本机的项目。</b></p>

  <p>
    <a href="https://github.com/jasonz-ncc42/dsh-sbx/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/jasonz-ncc42/dsh-sbx/actions/workflows/ci.yml/badge.svg" /></a>
    <a href="https://github.com/jasonz-ncc42/dsh-sbx/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/jasonz-ncc42/dsh-sbx" /></a>
    <a href="https://opensource.org/licenses/MIT"><img alt="License: MIT" src="https://img.shields.io/badge/License-MIT-yellow.svg" /></a>
    <a href="https://www.npmjs.com/package/@deepseek-ai/dsh"><img alt="Supported DSH versions: 0.3.0-rc.1+" src="https://img.shields.io/badge/DSH-0.3.0--rc.1%2B-4d6bfe" /></a>
    <a href="https://github.com/topics/dsh-plugin"><img alt="topic: dsh-plugin" src="https://img.shields.io/badge/topic-dsh--plugin-7a3ef3" /></a>
  </p>

  <p>
    🌏 <a href="./README.md">English</a> · <b>中文</b>
  </p>

  <p>
    <a href="#为什么需要它">为什么需要它</a> ·
    <a href="#它是怎么工作的">工作原理</a> ·
    <a href="#安装">安装</a> ·
    <a href="#配置">配置</a> ·
    <a href="#主机密钥信任">主机密钥信任</a> ·
    <a href="#限制">限制</a>
  </p>
</div>

```sh
dsh plugin --profile desktop add github:jasonz-ncc42/dsh-sbx
```

```
New Session → Host：sbx-dsh-probe.sbx → /home/agent/workspace
  bash  → 跑在沙箱里（microVM，独立内核）
  read  → 读沙箱的文件系统
  diff  → 仍然是你本机的改动
```

---

## 为什么需要它

### 问题

Agent 说它要跑 `npm test`、`make`，或者某个脚手架脚本。那是你还没读过的代码，而默认情况下它跑在**你的机器上**——你的内核、你的 Docker daemon、你的 `~/.ssh`、你的家目录。

DSH 能在宿主上约束 `bash`，但那是**进程级沙箱**：bwrap/landlock 与宿主共享内核、共享文件系统。它只是缩小了一条命令能碰到的东西，并没有给这条命令一台自己的机器。

### 现成的解法

[Docker Sandboxes](https://docs.docker.com/ai/sandboxes/) 给每个 agent 一台 **microVM**：独立内核、独立 Docker Engine、由宿主侧代理执行的「默认拒绝」网络策略，工作区还挂载在与宿主相同的绝对路径上。这正是「不可信的构建 / 测试 / agent 代码」想要的东西。

### 缺的那一环

DSH `0.3.0-rc.1` 其实已经带了整套执行主机栈——注册表、SSH transport、工具路由，以及 New Session 里的 **Host** 选择。它做不到的，是看见 Docker Sandboxes：

- 它的 SSH 发现器读配置文件，**只接受具体的 `Host` 别名**；而 `sbx setup ssh` 只写一条通配块 `Host *.sbx`。
- 于是，在一台满是沙箱的机器上启用官方执行主机 bundle，Host 列表是**空的**。
- 就算你手工写出具体别名，第一次远程调用仍然会失败：transport 不接受未知主机密钥，除非发起调用的那一方提供 `confirm` 回调——**内置工具调用没有一个提供**——于是你会拿到 `EXEC_HOST_SSH_HOST_KEY_UNTRUSTED`，让你把指纹手工填进 `hostKeys`；沙箱一重建，又全废。

官方目录和社区市场里都没有插件补这一环（已核对随发行版提供的目录与社区市场）。这个插件只做这件事：给每个沙箱写一条具体 `Host`，把 transport 坚持要的主机密钥记录下来，其余全部复用官方组件。

### 与其他方案对比

| | `bash` 跑在 | `read` / `write` / `edit` 在 | 内核 | 出网策略 | DSH 界面 |
|---|---|---|---|---|---|
| 裸 DSH | 宿主 | 宿主 | 你的 | — | 完整 |
| DSH 内置沙箱（bwrap/landlock） | 宿主上的受限进程 | 宿主 | 你的 | — | 完整 |
| **dsh-sbx（本插件）** | microVM | microVM | 沙箱自己的 | `sbx` 代理白名单 | 完整，本地文件照常显示 |
| 把 DSH 放进沙箱（kit） | microVM | microVM | 沙箱自己的 | `sbx` 代理白名单 | 无界面，headless |

模型请求仍然从宿主上的 DSH 进程发出，所以 **API key 永远不会进沙箱**——VM 只看得到工具调用。

## 它是怎么工作的

```
┌─────────────── DSH（宿主）───────────────┐
│ dsh-sbx bundle                           │
│  ├─ sbx-configgen   sbx ls → ssh_config  │
│  │                  + 记录主机密钥        │
│  ├─ exec-host       （官方）              │
│  ├─ exec-host-ssh-config（官方）          │
│  ├─ tool-exec-host  （官方）              │
│  └─ client-ui-exec-host（官方）           │
└──────▲───────────────────────┬───────────┘
       │ ssh <name>.sbx        │ ssh_config
       │ （ProxyCommand: sbx）  │
┌──────┴───────────────────────▼───────────┐
│ Docker Sandbox（microVM）                │
│  没有 sshd——SSH 终止在 sbx daemon 上      │
└──────────────────────────────────────────┘
```

1. **`sbx-configgen`** 每隔几秒读一次 `sbx ls --format json`，写 `$DSH_HOME/state/sbx/ssh_config`：每个可用沙箱一条具体 `Host <name>.sbx`。工作区或宿主挂载已经不存在的沙箱会被跳过（`sbx ls` 会报 `workspace_missing` / `mount_missing`）。
2. 它还会把每个沙箱的 **SSH 主机密钥**写进 `$DSH_HOME/state/exec-host-ssh/known_hosts`（transport 最先读的文件），用的正是 `sbx setup ssh` 那套免认证 `ssh` 探测。**不读 `~/.ssh` 做信任判断，也不改它。**
3. 官方 `exec-host-ssh-config` 把每条具体别名变成执行主机；`tool-exec-host` 路由支持 host 的工具；`client-ui-exec-host` 渲染 **Host** 那一行。

会跑在所选 Host 上的工具：`bash`、`read`、`write`、`edit`、`apply_patch`、`glob`、`grep`，以及它们背后的文件元数据调用。其余工具仍在本地，在远程 Host 上失败是设计行为。

## 安装

```sh
# 直接从本仓库装（不需要 npm 发布）
dsh plugin --profile desktop add github:jasonz-ncc42/dsh-sbx

# 锁定版本
dsh plugin --profile desktop add github:jasonz-ncc42/dsh-sbx#v0.2.0

# 本地目录或打包好的 tgz
dsh plugin --profile desktop add ./dsh-sbx
dsh plugin --profile desktop add ./dsh-sbx-0.2.0.tgz
```

`dsh plugin add` 底层是 pnpm；因为包里声明了 `dsh.bundle`，它会把包追加进 profile 的 bundle 列表。重启 DSH，然后在 New Session 里选 Host。

> 之后计划发布到 npm，届时 `dsh plugin --profile desktop add dsh-sbx` 也能用。Git 安装不会自动更新——重新执行一次 `dsh plugin add` 即可升级。

**不要同时启用官方的 `@deepseek-ai/dsh-client-ui-exec-host` bundle**：本 bundle 已经插入了那四行，同一批行 id 出现两次不是受支持的组合。

### 前提

- Docker Sandboxes 已登录：`sbx login`，且 `sbx ls` 能列出沙箱。
- DSH `0.3.0-rc.1` 或 0.3.x 更新版本（执行主机是实验特性）。
- 沙箱首次使用需要网络，或者沙箱里已经装好 Node：
  - 默认：`sbx policy allow network --sandbox <name> nodejs.org:443 registry.npmjs.org:443`
  - 或者给 `exec-host-ssh-config` 行加 `ssh: { node: node }` 并预装 Node。

## 配置

在你 profile 的 `cordis.patch.yml` 里覆盖 `sbx-configgen` 行——patch 是**整块替换** config，所以需要的键要全部重写：

| 键 | 默认 | 含义 |
|---|---|---|
| `refreshMs` | `5000` | 多久重读一次 `sbx ls` |
| `trust` | `running` | `running` 只为运行中的沙箱记录密钥、绝不启动沙箱；`all` 会连已停止的一起启动，首次调用必定可用；`none` 交给你自己填 `hostKeys` 指纹 |
| `sandboxes.include` | `[]` | 沙箱名白名单；为空表示「所有工作区仍存在的沙箱」 |
| `sandboxes.exclude` | `[]` | 沙箱名黑名单 |

在 `trust: running` 下，选中一个**已停止**的沙箱，第一次工具调用可能失败一次：连接会把沙箱启动，下一次刷新（约 5 秒）记录密钥，重试即成功。不想有这一次失败，就把 `trust` 设成 `all`（代价是 DSH 启动时会拉起沙箱）。

## 主机密钥信任

`@deepseek-ai/dsh-exec-host-ssh` 严格校验主机密钥。未知密钥只有两条路：`ssh.hostKeys` 里固定指纹，或发起调用的那一方提供 `confirm` 回调——而内置工具调用都不提供。没有记录过的密钥，**每一次**远程调用都会失败，哪怕你在终端里 `ssh <name>.sbx` 是通的。

所以本 bundle 自己把密钥记下来（首次接触即信任，范围只在本 harness home 内）：

- `$DSH_HOME/state/exec-host-ssh/known_hosts` —— 已接受的密钥，权限 `0600`
- `$DSH_HOME/state/sbx/trusted.json` —— 每个密钥属于哪个沙箱实例（`created_at`）

同名沙箱重建会拿到新密钥；插件发现 `created_at` 变了就替换旧记录，而不是让严格校验永远失败。

手工排查时，按 transport 的姿势连：

```sh
ssh -F ~/.dsh/state/sbx/ssh_config -T -o BatchMode=yes \
    -o StrictHostKeyChecking=yes \
    -o UserKnownHostsFile="$HOME/.dsh/state/exec-host-ssh/known_hosts /dev/null" \
    -- <name>.sbx 'uname -a; id -un; pwd'
```

这里若报 `Host key verification failed`，说明密钥还没记录（检查 `trust`，以及沙箱是否在运行）。

## 限制

- 只有支持 host 路由的工具会跑远程，其余工具在远程 Host 上失败是设计行为。
- SSH 不转发环境变量；密钥类工具要从沙箱文件系统或存储的 secret 取。
- 远程命令按会话的沙箱策略执行，由 daemon 的 `bwrap` runner 约束；目标机器没有 `bwrap` 时受限命令会被拒绝（`SANDBOX_UNAVAILABLE`）。
- 执行主机是上游实验特性，DSH 升级可能变；`engines.dsh` 已按此收紧（`>=0.3.0-rc.1 <0.4.0-0`）。
- sbx 不是 DSH 官方支持的对象，DSH 也不是 Docker Sandboxes 官方支持的对象；这是一个集成，不是支持承诺。
- Windows 未验证。

## 开发

```sh
node --check index.js
node tools/assert-package-files.mjs   # 断言发布包内容
npm test                              # 上面两步
```

插件不 import 任何 DSH 包：它只调 `sbx` 和 `ssh`，并写 harness home 下的文件。

### 发布

改 `package.json` 的 `version`，提交后打 tag 推送：

```sh
git tag vX.Y.Z && git push origin main --tags
```

`npm test`（含 prepack 钩子）会断言 tarball 内容。要发 npm 时执行 `npm publish`。

## 许可证

MIT
