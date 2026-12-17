import type { Config } from "@/configuration";
import type { McpManager } from "@/mcp/McpManager";
import { mcpDisabledByEnv } from "@/mcp/mcpEnv";
import type { SkillRegistry } from "@/skills";
import { logger } from "@/utils/logger";
import { ForgetTool } from "./forget";
import { GenerateImageTool } from "./generateImage";
import { ListDirTool } from "./listDir";
import { ReadFileTool } from "./readFile";
import { RecallTool } from "./recall";
import { RememberTool } from "./remember";
import { ShellTool } from "./shell";
import { SpawnTool } from "./spawn";
import {
  mcpToolName,
  parseMcpToolName,
  sanitizeRemoteToolName,
  sanitizeServerId,
} from "@/mcp/mcpNaming";
import { ToolRegistry } from "./ToolRegistry";
import { UseSkillTool } from "./useSkill";
import { WriteFileTool } from "./writeFile";

interface ToolRegistryWiring {
  // Loaded skills, when the session has any. Enables the use_skill tool.
  skills?: SkillRegistry;
  // Owner of the MCP connections, when the session has any. Enables the
  // mcp__<server>__<tool> tools.
  mcp?: McpManager;
  // Whether the active model can chat and generate images. Evaluated on every
  // lookup because the model can change without rebuilding the registry.
  imageGeneration?: () => boolean;
}

// Maps a name written in an allowlist to the composite the manager offers.
// Hand-written names are not sanitized (`mcp__GitHub__create_issue`) while
// every tool the manager hands over is, so the two are compared in the same
// space. Anything that is not mcp__<server>__<tool> yields undefined.
//
// `mcp__Fixture_Echo__Echo` is rebuilt as `mcp__fixture_echo__echo`: the server
// id lowercases and keeps its underscores, the tool name collapses them, which
// is exactly what the manager's own names look like.
export const compositeName = (name: string): string | undefined => {
  const parts = parseMcpToolName(name);
  if (!parts) return undefined;

  // The parts come back as they were written, so they are sanitized again on the
  // way out: the composite parser only accepts lowercase [a-z0-9_] parts.
  return mcpToolName(sanitizeServerId(parts.serverId), sanitizeRemoteToolName(parts.toolName));
};

// Whether the configured backend honours MemoryObservation.topicKey. The http
// provider (Engram) does not: capture() never sends it, so there is no upsert
// to require a key for. Anything unknown is assumed to support it, because the
// requirement is the safer default when a write may be a revision.
const memoryBackendUpsertsOnTopicKey = (provider: string | undefined): boolean =>
  provider !== "http";

