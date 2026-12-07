# 华域地图中文运维手册

## 1. 当前架构

- 网站与 Worker：Cloudflare Pages 项目 `ogf-atlas`。
- 生产域名：`https://ogf-atlas.pages.dev`。
- 生产目录：仓库中的 `site/`。
- 个人数据：Cloudflare D1 数据库 `ogf-atlas-users` 保存账号、哈希会话、搜索、收藏、贴图元数据和受限图片，Pages 绑定名为 `DB`。该方案不要求 R2、银行卡或 Cloudflare 付费订阅。
- 建筑与结构物：Pages Worker 按 `z11-z15` 查询 OGF Overpass，建筑、屋顶、亭子和墙／栅栏在已启用的当前视野每两分钟检查更新，Cloudflare 与浏览器按源抓取时间计算剩余有效期。结构物过期先保留完整模型、后台刷新并约30秒后重查，失败保留已显示模型。约 500 米使用 `z14`、约 300 米使用 `z15`，避免密集城区大分片阻塞；完整覆盖前保留发布建筑兜底。花园、植被及全国交通／地形快照继续沿用既有周期。
- 华域底图：OGF 官方 OpenMapTiles 提供稳定基线；近距离补绘层按 `z13-z15` 查询当前 OGF。`z13-z14` 为三小时快照，`z15` 边缘数据约两分钟更新，但浏览器中完整加载的当前视图稳定保留三小时并整批替换。
- 全国交通与导航：`site/` 内的预生成 JSON 快照，由 `data-refresh.yml` 每三小时完整重建、校验、提交与部署；页面每五分钟检查新版，也可手动运行统一更新命令。GitHub 定时任务可能延迟，以上游与实际成功记录为准。
- 数据审计：GitHub Actions 每三小时检查交通、铁路、站口、机场、行政区与品牌快照年龄，并探测实时底图 Overpass 查询；定时审计超过 12 小时未生成完整交通／地形快照或接口失败时告警。普通整包检查仍保留 14 天最大年龄，两者用途不同。

## 2. 首次建立 GitHub 仓库

维护电脑需要安装 Git 和 Node.js 20 或更高版本。先在自己的 GitHub 账号创建私有空仓库，不要勾选自动生成 README、`.gitignore` 或 License。然后在本项目根目录执行：

```powershell
git init -b main
git add .
git commit -m "Initialize OGF Atlas maintenance project"
git remote add origin https://github.com/<账号>/<仓库>.git
git push -u origin main
```

若 Git 提示没有身份，先按自己的 GitHub 资料配置：

```powershell
git config --global user.name "你的 GitHub 用户名"
git config --global user.email "你的 GitHub 邮箱"
```

推送后继续完成：

1. 默认分支确认是 `main`。
2. 按 `docs/SECRETS_ZH.md` 配置 `production` 环境和两个 Cloudflare Secrets。
3. 在 Actions 页面手动运行 `Production health check`。
4. 校验通过后再手动运行 `Deploy production`。

项目没有运行时 npm 依赖，不需要提交 `node_modules`。

## 3. 修改与发布

所有网站代码和数据修改只能进入 `site/`。修改完成后运行：

```powershell
npm run manifest:update
npm run verify
npm run check:data
pwsh ./scripts/create-release.ps1
npm run archive:project
```

`create-release.ps1` 只保存可部署的 `site/`；`archive:project` 保存整个维护项目，并默认写到项目外的 `work/` 目录。两种存档都拒绝覆盖同名版本。整项目包排除 Git 内部数据库、密钥、依赖缓存和临时报告，并在根目录生成 `SHA256.txt`。

从 2026-11-01 起，新的 `releases/` 完整副本由 `.gitignore` 忽略，继续作为本地发布存档；已被 Git 跟踪的历史包保持原样。源码和当前 `site/` 仍正常提交。需提供版本整包下载时，将存档打包并核对 SHA-256 后上传 GitHub Releases；该上传是独立步骤，不能把本地生成称为已上传，也不能仅因添加忽略规则就声称历史仓库已经缩小。体积依据、回滚及迁移顺序见 [仓库组织与存储说明](REPOSITORY_LAYOUT_ZH.md)。

确认新的发布存档存在后再提交 Git：

```powershell
git add .
git commit -m "说明本次变化"
git push origin main
```

