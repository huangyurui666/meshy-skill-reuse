# Meshy Skill Reuse

在 DeepSeek Harness 的 Meshy 生成结果卡上，把可复用的制作参数保存为项目 Skill，供本人和同事继续创作。

这是基于 [meshy-dev/meshy-dsh 0.7.4](https://github.com/meshy-dev/meshy-dsh/tree/453f135000d272f394afd43c2ce91cae080d4d75) 的独立原型。未发布到官方插件，未接入 Meshy 生产服务。下面的源码摘录便于直接阅读，完整改动见[补丁](meshy-dsh-skill.patch)。

## 项目内一键安装可行吗？

建议用户确认参数后直接选「添加到当前项目」。插件把规范写到项目根目录的 `.dsh/skills/<name>/SKILL.md`，再确认当前 Agent 能读取它。下次可以输入 `/meshy-project-harbor-props 做一个木桶，先估算积分`。

[官方模块验证与复现](examples/skill-install/README.md)覆盖项目识别、同会话刷新和斜杠调用。当前原型提供下载与起草保存请求，一键安装按钮仍待接入。团队分享前的[二次复用计数](examples/share-trigger/share-trigger.mjs)是独立的本地模拟。

## 先看这三处

| 想了解什么 | 直接打开 |
|---|---|
| 什么时候出现保存入口？ | [结果卡](src/client/toolviews.tsx#L279-L284) 判定任务成功后展示入口，[参数编辑器](src/client/toolviews.tsx#L189-L229) 支持修改、下载和起草保存请求。 |
| 同事复用的内容是什么？ | [提取制作参数](src/client/recipe.ts#L14-L41) 后[写成项目 Skill](src/client/recipe.ts#L43-L68)。文件描述 Meshy 的调用步骤，执行取决于宿主和登录权限。 |
| 如何验证效果？ | [曝光和点击](src/client/skill-events.ts)、[宿主校验](lib/skill-experiment.js)、[模拟分组](examples/skill-experiment/collector.mjs)与[指标口径](examples/skill-experiment/README.md)。 |

## 如何衡量

用[生成记录](examples/skill-experiment/usage.sql)比较全渠道 14 天再次生成率，用[个人订单](examples/skill-experiment/personal.sql)比较 30 天个人支付率。另按组织分组，对比[新增创作者和 90 天贡献](examples/skill-experiment/revenue.sql)。示例表和测试数据均为虚构，团队发布、成员申请和真实账单对接属于后续方案。数据采集默认关闭。

## 运行离线测试

在此目录使用 Node.js 24 执行以下命令即可，无需登录或生成模型。

```sh
node --test tests/recipe.test.mjs tests/skill-experiment.test.mjs examples/share-trigger/share-trigger.test.mjs
```

## 在上游源码中复现

在本目录执行。用独立目录检出对应版本，再应用补丁和构建。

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
