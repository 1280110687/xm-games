# 工程结构与构建约定

## 边界

Next.js 主站仍位于仓库根目录，不为目录整齐额外迁移应用入口。`app/` 负责路由组装，业务界面与对应规则、控制器放在 `features/<功能>/`；通用组件保留在 `components/`，基础 UI 保留在 `components/ui/`。四套主题宿主统一在 `features/themes/`，主题样式统一在 `styles/themes/`。全局重置与 PWA 安全区仍在 `app/`，不改变原有样式加载顺序。

主题四的 `index.css` 聚合 `utilities.css`、`settings.css` 和 `pwa.css`，分别负责宿主工具工作台、设置页与安装提示的结构样式；这些文件均限定在 `data-theme='theme-four'`，不进入 3D iframe，也不覆盖前三个主题。新增主题不能只换配色，必须补齐工具工作区、输入/结果区域及共享提示的布局契约。

两个 3D 应用是维护中的产品源码，不是不可改动的 vendor 快照：

| 工作区 | 责任 | 稳定发布 URL |
| --- | --- | --- |
| `apps/theme-four-world` | React Three Fiber 世界、镜头、房间、场景 UI | `/theme-four-experience/` |
| `apps/elemental-arena` | Three.js 技能、动画、瞄准、特效与编辑器 | `/theme-four-experience/elemental-arena/` |
| `packages/experience-bridge` | 主站与世界场景的消息类型、上下文校验 | 无独立入口 |

主站拥有主题、语言、游戏目录和路由；世界只向父窗口请求允许的游戏路由。世界与竞技场继续通过 iframe 隔离生命周期及不同版本的 Three.js，不合并渲染器或强制统一依赖。收到消息必须检查来源窗口及同源条件。不要在主站直接导入 3D 应用源码。

`features/oh-hi` 将 Q42 的 MIT 版 0h h1 规则和生成思路移植为本站原生双色逻辑游戏；来源与许可保留在该目录，公开许可位于 `/licenses/oh-hi.txt`。题目、操作状态和规则不随主题复制。

`apps/billiards` 独立维护 GPL-3.0 台球引擎及本站适配，通过同源 iframe 在 `/billiards-game/` 发布；React 宿主位于 `features/billiards`。主题与语言通过桥同步，不能因切换主题重载对局。保留单机练习及机器人对局，不连接原站大厅、排行榜或统计。许可证、修改说明和完整对应源码归档随发布包提供，构建后可直接下载。

### 主题四沉浸会馆

当前入口为 `apps/theme-four-world/src/clubhouse/Clubhouse.jsx`，`App.jsx` 组装会馆与性能 Provider，当前房间由会馆统一管理。`clubhouse/model.js` 管位置与持久化契约，`controller.jsx` 管逐帧镜头和手势，`architecture.jsx`、`furniture.jsx`、`materials.jsx` 分别管建筑、可交互物件和共享材质。元素训练室懒加载复用，不再从旧 `Experience` 预加载整套展示素材。

游戏房、工具工坊和元素训练室三个实体房间的 ID、名称、消息和会话快照校验由 `packages/experience-bridge/src/clubhouse.ts` 共享。主站 `features/themes/theme-four/menu.tsx` 与实体门牌使用同一份房间定义；游戏分类目录是故障/无障碍退路，不等同于实体房间。主题四不渲染公共底栏，业务页 `header.tsx` 保留返回与必要操作。

仅房间与镜头位置存入同标签页 `sessionStorage`，不保存工具输入；存储不可用时仍能使用。入口语言通过 URL hash 提供以避免英文首闪且不改变离线文档缓存键，后续语言通过同源桥消息实时同步。新材质源在世界应用 `public/textures/clubhouse/`，缓存版本以 `public/sw.js` 为准；已安装用户须联网更新并重新准备离线包。

## 素材只有一个维护位置

每个 3D 应用的 `public/` 保存该应用的原始素材和需要随包发布的许可证。Vite 构建各自产生 `dist/`，根脚本组装到 `public/theme-four-experience/`。主站自有的 `public/theme-four/` 仍由主站维护，不能把它与生成目录混淆。

`dist/`、`public/theme-four-experience/` 和 `public/offline-assets.json` 均不提交。不要修改输出中的哈希文件，也不要把发布目录当成素材源。上游来源和许可证保留在应用目录内；世界应用 README 中关于上游个人素材的额外使用限制仍然有效，本次整理不代表取得额外授权。

