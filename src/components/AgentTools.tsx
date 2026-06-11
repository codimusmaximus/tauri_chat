// Dynamic tool registration for defined agents: every /agents/*.md (project)
// and ~/.config/ai-playground/agents/*.md (global) definition becomes its own
// `agent_<slug>` tool, registered live — drop a file in, the tool exists;
// delete it, the tool is gone. Mount once inside the runtime provider.

import { useAssistantTool, useAssistantToolUI } from "@assistant-ui/react";

import { AgentCard } from "@/components/assistant-ui/agent-card";
import { executeAgentTask, type AgentTaskArgs } from "@/lib/agentRun";
import { useAgentDefs, type AgentDef } from "@/lib/agentDefs";

const PARAMETERS = {
  type: "object",
  properties: {
    task: {
      type: "string",
      description:
        "The concrete task. With `items`, use the {{item}} placeholder. Be explicit about output paths/format.",
    },
    items: {
      type: "array",
      items: { type: "string" },
      description:
        "Optional work list — one isolated run per item. Workspace image paths are attached as actual images (vision).",
    },
    output_file: {
      type: "string",
      description:
        "Append every run's final text to this workspace file under '## <item>' headers instead of returning them.",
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

function DefinedAgentTool({ def }: { def: AgentDef }) {
  useAssistantTool({
    type: "frontend",
    toolName: def.toolName,
    description:
      `${def.description} — DEFINED SUB-AGENT (own context and tool loop: files + python; ` +
      `image items are attached for vision). Only its final message returns to you. ` +
      `Large outputs: have it write files or set output_file.`,
    parameters: PARAMETERS as never,
    execute: async (args: AgentTaskArgs, ctx: unknown) =>
      executeAgentTask(args, ctx, {
        system: def.body,
        model: def.model,
        agentName: def.name,
      }),
  });
  useAssistantToolUI({
    toolName: def.toolName,
    render: ({ toolCallId, args, result, isError, status }) => (
      <AgentCard
        agentName={def.name}
        model={def.model}
        toolCallId={toolCallId}
        args={args as AgentTaskArgs}
        result={result as never}
        isError={isError}
        running={status.type === "running"}
      />
    ),
  });
  return null;
}

export function AgentTools() {
  const defs = useAgentDefs();
  return (
    <>
      {defs.map((def) => (
        <DefinedAgentTool key={`${def.source}:${def.toolName}`} def={def} />
      ))}
    </>
  );
}
