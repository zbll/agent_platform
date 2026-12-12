import { z } from "zod";
import { registerTool } from "../registry";

/**
 * 内置工具 `ask_user`：向用户提出澄清问题并等待回答。
 *
 * - **low 风险**：只读、无副作用，但**不走自动放行**——它由图的 `ask` 节点
 *   通过 interrupt 挂起实现，用户的回答以 ToolMessage 回填对话（见 graph.ts 的 askNode）；
 * - 本工具的 `run` 不会被调用（ask 调用在审批前已被 ask 节点接管），
 *   这里抛错仅用于兜底，防止未来改动误把 ask_user 路由进 execute_tools。
 */

/** 参数 schema：问题文本（必填）+ 可选候选答案。 */
const AskUserSchema = z.object({
  question: z.string().min(1),
  options: z.array(z.string()).optional(),
});

registerTool({
  name: "ask_user",
  description:
    "当信息不足、需要用户确认或从多个方案中选择时，向用户提出一个澄清问题并等待回答。",
  schema: AskUserSchema,
  risk: "low",
  run: async () => {
    throw new Error("ask_user 由图的 ask 节点接管，不应直接执行");
  },
});