台球的 `apps/billiards/dist/`、`public/billiards-game/` 同样是生成目录，不提交。`pnpm build:billiards` 构建并发布本地引擎、界面、GPL 许可和对应源码包；其源文件和固定版本依赖均纳入仓库。

## 开发与生产

`pnpm dev` 启动两个仅监听本机的 Vite 服务（4174、4175），就绪后启动 Next.js。仅该命令启用开发代理，优先匹配竞技场，再匹配世界，让浏览器继续通过主站的相同 URL 访问 iframe。`pnpm dev:host` 是只开发主站的可选入口，使用预先构建的静态 3D 包。

`pnpm dev` 先构建一次台球静态包；改动台球引擎或 iframe 源码后需重新运行 `pnpm build:billiards`。使用 `dev:host` 前也需准备此包。

生产顺序固定为：两个 Vite 构建 → 暂存组装 → 校验入口引用 → 替换发布目录 → 台球构建与发布 → 生成离线清单 → Next.js 构建。任一 Vite 构建或暂存校验失败，都不会覆盖上一次发布目录；替换失败会尝试恢复原目录。清单必须在素材同步之后生成，不能拿旧清单部署新资源。

`pnpm build` 和 `pnpm cf:build` 都通过这条链路，可从没有生成物的检出目录重建。不要直接运行 `next build` 或裸 `wrangler deploy` 绕过它。部署根目录继续选择仓库根目录。

## 检查与离线

- `pnpm lint`：主站规则加两个应用的 JavaScript 正确性检查。旧 JSX 应用暂不强制未使用变量检查，避免把引擎回调参数与 JSX 标识符误判为错误。
- `pnpm typecheck` 检查主站、共享协议，并运行 `pnpm typecheck:games`。五款街机启用严格检查。弹球和台球分别使用独立配置检查 TypeScript 入口、测试及其引用的引擎，台球还检查独立 Worker。两套旧引擎放宽空值和属性初始化检查，弹球兼容旧渲染器构造签名，台球允许隐式 any。JavaScript 场景仍由 ESLint 和构建检查。
- `pnpm test`：先生成离线素材，再运行测试，避免依赖仓库中预存的发布产物。
- `pnpm verify`：静态检查、完整生产构建及测试。

变更后还需检查四套主题的主站页面、主题四双层 iframe、场景退出清理和 PWA 离线进入二级页面。开发模式不验证生产 Service Worker；离线回归必须在生产构建服务上执行。更新离线资源组织时同步调整 `public/sw.js` 的缓存版本。联机信令、第三方搜索和未完成下载的资源不具备离线保证。

台球 iframe 不属于 core 离线准备递归下载范围。两款新游戏均加入主站离线路由；完整离线包额外包含台球引擎、worker、界面与许可证。台球离线验收必须在完整离线包准备完成后进行，并确认实际 3D 球桌出现。

生产构建在 Next.js 编译结束后运行 `scripts/generate-offline-build.mjs`。生成的 `public/offline-build.js` 随站点发布，包含本次 BUILD_ID 和客户端 JS、CSS 清单。Service Worker 导入它，按构建隔离缓存，覆盖动态导入、AI Worker 入口及其依赖。缺少此文件会阻止新版安装。已有完整离线包时，升级也必须备齐完整资源才能替换旧版。清理仅针对本站 shell 和 runtime 缓存，保留追番封面。验收需用新浏览器配置首次断网打开打砖块、象棋电脑先手，并从已有完整包升级后断网启动街机。

## 状态与恢复逻辑的维护入口

- 棋类联机继续从 `features/multiplayer/use-lan-turn-game.ts` 使用原有 Hook 和导出。存档结构、重放校验与待确认行动恢复在 `turn-session.ts`，开房重试、轮询延迟、协商重试在 `turn-signaling.ts`。
- Bingo 的 `features/bingo/lan-controller.ts` 保留公共导出。`lan-host.ts` 管发牌端，`lan-guest.ts` 管玩家端，`lan-transport.ts` 管信令辅助、会话读取和消息发送。抽号、结算期限和换局仍以 `lan-game.ts` 为准。
- 追番组件目录的 `use-anime-library.ts` 管本地清单和跨标签页变化，`use-anime-search.ts` 管搜索、防抖及取消，`anime-artwork.tsx` 管封面与搜索结果。编辑时按字段合并，冲突时保留表单供用户复制。跨设备拷贝的备份和确认协议独立维护。
