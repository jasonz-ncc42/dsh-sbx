<div align="center">
  <img src="./icon.svg" width="64" alt="dsh-sbx icon" />
  <h1>dsh-sbx</h1>
  <p><b>在 Docker Sandboxes 里运行 DeepSeek Harness 的 agent。</b><br/>
  把沙箱选成 Session 的 Host，agent 的命令和文件工具就都在它的 microVM 里跑。</p>

  <p>
    <a href="https://github.com/jasonz-ncc42/dsh-sbx/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/jasonz-ncc42/dsh-sbx/actions/workflows/ci.yml/badge.svg" /></a>
    <a href="https://github.com/jasonz-ncc42/dsh-sbx/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/jasonz-ncc42/dsh-sbx" /></a>
    <a href="https://opensource.org/licenses/MIT"><img alt="License: MIT" src="https://img.shields.io/badge/License-MIT-yellow.svg" /></a>
    <a href="https://www.npmjs.com/package/@deepseek-ai/dsh"><img alt="Supported DSH versions: 0.3.0-rc.1+" src="https://img.shields.io/badge/DSH-0.3.0--rc.1%2B-4d6bfe" /></a>
    <a href="https://github.com/topics/dsh-plugin"><img alt="topic: dsh-plugin" src="https://img.shields.io/badge/topic-dsh--plugin-7a3ef3" /></a>
  </p>

  <p>
    🌏 <b>中文</b> · <a href="./README.en.md">English</a>
  </p>

  <p>
    <a href="#背景">背景</a> ·
    <a href="#这个插件做什么">这个插件做什么</a> ·
    <a href="#要求">要求</a> ·
    <a href="#安装">安装</a> ·
    <a href="#快速开始">快速开始</a> ·
    <a href="#怎么工作">怎么工作</a> ·
    <a href="#和其他方案比较">和其他方案比较</a> ·
    <a href="https://github.com/jasonz-ncc42/dsh-sbx/blob/main/docs/DESIGN.md">设计</a> ·
    <a href="#配置">配置</a> ·
    <a href="#主机密钥和帧-shim">主机密钥和帧 shim</a> ·
    <a href="#沙箱模式">沙箱模式</a> ·
    <a href="#限制">限制</a> ·
    <a href="#卸载">卸载</a> ·
    <a href="#开发">开发</a>
  </p>
</div>

```sh
dsh plugin --profile desktop add github:jasonz-ncc42/dsh-sbx
```

```
New Session → Host：sbx-<name>.sbx → 挂载的工作区路径
  bash   → 沙箱里：microVM，独立内核
  read   → 沙箱的文件系统
  write  → 你本机项目看到的同一批文件
```

## 背景

Agent 要跑 `npm test`、`make`，或者某段脚手架脚本。这些是你还没读过的代码；没有沙箱 Host 时，它们就跑在你的机器上：你的内核、你的 Docker daemon、你的家目录。DSH 能在宿主上用 bwrap/landlock 限制 `bash`，但那是进程级沙箱，和宿主共用内核和文件系统。

DSH 已经自带「把工具放到另一台机器上执行」的机制。每个 Session 有一个 **Host**（在 New Session 里选），给那些支持执行主机的工具用：`bash`、`read`、`write`、`edit`、`apply_patch`、`glob`、`grep`。不选时 Host 是本机，工具就在运行 DSH 的这台机器上跑；选了远程 Host，DSH 会用 SSH 把工具定义送到那台机器上的 daemon 里执行。

### sbx 是什么

Docker Sandboxes（命令行是 `sbx`）是 Docker 提供的沙箱。每个沙箱是一台 microVM：有自己的 Linux 内核和 Docker Engine。它可以把宿主的一个目录挂载到相同的绝对路径，并提供一个 SSH 入口（沙箱里没有 sshd）。`sbx` 负责创建、启停沙箱，以及出网白名单、密钥这些策略。沙箱里的命令和文件操作跑在 microVM 里，不会碰宿主的内核、Docker daemon 和家目录。

所以 sbx 本来可以当这个 Host。但 DSH 官方那套目前还接不上：

1. Host 发现器读 OpenSSH 配置，只接受具体的 `Host` 别名；`sbx setup ssh` 写的是通配 `Host *.sbx`。
2. DSH 的 transport 要求主机密钥先被记录，而且内置工具不会弹确认；否则第一次远程调用会失败。
3. DSH Desktop 的 Host 跑在 Electron 的 V8 里，写出的 `node:v8` 帧版本和沙箱里官方 Node 的 daemon 不兼容，握手会被拒绝。CLI 的 Host 跑官方 Node，不受影响。

