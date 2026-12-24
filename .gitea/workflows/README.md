# Gitea Actions 配置说明

本目录包含 dsh-parallel-dispatch 的 Gitea Actions 工作流。当前只有 `publish.yml`：标签驱动发布到 npm registry，并在 Gitea 创建同名 Release、附带 `npm pack` 产出的 tarball。

## 工作流：`publish.yml`

- **触发**：
  - `push` 标签 `v*`（推荐）：校验、测试、打包、发布 npm、创建 Gitea Release 并上传 tarball。
  - `workflow_dispatch` 手动触发：在分支上只做校验、测试与打包，不发布 npm、不创建 Release；在标签上触发则走完整发布。
- **执行环境**：`runs-on: ubuntu-latest`，Node 24（`actions/setup-node@v4`，`registry-url: https://registry.npmjs.org`）。本项目没有运行时第三方依赖；`peerDependencies` 中的 `@deepseek-ai/schemastery`（及其传递依赖 `@deepseek-ai/cosmokit`、`@standard-schema/spec`）为测试所需，由 `npm install` 一并从公共 registry 安装。
- **步骤**：检出代码 → 安装 Node → `npm install --no-audit --no-fund --no-package-lock`（外层最多 3 次退避重试）→ `npm run check`（逐个 `node --check lib/` 下的模块）→ `npm test` → 标签版本与 `package.json` 版本一致性校验（仅标签）→ `rm -rf dist && mkdir -p dist && npm pack --pack-destination dist` → `npm view` 预检后 `npm publish`（仅标签，预发布版本用 `--tag next`）→ 创建 Gitea Release 并上传 tarball（仅标签）。
- **依赖安装网络重试**（应对 runner 出口偶发 `ECONNRESET`）：job 级环境变量设置 npm fetch 重试参数 `NPM_CONFIG_FETCH_RETRIES=5`、`NPM_CONFIG_FETCH_RETRY_MINTIMEOUT=5000`、`NPM_CONFIG_FETCH_RETRY_MAXTIMEOUT=60000`、`NPM_CONFIG_FETCH_RETRY_FACTOR=2`、`NPM_CONFIG_FETCH_TIMEOUT=120000`、`NPM_CONFIG_MAXSOCKETS=4`（降低并发连接数）；「安装依赖」步骤在 npm 自身单请求重试之外，对整条 `npm install` 最多尝试 3 次，失败后等待 15 秒、30 秒再试，仍失败则报错退出（`exit 1`）。重试只缓解瞬断，不替代代理配置。
- **幂等重跑**：`npm view <name>@<version>` 成功（同版本已存在）时跳过 `npm publish`；仅当输出表明 404（尚未发布）才执行 `npm publish`；查询因网络、代理或认证失败时直接报错退出，不把它当作「未发布」而贸然发布。同名 Release 已存在则复用；附件同名已存在则跳过上传。附件按精确文件名 `dist/<name>-<version>.tgz` 选取。
- **权限**：job 需要 `contents: write` 以创建 Release；检出时不保留令牌（`persist-credentials: false`）；全部使用 `gitea.*` 表达式上下文（不是 `github.*`）。

## 启用前提

1. 在 Gitea 仓库 **设置 → 仓库 → 启用 Actions**。
2. runner 的标签需包含 `ubuntu-latest`（如默认的 `ubuntu-latest:docker://docker.gitea.com/runner-images:ubuntu-latest`）。若使用自定义标签，请把 `publish.yml` 里的 `runs-on` 改成对应标签。
3. **网络**：Gitea runner 默认从 GitHub 下载 `actions/checkout@v4` 与 `actions/setup-node@v4`；若 runner 处于纯内网，需要自行镜像这两个 action，或把 `ubuntu-latest` 指向预装 Node 24 与 npm 且能访问 npm registry 的镜像。
4. 仓库需托管在 Gitea（或配置指向 Gitea 的远端并推送 `.gitea/` 目录与标签）；本仓库已有初始提交，推送到 Gitea 远端后 `.gitea/` 即生效。
5. 包名 `dsh-parallel-dispatch` 在首次发布时仍是未注册的公开包名；工作流使用 `--access public`，作用域包（如 `@scope/name`）同样适用。

## Secrets（Gitea 仓库 **设置 → Actions → 密钥**）

