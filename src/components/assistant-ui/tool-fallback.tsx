"use client";

import { memo, useCallback, useRef, useState } from "react";
import {
  AlertCircleIcon,
  CheckIcon,
  ChevronDownIcon,
  LoaderIcon,
  XCircleIcon,
} from "lucide-react";
import {
  useScrollLock,
  useToolArgsStatus,
  type ToolCallMessagePartStatus,
  type ToolCallMessagePartComponent,
} from "@assistant-ui/react";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  ToolSummaryLine,
  useToolCallSummary,
} from "@/components/assistant-ui/tool-summary";
import { useToolDisplay } from "@/lib/settings";
import { cn } from "@/lib/utils";

// Long string values get their own pre-block; shorter scalars render inline
// next to the key. Picked empirically — at ~64 chars the inline render
// wraps awkwardly in our typical sidebar widths.
const INLINE_STRING_LIMIT = 64;

const ANIMATION_DURATION = 200;

export type ToolFallbackRootProps = Omit<
  React.ComponentProps<typeof Collapsible>,
  "open" | "onOpenChange"
> & {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  defaultOpen?: boolean;
};

function ToolFallbackRoot({
  className,
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
  defaultOpen = false,
  children,
  ...props
}: ToolFallbackRootProps) {
  const collapsibleRef = useRef<HTMLDivElement>(null);
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const lockScroll = useScrollLock(collapsibleRef, ANIMATION_DURATION);

  const isControlled = controlledOpen !== undefined;
  const isOpen = isControlled ? controlledOpen : uncontrolledOpen;

  const handleOpenChange = useCallback(
    (open: boolean) => {
      if (!open) {
        lockScroll();
      }
      if (!isControlled) {
        setUncontrolledOpen(open);
      }
      controlledOnOpenChange?.(open);
    },
    [lockScroll, isControlled, controlledOnOpenChange],
  );

  return (
    <Collapsible
      ref={collapsibleRef}
      data-slot="tool-fallback-root"
      open={isOpen}
      onOpenChange={handleOpenChange}
      className={cn(
        "aui-tool-fallback-root group/tool-fallback-root w-full rounded-lg border py-3",
        className,
      )}
      style={
        {
          "--animation-duration": `${ANIMATION_DURATION}ms`,
        } as React.CSSProperties
      }
      {...props}
    >
      {children}
    </Collapsible>
  );
}

type ToolStatus = ToolCallMessagePartStatus["type"];

const statusIconMap: Record<ToolStatus, React.ElementType> = {
  running: LoaderIcon,
  complete: CheckIcon,
  incomplete: XCircleIcon,
  "requires-action": AlertCircleIcon,
};

function ToolFallbackTrigger({
  toolName,
  status,
  className,
  ...props
}: React.ComponentProps<typeof CollapsibleTrigger> & {
  toolName: string;
  status?: ToolCallMessagePartStatus;
}) {
  const statusType = status?.type ?? "complete";
  const isRunning = statusType === "running";
  const isCancelled =
    status?.type === "incomplete" && status.reason === "cancelled";

  const Icon = statusIconMap[statusType];
  const label = isCancelled ? "Cancelled tool" : "Used tool";

  return (
    <CollapsibleTrigger
      data-slot="tool-fallback-trigger"
      className={cn(
        "aui-tool-fallback-trigger group/trigger flex w-full items-center gap-2 px-4 text-sm transition-colors",
        className,
      )}
      {...props}
    >
      <Icon
        data-slot="tool-fallback-trigger-icon"
        className={cn(
          "aui-tool-fallback-trigger-icon size-4 shrink-0",
          isCancelled && "text-muted-foreground",
          isRunning && "animate-spin",
        )}
      />
      <span
        data-slot="tool-fallback-trigger-label"
        className={cn(
          "aui-tool-fallback-trigger-label-wrapper relative inline-block grow text-start leading-none",
          isCancelled && "text-muted-foreground line-through",
        )}
      >
        <span>
          {label}: <b>{toolName}</b>
        </span>
        {isRunning && (
          <span
            aria-hidden
            data-slot="tool-fallback-trigger-shimmer"
            className="aui-tool-fallback-trigger-shimmer shimmer pointer-events-none absolute inset-0 motion-reduce:animate-none"
          >
            {label}: <b>{toolName}</b>
          </span>
        )}
      </span>
      <ChevronDownIcon
        data-slot="tool-fallback-trigger-chevron"
        className={cn(
          "aui-tool-fallback-trigger-chevron size-4 shrink-0",
          "transition-transform duration-(--animation-duration) ease-out",
          "group-data-[state=closed]/trigger:-rotate-90",
          "group-data-[state=open]/trigger:rotate-0",
        )}
      />
    </CollapsibleTrigger>
  );
}