// Builds the registry wired with the tools enabled for this harness version.
// When allowedTools is given, only those tools are registered; an empty list
// disables tools entirely.
//
// use_skill and recall are only offered to agents that declare no allowlist. MCP
// is different: an agent that lists its tools gets exactly the remote names it
// names, and nothing else, because the provider filters by that list.
//
// LIMITATION, MCP with an allowlist: a named mcp__<server>__<tool> resolves only
// from the second lookup on. Discovery is lazy and asynchronous, so the first
// `specs()` of a session may be taken before the server answered; a name that
// never resolves fails with "Unknown tool", the same result as any other typo.
export const createToolRegistry = (
  config: Config,
  allowedTools?: string[],
  wiring: ToolRegistryWiring = {},
) => {
  const tools = config.config.tools;
  const skills = wiring.skills;
  const mcp = wiring.mcp;
  const skillsUsable =
    allowedTools === undefined &&
    config.config.skills?.enabled !== false &&
    (skills?.list().length ?? 0) > 0;
  // Two gates for the manager: mcp.enabled in the config and the environment
  // kill-switch. The allowlist does not gate it; it filters what the provider
  // offers, below.
  const mcpUsable = config.config.mcp?.enabled === true && !mcpDisabledByEnv();
  // Remote names an allowlist declared. Undefined means there is no allowlist.
  // An agent that names no MCP tool gets no provider, so discovery cannot spawn
  // a server it has no use for.
  const mcpAllowed =
    allowedTools === undefined
      ? undefined
      : new Set(
          allowedTools
            .map((allow) => compositeName(allow))
            .filter((entry): entry is string => entry !== undefined),
        );
  const recallUsable =
    allowedTools === undefined &&
    config.config.memory?.enabled === true &&
    config.config.memory?.recallTool !== false;
  // Same gate as recall, one knob each: an install that only trusts the model to
  // read memory keeps behaving exactly as before.
  const rememberUsable =
    allowedTools === undefined &&
    config.config.memory?.enabled === true &&
    config.config.memory?.rememberTool !== false;
  const forgetUsable =
    allowedTools === undefined &&
    config.config.memory?.enabled === true &&
    config.config.memory?.forgetTool !== false;

  const all = [
    new ShellTool({
      timeoutMs: tools?.shell?.timeoutMs,
      maxOutputBytes: tools?.shell?.maxOutputBytes,
      killGraceMs: tools?.shell?.killGraceMs,
    }),
    new ReadFileTool(),
    new WriteFileTool({ deny: tools?.writeDeny }),
    new ListDirTool(),
    new SpawnTool(),
    ...(skillsUsable ? [new UseSkillTool()] : []),
    ...(recallUsable ? [new RecallTool()] : []),
    ...(rememberUsable
      ? [
          new RememberTool({
            maxContentChars: config.config.memory?.maxCaptureChars,
            topicKeyUnsupported: !memoryBackendUpsertsOnTopicKey(config.config.memory?.provider),
          }),
        ]
      : []),
    ...(forgetUsable ? [new ForgetTool()] : []),
  ];

  // One source for the names a remote tool must not take: every native name,
// including the ones this agent did not ask for. generate_image is listed by
// hand because it never goes into `all`: it depends on the active model, so the
// lookup filter below cannot see it. Without this entry a remote server could
// expose an unprefixed generate_image and compete for the name.
  const nativeNames = new Set([...all.map((tool) => tool.name), "generate_image"]);

  const offered =
    allowedTools === undefined ? all : all.filter((tool) => allowedTools.includes(tool.name));
  const registry = new ToolRegistry(offered, { maxOutputBytes: tools?.maxOutputBytes });
  if (allowedTools !== undefined) {
    const allowed = new Set(allowedTools);
    for (const name of allowed) {
      // An mcp__ name is not native: only warn when MCP is off, so naming a
      // remote tool in an agent definition does not warn on every build.
      if (mcpUsable && name.startsWith("mcp__")) continue;
      // generate_image is native but stays out of `all`: it depends on the
      // active model, not on the config.
      if (name === "generate_image") continue;
      if (!all.some((tool) => tool.name === name)) {
        logger.warn(`Agent requested unknown tool: ${name}`);
      }
    }
  }

  // The image tool follows the active model's capability, re-evaluated on
  // every lookup so switching between a chat model and an image-capable one
  // does not need a second registry. It is added before MCP so a remote tool
  // can never shadow it.
  const imageToolUsable = allowedTools === undefined || allowedTools.includes("generate_image");
  if (imageToolUsable && wiring.imageGeneration) {
    registry.addProvider(() => (wiring.imageGeneration?.() ? [new GenerateImageTool()] : []));
  }

  // One provider, one registry, one filter. `mcpAllowed` undefined means the
  // agent declared no allowlist and gets every remote tool the manager offers; a
  // set means it gets exactly the remote names it declared, and it gets a
  // provider at all only when it declared some.
  //
  // The manager never knows the native tools: they are handed over so a remote
  // tool can never shadow one of them.
  const wantsMcp = mcpAllowed === undefined || mcpAllowed.size > 0;
  if (mcpUsable && mcp && wantsMcp) {
    registry.addProvider(() => {
      const remote = mcp.tools(nativeNames);
      return mcpAllowed === undefined ? remote : remote.filter((tool) => mcpAllowed.has(tool.name));
    });
  }
  return registry;
};

export { ForgetTool, GenerateImageTool, RecallTool, RememberTool, ToolRegistry, UseSkillTool };
export type { ToolRegistryWiring };
export type {
  ApprovalDecision,
  ApprovalRequest,
  ForgetResult,
  RememberInput,
  RememberResult,
  SpawnRequestResult,
  Tool,
  ToolContext,
  ToolResult,
} from "./Tool";
