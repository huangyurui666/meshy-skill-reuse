# 在当前项目保存并调用 Meshy Skill

**结论**　当插件有项目写权限时，可以直接把规范保存到项目，不需要用户手动移动下载文件。项目安装按钮尚未接入。这个程序用官方 Skill 模块验证文件发现和指令加载，未调用模型或消耗 Meshy 积分。

## 复现

在本目录使用 Node.js 24。安装依赖后，可离线运行两种监听方式。

```sh
npm ci --ignore-scripts
node probe.mjs
node probe.mjs --poll
```

脚本使用临时目录。把 [原型生成的规范](../../src/client/recipe.ts)写入测试项目，再执行官方 dsh-tool-skill 的 agent/pre-step 处理函数，输入 `/meshy-project-harbor-props 做一个木桶，先估算积分`，检查生成的指令是否含有目标面数。会话与工作目录由测试模拟。未运行完整桌面客户端。

## 本地观察

DeepSeek Harness 技能模块 0.4.0-rc.2，macOS。每种情形都验证了目录式 SKILL.md 和单个同名 Markdown 文件。刷新时间受平台及监听方式影响。

| 项目 | 默认监听下的原 Agent | 新 Agent |
|---|---|---|
| Git 项目内的子目录，在项目根保存 | 成功 | 成功 |
| 普通文件夹，首次创建技能目录 | 成功 | 成功 |
| 技能目录已经存在，再新增一份规范 | 约两秒内未读到 | 成功 |

改用轮询的本地测试中，六种组合都能在原 Agent 读到。无需让用户自行改配置。实际终端行为和权限仍需端到端验证。

## 如何接入插件

1. 在 [RecipeEditor](../../src/client/toolviews.tsx#L189-L229) 提供「添加到当前项目」，保留下载为备选。由宿主确认当前会话、执行主机与授权范围。仅在可写的本地项目开放第一版。
2. 按最近的 Git 根目录确定项目，无 Git 时用当前工作目录。若根目录超出授权范围，不能直接写入。只接受结构化参数并在宿主重新生成规范，拒绝符号链接和同名冲突，不接受客户端任意路径。
3. 写入完成后用当前 Agent 的作用域调用 `ctx.skills.get`，核对名称、来源、文件路径和规范内容。已加载才显示「立即使用」。若只完成写入，提示「已保存，在本项目新会话中使用」，由用户选择是否打开新会话并预填指令。
4. 加载指令和成功生成分别验证。第二次复用推荐需要额外建立可信的规范与生成任务关联，详见[计数示例](../share-trigger/share-trigger.mjs)。

参考 [Harness 技能系统](https://deepseek-harness.github.io/deepseek-harness/en/reference/subsystems/skills)、[官方技能加载代码](https://github.com/deepseek-ai/deepseek-harness/blob/main/packages/skill/tool-skill/src/index.ts)和 [Meshy 插件](https://github.com/meshy-dev/meshy-dsh)。