| 名称 | 是否必需 | 说明 |
| --- | --- | --- |
| `NPM_TOKEN` | 标签发布必需 | npm 访问令牌（Automation 类型），需对 `dsh-parallel-dispatch` 有发布权限。未配置时标签触发会在「发布到 npm」步骤以明确报错失败，不静默跳过 |
| `GITEA_TOKEN` | 标签发布必需（或使用 job 的 `gitea.token` 兜底） | Gitea 个人访问令牌或机器人令牌，需要 `write:repository`（创建 Release、上传附件）。工作流优先使用 `GITEA_TOKEN`，为空时回退到 `gitea.token` |

手动触发（`workflow_dispatch`）不会读取这些 Secrets，也未配置也能跑校验与打包。

## 发布 SOP

1. 修改 `package.json` 的 `version`（例如 `0.1.1`），并按需同步 `README.md` / `README.en.md` 中的测试统计与实际功能。
2. 本地通过 `npm run check`、`npm test` 与 `npm run pack`（`npm pack --dry-run`）。
3. 提交并推送代码到 Gitea 仓库。
4. 在 Gitea 页面 **标签 → 新建标签**（或命令行 `git tag v0.1.1 && git push origin v0.1.1`）。
5. 观察 Actions 中「发布」工作流：校验、测试与打包通过后，`npm publish` 发布到 registry，并创建 Release `v0.1.1`、附件 `dsh-parallel-dispatch-0.1.1.tgz`。
6. 验证：`npm view dsh-parallel-dispatch version` 应为新版本；Gitea Release 页能看到正文与 tarball。

## 注意事项

- 标签名必须是 `v` + `package.json` 版本号（例如 `v0.1.1`）；不一致时工作流在「校验标签与 package.json 版本一致」步骤失败，不会发布。
- 预发布版本（版本号含 `-`，如 `0.2.0-rc.1`）发布时使用 npm `next` 标签，不占用 `latest`；Gitea Release 会标记为 prerelease。
- 首次使用前，建议先在分支上 `workflow_dispatch` 跑一次完整校验与打包，确认 runner 网络与依赖安装正常，再打标签。
- 本仓库当前 `master` 分支已提交，但远端需是 Gitea 仓库：`.gitea/` 随代码推送生效，标签用于触发发布。`docs/` 目录被 `.gitignore` 忽略，不会随仓库发布。
- npm 身份（`NODE_AUTH_TOKEN`）与 Gitea API 令牌（`GITEA_TOKEN` 或 `gitea.token`）分开配置；缺少时标签触发会在对应步骤明确失败，不静默跳过。
- 真实 Gitea runner 记录：首次运行在「安装依赖」步骤因 `npm error code ECONNRESET`（`network aborted`）失败，runner 出口到 registry.npmjs.org 的连接被重置。已据此加入上述 npm fetch 重试参数、降低并发 socket 数，并把 `npm install` 包入最多 3 次退避重试；加入后的版本尚未在真实 runner 上复跑确认。
- 本地已通过：YAML 解析、各 `run` 块 `bash -n`、内嵌 Node 脚本语法检查、Release 正文与附件匹配模拟、依赖安装重试逻辑的模拟执行（瞬断后成功 / 连续失败退出）。
- 尚未在真实 Gitea runner 上验证：加入重试后的 `npm install` 是否稳定、`npm publish`、`gitea.server_url` / `gitea.repository` / `gitea.token` 变量、Gitea Release API 调用与附件上传，需在后续真实运行中观察日志确认。
- 日志中的 `npm warn Unknown user config "always-auth"` 来自 runner 的用户级 npmrc（不是本工作流配置），当前不影响安装，可由 runner 侧清理。

## 依赖安装失败（ECONNRESET）排查

- 现象：`npm error code ECONNRESET`、`npm error network aborted`，退出码 1；完整日志位于 runner 容器的 `/root/.npm/_logs/`（例如 `/root/.npm/_logs/2026-12-24T15_07_42_828Z-debug-0.log`，该文件在 runner 侧，本地无法读取）。
- 已做缓解：见上文「依赖安装网络重试」。第 1 次失败等待 15 秒，第 2 次失败等待 30 秒后重试，最多 3 次。
- 若仍频繁失败：检查 runner 到 `https://registry.npmjs.org/` 的出口（代理、DNS、IPv6 回退、MTU）；由 runner 管理员配置 `HTTPS_PROXY` / `HTTP_PROXY` / `NO_PROXY`（或 npm 的 `proxy` / `https-proxy`）与可信 CA；必要时在 runner 侧配置 registry 镜像或缓存。
- 由于安装使用 `--no-package-lock` 且仓库未提交 lockfile，重试时会按 `package.json` 的范围重新解析兼容版本；如需可复现构建，可提交 `package-lock.json` 并改用 `npm ci`。

