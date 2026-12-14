<div align="center">
  <img src="./icon.svg" width="64" alt="dsh-sbx icon" />
  <h1>dsh-sbx</h1>
  <p><b>在 DeepSeek Harness 里，把 Docker Sandboxes 当成执行主机。</b><br/>
  命令和文件读写跑在沙箱里，窗口里看到的还是你本机的项目。</p>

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
    <a href="#它解决什么">它解决什么</a> ·
    <a href="#为什么官方那套看不见-sbx">为什么看不见 sbx</a> ·
    <a href="#和别的做法比">和别的做法比</a> ·
    <a href="#安装">安装</a> ·
    <a href="#配置">配置</a> ·
    <a href="#主机密钥">主机密钥</a> ·
    <a href="#限制">限制</a>
  </p>
</div>

```sh
dsh plugin --profile desktop add github:jasonz-ncc42/dsh-sbx
```

```
New Session → Host：sbx-dsh-probe.sbx → /home/agent/workspace
  bash  → 沙箱里（microVM，独立内核）
  read  → 沙箱的文件系统
  diff  → 你本机的改动
```

## 它解决什么

Agent 说它要跑 `npm test`、`make`、或者某段脚手架脚本。这些是你还没读过的代码，默认就跑在你的机器上：你的内核、你的 Docker daemon、你的家目录。

DSH 自带的沙箱（bwrap / landlock）能挡掉一部分，但它是进程级的，和宿主共用内核，也共用文件系统。命令能碰的东西变少了，可它终究没有一台自己的机器。

Docker Sandboxes 是 microVM：独立内核、独立 Docker Engine，出网默认全拒、按域名白名单放行。工作区挂载在与宿主相同的绝对路径上，所以 `read`、`write` 看到的还是同一批文件。

这套东西和 DSH 其实很配，只是两边不认识。

## 为什么官方那套看不见 sbx

DSH 0.3.0-rc.1 已经带了完整的执行主机栈：注册表、SSH transport、工具路由，还有 New Session 里的 **Host** 选项。装上它之后 Host 列表还是空的，原因有两个，都在源码里。

第一个是 SSH 发现器只认**具体的 Host 别名**。它读配置文件，看见 `Host *.sbx` 这种通配直接跳过。而 `sbx setup ssh` 写的正好就是一条通配：

```
Host *.sbx
```

第二个更麻烦。`dsh-exec-host-ssh` 对主机密钥是严格校验的，遇到没记录过的密钥只接受两种结果：你事先在 `ssh.hostKeys` 里写死指纹，或者发起调用的那一方提供一个 `confirm` 回调。翻遍 `tool-bash`、`tool-fs`、`fs-exec-host`、`tool-exec-host`，没有一个传这个回调。所以第一次远程调用必然报：

```
EXEC_HOST_SSH_HOST_KEY_UNTRUSTED
```

报错里会给你指纹，让你手工填进配置。填完能用，沙箱一重建又失效，因为同名沙箱会拿到新密钥。

这个插件就补这两处。沙箱列表、真正的连接和工具路由都是官方组件在做，这里只负责写配置文件和记密钥。

## 和别的做法比

| | `bash` 跑在 | 文件工具在哪 | 内核 | 出网 | DSH 界面 |
|---|---|---|---|---|---|
| 裸 DSH | 宿主 | 宿主 | 你的 | 不限制 | 完整 |
| DSH 内置沙箱 | 宿主上的受限进程 | 宿主 | 你的 | 不限制 | 完整 |
| **dsh-sbx** | microVM | 沙箱 | 沙箱自己的 | `sbx` 白名单 | 完整，本地文件照常显示 |
| DSH 放进沙箱（kit） | microVM | 沙箱 | 沙箱自己的 | `sbx` 白名单 | 只有命令行 |

最后一行是另一种思路：整个 DSH 连同模型请求一起进沙箱，适合 CI 里跑一次性任务。代价是没有窗口。模型请求现在仍然从宿主发出，所以 API key 不会进沙箱。