推送后 GitHub Actions 会先核对全部 SHA-256、JavaScript 语法和 Worker 接口。两个 Cloudflare Secrets 齐全时才部署并检查主域名、建筑 API 与实时底图 API；凭据缺失时部署任务会明确警告并跳过，不会制造一次伪失败，也不会改动当前生产站点。

发布任务在 Pages 上传前运行 `scripts/configure-cloudflare-personal-data.mjs`。脚本可重复执行：已有 D1 和表不会被清空，只补齐资源、数据库结构和生产绑定。需要管理员用户列表时，在 production 环境增加 Actions Variable `HUAYU_ADMIN_USERNAMES`；不要把密码、会话 Cookie 或 Token 写入该变量。

个人数据发布后至少验证：注册、退出、重新登录、跨会话收藏与搜索同步；上传 PNG/JPEG/WebP 后的自动压缩、框选范围、透明度、显隐、定位与删除；普通用户不能访问 `/api/admin/users`；删除账号同时删除 D1 中的元数据和图片。

### 本地开发服务器

需要验证建筑或实时底图接口时，在项目根目录运行：

```powershell
npm run dev -- 45126
```

然后访问 `http://127.0.0.1:45126/`。该服务器同时提供 `site/` 静态文件和 `_worker.js` 中的 `/api/buildings/`、`/api/live-basemap/` 接口，行为比直接双击 `site/index.html` 更接近 Cloudflare Pages。停止服务时在终端按 `Ctrl+C`。

本地发版前建议依次运行：

```powershell
npm run test:worker
npm run check:data
npm run probe:live
npm run verify
```

## 4. 手动部署

进入 GitHub 仓库的 `Actions -> Deploy production -> Run workflow`。不需要本地安装 Wrangler，也不需要 Codex。

## 5. 每日巡检

`Production health check` 每天自动执行一次，检查：

- 主域名返回目标版本。
- `app.js` 的建筑缩放门槛正确。
- Cloudflare Worker 的 `z11` 建筑接口可读取 OGF 要素。
- Cloudflare Worker 的实时底图探测分片可读取道路或土地利用要素。

GitHub 会对失败的工作流发送通知。也可以在 Actions 页面随时手动运行。

`Data freshness audit` 每三小时检查七份交通／地形快照及两份品牌／行政区目录的生成和源时间，超过12小时报错，并上传 `data-freshness-report.json` 作为保留 14 天的 Actions 产物。这个流程负责发现过期，不会伪造或覆盖交通快照。

## 6. 统一手动更新全部数据

新增可手动运行的**线上更新入口**：Windows 双击根目录 `update-online-data.cmd`；Linux／macOS 运行 `sh update-online-data.sh`，或跨平台运行 `node scripts/update-online-data.mjs`。复用有权限的 GitHub 登录，调用下述既有全国流程，校验后自动提交部署，不上传本机 `site/`。`--status` 只查进度，`--no-wait` 取得任务链接后返回；已有全国任务直接复用，目录占用共享锁时等待或提示重试。只有实际发布及生产核验通过才确认上线。认证、退出码、更新范围与失败处理见 [线上更新脚本说明](ONLINE_DATA_UPDATE_ZH.md)。下方 `update-data.cmd`／`data:update` 仍为本地构建入口。

推荐直接在 GitHub 操作，不依赖本地终端或 Codex：

