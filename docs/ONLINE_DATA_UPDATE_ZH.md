# 手动更新线上数据

**推荐维护入口：根目录 `update-online-data.cmd`（Windows），或 `sh update-online-data.sh`（Linux／macOS）。**

这个脚本调用 GitHub 的 [Refresh transit and terrain data](https://github.com/1159312243h-gif/ogf-huayu_map/actions/workflows/data-refresh.yml) 主分支工作流，在云端抓取、校验、提交和部署。它不会把电脑里的旧 `site/` 上传覆盖线上数据。原来的 `update-data.cmd` 仍然只更新本地文件。

## 第一次使用

1. 安装 [Node.js](https://nodejs.org/)（推荐24）。脚本只依赖内置模块，无须 `npm install` 或下载数GB历史发布包。
2. 登录有本仓库更新权限的 GitHub 账号。若已经用 Git 保存了 GitHub 凭据，脚本可直接复用；也可以安装 [GitHub CLI](https://cli.github.com/)，运行 `gh auth login --hostname github.com --web` 完成登录。
3. Windows 在项目根目录双击 `update-online-data.cmd`。窗口显示任务链接及状态，结束后保留结果；Linux／macOS 在终端运行 `sh update-online-data.sh`。

也可只下载三个文件，保持 `update-online-data.cmd`、`update-online-data.sh` 与 `scripts/update-online-data.mjs` 的相对目录结构；不用下载地图快照或历史安装包。

如果使用个人令牌，给本仓库 **Actions: Read and write** 权限，在当前终端以 `GH_TOKEN` 或 `GITHUB_TOKEN` 环境变量提供。令牌只在进程内使用，不写入脚本、仓库、报告或命令参数。不要把令牌截图、发给他人或提交到GitHub；Cloudflare凭据继续使用既有仓库生产环境机密，电脑不需要保存它们。

## 日常运行

在项目根目录打开终端：

```powershell
# 触发或复用线上全国更新，等待结果
.\update-online-data.cmd

# 只查看最新全国任务；不会启动更新
.\update-online-data.cmd --status

# 启动后取得任务链接就返回；云端继续运行
.\update-online-data.cmd --no-wait

# 跟踪最新任务直至结束；不会启动另一轮
.\update-online-data.cmd --status --wait
```

跨平台等价命令为 `node scripts/update-online-data.mjs`。`--run 任务编号` 跟踪指定的全国任务，不触发更新。默认本机最多等待240分钟，可用 `--timeout-minutes 1–720` 调整。关闭窗口、Ctrl+C或本机等待超时均不会取消云端任务；之后可用 `--status` 查看。

若已有全国任务，复用该任务；只有目录任务在运行时，默认等目录结束再重新核对，`--no-wait` 则提示稍后重试。派发前复查共享锁，列表缺失、状态未知或权限错误时拒绝派发。多个设备恰好同时请求仍可能排队，由原工作流的并发锁串行执行；脚本不会取消或替换现有任务。

## 更新哪些内容

| 内容 | 处理方式 |
| --- | --- |
| 品牌目录、品牌搜索索引、华夏行政区目录 | 原工作流先独立抓取、校验及发布；某项失败保留该项完整旧数据并报错 |
| 公共交通预载、线路关系、全国铁路路网、铁路连接、车站接入、机场 | 全国候选通过全部原有检查后，与地形同代提交发布 |
| 地形概览、空间分块、上下文及预制材质 | 沿用完整构建与原子替换；失败保留上一代完整快照 |
| 建筑、屋顶、亭子、墙体及近景底图 | 仍由用户当前视野按原周期读取；本脚本不批量预取全世界，也不能强制OGF重建官方瓦片 |
| 用户共享简介、属性、上传数据包、logo和班次 | 继续从原D1接口读取；本脚本不清空、迁移或覆盖用户数据 |

原人工服务规则、删除证明、数量门槛、源时间、两分钟／五分钟／三小时周期和失败保旧机制全部保留。脚本不是修复程序逻辑的AI工具，反复触发不能解决断言错误或失效权限。

## 如何判断完成

- **正在运行**：只说明任务启动；目录先行上线不表示全国交通、地形完成。
- **全国更新未通过**：显示失败步骤及任务链接，请在该任务下查看诊断产物；不会将部分构建当作成功。
- **数据流程完成，但未确认部署**：可能内容无变化，或Cloudflare部署被跳过／缺少凭据。退出码为2，不能据此认定网站已更新。
- **全国更新、Cloudflare部署及生产核验均通过**：要求本轮 `refresh` 成功，真实Wrangler发布步骤与 `Verify production` 均成功。仍需按任务报告读取真实源数据日期，不代表OGF每次编辑都已同步。

退出码0表示正在运行的单次状态查询或已确认部署，1表示失败，2表示需要检查／重试。必须结合报告的 `state` 判断；`running` 不是完成。默认会等待至结束。安全摘要保存在 `.data-update/online-update-status.json`；云端完整日志和诊断产物位于任务页面，脚本不下载私有原始日志或输出认证头。

网络读取仅有限重试；派发POST不自动重放。若提示“请求可能已启动”，先用 `--status` 或打开任务页面确认，避免连续点击。无需本机脚本的使用者，可直接在上面的工作流页面选择 **Run workflow → main → Run workflow**。

维护回归：`node scripts/test-online-data-updater.mjs`；同时纳入 `npm run test:data-update`。该入口是仓库维护工具，地图助手和普通网站访客没有后台更新权限。
