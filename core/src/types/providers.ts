// TODO: extends data to show
//
export interface Capabilities {
  vision: boolean;
  video: boolean;
  reasoning: boolean;
  streaming: boolean;
  image_generation: boolean;
  image_edit: boolean;
}

export interface ModelPricing {
  inputPerMillion: number;
  outputPerMillion: number;
  currency: string;
}

export type Model = {
  name: string;
  id: string;
  capabilities: Capabilities;
  contextLength?: number;
  maxOutputTokens?: number;
  pricing?: ModelPricing;
};
export type TokenUsage = {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
};
// How a turn ended, for callers that must report state without parsing text.
export type TurnStatus = "completed" | "incomplete" | "toolError";

// Structured summary of a turn: what happened, what is left, what comes next.
// `pending` is the work the turn could not finish (e.g. a shell tool that
// errored); `next` is the concrete action the caller should take.
export type TurnOutcome = {
  status: TurnStatus;
  pending: string[];
  next?: string;
};

export type AgentResponse = {
  text: string;
  images?: { url: string }[];
  usage?: TokenUsage;
  costUsd?: number;
  outcome?: TurnOutcome;
};

export type JsonSchemaProperty = {
  type?: "string" | "number" | "integer" | "boolean" | "array" | "object";
  description?: string;
  items?: JsonSchemaProperty;
  enum?: (string | number | boolean)[];
  // Default value advertised by the source schema; forwarded verbatim.
  default?: unknown;
  // Nested properties, present when `type` is "object".
  properties?: Record<string, JsonSchemaProperty>;
};

export type JsonSchema = {
  type: "object";
  properties?: Record<string, JsonSchemaProperty>;
  required?: string[];
  additionalProperties?: boolean;
};

export type ToolSpec = {
  name: string;
  description: string;
  parameters: JsonSchema;
};

export type ToolCall = {
  id: string;
  name: string;
  args: unknown;
  rawArgs?: string;
  parseError?: string;
};

export type ToolResult = {
  output: string;
  isError?: boolean;
  reason?: "cancelled" | "timeout" | "exit";
  logPath?: string;
  // Artifacts a tool produced (e.g. generate_image). They travel with the
  // result to the caller but never enter the model's text history.
  images?: { url: string }[];
};

export type FinishReason = "stop" | "toolCalls" | "length" | "contentFilter" | "other";

export type AssistantTurn = {
  text: string;
  // Reasoning produced before the answer, when the provider exposes it.
  // Never sent back as conversation history.
  reasoning?: string;
  toolCalls: ToolCall[];
  finishReason: FinishReason;
};

// Events emitted while a turn is being produced. The UI consumes them to
// render live progress; consumers that only want the final result ignore them.
export type ChatEvent =
  | { type: "text"; delta: string }
  | { type: "reasoning"; delta: string }
  | { type: "toolCallStart"; id: string; name: string }
  | { type: "toolCallEnd"; id: string; name: string }
  | { type: "toolOutput"; id: string; name: string; chunk: string };

export type ChatEventListener = (event: ChatEvent) => void;

export type ChatOptions = {
  tools?: ToolSpec[];
  // Called as the turn is produced. Optional: omitting it preserves the
  // existing non-streaming behaviour of chat().
  onEvent?: ChatEventListener;
  // Aborted when the caller gives up on the turn. Best effort: a provider that
  // ignores it keeps working as before, but one that honours it must reject
  // with `signal.reason` as soon as the abort lands, and must not retry.
  signal?: AbortSignal;
};

export type ChatResult = {
  turn: AssistantTurn;
  usage?: TokenUsage;
  costUsd?: number;
  // SSE lines that could not be parsed. Absent when the stream was clean, so
  // existing provider mocks and callers keep their original shape.
  malformedChunks?: number;
};

export type SystemMessage = { role: "system"; content: string };
export type UserMessage = { role: "user"; content: string; unprompted?: true };
export type AssistantMessage = {
  role: "assistant";
  content: string;
  toolCalls?: ToolCall[];
};
export type ToolMessage = {
  role: "tool";
  content: string;
  toolCallId: string;
};

export type History = SystemMessage | UserMessage | AssistantMessage | ToolMessage;

export type Provider = {
  url: string;
  initialize: () => Promise<void>;
  chat: (messages: History[], options?: ChatOptions) => Promise<ChatResult>;
  generateImage: (input: string) => Promise<AgentResponse>;
  // models functions
  getAvailableModels: () => Promise<Model[]>;
  setModel: (model: string) => boolean;
  getModel: () => string;
  listModels?: () => Model[];
  getContextWindow: () => number | undefined;
  getContextTokens: () => number;
  resetContextUsage: () => void;
};
