// The generic (ad-hoc) sub-agent tool. Defined agents (agent_<slug>, from
// /agents/*.md) share the same engine and card — see components/AgentTools.

import {
  makeAssistantTool,
  makeAssistantToolUI,
} from "@assistant-ui/react";

import { AgentCard } from "@/components/assistant-ui/agent-card";
import {
  executeAgentTask,
  type AgentRunResult,
  type AgentTaskArgs,
} from "@/lib/agentRun";

const PARAMETERS = {
  type: "object",
  properties: {
    task: {
      type: "string",
      description:
        "Instruction for the sub-agent. With `items`, use the {{item}} placeholder, e.g. 'Review {{item}} and append findings to /derived/review.md'. Be explicit about where output files go.",
    },
    items: {
      type: "array",
      items: { type: "string" },
      description:
        "Optional work list — the agent runs once per item (sequentially, isolated runs): file paths, CSV rows, names. Workspace image paths are attached as actual images (vision models see them). Build the list first (list_files / run_python).",
    },
    model: {
      type: "string",
      description:
        "Model as provider/model-id. Defaults to the config's small_model. Use a bigger model only when items need real reasoning.",
    },
    output_file: {
      type: "string",
      description:
        "Collect mode: append every run's final text to this workspace file (with an '## <item>' header) instead of returning the texts. Use for large outputs you'll parse afterwards.",
    },
    max_turns: {
      type: "integer",
      description:
        "Tool-loop turns per run (default 12, max 25). Set 1 for ONE-SHOT mode: no tools, single response — much faster; use when the prompt + attached images contain everything needed (describe, classify, extract).",
    },
  },
  required: ["task"],
  additionalProperties: false,
} as const;

export const RunAgentTool = makeAssistantTool<AgentTaskArgs, AgentRunResult>({
  type: "frontend",
  toolName: "run_agent",
  description:
    "Delegate work to an ad-hoc SUB-AGENT: a cheap-model agent with its own tool loop (list/read/write/append files, run_python with an isolated namespace). " +
    "Its transcript never enters your context — only its final message returns, so use it for bulk or context-heavy work: per-file review, per-row extraction, summarizing many documents. " +
    "Pass `items` to map the task over a list ({{item}} placeholder; image paths are attached as actual images for vision). " +
    "For large outputs, have it write workspace files (or set `output_file` to collect per-item results) and return only a completion summary. " +
    "Prefer a defined agent_<name> tool when one matches the task. Sub-agents are weaker than you: give precise, self-contained instructions.",
  parameters: PARAMETERS as never,
  execute: async (args, ctx) => executeAgentTask(args, ctx),
});

export const RunAgentToolUI = makeAssistantToolUI<AgentTaskArgs, AgentRunResult>({
  toolName: "run_agent",
  render: ({ toolCallId, args, result, isError, status }) => (
    <AgentCard
      agentName="ad-hoc"
      toolCallId={toolCallId}
      args={args}
      result={result as never}
      isError={isError}
      running={status.type === "running"}
    />
  ),
});