## 怎么工作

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
│  没有 sshd，SSH 终止在 sbx daemon 上      │
└──────────────────────────────────────────┘
```

1. `sbx-configgen` 每 5 秒读一次 `sbx ls --format json`，把每个可用沙箱写成一条具体的 `Host <name>.sbx`，落在 `$DSH_HOME/state/sbx/ssh_config`。工作区或宿主挂载已经没了的沙箱跳过，`sbx ls` 会给出 `workspace_missing` / `mount_missing`。
2. 同一个插件顺手记录每个沙箱的 SSH 主机密钥，写进 `$DSH_HOME/state/exec-host-ssh/known_hosts`。做法和 `sbx setup ssh` 一样：一次免认证的 ssh 探测，key 由 ssh 自己记下来。`~/.ssh` 既不参与信任判断也不被修改。
3. 官方的 `exec-host-ssh-config` 把每条别名注册成执行主机，`tool-exec-host` 负责路由，`client-ui-exec-host` 画出 Host 那一行。

会跑在沙箱里的工具：`bash`、`read`、`write`、`edit`、`apply_patch`、`glob`、`grep`，以及它们底下的文件元数据调用。其他工具仍在本地，在远程 Host 上失败是设计如此。

## 安装

```sh
# 直接从本仓库装，不需要 npm 发布
dsh plugin --profile desktop add github:jasonz-ncc42/dsh-sbx

# 锁版本
dsh plugin --profile desktop add github:jasonz-ncc42/dsh-sbx#v0.2.0

# 本地目录，或者自己打的包
dsh plugin --profile desktop add ./dsh-sbx
dsh plugin --profile desktop add ./dsh-sbx-0.2.0.tgz
```

`dsh plugin add` 底层是 pnpm。包里声明了 `dsh.bundle`，所以装完会自己进 profile 的 bundle 列表。重启 DSH，在 New Session 里选 Host 就行。

Git 安装不会自动更新，升级就重跑一次 `dsh plugin add`。之后打算发 npm，到时候 `add dsh-sbx` 也能用。

别同时启用官方的 `@deepseek-ai/dsh-client-ui-exec-host`。这个 bundle 已经插入了那四行，同一批行 id 出现两次不是受支持的组合。

### 前提

- `sbx login` 过，`sbx ls` 能列出沙箱。
- DSH 0.3.0-rc.1 或更新的 0.3.x（执行主机是实验特性）。
- 沙箱里能出网，或者已经装好 Node。默认走托管安装：
  `sbx policy allow network --sandbox <name> nodejs.org:443 registry.npmjs.org:443`
  不想给它开网，就给 `exec-host-ssh-config` 行加 `ssh: { node: node }`，前提是沙箱里本来就有 Node。

## 配置

覆盖 profile 里 `cordis.patch.yml` 的 `sbx-configgen` 行。patch 是整块替换 config，需要哪几个键就把全部写上：

| 键 | 默认 | 含义 |
|---|---|---|
| `refreshMs` | `5000` | 多久重读一次 `sbx ls` |
| `trust` | `running` | 只为运行中的沙箱记录密钥，绝不启动沙箱。`all` 连已停止的一起启动，首次调用必定可用。`none` 交给你自己填指纹 |
| `sandboxes.include` | `[]` | 白名单。留空就是所有工作区还在的沙箱 |
| `sandboxes.exclude` | `[]` | 黑名单 |

`trust: running` 有个小坑：选中已停止的沙箱，第一次工具调用可能失败一次。连接会把沙箱启动，下一次刷新（约 5 秒）记下密钥，重试就过了。不想遇到这一次失败，设成 `all`，代价是 DSH 启动时会拉起沙箱。

## 主机密钥

`dsh-exec-host-ssh` 对未知主机密钥的严格程度，上一节说过。没有记录过的密钥，每一次远程调用都会失败，哪怕你在终端里 `ssh <name>.sbx` 是通的。

插件自己记，首次接触即信任，范围只在本 harness home：

- `$DSH_HOME/state/exec-host-ssh/known_hosts`：已接受的密钥，权限 0600
- `$DSH_HOME/state/sbx/trusted.json`：每个密钥属于哪个沙箱实例（`created_at`）

同名沙箱重建会拿到新密钥。插件发现 `created_at` 变了就替换旧记录，否则严格校验会让这个沙箱永远连不上。

手工排查时照 transport 的连法来：

```sh
ssh -F ~/.dsh/state/sbx/ssh_config -T -o BatchMode=yes \
    -o StrictHostKeyChecking=yes \
    -o UserKnownHostsFile="$HOME/.dsh/state/exec-host-ssh/known_hosts /dev/null" \
    -- <name>.sbx 'uname -a; id -un; pwd'