function ToolFallbackContent({
  className,
  children,
  ...props
}: React.ComponentProps<typeof CollapsibleContent>) {
  return (
    <CollapsibleContent
      data-slot="tool-fallback-content"
      className={cn(
        "aui-tool-fallback-content relative overflow-hidden text-sm outline-none",
        "group/collapsible-content ease-out",
        "data-[state=closed]:animate-collapsible-up",
        "data-[state=open]:animate-collapsible-down",
        "data-[state=closed]:fill-mode-forwards",
        "data-[state=closed]:pointer-events-none",
        "data-[state=open]:duration-(--animation-duration)",
        "data-[state=closed]:duration-(--animation-duration)",
        className,
      )}
      {...props}
    >
      <div className="mt-3 flex flex-col gap-2 border-t pt-2">{children}</div>
    </CollapsibleContent>
  );
}

function ToolFallbackArgs({
  args,
  argsText,
  className,
  ...props
}: React.ComponentProps<"div"> & {
  args?: Record<string, unknown>;
  argsText?: string;
}) {
  // `useToolArgsStatus` reads the active tool-call part state from context
  // (set up by the framework's `PartByIndexProvider`) and reports which
  // top-level fields are still streaming. `args` carries the partial values
  // already decoded — see chatAdapter.ts's `toolUseInputDelta` handler.
  const { propStatus } = useToolArgsStatus();
  const keys = args ? Object.keys(args) : [];

  // Fallback: nothing parsed yet (or non-object input). Show raw argsText
  // so the panel isn't blank during the brief pre-first-field window.
  if (keys.length === 0) {
    if (!argsText) return null;
    return (
      <div
        data-slot="tool-fallback-args"
        className={cn("aui-tool-fallback-args px-4", className)}
        {...props}
      >
        <pre className="aui-tool-fallback-args-value whitespace-pre-wrap break-words text-xs">
          {argsText}
        </pre>
      </div>
    );
  }

  return (
    <div
      data-slot="tool-fallback-args"
      className={cn(
        "aui-tool-fallback-args flex flex-col gap-1.5 px-4",
        className,
      )}
      {...props}
    >
      {keys.map((key) => (
        <ToolFallbackArgField
          key={key}
          name={key}
          value={args![key]}
          streaming={propStatus[key] === "streaming"}
        />
      ))}
    </div>
  );
}

