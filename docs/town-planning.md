# DD1 城镇规划

这个可选补充让当前模型根据庄园存档安排休整、编队和补给。模型在决策需要时查询 DD1 Wiki，以本档启用的内容、预算和英雄可用性为准。两个新增工具沿用原仓库的 stdio MCP 服务，支持游戏关闭时规划。

| 工具 | 输入示例 | 结果 |
|---|---|---|
| `dd_town_observe` | `{"source":"save"}` | 读取配置指定的庄园，返回钱包、名册、怪癖、设施与活动、任务和远征物资。 |
| `dd_town_run` | `{"execute":false,"steps":[{"action":"buy","item":"torch","quantity":2,"unit_price":75}]}` | 将采购展开为两步，标出每步的起始界面、目标及预期结果。单价应采用玩家当前商店的数值。 |

预算和人员选择由模型判断。预览表示输入可以编译；当前画面能否操作、最终费用和行动效果需要游戏现场确认。该包提供只读规划。前台读屏、绑定游戏窗口和实际点击需要单独的桌面适配。

## 在 Codex 中启用

1. 使用 Node.js 22 或更高版本。将自己的配置保存为 UTF-8 JSON，`game_root` 指向 DD1 安装根目录，`save_dir` 指向要规划的庄园目录（其中应有 `persist.game.json` 和 `persist.roster.json`）。若已有上游配置，确认使用自己的路径即可。
2. 在仓库目录下的 `.codex/config.toml` 合并下面的 MCP 条目。把 `<仓库绝对路径>`、`<个人配置绝对路径>` 换成自己的值。在 Windows 上可用正斜杠。已有指向该仓库的 MCP 时可以继续使用；需要专用规划连接时，仅向客户端暴露表中的两个工具。

   ```toml
   [mcp_servers.dd1-town-planning]
   command = "node"
   args = ["<仓库绝对路径>/src/server.mjs"]
   enabled_tools = ["dd_town_observe", "dd_town_run"]

   [mcp_servers.dd1-town-planning.env]
   DD_MCP_CONFIG = "<个人配置绝对路径>"
   DD_MCP_NO_MONITOR = "1"
   ```

   `DD_MCP_NO_MONITOR=1` 关闭这个规划连接的后台战斗轮询。最小个人配置为：

   ```json
   {
     "game_root": "<DD1 安装根目录>",
     "save_dir": "<庄园存档目录>"
   }
   ```

3. 从仓库根目录打开新的 Codex 会话，发出自然语言请求，例如“给我安排下一周谁去减压，至少留下 1,000 金给补给”。也可以点名 `$dd1-town-planner`。使用其他 MCP 客户端时，可参考[规划 Skill](../.agents/skills/dd1-town-planner/SKILL.md) 提供相同的宿主模型指令，并为模型配置网页检索。网页工具由客户端提供。

本地 Mod 优先按存档中的目录名读取，也可通过 `project.xml` 中的唯一标题识别。读数中的 `missing_mods` 记录未找到的包，`ambiguous_mods` 记录多个目录命中同一标题的包。涉及这些包的效果，请按当前启用的内容核实后再规划。

补丁自带合成存档测试，可从仓库根目录运行 `node --test test/protocol.test.mjs test/town-state.test.mjs`，核验工具发现、读取城镇状态、编译预览以及拒绝执行请求。

只读结果可能包含本机路径、英雄姓名和庄园信息。向他人展示方案时，可单独摘录所需的预算与决策结论。