```

如果这里报 `Host key verification failed`，说明密钥还没记上。先看沙箱是不是在运行，再看 `trust` 设的是哪个值。
## 和 dsh-remote 配合（可选，默认关闭）

这只是备选，不是主路径：dsh-remote 是工具层（`rw_*`），而本 bundle 的目标是让 DSH 自己的工具能用上沙箱。

装了 [dsh-remote](https://www.npmjs.com/package/dsh-remote) 的话，在 `sbx-configgen` 行上设 `dshRemote: true`，本 bundle 就会把每个沙箱注册成它的机器。dsh-remote 会用自己的系统 ssh 后端连沙箱，于是 `rw_exec`、`rw_edit`、`rw_list_dir` 等工具能在沙箱里跑——不经过执行主机 daemon，也就不受「限制」里那个编解码问题的影响。

前提是系统 `ssh` 能解析 `<name>.sbx`。给 `~/.ssh/config` 加一行：

```
Include ~/.dsh/state/sbx/ssh_config
```

`sbx setup ssh` 在这条路上帮不上忙：它写的是 `Match originalhost` 块，而 dsh-remote 的配置解析把 `Match` 当成未知段。它能解析的是具体的 `Host` 块，这正是本 bundle 生成的格式。

地址可解析之后，下一次刷新会注册一台名叫 `Docker Sandbox <name>` 的机器（id 为 `sbx-<name>`）。沙箱被删时机器也删掉；你在 dsh-remote 里手动删掉的机器不会被加回来。不想要这个联动，在 `sbx-configgen` 行上设 `dshRemote: false`。

dsh-remote 始终是工具层：它的 `rw_*` 工具能进沙箱，但 DSH 自己的 `bash`、`read`、`write` 除非同时启用下面的沙箱模式，否则仍在宿主执行。

## 沙箱模式：让所有 bash 命令跑在一个沙箱里

这是不想按会话选 Host 时的替代方案。DSH 的 bash 走的是 `ctx.sandbox.confine(argv, policy)` 这个接缝，不跨进程。本 bundle 为它提供了 provider：返回 `sbx exec <name> -- <argv>`。有了「限制」里说的帧 shim，Host 通路在 DSH Desktop 上也能用，而且会把所有支持 host 的工具都送进沙箱——优先用它，这个方案只适合「只要 bash 进沙箱」的场景。

在 profile 补丁里启用，然后 **重启** DSH：

```yaml
- id: sandbox
  disabled: true
- insert:
    - id: sandbox-sbx
      name: 'dsh-sbx/sandbox'
      config:
        sandbox: <你的沙箱名>
