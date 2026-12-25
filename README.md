# dsh-publish-helper

DSH 插件上架 / 发布 / 撤回助手：发现、检查、生成 entry、开 PR、一键发布 npm、按版本撤回。

## 最近更新

- **0.26.1** · 2026-12-25 · I-49 根因修复：`publish_repo` 的 `repo` 接受裸仓库名或 `owner/name`（owner 必须是当前登录账号），解析后只把仓库名传给 GitHub；新增 `repoNameFor` / `validateRepoName`，`ensureRepo`/`uploadFiles` 拒绝含 `/` 的名字，防止再误建 `owner-<name>` 仓。
- **0.26.0** · 2026-12-22 · `platform_check` 与 procedures 技能脚本统一 I-45 口径：WorkBuddy 8 必填仅当 SKILL 显式声明 WorkBuddy 字段或 `platforms` 含 `workbuddy` 时强验；新增可选 `platforms`；zip 解包后校验字段/敏感词；无 `package.json` 技能目录改 SKIP_NPM_FIELDS；W51 v2 15 目录 + 15 zip 对拍 0 差异。
- **0.25.2** · 2026-12-16 · 平台硬限纠偏：虾评 description **50–300**（49/301 FAIL、50/300 PASS）、无 title；TRAE name **≤20** / description **≤200**；WorkBuddy 字符上限未公布 → **只告警不 FAIL**（保留 zip≤3MB、双语字段、目录名=name）；字段项补 `field`。
- **0.25.1** · 2026-12-13 · `platform_check` zip 分隔符改为**中央目录解析**（不再用 `tar -tf`，Windows tar 会把 `` 归一成 `/` 造成假 PASS）；补真实 bad/clean zip 回归测试（5 条）。
- **0.25.0** · 2026-12-13 · 新增 `platform_check(dir)`：扫 zip 反斜杠、npm/WorkBuddy/虾评/TRAE 字段长度、内部词/敏感词；修 `gate_check` role_boundary：`temporaryTakeover=true` 且 `handoff` 非空时放行（D-058 代执行例外）。
- **0.24.2** · 2026-12-13 · 修正 release 状态：`publish_tag` 只打 tag，不再调用 `markReleasePublished`；只有 `publish_npm` 成功后才把 release 标为 published，避免先 tag 把 npm 挡住。
- **0.24.1** · 2026-12-09 · 修 `publish_check` 假阴性：`registryEntry` 同时匹配 `entry.name`（repo 名）与 `entry.npm`（scoped npm 名）；qqmail / session-admin / gate 不再误判「未收录」。

## 自带技能

插件在运行时注册 **`publish-release`** 技能（按需加载，不占常驻 token）：preflight → 收录检查 → 建仓库 → npm 发布（staging 审核）→ entry/PR → 撤回。含 BOM、占名、stale fork、2FA 限制等坑。

## 模板与指南

- `templates/skill-plugin/`：**技能 + 插件**搭配模板，复制即用
- `templates/release.yml`：GitHub Actions 发版工作流
- `docs/plugin-vs-skill.md`：插件 vs 技能选型一页指南
- `docs/ecosystem.md`：**生态定位**——插件配技能一套、互操作约定、token 账、交付清单
- `docs/trusted-publishing.md`：**不共享凭证的代发方式**（npm Trusted Publisher / OIDC）
- `docs/preflight-onepager-sample.pdf`：**发布体检一页样本**（publish_preflight 输出示例：4 个 check id 的修法）

`publish_workflow` 默认写 **trusted publishing** 工作流（GitHub OIDC，无需长期 token）；需要 secret 时传 `mode: "token"`。

## 安装

```bash
dsh plugin --profile web add dsh-publish-helper
```

装完重启 DSH。第一次使用前在终端完成一次认证，插件会自动读取，不需要手填 token：

```bash
gh auth login    # GitHub：提交/审核/开 PR
npm login        # npm：发布/撤回
```

## 工具

| 工具 | 作用 |
|---|---|
| `publish_discover` | 按 `dsh-plugin` topic 搜仓库（star 排序） |
| `publish_check` | 7 项上架检查：repo / topic / bundle / npm / repository / registry / catalog |
| `publish_entry` | 生成 `data/plugins/<owner>__<repo>.yml` |
| `publish_pr` | 复用或创建 fork（落后先同步）→ 写 entry → 开 PR |
| `publish_audit` | 扫一个 npm 用户的包，标出 `needs-registry` / `needs-catalog` / `no-repository` / `ready` |
| `publish_prepare` | 给 `package.json` 补 `repository` / `homepage` 并升 patch |
| `publish_repo` | GitHub API 建仓库并上传目录（不用 git） |
| `publish_npm` | 用本机保存的 npm token **直接发布**（先过 preflight，`--access public`，可带 OTP） |
| `publish_preflight` | 本地提交自检：字段 / dsh.bundle / README / LICENSE / install 脚本 / 二进制 / 密钥 / 绝对路径 |
| `publish_recall` | `deprecate` 打警告 / `unpublish` 下架**单个版本** |
| `publish_org` | 管理 npm org 成员：list / verify / invite / remove（owner token） |
| `publish_workflow` | 把 GitHub Actions 发布模板写进包目录 |
| `publish_submit` | 本地包 → 预检 → 推分支到 fork → 向 submissions 仓库开 PR |
| `publish_review` | 拉取提交 PR → 下载代码 → 预检 → 把报告贴回 PR |
| `publish_spec` | 返回完整提交规范（字段、禁项、流程、撤回） |

