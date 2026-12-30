# 在当前项目保存并调用 Meshy Skill

**一期功能**　用户在 [结果卡](../../src/client/toolviews.tsx) 确认项目和参数后一键安装。支持可写的本地项目。远程会话、只读项目或服务不可用时，保留文件下载。

分组请求超时或失败时，仍可从「更多」手动安装或下载。此时不展示主动推荐，前端也不记录推荐曝光、点击或下载请求。

只保留生成命令中明确指定且通过校验的参数，包括几何分辨率（2k、4k）和角色姿势（a-pose、t-pose）。用户可以取消勾选。下次生成前仍需检查模型兼容性和积分费用。复制的指令末尾留有空格，粘贴后可直接续写中文。

## 复现

在本目录使用 Node.js 24。安装依赖后，可离线运行两种监听方式。

```sh
npm ci --ignore-scripts
node --test install.test.mjs
node probe.mjs
node probe.mjs --poll
```

[安装测试](install.test.mjs)直接调用插件安装路由和官方本地文件系统，并用斜杠指令验证加载。probe.mjs 另测不同目录布局和刷新方式。脚本使用临时目录。把 [原型生成的规范](../../src/client/recipe.ts)写入测试项目，再执行官方 dsh-tool-skill 的 agent/pre-step 处理函数，在复制的指令后直接追加中文需求，检查加载的规范是否包含目标面数、几何分辨率和姿势。会话与工作目录由测试模拟。未运行完整桌面客户端。

## 本地观察

DeepSeek Harness 技能模块 0.4.0-rc.2，macOS。每种情形都验证了目录式 SKILL.md 和单个同名 Markdown 文件。刷新时间受平台及监听方式影响。

| 项目 | 默认监听下的原 Agent | 新 Agent |
|---|---|---|
| Git 项目内的子目录，在项目根保存 | 成功 | 成功 |
| 普通文件夹，首次创建技能目录 | 成功 | 成功 |
| 技能目录已经存在，再新增一份规范 | 约两秒内未读到 | 成功 |

改用轮询的本地测试中，六种组合都能在原 Agent 读到。无需让用户自行改配置。实际终端行为和权限仍需端到端验证。

## 安装流程

1. [安装路由](../../lib/skill-install.js)从活动会话读取当前本地工作目录。按最近的 Git 根目录确定目标，无 Git 时使用当前目录。若目标是上层仓库，面板显示完整路径。受限工作区不会自动扩大写入范围。
2. 用户点击后，宿主重新解析项目，校验名称、参数和风格，再使用[共用模板](../../lib/project-recipe.js)生成规范。拒绝传入 Markdown、任意文件路径或符号链接。使用文件服务的 createIfAbsent 防止覆盖。同内容重复安装可以重新核验，不同内容提示换名。
3. 文件回读通过后，宿主用新的 Skill 查询作用域核对文件来源、路径、用户调用权限和正文。项目可识别时可复制指令。只写入未识别时提示在新会话检查。不会自动发起生成。
4. [实验指标](../skill-experiment/README.md)区分安装发起、文件确认、项目识别以及真实成功生成。真实用户的跨会话行为仍需对接受信任的生产任务记录。

参考 [Harness 技能系统](https://deepseek-harness.github.io/deepseek-harness/en/reference/subsystems/skills)、[官方技能加载代码](https://github.com/deepseek-ai/deepseek-harness/blob/main/packages/skill/tool-skill/src/index.ts)和 [Meshy 插件](https://github.com/meshy-dev/meshy-dsh)。