```

会发生什么：

- 所有 bash 调用都在那个沙箱里执行，包括 `danger-full-access` 会话：权限全开也是在 VM 里，不落宿主。会话报告的 `workspaceRoot` 会作为沙箱的工作目录。
- 文件工具（`read`、`write`、`edit`、`glob`、`grep`）仍在宿主执行。工作区必须在沙箱里以**相同的绝对路径**挂载，否则两边看到的不是同一批文件。
- 沙箱里要有命令需要的工具链。新建的 `shell` 沙箱没有 Node。
- 对整个 profile 生效，不再是按会话选 Host。
- 去掉这两条并重启，就切回本地。

热重载这个切换不可靠：应用运行时禁用旧 provider，bash 工具可能一直缺席，直到把 profile 恢复。重启可以干净地接管。

在 DSH Desktop 0.3.0-rc.1 上用工作区挂载的沙箱（`dsh-ws`，预装 Node）验证过：切换后 `bash` 工具输出 `Linux dsh-ws … aarch64`、用户 `agent`、工作区路径；宿主专有目录（`/Users/albertzhuyq/MacWorkSpace`）在沙箱内不可见，沙箱内写出的文件宿主能看到。干净 host 上走 `ctx.shell.execute()` 也是同样结果。

只有 bash 会进沙箱。`read`、`write`、`edit`、`glob`、`grep`、终端和其他子进程工具仍在宿主，所以 `danger-full-access` 下这些工具仍能改挂载工作区之外的宿主文件；在文件工具也进沙箱之前，请对会话保留 `workspace-write`。

切换可以在 DSH 运行时直接改 profile 补丁生效：provider 会等旧 sandbox provider 释放接缝，bash 工具无需重启即可恢复；重启也可以。

## 限制

- 只有支持 host 路由的工具会跑远程，其他工具在远程 Host 上失败是设计如此。
- SSH 不转发环境变量。要 token 的话，放沙箱文件里，或者用 sbx 的 secret。
- 远程命令按会话的沙箱策略执行，由 daemon 的 `bwrap` 约束。目标机器没有 `bwrap` 时受限命令会被拒（`SANDBOX_UNAVAILABLE`）。
- 执行主机是上游的实验特性，升级 DSH 可能变，所以 `engines.dsh` 收在 `>=0.3.0-rc.1 <0.4.0-0`。
- sbx 不是 DSH 官方支持的对象，反过来也一样。这是集成，不是支持承诺。
- **Desktop 的帧兼容。** Desktop 的 Host 跑在 Electron 的 V8 里，帧格式是 `node:v8` 的 `0xff10`；执行 daemon 跑官方 Node，只认 `0xff0f`。载荷其余部分兼容，所以本 bundle 会给每个运行中的沙箱装一个 `ssh.node` 小 shim（`nodeShim`，默认开），只改写 host→daemon 帧的版本字节。沙箱的 `PATH` 里要有 Node——新 `shell` 沙箱没有，用预装它的 kit。DSH Desktop 0.3.0-rc.1 上验证过：走 shim 的 `execHosts.capabilities()` 返回 `platform: linux`、工作区路径作为 `cwd`、bwrap 强制；通过 `execHosts.define()` 在 daemon 上跑的定义返回 `Linux dsh-ws … aarch64`、用户 `agent`、工作区路径——这正是 bash 和文件工具走的同一条路。这是针对 [discussion #15441](https://github.com/deepseek-ai/deepseek-harness/discussions/15441) 的绕过；上游修好后设 `nodeShim: false` 并去掉 `ssh.node` 即可。
- Windows 没试过。

## 开发

```sh
node --check index.js
node tools/assert-package-files.mjs   # 断言发布包内容
npm test                              # 上面两步
```

不想开会话就想确认这台机器能不能用，跑 `npm run doctor`：检查 `sbx` 登录、生成的配置、记录的 host key，再用 transport 那套 ssh 选项实连一次，最后告诉你沙箱里有没有下发过 daemon。包内也带了同一个脚本：`node "$DSH_HOME/profiles/<profile>/node_modules/dsh-sbx/tools/preflight.mjs"`。

插件不 import 任何 DSH 包，只调 `sbx` 和 `ssh`，写 harness home 下的文件。

发版：改 `package.json` 的 `version`，提交，打 tag 推送。

```sh
git tag vX.Y.Z && git push origin main --tags
```

`npm test` 里的 prepack 钩子会断言 tarball 内容。要发 npm 时执行 `npm publish`。

## 许可证

MIT
