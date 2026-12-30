# Meshy Skill Reuse

在 DeepSeek Harness 中，把一次满意的 Meshy 生成设置保存为项目 Skill，下次换一个道具继续做。适合在同一项目中跨会话制作一系列 3D 资产的创作者。

这是基于 [meshy-dev/meshy-dsh 0.7.4](https://github.com/meshy-dev/meshy-dsh/tree/453f135000d272f394afd43c2ce91cae080d4d75) 的独立原型，未发布到官方插件，未连接 Meshy 生产后台。[完整插件补丁](meshy-dsh-skill.patch)可用于复现。仓库同时提供关键源码、离线测试和示例 SQL。

## 从木箱到木桶

1. 在 DeepSeek Harness 用 Meshy 完成木箱模型，通过「更多」中的「保存为 Skill」打开编辑器。主动推荐组还会看到直接入口。
2. 输入项目名 `harbor-props`，补充风格，确认面数和格式。下载 `SKILL.md` 后手动保存到项目的 `.dsh/skills/meshy-project-harbor-props/`。
3. 在同一项目的新会话输入 `/meshy-project-harbor-props 做一个木桶，先估算积分`。规范要求检查参数兼容性并等待用户确认费用。实际执行依赖宿主、账号权限和用户确认。

## 代码入口

| 问题 | 实现 |
|---|---|
| 哪些内容会被保留？ | [生成规范](src/client/recipe.ts)仅提取命令中显式指定、符合规则的参数。风格由用户填写，不自动复制原始提示词和凭证。 |
| 如何隔离主动推荐的影响？ | [结果卡](src/client/toolviews.tsx)给两组相同的手动入口和下载编辑器。只有实验组增加推荐。 |
| 怎样记录下载？ | [客户端](src/client/skill-events.ts)区分推荐曝光、展开和下载发起。[宿主](lib/skill-experiment.js)校验事件和登录状态。[采集示例](examples/skill-experiment/collector.mjs)校验任务归属并去重。 |
| 如何判断复用和新增用量？ | [14 天统计](examples/skill-experiment/usage.sql)比较同一 Skill 复用率与全渠道人均成功生成量，包含零次账号。详见[指标与接入说明](examples/skill-experiment/README.md)。 |

## 本地验证

使用 Node.js 24，运行以下测试无需账号、网络或生成积分。

```sh
node --test tests/*.test.mjs examples/share-trigger/share-trigger.test.mjs
```

[加载验证](examples/skill-install/README.md)调用官方 Skill 模块，使用模拟会话。当前支持手动下载和起草保存请求。一键安装未接入。[二次复用后的分享提示](examples/share-trigger/share-trigger.mjs)仅验证本地计数逻辑。示例中的任务、账号与订单均为虚构数据，不能推断真实增长。

## 在上游源码中复现

从本仓库根目录执行。插件默认关闭数据采集。本地调试模式及生产接入条件见[实验说明](examples/skill-experiment/README.md)。

```sh
git clone https://github.com/meshy-dev/meshy-dsh.git upstream
cd upstream
git checkout 453f135000d272f394afd43c2ce91cae080d4d75
git apply --check ../meshy-dsh-skill.patch
git apply ../meshy-dsh-skill.patch
npm ci --ignore-scripts
npm run build
npm test
```

上游源码和补丁中的相关内容沿用 [MIT 许可](LICENSE)。本仓库与 Meshy 官方发布渠道相互独立。