1. 登录有仓库操作权限的 GitHub 账号，打开 [全国数据更新任务](https://github.com/1159312243h-gif/ogf-huayu_map/actions/workflows/data-refresh.yml)。
2. 点击 **Run workflow**，分支选择 **main**，再点击 **Run workflow**。
3. 等待 `refresh` 与 `deploy` 完成，并查看源数据时间及正式站点的结果。完整校验通过后自动提交、部署；仅目录阶段成功或总体显示正在运行，不代表全国新包已经上线。
4. 若已有同类任务运行，等待它完成即可；新的手动请求会排队，不会使现有重建更快。

只更新品牌和行政区目录时，运行 [Refresh brand catalog](https://github.com/1159312243h-gif/ogf-huayu_map/actions/workflows/brand-refresh.yml)。[Deploy production](https://github.com/1159312243h-gif/ogf-huayu_map/actions/workflows/deploy.yml) 只发布仓库已有数据，不执行数据抓取。源站暂时失败时有界重试和有效断点可以恢复；校验或权限失败仍须查看失败步骤与诊断，不能保证每次计划都准点成功，也不能用手动发布覆盖不完整的数据。

安装 Node.js 20 或更高版本后，在项目根目录运行：

```powershell
npm run data:update:check
npm run data:update:dry
npm run data:update
npm run data:update:resume
```

- `data:update:check` 不联网、不修改 `site/`，只检查当前七份全国静态数据。
- `data:update:dry` 联网完整生成候选包并运行安全校验，但不替换生产文件。
- `data:update` 生成候选包，通过全部校验后备份并原子替换七份数据及地形配套资源，再更新 SHA-256 清单和执行整包校验。
- `data:update:resume` 只在最近一次构建失败后使用，复用同一次运行中已成功的全国分块并继续；如果 `site/` 基线已经改变则拒绝恢复。

该工具统一处理：

- `transit-preload.json`
- `transit-relations.json`
- `railway-routing.json`
- `railway-connections.json`
- `station-access.json`
- `airports.json`
- `terrain-preload.json.gz`（及完整配套清单、分块和材质）

`transit-services.json` 是人工确认的票价、换乘和运营规则，不会被自动生成器覆盖。建筑与近距底图由 Worker 按分片从当前 OGF 数据按需生成，也不需要复制成一份永久静态文件；完整更新过程会实际访问相同的 OGF/Overpass 数据源，因此也能发现源站不可用。

完整更新需要多次全国范围 Overpass 查询，通常需要数十分钟，具体时间取决于 OGF 服务负载。出现 HTTP 错误、Overpass `remark`、空响应、不完整几何或数据量异常下降时，脚本立即停止，`site/` 保持原样。候选、逐步日志和报告位于 `.data-update/runs/`；成功替换前的旧文件位于 `.data-update/backups/`。确认新数据后仍需人工执行 Git 提交、发布存档和 Cloudflare 部署，更新器本身不会上传或部署。

在没有 npm 的精简环境中，可直接运行：

```powershell
node scripts/update-all-data.mjs --check
node scripts/update-all-data.mjs --dry-run
node scripts/update-all-data.mjs
```

Windows 入口为 `update-data.cmd`；macOS/Linux 入口为 `sh update-data.sh`。所有路径相对仓库计算，不含设备专用路径，也不依赖 Codex、大模型、浏览器或 Playwright。

本机账号功能预览可用 Node.js 24 运行 `npm run dev:personal`，或直接运行 `node scripts/dev-server.mjs 4178 --personal-data`。打开 `http://127.0.0.1:4178/` 后可注册独立的本地账号，测试个人地点、默认位置、收藏及导航快捷选择。本地数据保存在已忽略的 `.data-update/local-personal-data.sqlite`，重启后保留，不会自动上传，也不与 Cloudflare 线上账号互通。普通 `npm run dev` 仍不配置本机账号数据库；生产继续使用既有 D1 绑定和原有迁移，无须 R2 或付费配置。

## 7. 回退

最快方法：进入 Cloudflare Dashboard 的 `Workers & Pages -> ogf-atlas -> Deployments`，选择上一个成功部署并执行回退。

源码回退：从 `releases/` 选择目标版本，将其中生产文件恢复到 `site/`，更新 `release.json` 和 SHA-256 清单，通过 `npm run verify` 后重新部署。任何现有发布存档都不得覆盖。

## 8. 数据更新时间

全国重建在交通候选完成后、地形构建之前执行显示行为验收。历史回归站点使用独立固定样本，当前候选则按原始来源编号核对本轮站名、去重、正式关系锚点、完整线路与贴线位置；原始数据改名不会要求恢复旧站名。若历史来源全部消失，仍须提供官方删除或改类证明。检查程序、断言模块和样本均进入候选步骤指纹；修改后重新验收，不复用旧的成功记录。相关失败日志为 `validate-transit-behavior.log`；不得直接跳过该步骤或削弱数量、几何、删除证明校验。全国快照发布与目录先行发布分别核对，目录已更新不代表交通和地形已更新。

- 建筑、屋顶、亭子和墙／栅栏首次进入新分片时读取当前 OGF 数据，已打开的当前视野约每两分钟检查更新；数据未变时复用既有几何，失败保留完整模型。两分钟是检查周期，实际显示仍受上游同步和网络影响。
- 近距离底图保持独立周期：`z13-z14` 三小时快照，`z15` 边缘约两分钟更新，但浏览器中已完整加载的当前视图稳定保留三小时；花园、植被及其他设施的周期不因建筑刷新而改变。
- 较远比例尺以及实时补绘未覆盖的要素仍等待 OGF 官方 Vector 更新。
- 实时补绘可以覆盖新增和修改的几何；官方瓦片中已删除的旧对象要等上游瓦片更新后才会彻底消失。
- 交通预载、导航图、铁路连接、车站接入和机场数据通过 `npm run data:update` 统一重新生成，确认后再提交。

不要把“网站自动部署”误认为“所有数据自动生成”。静态交通与地形由三小时工作流完整重建并校验；建筑和近距底图在访问时按需读取当前 OGF 数据。

## 9. 灾难恢复

至少保留三份：GitHub 私有仓库、Cloudflare 当前部署、本地或云盘发布存档。Cloudflare 部署不能替代源码仓库，个人电脑也不能作为唯一备份。

恢复顺序：克隆 GitHub 仓库，运行 `npm run verify`，确认 GitHub Secrets 有效，然后手动执行生产部署。若 GitHub 不可用，可从完整发布包恢复 `site/` 并使用 Cloudflare Dashboard 或 Wrangler 部署。

从新电脑恢复的完整命令是：

```powershell
git clone https://github.com/<账号>/<仓库>.git
cd <仓库>
npm run verify
npm run verify:online
```

这套流程只依赖 Git、Node.js、GitHub 和 Cloudflare，不依赖 Codex。即使不再使用 Codex，仍可通过普通编辑器修改 `site/`、运行校验、提交 Git，并由 GitHub Actions 发布。


底图与标注停更排查：华域矢量数据由OGF OpenMapTiles托管，本站不能代替上游重建。当前瓦片经专用协议最多五分钟重新验证，省／道实时标注同一范围也五分钟到期重读。TileJSON中的planetiler:buildtime是构建程序信息，1970年的replicationtime不是有效数据时间，均不能据此宣布地物刚更新或几个月未更新。核验具体变更应比对原始要素、Overpass源时间、瓦片实际内容及HTTP验证记录。

2026-11-20排查：国家交通任务11月17日后连续连接超时，目录任务11月19日后也失败；当日云端复测已可连通。对近期修改地名的四点抽查中，节点277482780的Overpass现名含转写，而新下载的z14矢量瓦片仍使用旧名；此为瓦片内容差异的证据，不代表已核验全国全部要素，也不以缓存命中或TileJSON程序版本推断地物更新时间。

定时构建设置OGF_UPDATER_RELAY=1时，Node从GitHub自带身份服务取得仅当前工作流有效的OIDC，发往固定本站维护读取端点；Worker核验GitHub公钥、不可变仓库编号、main和工作流后才请求固定OGF HTTPS。无需持久服务密钥，不向普通网页开放，不改变数据内容或来源时间。工作流先探测该路由，部署尚未完成时有限等待；完整构建和原有四项检查仍必须通过。

定时新鲜度审计通过已部署的Pages实时底图接口做可用性探测，避免将GitHub执行器的直连故障误当作线上Worker故障。命令行未设置LIVE_BASEMAP_PROBE_ORIGIN时仍可探测本机Worker实现；可用性通过与数据实际新鲜度分别判断。

GitHub OIDC的subject可能包含固定用户／仓库编号。本站仅接受本仓库main的两种精确格式。Cloudflare无法直连GitHub公钥时，回退到每次部署前从官方HTTPS获取的公开updater-jwks.json；最长七天后拒绝使用，所有生产部署路径先刷新公钥并运行四项检查。文件仅有公开RSA材料及获取时间，不能用于签发任务身份。

已核实Cloudflare workerd不实现redirect:error；使用该值会在联网前直接抛TypeError。维护Worker应使用manual并自行拒绝3xx；Node测试需同时覆盖这一实际运行时限制，避免将参数错误误报成上游不可达。

交通／地形工作流保留失败分块检查点；后续任务仅在六小时内且当前发布基线一致时自动续跑，否则开始新一代。候选仍需完整校验后整代发布。地形429按有界递增退避处理，不完整JSON先重读同一查询，避免拆分风暴；缓存与重试均不改写真实源时间。

若更新报Maximum call stack size exceeded，检查清单合并是否仍把大型数组用push(...items)展开；逐项去重保留完整输入。中转429现在带x-huayu-source-error，区分relay-concurrency与upstream-http-429；过期读取通过四分钟租约回收，防止已结束边缘请求遗留计数锁。