function ToolFallbackArgField({
  name,
  value,
  streaming,
}: {
  name: string;
  value: unknown;
  streaming: boolean;
}) {
  if (typeof value === "string") {
    const isLong = value.includes("\n") || value.length > INLINE_STRING_LIMIT;
    if (isLong) {
      return (
        <div>
          <span className="font-mono text-xs text-muted-foreground">
            {name}:
          </span>
          <pre className="mt-0.5 max-h-64 overflow-auto rounded bg-muted/30 px-2 py-1 text-xs whitespace-pre-wrap break-words">
            {value}
            {streaming && (
              <span className="ml-0.5 animate-pulse text-muted-foreground">
                ▍
              </span>
            )}
          </pre>
        </div>
      );
    }
    return (
      <div className="flex flex-wrap items-baseline gap-1 text-xs">
        <span className="font-mono text-muted-foreground">{name}:</span>
        <span className="font-mono">{JSON.stringify(value)}</span>
        {streaming && <span className="text-muted-foreground">…</span>}
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-baseline gap-1 text-xs">
      <span className="font-mono text-muted-foreground">{name}:</span>
      <span className="font-mono">{JSON.stringify(value)}</span>
      {streaming && <span className="text-muted-foreground">…</span>}
    </div>
  );
}

function ToolFallbackResult({
  result,
  className,
  ...props
}: React.ComponentProps<"div"> & {
  result?: unknown;
}) {
  if (result === undefined) return null;

  return (
    <div
      data-slot="tool-fallback-result"
      className={cn(
        "aui-tool-fallback-result border-t border-dashed px-4 pt-2",
        className,
      )}
      {...props}
    >
      <p className="aui-tool-fallback-result-header font-semibold">Result:</p>
      <pre className="aui-tool-fallback-result-content whitespace-pre-wrap break-words">
        {typeof result === "string" ? result : JSON.stringify(result, null, 2)}
      </pre>
    </div>
  );
}

function ToolFallbackError({
  status,
  className,
  ...props
}: React.ComponentProps<"div"> & {
  status?: ToolCallMessagePartStatus;
}) {
  if (status?.type !== "incomplete") return null;

  const error = status.error;
  const errorText = error
    ? typeof error === "string"
      ? error
      : JSON.stringify(error)
    : null;

  if (!errorText) return null;

  const isCancelled = status.reason === "cancelled";
  const headerText = isCancelled ? "Cancelled reason:" : "Error:";

  return (
    <div
      data-slot="tool-fallback-error"
      className={cn("aui-tool-fallback-error px-4", className)}
      {...props}
    >
      <p className="aui-tool-fallback-error-header font-semibold text-muted-foreground">
        {headerText}
      </p>
      <p className="aui-tool-fallback-error-reason text-muted-foreground">
        {errorText}
      </p>
    </div>
  );
}

const ToolFallbackImpl: ToolCallMessagePartComponent = ({
  toolCallId,
  toolName,
  args,
  argsText,
  result,
  status,
}) => {
  const isCancelled =
    status?.type === "incomplete" && status.reason === "cancelled";
  const isRunning = status?.type === "running";
  const display = useToolDisplay();
  const collapsed = display === "collapsed";

  // Expanded mode: auto-open while the model is still streaming args, and
  // keep it open after the call finishes. Collapsed mode: stay shut and show
  // a one-line summary instead. An explicit user toggle wins either way.
  const [userOverride, setUserOverride] = useState<boolean | null>(null);
  const everOpenedRef = useRef(false);
  if (isRunning || (argsText?.length ?? 0) > 0) everOpenedRef.current = true;
  const open = userOverride ?? (collapsed ? false : everOpenedRef.current);

  const { summary, pending } = useToolCallSummary({
    enabled: collapsed && !isCancelled,
    toolCallId,
    toolName,
    args,
    result,
    isError: status?.type === "incomplete",
  });

  return (
    <ToolFallbackRoot
      open={open}
      onOpenChange={setUserOverride}
      className={cn(isCancelled && "border-muted-foreground/30 bg-muted/30")}
    >
      <ToolFallbackTrigger toolName={toolName} status={status} />
      {collapsed && !open && !isCancelled && result !== undefined && (
        <ToolSummaryLine
          summary={summary}
          pending={pending}
          fallback="done"
          className="mt-1 px-4 pl-10"
        />
      )}
      <ToolFallbackContent>
        <ToolFallbackError status={status} />
        <ToolFallbackArgs
          args={args as Record<string, unknown> | undefined}
          argsText={argsText}
          className={cn(isCancelled && "opacity-60")}
        />
        {!isCancelled && <ToolFallbackResult result={result} />}
      </ToolFallbackContent>
    </ToolFallbackRoot>
  );
};

const ToolFallback = memo(
  ToolFallbackImpl,
) as unknown as ToolCallMessagePartComponent & {
  Root: typeof ToolFallbackRoot;
  Trigger: typeof ToolFallbackTrigger;
  Content: typeof ToolFallbackContent;
  Args: typeof ToolFallbackArgs;
  Result: typeof ToolFallbackResult;
  Error: typeof ToolFallbackError;
};

ToolFallback.displayName = "ToolFallback";
ToolFallback.Root = ToolFallbackRoot;
ToolFallback.Trigger = ToolFallbackTrigger;
ToolFallback.Content = ToolFallbackContent;
ToolFallback.Args = ToolFallbackArgs;
ToolFallback.Result = ToolFallbackResult;
ToolFallback.Error = ToolFallbackError;

export {
  ToolFallback,
  ToolFallbackRoot,
  ToolFallbackTrigger,
  ToolFallbackContent,
  ToolFallbackArgs,
  ToolFallbackResult,
  ToolFallbackError,
};