dsh-sbx 补的就是这三处；完整细节在[设计文档](https://github.com/jasonz-ncc42/dsh-sbx/blob/main/docs/DESIGN.md)。分工是：

| 部分 | 负责 |
|---|---|
| DSH Desktop | agent 循环、模型请求、Session 存储、UI；Host 选项和执行主机栈（连接、工具路由） |
| Docker Sandboxes（sbx） | microVM、工作区挂载、SSH 入口、出网/密钥/沙箱生命周期 |
| dsh-sbx | 让沙箱出现在 Host 列表里：写具体的 ssh 配置、记录 host key、安装 Desktop 的帧 shim |

## 这个插件做什么

选一个沙箱 Host 后：

| | 默认（本地 Host） | 选了沙箱 Host |
|---|---|---|
| `bash` | 宿主 | 沙箱 |
| `read`、`write`、`edit`、`apply_patch`、`glob`、`grep` | 宿主 | 沙箱 |
| agent 循环、模型请求、Session 存储、UI、插件代码、web 工具和其他没有执行主机路由的工具 | 宿主 | 宿主 |

宿主只运行 DSH 本身，不执行 agent 的命令或文件操作。没有执行主机路由的工具在远程 Host 上不会运行；调用会失败（"runs only on the local host"），那部分工作需要本地 Host 的 Session。

Session 的沙箱策略在沙箱内照样生效：daemon 按 Session 的权限预设用 `bwrap` 限制命令。选 `danger-full-access`，agent 在 VM 里就是完全权限，边界由 microVM 承担。

## 要求

- 已经 `sbx login`，`sbx ls` 能看到沙箱。
- 沙箱的 **`PATH` 里要有 Node**。执行 daemon 跑在 Node 上，帧 shim 安装时也要靠 `command -v node` 找到它。新建的 `shell` 沙箱没有 Node；用 kit（sbx 原生的环境定义）预装最省事，手动装进沙箱也行。测过 Node 24（24.22.3 和 24.24.0）。
- 工作区挂在与 Session cwd 相同的绝对路径上，这样文件工具和本地项目看到同一批文件。`sbx create --name <name> shell /absolute/path` 会做这件事。
- DSH 0.3.0-rc.1 或更新的 0.3.x。执行主机是实验性能力。
- 出网策略归 sbx。transport 的 bootstrap 在头一次连接时仍会从 `registry.npmjs.org` 取自己的 `ripgrep` 助手。它或 agent 的命令需要联网时，在沙箱上放行相应主机名：

  ```sh
  sbx policy allow network --sandbox <name> registry.npmjs.org:443 pypi.org:443 deb.debian.org:443
  ```

  插件本身不会往沙箱里下载任何东西。如果关掉 shim，transport 会退回自己下载 Node，还要放行 `nodejs.org:443`。

## 安装

```sh
# 直接从仓库装，不需要 npm 发布
dsh plugin --profile desktop add github:jasonz-ncc42/dsh-sbx

# 锁定某个 revision
dsh plugin --profile desktop add github:jasonz-ncc42/dsh-sbx#<tag>

# 本地 checkout，或自己打的 tarball
dsh plugin --profile desktop add ./dsh-sbx
dsh plugin --profile desktop add ./dsh-sbx-<version>.tgz
```

包声明了 `dsh.bundle`，所以会把自己加进 profile 的 bundle 列表。DSH Desktop 上也可以在 Plugins 页面安装同一个包。装完没有出现 Host 行的话，重载或重启 DSH。

git 安装直接用提交在仓库里的 `lib/` 构建产物，所以 pnpm 不需要在安装时批准执行构建脚本。

git 安装不会自动更新。升级要重跑 `dsh plugin add`。npm 发布在计划中，发布后 `add dsh-sbx` 也能用。

不要同时启用官方的 `@deepseek-ai/dsh-client-ui-exec-host` bundle：本 bundle 已经插入了这些 row，同一个 row id 出现两次不是受支持的组合。

## 快速开始

1. 先启动沙箱，给插件一次刷新（约 5 秒）再第一次用 Host。`sbx exec <name> -- true` 会启动它，插件随后记录主机密钥并安装 shim。如果你选的沙箱是停着的，第一次调用可能失败一次，重试即可。`trust: all` 会在 DSH 启动时预装。
2. 在 Session 里打开 **Host** 行，选 `sbx-<name>.sbx`，目录填挂载的工作区路径（例如 `/Users/you/project`，不是 `/home/agent`）。
3. 发一条消息。`uname -a` 会显示沙箱（Linux、用户 `agent`、工作区路径）。

Host 是按 Session 记的。新 Session 默认在本地 Host，需要重新选。

## 怎么工作

```
┌─────────────── DSH（宿主）────────────────────┐
│ dsh-sbx bundle                                  │
│  ├─ sbx-configgen   sbx ls → ssh_config         │
│  │                  + 主机密钥 + 帧 shim        │
│  ├─ exec-host           （官方）                │
│  ├─ exec-host-ssh-config（官方）                │
│  ├─ tool-exec-host      （官方）                │
│  └─ client-ui-exec-host （官方）                │
└──────▲───────────────────────────┬──────────────┘
       │ ssh <name>.sbx            │ ssh_config
       │ （ProxyCommand: sbx）      │
┌──────┴───────────────────────────▼──────────────┐
│ Docker Sandbox（microVM）                       │
│  node daemon（经帧 shim 启动）                   │
│  没有 sshd，SSH 终止在 sbx daemon 上             │
│  bash 和文件工具的定义在这里运行                 │
└─────────────────────────────────────────────────┘
```

1. `sbx-configgen` 每 5 秒读一次 `sbx ls --format json`，给每个可用沙箱在 `$DSH_HOME/state/sbx/ssh_config` 写一条具体的 `Host <name>.sbx`。工作区或宿主挂载没了的沙箱会被跳过（`sbx ls` 报 `workspace_missing` 或 `mount_missing`）。
2. 同一个插件用一次免认证 ssh 探测把每个沙箱的主机密钥记进 `$DSH_HOME/state/exec-host-ssh/known_hosts`；`~/.ssh` 既不用于信任判定，也不会被改。
3. 同一个插件把帧 shim 装进每个运行中的沙箱（`nodeShim`，默认开）：`/home/agent/.local/bin/dsh-sbx-node` 和 `dsh-sbx-filter.mjs`。bundle 的 `exec-host-ssh-config` 行把 `ssh.node` 指向这个 shim，transport 就通过它启动 daemon。shim 只改写 host→daemon 帧的版本字节，其他调用就是普通 Node。
4. 官方的 `exec-host-ssh-config` 把每个别名注册成执行主机，`tool-exec-host` 负责工具路由，`client-ui-exec-host` 画 Host 那一行。

插件生命周期和一次工具调用的示意图、帧 shim 的细节、方案取舍都在[设计文档](https://github.com/jasonz-ncc42/dsh-sbx/blob/main/docs/DESIGN.md)里。

## 和其他方案比较

| | `bash` 跑在 | 文件工具在哪 | 内核 | 出网 | DSH 界面 |
|---|---|---|---|---|---|
| 裸 DSH | 宿主 | 宿主 | 你的 | 不限制 | 完整 |
| DSH 内置沙箱 | 宿主上的受限进程 | 宿主 | 你的 | 不限制 | 完整 |
| DSH 装在 sbx kit 里 | 沙箱 | 沙箱 | 沙箱自己的 | `sbx` 白名单 | 另装一份 DSH |
| **dsh-sbx**，沙箱 Host | microVM | 沙箱 | 沙箱自己的 | `sbx` 白名单 | 完整，本地项目文件通过挂载可见 |

第三行是另一种思路：整个 DSH 连同模型请求一起进沙箱，适合 CI 里跑一次性任务，代价是桌面窗口。本 bundle 的模型请求仍从宿主进程发出，所以 API key 不进沙箱。

## 配置

覆盖 profile 的 `cordis.patch.yml` 里的 `sbx-configgen` 行。patch 会整体替换 `config` 对象，需要的 key 要全部重写：

| Key | 默认值 | 含义 |
|---|---|---|
| `refreshMs` | `5000` | 多久重读一次 `sbx ls` |
| `trust` | `running` | 只对运行中的沙箱记录主机密钥、安装 shim，不会启动沙箱。`all` 也会启动停着的沙箱，所以第一次调用就能成功。`none` 不记密钥也不装 shim，信任完全靠你自己固定指纹 |
| `sandboxes.include` | `[]` | 白名单。空表示所有工作区仍在的沙箱 |
| `sandboxes.exclude` | `[]` | 黑名单 |
| `nodeShim` | `true` | 把帧 shim 装进运行中的沙箱 |

`trust: running` 有一个小坑：选一个停着的沙箱时，第一次工具调用会失败——连接会把沙箱拉起来，约 5 秒后的下一次刷新会记录密钥并安装 shim，重试就通过。想避免这一次失败就设 `all`，代价是 DSH 启动时会启动沙箱。

bundle 的 `exec-host-ssh-config` 行把 `ssh.node` 指向 shim。如果你在自己的 patch 里覆盖了那一行，要重写 `ssh.node`，否则 Desktop 的修复就没了。去掉它就是退回 transport 自己下载 Node 的路径：CLI 的 Host 可以这么用，Desktop 的 Host 不行，因为帧不匹配。

## 主机密钥和帧 shim

### 主机密钥

`dsh-exec-host-ssh` 对没记录过的密钥是严格校验的：没有它，每次远程调用都会失败（`EXEC_HOST_SSH_HOST_KEY_UNTRUSTED`），哪怕你在终端里 `ssh <name>.sbx` 是通的。插件在第一次见到密钥时记录它，范围限于这个 harness home：

- `$DSH_HOME/state/exec-host-ssh/known_hosts`：接受的密钥，权限 0600
- `$DSH_HOME/state/sbx/trusted.json`：每个密钥对应哪个沙箱实例（`created_at`）

同名沙箱重建后会拿到新密钥。插件看到新的 `created_at` 就替换旧条目，否则严格校验会让这个名字永久连不上。

手动调试连接时，用 transport 自己的选项：

```sh
ssh -F ~/.dsh/state/sbx/ssh_config -T -o BatchMode=yes \
    -o StrictHostKeyChecking=yes \
    -o UserKnownHostsFile="$HOME/.dsh/state/exec-host-ssh/known_hosts /dev/null" \
    -- <name>.sbx 'uname -a; id -un; pwd'
```

如果这里报 `Host key verification failed`，说明密钥还没记录。先看沙箱是不是在运行，再看 `trust`。

### 帧 shim

Desktop 的 Host 跑在 Electron 的 V8 里，`node:v8` 帧格式是 `0xff10`；daemon 跑官方 Node，只认 `0xff0f`。载荷其余部分是兼容的。shim 是 `/home/agent/.local/bin/dsh-sbx-node` 里的一个 shell 包装脚本加它旁边的过滤脚本。transport 以 `ssh.node … serve --stdio` 启动 daemon；包装脚本随后启动真正的 Node，并把 stdin 接到过滤器上，把每个 host→daemon 帧的第 2 个字节从 `0x10` 改成 `0x0f`。daemon 发回的帧本来就是 `0xff0f`，Electron 能读；其他调用直接透传。CLI 的 Host 跑官方 Node，本来就不受这个帧问题影响。

插件把这两个文件装进运行中的沙箱（`nodeShim`，默认开），并在 `$DSH_HOME/state/sbx/node-shim.json` 记录沙箱实例，所以重建后的沙箱会重新装。包装脚本嵌入的是安装时通过 `command -v node` 解析到的路径。

在 DSH Desktop 0.3.0-rc.1 + sbx 0.54.0 上验证过：走 shim 的 `execHosts.capabilities()` 返回了 `platform: linux`、工作区路径作为 `cwd` 和 bwrap 强制；通过 `execHosts.define()` 在 daemon 上跑的定义返回 `Linux ... aarch64`、用户 `agent` 和工作区路径。Host 是沙箱的 Session 里，`bash`、`read`、`write`、`grep` 都在沙箱中运行；只在宿主上存在的路径从 `read` 和 `grep` 里找不到。

这是对 [discussion #15441](https://github.com/deepseek-ai/deepseek-harness/discussions/15441) 的绕过。上游修好后设 `nodeShim: false` 并去掉 `ssh.node`，transport 就会自己下载 Node。

## 沙箱模式

这是备选，不是主路径：它把整个 profile 的每一条 `bash` 都放进某一个沙箱，文件工具还留在宿主。上面的主路径是按 Session 的、bash 和文件工具都覆盖。只在你不想要 Host 选择、且只要 bash 进沙箱时用它。

DSH 的 bash 走的是 `ctx.sandbox.confine(argv, policy)` 这个接缝，不跨进程。本 bundle 为它提供了 provider：返回 `sbx exec <name> -- <argv>`。

在 profile patch 里启用，然后**重启** DSH：

```yaml
- id: sandbox
  disabled: true
- insert:
    - id: sandbox-sbx
      name: 'dsh-sbx/sandbox'
      config:
        sandbox: <your-sandbox>
```

会变成什么样：

- 每条 bash 调用都跑在那个沙箱里，包括 `danger-full-access` 的 Session：VM 里完全权限，宿主上什么都不做。沙箱的工作目录会设成 Session 的 `workspaceRoot`（如果报告了）。
- 文件工具（`read`、`write`、`edit`、`glob`、`grep`）仍在宿主上跑。工作区必须在沙箱里挂在与宿主相同的绝对路径上，否则两边改的是不同文件。
- 沙箱里需要命令要用的工具链。新建的 `shell` 沙箱没有 Node。
- 它作用于整个 profile：没有按 Session 的 Host 选择。
- 去掉这两项并重启，就切回本地。

在 DSH Desktop 0.3.0-rc.1 上用挂载了工作区的沙箱（预装了 Node）验证过：切换后 `bash` 工具报告沙箱的 Linux 内核、用户 `agent` 和工作区路径；只在宿主上存在的目录在沙箱里看不到，而沙箱里写的文件会出现在宿主上。

这个模式下只有 bash 进沙箱。`read`、`write`、`edit`、`glob`、`grep`、终端和其他子进程工具仍在宿主上，所以在 `danger-full-access` 下，这些工具仍然能改挂载工作区之外的宿主文件。在文件工具也能路由进沙箱之前，这些工具保持 Session 的 `workspace-write`。

在 DSH 运行时编辑 profile patch 也能切换：provider 会等旧的沙箱 provider 释放接缝，bash 工具随后恢复，不用重启。重启当然也可以。

## 限制

- 只有带执行主机路由的工具会跑在远程。其他工具在远程 Host 上按设计失败。
- SSH 不转发环境变量。token 要么在沙箱文件系统里，要么用 sbx secret。
- 远程命令仍受 Session 的沙箱策略约束，由 daemon 的 `bwrap` 限制。没有 `bwrap` 的目标会以 `SANDBOX_UNAVAILABLE` 拒绝受限命令。
- 执行 daemon、transport 和 Host 选项都是上游实验性能力，所以 `engines.dsh` 锁在 `>=0.3.0-rc.1 <0.4.0-0`。
- sbx 不是 DSH 官方支持的对象，反过来也一样。这是集成，不是支持承诺。
- Desktop 需要帧 shim（见上），shim 又需要沙箱里有 Node。两者都是对 [discussion #15441](https://github.com/deepseek-ai/deepseek-harness/discussions/15441) 的绕过。
- Windows 未测。
- 模型请求和没有执行主机路由的工具仍在宿主上运行。沙箱是 agent 命令和文件操作的边界，不是 DSH 所有行为的边界。

## 卸载

在桌面端的 Plugins 页面卸载 bundle，或运行 `dsh plugin --profile desktop remove dsh-sbx`。然后删除它写出的状态（`$DSH_HOME` 默认是 `~/.dsh`）：

```sh
rm -rf "$DSH_HOME/state/sbx"                          # ssh_config、trusted.json、node-shim.json
rm -f  "$DSH_HOME/state/exec-host-ssh/known_hosts"    # 为沙箱记录的主机密钥
```

如果这个 profile 还用了其他 SSH 执行主机，只删 known_hosts 里 `*.sbx` 的条目，别删整个文件。如果 profile patch 覆盖过 `exec-host-ssh-config`，把那段覆盖也删掉。沙箱里留下的 shim 在没人通过它们启动 daemon 后就不起作用；`sbx rm` 会随沙箱一起删掉。

## 开发

```sh
npm install
npm run typecheck                     # tsc --noEmit
npm run build                         # src/ -> lib/
npm test                              # typecheck、build、检查发布 tarball 的内容
```

插件源码是 `src/` 下的 TypeScript，由 `tsc` 编译到 `lib/`。`lib/` 会提交进仓库，因为 `github:` 安装拉的是仓库内容、不会执行构建。改完 `src/` 后运行 `npm run build`，并把 `src/` 和 `lib/` 一起提交。CI 会检查 `lib/` 是否过期。

不想打开 Session 就想检查一台机器时，运行 `npm run doctor`。它会验证 `sbx` 登录、生成的配置、记录的主机密钥和一条用 transport 自己的选项建立的 ssh 连接，然后报告 daemon 是否已经到达沙箱。同一个脚本也在包里：`node "$DSH_HOME/profiles/<profile>/node_modules/dsh-sbx/lib/tools/preflight.js"`。

运行时不会 import 任何 DSH 包。`@deepseek-ai/cordis` 只用于类型（开发依赖；发布的声明文件通过 peer 引用它），编译后的 JavaScript 里不会出现。插件只调用 `sbx` 和 `ssh`，并在 harness home 下写文件。

发布：改 `package.json` 的 `version`，运行 `npm run build`，提交 `src/` 和 `lib/`，打 tag，推送。

```sh
git tag vX.Y.Z && git push origin main --tags
```

`prepack` 钩子会构建 `lib/`，`npm test` 会检查 tarball 的内容。需要走 npm 发布时再运行 `npm publish`。

## 许可

MIT