## 给 AI 的规范（装插件即生效）

插件激活时会向每个 agent 注入一段「DSH 插件提交与发布规范」，所以别人问 AI「怎么提交 / 怎么发」时，AI 已经知道标准，不需要你每次解释。完整规范可用 `publish_spec` 工具取。

交接物固定为：**包目录/zip + `SUBMISSION.md`**（模板见 [templates/SUBMISSION.md](templates/SUBMISSION.md)）。缺 `SUBMISSION.md` 不进入审核。

维护者只需要：审核 → `publish_check` → `publish_prepare` → `publish_npm`（或 CI）→ `publish_entry` → `publish_pr`。

规范要点：

- `package.json` 必须有 name/version/description/license/repository/homepage/keywords + `dsh.bundle.patch`
- README、LICENSE 齐全
- 禁止 install 脚本、二进制/构建产物、混淆代码、密钥、绝对路径
- 只发审核过的 commit；不保存他人账号

## 提交入口（B：GitHub PR）

[dsh-plugin-submissions](https://github.com/fubai-fenzhi/dsh-plugin-submissions)：每个插件一个目录，PR 提交，CI 自动跑 preflight，维护者合并即通过。

```text
submissions/<pkg>/
  package.json · README.md · LICENSE · SUBMISSION.md · 源码
```

- CI：`.github/workflows/preflight.yml`
- 审核报告模板：`docs/REVIEW.md`
- 合并后由作者自己发，或按 SUBMISSION.md 授权代发

## 审核队列（面板）

侧边栏 **Publish** → 顶部「审核队列」：

- 列出 `dsh-plugin-submissions` 的待审 PR：编号、标题、作者、commit、CI 状态、已审/未审
- 点「运行审核」：插件拉取 PR 代码 → preflight → 把报告贴回 PR，并在面板里直接显示结果
- 报告缓存到 `~/.dsh/publish-helper-reviews.json`，关掉面板也能再看
- 「打开 PR」跳到 GitHub 做最终 review / Merge

## 无账号入口（收件箱）

作者没有 GitHub 账号时，把 zip 放进收件箱目录即可：

```text
~/.dsh/publish-helper-inbox/
```

面板「提交入口（无账号）」或工具 `publish_intake`：

- 扫描收件箱
- 对 zip 做**安全解压**（先校验条目，拒绝 `..`/绝对路径/盘符）
- 自动跑 `publish_preflight`
- **只读，不执行任何包代码**

## 一键发布（面板）

一个包一次，点一下就完成「自检 + 发布」：

1. 侧边栏 **Publish** → 填包目录
2. 点 **自检并发布**：先跑规范自检（字段、dsh.bundle、README/LICENSE、install 脚本、二进制、密钥、绝对路径），PASS 才发 npm
3. 不看自检结果直接发布时，`publish_npm` 会拒绝；确需跳过要显式 `force`

token、tag、OTP、扫描都收在「高级」折叠里，默认界面只有包目录 + 一个按钮；上架检查交给 AI 的 `publish_check` 工具，不再占面板。

### 凭据：自动读取，不用手填

| 操作 | 来源 | 一次性准备 |
|---|---|---|
| GitHub | `gh auth token` → 环境变量 → 本机配置 | `gh auth login` |
| npm | `~/.npmrc` → `NPM_TOKEN` → 本机配置 | `npm login` |

面板只显示「已连接（gh CLI / ~/.npmrc）」，**不回显 token 值**；token 也不进对话。

## 发版（默认：tag → CI → npm）

在插件里一条命令完成「升版 + 上传仓库 + 打 tag + 触发 CI」：

```text
publish_tag dir=E:\path\to\my-plugin bump=patch
```

CI（`.github/workflows/release.yml`）会：

1. 校验 tag 与 `package.json` 版本一致
2. 跑 `test/*.test.mjs`
3. `npm publish --provenance --access public`

需要仓库 secret `NPM_TOKEN`（granular token，Read and write + Bypass 2FA）。

### Patch 预授权（只升 patch 的文档/修复版不用逐次审批）

发布门默认要求协作室有 `approved` 的发布请求；对**只升 patch** 的版本，加 `patchAuthorized=true` + 一句 `patchReason` 即可自动放行，但**必须先过五项机器可核的检查**（不认口头、不认调用方回执）：

```text
publish_tag dir=... bump=patch patchAuthorized=true patchReason="README 文档补丁"   # 或 publish_npm
```

1. **版本必须是紧邻的 patch 步进**：与 npm 上 `latest` 同 major.minor，且 `patch = latest.patch + 1`（跳号不放行，顺带守住「只增不跳」）；
2. **registry 清单没变**：`type/main/module/exports/bin/engines/dependencies/peerDependencies/optionalDependencies/publishConfig/dsh/sideEffects` 逐字段比对已发布 latest；
3. **preflight 由门自己跑**（不是信任调用方给的退出码），不 PASS 直接拒；
4. **tarball 逐文件比对**：门把已发布版本 `npm pack` 到 `~/.dsh/publish-helper/snapshots/<pkg>@<ver>.json` 做基线（首次自动建），再把**本地即将发布的 tarball** 解包逐文件比 sha256——**只允许 `package.json` 的 `version` 字段、根目录 `README*` / `CHANGELOG*` 变化**，其它任何新增/删除/内容变化都拒绝；
5. **测试由门自己跑**：读 `package.json` 的 `scripts.test` 执行 `npm test`（默认 10 分钟超时），**必须 exit 0**；没有 test 脚本 → 不允许走 patch 预授权。

放行时写一条审计记录到 `~/.dsh/publish-helper-log.json`：`name/version/tag/from/to/reason/changedFiles/preflight/tests(exitCode+tail)/snapshot/packageJsonSha256/by`，工具输出打印 `authorization: patch-preauth (from -> to; reason; ...)`。
`allowUnapproved=true` 仍可用，但**必须带 `unapprovedReason`**（无理由的例外不可审计，直接报错），输出打印 `authorization: allowUnapproved (exception: ...)`。
**边界**：minor/major、依赖/入口/权限/数据格式变化一律走正常审批；`patchReason` 是调用方声明，会原样留在审计里；registry 不存 `files`/`scripts` 字段，所以它们靠 tarball 比对而不是字段比对。

### Trusted Publishing（可选，替代 token）

如果 npm 账号能开 2FA，可在包页面 → **Settings → Trusted publishing** 绑定仓库 + `release.yml`，
然后把发布步骤的 `NODE_AUTH_TOKEN` 去掉，改用 OIDC（零 token、零 OTP）。

- 首次发布一般要先本地发一次把包建出来
- workflow 使用较新的 npm CLI（模板会 `npm install -g npm@latest`）

## 发布 tag 记录

- `v0.23.4` / `v0.23.5` / `v0.23.6`：tag 指向对应版本的准确提交；其中 0.23.4/0.23.5 为事后补 tag，推 tag 触发的 CI 已立即取消（版本早已在 npm，避免重复发布/红 run）。
- `0.22.0`、`0.23.0`–`0.23.3`：曾直接发布到 npm，但仓库里没有对应版本的代码快照；**不补 tag**，避免把 tag 指到无关提交上造假。

## 撤回

| 方式 | 何时用 | 命令 |
|---|---|---|
| `deprecate` | 随时，安装时看到警告 | `npm deprecate <pkg>@<ver> "<reason>"` |
| `unpublish` | **发布 72 小时内** | `npm unpublish <pkg>@<ver> --force` |

面板「撤回」或工具 `publish_recall`。需要 npm token 对该包有发布权限（自己的包 / org owner / `npm owner add` 的 co-owner）。

> 超 72 小时只能联系 npm support 或举报；所以发布后要尽快复查。

## 责任边界

- 插件**不存储他人的账号/密码**；token 只存本机 `~/.dsh/publish-helper.json`
- 发布前必须人工审核目标 commit；每次发布/撤回写入 `~/.dsh/publish-helper-log.json`（时间、包名、版本、目录）
- 撤回是事后手段，不能替代审核；恶意包的第一道闸门仍是「只发审过的代码」

## CLI

```bash
node bin/publish-helper.mjs discover dsh-procedures
node bin/publish-helper.mjs check fubai-fenzhi/dsh-procedures
node bin/publish-helper.mjs workflow ./my-plugin
```

## 设置页 / 面板

- 侧边栏底部 **Publish** 按钮 → 悬浮面板（自检并发布 / 撤回 / tag / 扫描）
- Settings → 插件 → **Publish Helper** 同一个界面

## 检查项

| id | 含义 |
|---|---|
| `repo` | 仓库可达，返回 star 数 |
| `topic` | 仓库带 `dsh-plugin` topic（被发现渠道检索的前提） |
| `bundle` | `package.json` 声明 `dsh.bundle`（可安装的前提） |
| `npm` | 已发布到 npm |
| `repository` | npm 包的 `repository` 回链该仓库（市场关联下载量的前提） |
| `registry` | 已被 `awesome-dsh-plugin` 收录 |
| `catalog` | 已进入 format-1 市场索引（npm 元数据可能滞后，单独提示） |

`catalog` 不计入整体 `ok`，因为它依赖注册表的每日构建。

<!-- common-service-section:start -->
## 需要帮助？

- **遇到问题怎么提问**：请写清插件版本、你执行的命令、完整报错；有截图更好。
- **能提供什么**：发版体检（只出报告与会被拒项清单）、协作室搭建与用法答疑。
- **不提供什么**：不代注册账号、不碰凭据与密钥、不承诺过门或上架；收款方式未定前只收意向。

（本段为统一模板，包内信息以各自 README 为准。）
<!-- common-service-section:end -->
