import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rmdir, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { readCommittedModel } from '../agent-models/engine/index.ts';
import { DEFAULT_MODEL_BY_MODALITY, resolveModelAlias } from '../../shared/model-presets.ts';
import type {
  AgentExecutionMode,
  AgentMessage,
  AgentPluginId,
  AgentSession,
  AgentToolCall,
  AspectRatio,
  AssetCategory,
  AssetRef,
  CanvasDocument,
  CanvasEdge,
  CanvasNode,
  FeishuAuthMode,
  LocalAgentInfo,
  MentionItem,
  NodeType,
} from '../../shared/types.ts';
import { emitEvent } from '../events.ts';
import { redactSecrets } from '../mcp/doctor.ts';
import { DEFAULT_MCP_TOOL_TIMEOUT_SEC } from '../mcp/hosts.ts';
import { importProjectAssetAndAttach, inspectLocalMediaFile } from '../mcp/tools.ts';
import { ffmpegMedia } from '../media/ffmpeg.ts';
import { PluginError } from '../plugins/errors.ts';
import { parseStructuredShotsFromMarkdown } from '../plugins/markdown-import.ts';
import { PluginRegistry } from '../plugins/registry.ts';
import { extractProjectEntities } from '../projects/entities.ts';
import { ProjectStore, sanitizeId, writeJsonAtomic } from '../projects/store.ts';
import { TemplateStore } from '../projects/templates.ts';
import type { ChatMessage, ChatToolDefinition } from '../providers/atlascloud.ts';
import {
  createWorkflowProviderAdapter,
  getProviderService,
  ProviderService,
} from '../providers/store.ts';
import { WorkflowExecutor } from '../workflows/executor.ts';
import { discoverLocalAgents, resolveCliBinary, resolveDiscoveredAgentBinary } from './discovery.ts';
import { buildDshHeadlessArgs, parseDshOutputLine } from './dsh-recovery.ts';

export const NATIVE_AGENT_ID = 'opentv-native';

export interface AgentRuntimeDeps {
  projectStore: ProjectStore;
  providers?: ProviderService;
  executor?: WorkflowExecutor;
  templateStore?: TemplateStore;
  pluginRegistry?: PluginRegistry;
  mcpUrl?: string;
}

export interface SendAgentMessageInput {
  content: string;
  canvasId?: string;
  agentId?: string;
  modelId?: string;
  mode?: AgentExecutionMode;
  mentions?: MentionItem[];
  attachments?: AssetRef[];
  plugins?: AgentPluginId[];
  mcpUrl?: string;
  signal?: AbortSignal;
}

interface ResolvedMentions {
  contextLines: string[];
  textModelOverride?: string;
  preferredMediaModels: string[];
}

export const NATIVE_AGENT_TOOLS: ChatToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'list_models',
      description: 'List available AI models for text, image, video, or audio generation with pricing and cost tier.',
      parameters: {
        type: 'object',
        properties: {
          modality: { type: 'string', enum: ['text', 'image', 'video', 'audio'] },
          query: { type: 'string' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_canvas',
      description: 'Inspect the current canvas nodes, edges, and shot details.',
      parameters: {
        type: 'object',
        properties: {
          canvasId: { type: 'string' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'add_node',
      description: 'Add a node (text, script, director, image, video, audio, editor) to the active canvas.',
      parameters: {
        type: 'object',
        required: ['type'],
        properties: {
          type: { type: 'string', enum: ['text', 'script', 'director', 'image', 'video', 'audio', 'editor'] },
          label: { type: 'string' },
          prompt: { type: 'string' },
          dialogueText: { type: 'string' },
          model: { type: 'string' },
          aspectRatio: { type: 'string', enum: ['auto', '9:16', '16:9', '1:1', '4:3', '3:4'] },
          resolution: { type: 'string', enum: ['480p', '720p', '1080p', '2k', '4k'] },
          durationSec: { type: 'number' },
          voiceId: { type: 'string' },
          position: {
            type: 'object',
            properties: { x: { type: 'number' }, y: { type: 'number' } },
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_node',
      description: 'Update properties (prompt, model, aspectRatio, durationSec, label, etc.) on an existing node.',
      parameters: {
        type: 'object',
        required: ['nodeId'],
        properties: {
          nodeId: { type: 'string' },
          label: { type: 'string' },
          prompt: { type: 'string' },
          dialogueText: { type: 'string' },
          model: { type: 'string' },
          aspectRatio: { type: 'string', enum: ['auto', '9:16', '16:9', '1:1', '4:3', '3:4'] },
          resolution: { type: 'string', enum: ['480p', '720p', '1080p', '2k', '4k'] },
          durationSec: { type: 'number' },
          voiceId: { type: 'string' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_node',
      description: 'Delete a node and all edges connected to it from the active canvas.',
      parameters: {
        type: 'object',
        required: ['nodeId'],
        properties: {
          nodeId: { type: 'string' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'connect_nodes',
      description: 'Connect source node output to target node input on the canvas.',
      parameters: {
        type: 'object',
        required: ['source', 'target'],
        properties: {
          source: { type: 'string' },
          target: { type: 'string' },
          sourceHandle: { type: 'string' },
          targetHandle: { type: 'string' },
          label: { type: 'string' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'disconnect_nodes',
      description: 'Disconnect an edge by edgeId or by (source, target) node IDs on the active canvas.',
      parameters: {
        type: 'object',
        properties: {
          edgeId: { type: 'string' },
          source: { type: 'string' },
          target: { type: 'string' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'batch_build_workflow',
      description: 'Create or replace multiple connected workflow nodes and edges in one atomic operation (great for multi-shot short dramas or motion comics).',
      parameters: {
        type: 'object',
        required: ['nodes'],
        properties: {
          replaceExisting: { type: 'boolean' },
          nodes: {
            type: 'array',
            items: {
              type: 'object',
              required: ['type'],
              properties: {
                id: { type: 'string' },
                key: { type: 'string' },
                refId: { type: 'string' },
                type: { type: 'string', enum: ['text', 'script', 'director', 'image', 'video', 'audio', 'editor'] },
                label: { type: 'string' },
                prompt: { type: 'string' },
                dialogueText: { type: 'string' },
                model: { type: 'string' },
                aspectRatio: { type: 'string' },
                resolution: { type: 'string' },
                durationSec: { type: 'number' },
                voiceId: { type: 'string' },
                position: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' } } },
              },
            },
          },
          edges: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                source: { type: 'string' },
                target: { type: 'string' },
                sourceKey: { type: 'string' },
                targetKey: { type: 'string' },
                sourceHandle: { type: 'string' },
                targetHandle: { type: 'string' },
                label: { type: 'string' },
              },
            },
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_node',
      description: 'Execute a single node (e.g., director, image, video, audio, editor) and generate its output assets.',
      parameters: {
        type: 'object',
        required: ['nodeId'],
        properties: {
          nodeId: { type: 'string' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_workflow',
      description: 'Run the active canvas workflow DAG in topological order.',
      parameters: {
        type: 'object',
        properties: {
          nodeIds: { type: 'array', items: { type: 'string' } },
          concurrency: { type: 'number' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'stitch_video',
      description: 'Stitch video/image clips and audio tracks in the project using FFmpeg into a final playable MP4.',
      parameters: {
        type: 'object',
        properties: {
          clipPaths: { type: 'array', items: { type: 'string' } },
          audioPaths: { type: 'array', items: { type: 'string' } },
          aspectRatio: { type: 'string', enum: ['9:16', '16:9', '1:1', '4:3', '3:4'] },
          outputFilename: { type: 'string' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_assets',
      description: 'List generated and uploaded assets (images, videos, audio, characters, scripts) in the project.',
      parameters: {
        type: 'object',
        properties: {
          category: { type: 'string', enum: ['character', 'scene', 'item', 'image', 'video', 'final', 'audio', 'script', 'other'] },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'extract_entities',
      description: 'Extract recurring characters (with distinct voiceIds), scenes, and props from text or a script/director node and persist them to project.entities.',
      parameters: {
        type: 'object',
        properties: {
          nodeId: { type: 'string' },
          text: { type: 'string' },
          createCharacterNodes: { type: 'boolean' },
          createMaterialPresets: { type: 'boolean' },
          model: { type: 'string' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_templates',
      description: 'List built-in and saved WorkflowTemplates (short-drama, comic-drama, lipsync, commercial, custom).',
      parameters: {
        type: 'object',
        properties: {
          category: { type: 'string', enum: ['short-drama', 'comic-drama', 'lipsync', 'commercial', 'custom'] },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'instantiate_template',
      description: 'Create a new canvas tab inside the current project from a WorkflowTemplate.',
      parameters: {
        type: 'object',
        required: ['templateId'],
        properties: {
          templateId: { type: 'string' },
          name: { type: 'string' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_node',
      description: 'Read one node in detail (prompt, params, input/output assets, takeHistory, errorMessage, and connected edges).',
      parameters: {
        type: 'object',
        required: ['nodeId'],
        properties: {
          nodeId: { type: 'string' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_job',
      description: 'Read live status, progress, and outputs of a WorkflowJob by jobId.',
      parameters: {
        type: 'object',
        required: ['jobId'],
        properties: {
          jobId: { type: 'string' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_jobs',
      description: 'List recent and active WorkflowJobs for the current project, optionally filtered by status.',
      parameters: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['queued', 'running', 'completed', 'error', 'cancelled'] },
          limit: { type: 'number' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'inspect_media',
      description: 'Probe a project asset or canvas node outputs with FFprobe to verify playability, duration, resolution, and codecs.',
      parameters: {
        type: 'object',
        properties: {
          nodeId: { type: 'string' },
          relativePath: { type: 'string' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'import_asset',
      description: 'Import a local file into the project assets/ folder (or reference an existing assetRelativePath) and optionally attach it to a node or create a media node.',
      parameters: {
        type: 'object',
        properties: {
          sourcePath: { type: 'string' },
          assetRelativePath: { type: 'string' },
          category: { type: 'string' },
          role: { type: 'string' },
          attachToNodeId: { type: 'string' },
          createNode: { type: 'boolean' },
          nodeLabel: { type: 'string' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'cancel_job',
      description: 'Abort an in-flight WorkflowJob via AbortController and mark it cancelled.',
      parameters: {
        type: 'object',
        required: ['jobId'],
        properties: {
          jobId: { type: 'string' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'feishu_check_status',
      description:
        'Check local lark-cli installation/auth readiness (with exact on-demand setup command) and optional Feishu OpenAPI configuration status without exposing secrets.',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'feishu_fetch_doc',
      description:
        'Read-only fetch and preview of a Feishu / Lark cloud document (/docx/, /wiki/), Bitable (/base/), or Spreadsheet (/sheets/) via local lark-cli or OpenAPI. Use this first to inspect content/storyboard rows before mutating the canvas.',
      parameters: {
        type: 'object',
        required: ['docUrl'],
        properties: {
          docUrl: {
            type: 'string',
            description: 'Feishu/Lark URL (/docx/, /wiki/, /base/, /sheets/) or document token.',
          },
          mode: {
            type: 'string',
            enum: ['auto', 'lark-cli', 'openapi'],
          },
          maxPreviewChars: {
            type: 'number',
            description: 'Maximum Markdown preview characters to return (default 12000, max 40000).',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'feishu_import_to_canvas',
      description:
        'Import a Feishu / Lark cloud document (/docx/, /wiki/) or storyboard table (/base/, /sheets/) directly into the CURRENT active project canvas as a script/text node, saving Markdown to assets/scripts/ and optionally extracting character/scene/prop entities.',
      parameters: {
        type: 'object',
        required: ['docUrl'],
        properties: {
          docUrl: {
            type: 'string',
            description: 'Feishu/Lark URL (/docx/, /wiki/, /base/, /sheets/) or document token.',
          },
          mode: {
            type: 'string',
            enum: ['auto', 'lark-cli', 'openapi'],
          },
          nodeType: {
            type: 'string',
            enum: ['script', 'text'],
          },
          title: { type: 'string' },
          extractEntities: { type: 'boolean' },
          createCharacterNodes: { type: 'boolean' },
          downloadImages: { type: 'boolean' },
        },
      },
    },
  },
];

function summarizeNode(node: CanvasNode): Record<string, unknown> {
  return {
    id: node.id,
    type: node.type,
    label: node.data.label,
    status: node.data.status,
    model: node.data.model,
    prompt: node.data.prompt?.slice(0, 240),
    outputCount: node.data.outputAssets?.length ?? 0,
    outputs: node.data.outputAssets?.map((a) => ({ id: a.id, relativePath: a.relativePath, kind: a.kind })),
  };
}

function dimensionsForAspectRatio(aspectRatio?: AspectRatio): { width: number; height: number } {
  switch (aspectRatio) {
    case '16:9':
      return { width: 1280, height: 720 };
    case '1:1':
      return { width: 1024, height: 1024 };
    case '4:3':
      return { width: 1024, height: 768 };
    case '3:4':
      return { width: 768, height: 1024 };
    case '9:16':
    default:
      return { width: 720, height: 1280 };
  }
}

const VALID_NODE_TYPES = new Set<NodeType>([
  'text',
  'script',
  'director',
  'image',
  'video',
  'audio',
  'editor',
]);

export interface LocalCliInvocation {
  args: string[];
  stdinPayload?: string;
  env: NodeJS.ProcessEnv;
  requiresAgyMcpPlugin: boolean;
}

export async function readSwitchedAgentModel(
  agentId: string,
  home = process.env.HOME || process.env.USERPROFILE || homedir(),
): Promise<string | undefined> {
  const id = agentId === 'agy' ? 'antigravity' : agentId;
  if (id !== 'codex' && id !== 'claude' && id !== 'antigravity') return;
  const model = await readCommittedModel(home, id);
  if (model && id === 'antigravity') {
    try {
      const settings = await readFile(path.join(home, '.gemini', 'antigravity-cli', 'settings.json'), 'utf8');
      if (JSON.parse(settings.replace(/^\uFEFF/, ''))?.modelProvider === 'gemini') return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return;
    }
  }
  return model;
}

export function buildLocalCliInvocation(options: {
  agentId: string;
  mode: AgentExecutionMode;
  modelId?: string;
  switchedModel?: string;
  agentInfo?: Pick<LocalAgentInfo, 'models' | 'argsTemplate'>;
  projectRootDir: string;
  instructions: string;
  latestUserMsg: string;
  mcpUrl?: string;
  baseEnv?: NodeJS.ProcessEnv;
}): LocalCliInvocation {
  const {
    agentId,
    mode,
    modelId,
    agentInfo,
    projectRootDir,
    instructions,
    latestUserMsg,
    mcpUrl,
  } = options;
  const fullPrompt = `${instructions}\n\nUser request:\n${latestUserMsg}`;
  // A switched CLI reads its model (including provider/model IDs) from its own config.
  const requestedModel =
    !options.switchedModel && modelId && modelId !== 'default' && !modelId.includes('/') ? modelId : undefined;
  const env: NodeJS.ProcessEnv = {
    ...(options.baseEnv ?? process.env),
    ...(mcpUrl ? { OPENTV_MCP_URL: mcpUrl } : {}),
  };

  const mountSessionMcp = Boolean(mcpUrl && mode !== 'plan');

  if (agentId === 'codex') {
    const codexModel =
      requestedModel && (!agentInfo?.models.length || agentInfo.models.includes(requestedModel))
        ? requestedModel
        : agentInfo?.models[0] || 'gpt-6.2-astra';
    return {
      args: [
        'exec',
        '--json',
        '--ephemeral',
        '--skip-git-repo-check',
        ...(mode === 'auto'
          ? ['--dangerously-bypass-approvals-and-sandbox']
          : ['-s', mode === 'plan' ? 'read-only' : 'workspace-write', '-c', 'approval_policy="never"']),
        // Use a dedicated session server key so it never merges url onto a persistent stdio [mcp_servers.opentv] table.
        ...(mountSessionMcp
          ? [
              '-c',
              `mcp_servers.opentv_session.url=${JSON.stringify(mcpUrl)}`,
              '-c',
              `mcp_servers.opentv_session.tool_timeout_sec=${DEFAULT_MCP_TOOL_TIMEOUT_SEC}`,
            ]
          : []),
        '-C',
        projectRootDir,
        ...(options.switchedModel ? [] : ['-m', codexModel]),
        '-',
      ],
      stdinPayload: fullPrompt,
      env,
      requiresAgyMcpPlugin: false,
    };
  }

  if (agentId === 'agy' || agentId === 'antigravity') {
    const agyModel =
      requestedModel && (!agentInfo?.models.length || agentInfo.models.includes(requestedModel))
        ? requestedModel
        : undefined;
    return {
      args: [
        '--output-format',
        'stream-json',
        '--input-format',
        'stream-json',
        '--mode',
        mode === 'plan' ? 'plan' : 'auto',
        ...(mode === 'auto' ? ['--dangerously-skip-permissions'] : []),
        ...(agyModel ? ['--model', agyModel] : []),
      ],
      stdinPayload: JSON.stringify({ event: 'user', message: { content: fullPrompt } }) + '\n',
      env,
      requiresAgyMcpPlugin: mountSessionMcp,
    };
  }

  if (agentId === 'claude') {
    const claudeModel =
      requestedModel && (!agentInfo?.models.length || agentInfo.models.includes(requestedModel))
        ? requestedModel
        : undefined;
    const mcpConfigJson = mountSessionMcp
      ? JSON.stringify({
          mcpServers: {
            opentv: {
              type: 'http',
              url: mcpUrl,
            },
          },
        })
      : undefined;
    return {
      args: [
        '-p',
        '--output-format',
        'stream-json',
        '--verbose',
        ...(mode === 'auto' ? ['--permission-mode', 'bypassPermissions'] : []),
        ...(claudeModel ? ['--model', claudeModel] : []),
        ...(mcpConfigJson ? ['--mcp-config', mcpConfigJson] : []),
        '--append-system-prompt',
        instructions,
        latestUserMsg,
      ],
      env,
      requiresAgyMcpPlugin: false,
    };
  }

  if (agentId === 'dsh') {
    const dshModel =
      requestedModel && (!agentInfo?.models.length || agentInfo.models.includes(requestedModel))
        ? requestedModel
        : agentInfo?.models[0] || 'deepseek-v4.1-flash-1214';
    return {
      args: buildDshHeadlessArgs({
        prompt: fullPrompt,
        model: dshModel,
        mode,
        mcpUrl: mountSessionMcp ? mcpUrl : undefined,
        cwd: projectRootDir,
      }),
      env,
      requiresAgyMcpPlugin: false,
    };
  }

  if (agentInfo?.argsTemplate?.length) {
    return {
      args: agentInfo.argsTemplate.map((t) =>
        t.replaceAll('{prompt}', fullPrompt).replaceAll('{cwd}', projectRootDir),
      ),
      env,
      requiresAgyMcpPlugin: false,
    };
  }

  return {
    args: [fullPrompt],
    env,
    requiresAgyMcpPlugin: false,
  };
}

export async function stageAgySessionMcpPlugin(
  projectRootDir: string,
  mcpUrl: string,
): Promise<{ pluginDir: string; cleanup: () => Promise<void> }> {
  const agentsDir = path.join(projectRootDir, '.agents');
  const pluginsDir = path.join(agentsDir, 'plugins');
  const pluginName = `opentv-session-${randomUUID().slice(0, 8)}`;
  const pluginDir = path.join(pluginsDir, pluginName);
  await mkdir(pluginDir, { recursive: true });
  await writeFile(
    path.join(pluginDir, 'plugin.json'),
    JSON.stringify({ name: pluginName }, null, 2) + '\n',
    'utf8',
  );
  await writeFile(
    path.join(pluginDir, 'mcp_config.json'),
    JSON.stringify(
      {
        mcpServers: {
          opentv: {
            url: mcpUrl,
            timeoutSeconds: DEFAULT_MCP_TOOL_TIMEOUT_SEC,
          },
        },
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );

  const cleanup = async () => {
    await rm(pluginDir, { recursive: true, force: true }).catch(() => undefined);
    // Prune parent directories only if empty so user customizations are never touched.
    await rmdir(pluginsDir).catch(() => undefined);
    await rmdir(agentsDir).catch(() => undefined);
  };

  return { pluginDir, cleanup };
}

const VALID_AGENT_PLUGINS = new Set<AgentPluginId>(['feishu-doc-importer', 'web-markdown-importer']);

function sanitizeAgentPlugins(raw: unknown): AgentPluginId[] {
  if (!Array.isArray(raw)) return [];
  const deduped: AgentPluginId[] = [];
  for (const item of raw) {
    if (typeof item === 'string' && VALID_AGENT_PLUGINS.has(item as AgentPluginId)) {
      const id = item as AgentPluginId;
      if (!deduped.includes(id)) deduped.push(id);
    }
  }
  return deduped;
}

const FEISHU_URL_HINT_RE = /https?:\/\/[a-z0-9.-]*\.(?:feishu\.cn|larksuite\.com|larkoffice\.com)\//i;

function buildPluginContextGuidance(
  plugins: AgentPluginId[],
  latestUserMsg: string,
  runtimeTarget: 'native' | 'local-cli' = 'native',
): string {
  const sections: string[] = [];
  const hasFeishu = plugins.includes('feishu-doc-importer') || FEISHU_URL_HINT_RE.test(latestUserMsg);
  const hasMarkdown = plugins.includes('web-markdown-importer');

  if (hasFeishu) {
    if (runtimeTarget === 'native') {
      sections.push(
        [
          '[Active Plugin: Feishu / 飞书]',
          '- Supported read-only Feishu sources: Cloud Docs (/docx/), Wiki (/wiki/), Bitable (/base/), and Spreadsheets (/sheets/).',
          '- Prerequisite check & on-demand auth: if readiness is uncertain or a fetch fails with auth/CLI errors, call `feishu_check_status` and guide the user with the exact official `lark-cli` command (`npx @larksuite/cli@latest install` -> `lark-cli config init --new` -> `lark-cli auth login --recommend` or `lark-cli auth login --domain docs|base|sheets`), plus note the `/plugins` OpenAPI fallback.',
          '- Read-first workflow: call `feishu_fetch_doc` first to inspect the document or storyboard table. Present a clear concise overview (title, source type, shot/row count, key points). If the user did not specify an action, ask whether they want to (1) summarize, (2) import as a script/text node into the current canvas via `feishu_import_to_canvas`, or (3) build a multi-shot storyboard workflow via `batch_build_workflow`.',
          '- Never trigger paid image/video generation (`run_node` / `run_workflow`) after reading a Feishu doc/table unless the user explicitly asked to generate media in `auto` mode.',
        ].join('\n'),
      );
    } else {
      sections.push(
        [
          '[Active Plugin: Feishu / 飞书]',
          '- Supported read-only Feishu sources: Cloud Docs (/docx/), Wiki (/wiki/), Bitable (/base/), and Spreadsheets (/sheets/).',
          '- Read-first workflow: inspect local `lark-cli` readiness (`lark-cli auth status --json`) or read the document/table first (`lark-cli docs +fetch --as user`, `lark-cli base +record-list --as user`, `lark-cli sheets +table-get --as user`). If `lark-cli` is not installed or signed in, guide the user with `npx @larksuite/cli@latest install`, `lark-cli config init --new`, or `lark-cli auth login --recommend`.',
          '- To import into the current OpenTV canvas or build multi-shot workflows, use the OpenTV MCP tools `opentv_import_feishu_doc` and `opentv_batch_build_workflow` (do not trigger paid media generation unless explicitly requested).',
        ].join('\n'),
      );
    }
  }

  if (hasMarkdown) {
    sections.push(
      runtimeTarget === 'native'
        ? [
            '[Active Plugin: Markdown Script Importer / Markdown 剧本]',
            '- Treat pasted Markdown scripts or uploaded `.md`/`.txt` attachments as source scripts: summarize shot structure, extract entities (`extract_entities`) when requested, or build script/storyboard nodes on the current canvas.',
          ].join('\n')
        : [
            '[Active Plugin: Markdown Script Importer / Markdown 剧本]',
            '- Treat pasted Markdown scripts or uploaded `.md`/`.txt` attachments as source scripts: summarize shot structure, extract entities via `opentv_extract_entities`, or build script/storyboard nodes via `opentv_batch_build_workflow`.',
          ].join('\n'),
    );
  }

  return sections.join('\n\n');
}

export class AgentRuntime {
  readonly projectStore: ProjectStore;
  readonly providers: ProviderService;
  readonly templateStore: TemplateStore;
  readonly pluginRegistry: PluginRegistry;
  private executor?: WorkflowExecutor;
  private defaultMcpUrl: string;

  constructor(deps: AgentRuntimeDeps) {
    this.projectStore = deps.projectStore;
    this.providers = deps.providers ?? getProviderService();
    this.templateStore = deps.templateStore ?? new TemplateStore();
    this.pluginRegistry =
      deps.pluginRegistry ??
      new PluginRegistry({
        store: this.projectStore,
        providers: this.providers,
      });
    this.executor = deps.executor;
    this.defaultMcpUrl = deps.mcpUrl ?? 'http://127.0.0.1:41730/mcp';
  }

  setExecutor(executor: WorkflowExecutor): void {
    this.executor = executor;
  }

  setMcpUrl(mcpUrl: string): void {
    this.defaultMcpUrl = mcpUrl;
  }

  private async sessionsDir(projectId: string): Promise<string> {
    const root = await this.projectStore.resolveProjectRoot(projectId);
    const dir = path.join(root, 'sessions');
    await mkdir(dir, { recursive: true });
    return dir;
  }

  private async sessionFilePath(projectId: string, sessionId: string): Promise<string> {
    const dir = await this.sessionsDir(projectId);
    return path.join(dir, `${sanitizeId(sessionId)}.json`);
  }

  async listSessions(projectId: string): Promise<AgentSession[]> {
    const dir = await this.sessionsDir(projectId);
    const files = await readdir(dir).catch(() => []);
    const sessions: AgentSession[] = [];
    for (const file of files) {
      if (!file.endsWith('.json')) continue;
      try {
        const raw = await readFile(path.join(dir, file), 'utf8');
        const parsed = JSON.parse(raw) as AgentSession;
        if (parsed && typeof parsed.id === 'string') {
          sessions.push(parsed);
        }
      } catch {
        /* ignore corrupted session file */
      }
    }
    return sessions.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  }

  async getSession(projectId: string, sessionId: string): Promise<AgentSession | null> {
    try {
      const file = await this.sessionFilePath(projectId, sessionId);
      const raw = await readFile(file, 'utf8');
      return JSON.parse(raw) as AgentSession;
    } catch {
      return null;
    }
  }

  async createSession(
    projectId: string,
    opts: {
      id?: string;
      title?: string;
      agentId?: string;
      modelId?: string;
      mode?: AgentExecutionMode;
      canvasId?: string;
    } = {},
  ): Promise<AgentSession> {
    const project = await this.projectStore.getProject(projectId);
    const now = new Date().toISOString();
    const session: AgentSession = {
      id: opts.id ? sanitizeId(opts.id) : `sess-${randomUUID().slice(0, 8)}`,
      projectId: project.id,
      canvasId: opts.canvasId ?? project.activeCanvasId,
      title: opts.title?.trim() || '新创作会话',
      agentId: opts.agentId?.trim() || NATIVE_AGENT_ID,
      modelId: opts.modelId?.trim() || DEFAULT_MODEL_BY_MODALITY.text,
      mode: opts.mode ?? 'auto',
      messages: [],
      createdAt: now,
      updatedAt: now,
    };
    const file = await this.sessionFilePath(project.id, session.id);
    await writeJsonAtomic(file, session);
    return session;
  }

  async deleteSession(projectId: string, sessionId: string): Promise<boolean> {
    try {
      const file = await this.sessionFilePath(projectId, sessionId);
      await rm(file, { force: false });
      return true;
    } catch {
      return false;
    }
  }

  private async saveSession(session: AgentSession): Promise<AgentSession> {
    const updated: AgentSession = {
      ...session,
      updatedAt: new Date().toISOString(),
    };
    const file = await this.sessionFilePath(updated.projectId, updated.id);
    await writeJsonAtomic(file, updated);
    return updated;
  }

  async resolveMentions(
    projectId: string,
    canvasId: string | undefined,
    content: string,
    explicitMentions: MentionItem[] = [],
    attachments: AssetRef[] = [],
  ): Promise<ResolvedMentions> {
    const contextLines: string[] = [];
    const preferredMediaModels: string[] = [];
    let textModelOverride: string | undefined;

    const project = await this.projectStore.getProject(projectId);
    const canvas = await this.projectStore.getCanvas(projectId, canvasId).catch(() => null);
    const assets = await this.projectStore.listProjectAssets(projectId).catch(() => []);
    const models = await this.providers.listModels().catch(() => []);

    const collectedMentions: MentionItem[] = [...explicitMentions];
    const seenKeys = new Set(collectedMentions.map((m) => `${m.kind}:${m.id}`));

    // Parse inline @model:xxx, @node:xxx, @asset:xxx, @file:xxx tokens.
    const tokenRegex = /@(model|node|asset|file):([^\s,，。；;]+)/g;
    let match: RegExpExecArray | null;
    while ((match = tokenRegex.exec(content)) !== null) {
      const kind = match[1] as MentionItem['kind'];
      const id = match[2];
      const key = `${kind}:${id}`;
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        collectedMentions.push({ kind, id, label: id, value: match[0] });
      }
    }

    for (const item of collectedMentions) {
      if (item.kind === 'model') {
        const resolvedId = resolveModelAlias(item.id);
        const desc = models.find((m) => m.id === resolvedId || m.id === item.id);
        if (desc) {
          if (desc.modality === 'text' && !textModelOverride) {
            textModelOverride = desc.id;
          } else {
            preferredMediaModels.push(`${desc.id} (${desc.modality}, ${desc.priceLabel || desc.costTier})`);
          }
          contextLines.push(
            `[@model:${desc.id}] ${desc.displayName} (${desc.modality}, provider=${desc.providerId}, ${desc.priceLabel ?? desc.costTier}): ${desc.description ?? ''}`,
          );
        } else {
          preferredMediaModels.push(resolvedId);
          contextLines.push(`[@model:${resolvedId}] Requested model "${resolvedId}"`);
        }
      } else if (item.kind === 'node' && canvas) {
        const node = canvas.nodes.find((n) => n.id === item.id || n.data.label === item.id);
        if (node) {
          contextLines.push(
            `[@node:${node.id}] type=${node.type}, label="${node.data.label}", status=${node.data.status}, model=${node.data.model ?? 'default'}, prompt=${JSON.stringify(node.data.prompt ?? '')}, outputs=${JSON.stringify(node.data.outputAssets?.map((a) => a.relativePath) ?? [])}`,
          );
        }
      } else if (item.kind === 'asset') {
        const asset = assets.find((a) => a.id === item.id || a.relativePath === item.id || a.name === item.id);
        if (asset) {
          const abs = path.join(project.rootDir, asset.relativePath);
          contextLines.push(
            `[@asset:${asset.id}] name="${asset.name}", kind=${asset.kind}, category=${asset.category ?? ''}, role=${asset.role ?? ''}, relativePath="${asset.relativePath}", absPath="${abs}"`,
          );
        }
      } else if (item.kind === 'file') {
        const candidatePath = path.isAbsolute(item.id) ? item.id : path.join(project.rootDir, item.id);
        try {
          const info = await stat(candidatePath);
          if (info.isFile() && info.size <= 64 * 1024 && /\.(txt|md|json|srt|vtt|csv|ts|js)$/i.test(candidatePath)) {
            const text = await readFile(candidatePath, 'utf8');
            contextLines.push(`[@file:${item.id}] (${candidatePath}):\n${text.slice(0, 4000)}`);
          } else {
            contextLines.push(`[@file:${item.id}] (${candidatePath}, size=${info.size} bytes)`);
          }
        } catch {
          contextLines.push(`[@file:${item.id}] (file referenced: ${item.id})`);
        }
      }
    }

    for (const att of attachments) {
      const abs = path.join(project.rootDir, att.relativePath);
      contextLines.push(
        `[Attachment] name="${att.name}", kind=${att.kind}, mime=${att.mimeType ?? ''}, relativePath="${att.relativePath}", absPath="${abs}"`,
      );
    }

    return { contextLines, textModelOverride, preferredMediaModels };
  }

  async sendMessage(
    projectId: string,
    sessionId: string,
    input: SendAgentMessageInput,
  ): Promise<AgentSession> {
    let session = await this.getSession(projectId, sessionId);
    if (!session) {
      session = await this.createSession(projectId, {
        id: sessionId,
        agentId: input.agentId,
        modelId: input.modelId,
        mode: input.mode,
        canvasId: input.canvasId,
      });
    }

    if (input.agentId) session.agentId = input.agentId;
    if (input.modelId) session.modelId = input.modelId;
    if (input.mode) session.mode = input.mode;
    if (input.canvasId) session.canvasId = input.canvasId;

    const activePlugins = sanitizeAgentPlugins(input.plugins);
    const userMsg: AgentMessage = {
      id: `msg-${randomUUID().slice(0, 8)}`,
      role: 'user',
      content: input.content,
      createdAt: new Date().toISOString(),
      mentions: input.mentions,
      attachments: input.attachments,
      ...(activePlugins.length > 0 ? { plugins: activePlugins } : {}),
    };

    const assistantMsg: AgentMessage = {
      id: `msg-${randomUUID().slice(0, 8)}`,
      role: 'assistant',
      content: '',
      createdAt: new Date().toISOString(),
      agentId: session.agentId,
      modelId: session.modelId,
      toolCalls: [],
      streaming: true,
    };

    session.messages.push(userMsg, assistantMsg);
    if (session.messages.length === 2 && session.title === '新创作会话') {
      session.title = input.content.trim().slice(0, 32) || '新创作会话';
    }
    session = await this.saveSession(session);

    try {
      const resolved = await this.resolveMentions(
        projectId,
        session.canvasId,
        input.content,
        input.mentions,
        input.attachments,
      );

      if (session.agentId === NATIVE_AGENT_ID || !session.agentId) {
        await this.runNativeTurn(session, assistantMsg, resolved, input.signal);
      } else {
        await this.runLocalCliTurn(
          session,
          assistantMsg,
          resolved,
          input.mcpUrl ?? this.defaultMcpUrl,
          input.signal,
        );
      }

      assistantMsg.streaming = false;
      session = await this.saveSession(session);

      emitEvent({
        type: 'agent:done',
        projectId: session.projectId,
        canvasId: session.canvasId,
        sessionId: session.id,
        payload: { messageId: assistantMsg.id, message: assistantMsg },
      });
      return session;
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error);
      assistantMsg.streaming = false;
      assistantMsg.content = assistantMsg.content
        ? `${assistantMsg.content}\n\n[Error] ${errMsg}`
        : `执行失败：${errMsg}`;
      session = await this.saveSession(session);

      emitEvent({
        type: 'agent:error',
        projectId: session.projectId,
        canvasId: session.canvasId,
        sessionId: session.id,
        payload: { messageId: assistantMsg.id, error: errMsg },
      });
      throw error;
    }
  }

  async executeNativeTool(
    session: AgentSession,
    name: string,
    rawArgs: Record<string, unknown>,
  ): Promise<unknown> {
    const projectId = session.projectId;
    const canvasId = session.canvasId;

    if (
      session.mode === 'plan' &&
      ![
        'list_models',
        'get_canvas',
        'get_node',
        'list_assets',
        'list_templates',
        'get_job',
        'list_jobs',
        'inspect_media',
        'feishu_check_status',
        'feishu_fetch_doc',
      ].includes(name)
    ) {
      return { error: `Mode is "plan" (read-only). Tool "${name}" is disabled.` };
    }
    if (
      session.mode === 'canvas-only' &&
      ['run_node', 'run_workflow', 'stitch_video', 'cancel_job'].includes(name)
    ) {
      return { error: `Mode is "canvas-only". Execution tool "${name}" is skipped.` };
    }

    switch (name) {
      case 'list_models': {
        const models = await this.providers.listModels({
          modality: rawArgs.modality as any,
          query: typeof rawArgs.query === 'string' ? rawArgs.query : undefined,
        });
        return models.slice(0, 30).map((m) => ({
          id: m.id,
          displayName: m.displayName,
          modality: m.modality,
          providerId: m.providerId,
          costTier: m.costTier,
          priceLabel: m.priceLabel,
          categories: m.categories,
        }));
      }

      case 'get_canvas': {
        const canvas = await this.projectStore.getCanvas(
          projectId,
          typeof rawArgs.canvasId === 'string' ? rawArgs.canvasId : canvasId,
        );
        return {
          id: canvas.id,
          name: canvas.name,
          revision: canvas.revision,
          nodes: canvas.nodes.map(summarizeNode),
          edges: canvas.edges,
        };
      }

      case 'add_node': {
        const res = await this.projectStore.addNode(projectId, canvasId, {
          type: rawArgs.type as NodeType,
          position: rawArgs.position as { x: number; y: number } | undefined,
          data: {
            ...(typeof rawArgs.label === 'string' ? { label: rawArgs.label } : {}),
            ...(typeof rawArgs.prompt === 'string' ? { prompt: rawArgs.prompt } : {}),
            ...(typeof rawArgs.dialogueText === 'string' ? { dialogueText: rawArgs.dialogueText } : {}),
            ...(typeof rawArgs.model === 'string' ? { model: rawArgs.model } : {}),
            ...(typeof rawArgs.aspectRatio === 'string' ? { aspectRatio: rawArgs.aspectRatio as AspectRatio } : {}),
            ...(typeof rawArgs.resolution === 'string' ? { resolution: rawArgs.resolution as any } : {}),
            ...(typeof rawArgs.durationSec === 'number' ? { durationSec: rawArgs.durationSec } : {}),
            ...(typeof rawArgs.voiceId === 'string' ? { voiceId: rawArgs.voiceId } : {}),
          },
        });
        emitEvent({ type: 'canvas:updated', projectId, canvasId: res.canvas.id, payload: { canvas: res.canvas } });
        return { addedNode: summarizeNode(res.node), canvasId: res.canvas.id };
      }

      case 'update_node': {
        const nodeId = typeof rawArgs.nodeId === 'string' ? rawArgs.nodeId.trim() : '';
        if (!nodeId) {
          return { error: 'update_node requires a non-empty nodeId' };
        }
        const res = await this.projectStore.updateNode(projectId, canvasId, nodeId, {
          data: {
            ...(typeof rawArgs.label === 'string' ? { label: rawArgs.label } : {}),
            ...(typeof rawArgs.prompt === 'string' ? { prompt: rawArgs.prompt } : {}),
            ...(typeof rawArgs.dialogueText === 'string' ? { dialogueText: rawArgs.dialogueText } : {}),
            ...(typeof rawArgs.model === 'string' ? { model: rawArgs.model } : {}),
            ...(typeof rawArgs.aspectRatio === 'string' ? { aspectRatio: rawArgs.aspectRatio as AspectRatio } : {}),
            ...(typeof rawArgs.resolution === 'string' ? { resolution: rawArgs.resolution as any } : {}),
            ...(typeof rawArgs.durationSec === 'number' ? { durationSec: rawArgs.durationSec } : {}),
            ...(typeof rawArgs.voiceId === 'string' ? { voiceId: rawArgs.voiceId } : {}),
          },
        });
        emitEvent({ type: 'canvas:updated', projectId, canvasId: res.canvas.id, payload: { canvas: res.canvas } });
        return { updatedNode: summarizeNode(res.node) };
      }

      case 'delete_node': {
        const nodeId = typeof rawArgs.nodeId === 'string' ? rawArgs.nodeId.trim() : '';
        if (!nodeId) {
          return { error: 'delete_node requires a non-empty nodeId' };
        }
        const canvas = await this.projectStore.deleteNode(projectId, canvasId, nodeId);
        emitEvent({ type: 'canvas:updated', projectId, canvasId: canvas.id, payload: { canvas } });
        return {
          ok: true,
          deletedNodeId: nodeId,
          canvasId: canvas.id,
          canvasRevision: canvas.revision,
          nodeCount: canvas.nodes.length,
          edgeCount: canvas.edges.length,
        };
      }

      case 'connect_nodes': {
        const res = await this.projectStore.connectNodes(projectId, canvasId, {
          source: String(rawArgs.source),
          target: String(rawArgs.target),
          sourceHandle: typeof rawArgs.sourceHandle === 'string' ? rawArgs.sourceHandle : undefined,
          targetHandle: typeof rawArgs.targetHandle === 'string' ? rawArgs.targetHandle : undefined,
          label: typeof rawArgs.label === 'string' ? rawArgs.label : undefined,
        });
        emitEvent({ type: 'canvas:updated', projectId, canvasId: res.canvas.id, payload: { canvas: res.canvas } });
        return { edge: res.edge, canvasRevision: res.canvas.revision };
      }

      case 'disconnect_nodes': {
        if (!rawArgs.edgeId && !(rawArgs.source && rawArgs.target)) {
          return { error: 'Provide edgeId or both source and target' };
        }
        const canvas = await this.projectStore.disconnectNodes(projectId, canvasId, {
          edgeId: typeof rawArgs.edgeId === 'string' ? rawArgs.edgeId : undefined,
          source: typeof rawArgs.source === 'string' ? rawArgs.source : undefined,
          target: typeof rawArgs.target === 'string' ? rawArgs.target : undefined,
        });
        emitEvent({ type: 'canvas:updated', projectId, canvasId: canvas.id, payload: { canvas } });
        return {
          ok: true,
          canvasId: canvas.id,
          canvasRevision: canvas.revision,
          edgeCount: canvas.edges.length,
        };
      }

      case 'batch_build_workflow': {
        const nodesInput = Array.isArray(rawArgs.nodes) ? (rawArgs.nodes as Record<string, any>[]) : [];
        const edgesInput = Array.isArray(rawArgs.edges) ? (rawArgs.edges as Record<string, any>[]) : [];
        const { canvas: updatedCanvas, meta } = await this.projectStore.mutateCanvas(
          projectId,
          canvasId,
          (canvas) => {
            const baseNodes: CanvasNode[] = rawArgs.replaceExisting === true ? [] : [...canvas.nodes];
            const baseEdges: CanvasEdge[] = rawArgs.replaceExisting === true ? [] : [...canvas.edges];
            const existingIds = new Set(baseNodes.map((n) => n.id));
            const refMap = new Map<string, string>();
            const createdIds: string[] = [];

            for (const item of nodesInput) {
              if (!item || typeof item !== 'object' || !VALID_NODE_TYPES.has(item.type as NodeType)) {
                throw new Error(
                  `Invalid node type "${String(item?.type)}". Expected one of: ${[...VALID_NODE_TYPES].join(', ')}`,
                );
              }
              const nodeType = item.type as NodeType;
              const rawAlias = item.id ?? item.key ?? item.refId;
              const requestedId = rawAlias ? sanitizeId(String(rawAlias)) : `node-${randomUUID().slice(0, 8)}`;
              const nodeId = existingIds.has(requestedId)
                ? `${requestedId}-${randomUUID().slice(0, 4)}`
                : requestedId;
              existingIds.add(nodeId);
              for (const alias of [item.id, item.key, item.refId]) {
                if (typeof alias === 'string' && alias.trim()) {
                  refMap.set(alias, nodeId);
                }
              }
              const idx = baseNodes.length;
              const node: CanvasNode = {
                id: nodeId,
                type: nodeType,
                position: item.position ?? { x: 100 + (idx % 4) * 320, y: 100 + Math.floor(idx / 4) * 260 },
                data: {
                  label: item.label || item.type,
                  nodeType,
                  status: 'idle',
                  ...(item.prompt ? { prompt: item.prompt } : {}),
                  ...(item.dialogueText ? { dialogueText: item.dialogueText } : {}),
                  ...(item.model ? { model: item.model } : {}),
                  ...(item.aspectRatio ? { aspectRatio: item.aspectRatio } : {}),
                  ...(item.resolution ? { resolution: item.resolution } : {}),
                  ...(item.durationSec ? { durationSec: item.durationSec } : {}),
                  ...(item.voiceId ? { voiceId: item.voiceId } : {}),
                },
              };
              baseNodes.push(node);
              createdIds.push(nodeId);
            }

            const createdEdges: string[] = [];
            for (const edge of edgesInput) {
              const rawSrc = edge.source ?? edge.sourceKey;
              const rawTgt = edge.target ?? edge.targetKey;
              if (typeof rawSrc !== 'string' || !rawSrc.trim() || typeof rawTgt !== 'string' || !rawTgt.trim()) {
                throw new Error('Each edge requires source/sourceKey and target/targetKey');
              }
              const src = refMap.get(rawSrc) ?? rawSrc;
              const tgt = refMap.get(rawTgt) ?? rawTgt;
              if (!existingIds.has(src)) throw new Error(`Source node not found: ${src}`);
              if (!existingIds.has(tgt)) throw new Error(`Target node not found: ${tgt}`);
              if (src === tgt) throw new Error(`Cannot connect node ${src} to itself`);
              const duplicate = baseEdges.some(
                (e) =>
                  e.source === src &&
                  e.target === tgt &&
                  (e.sourceHandle ?? null) === (edge.sourceHandle ?? null) &&
                  (e.targetHandle ?? null) === (edge.targetHandle ?? null),
              );
              if (duplicate) continue;
              const newEdge: CanvasEdge = {
                id: typeof edge.id === 'string' ? edge.id : `edge-${src}-${tgt}-${randomUUID().slice(0, 4)}`,
                source: src,
                target: tgt,
                ...(typeof edge.sourceHandle === 'string' ? { sourceHandle: edge.sourceHandle } : {}),
                ...(typeof edge.targetHandle === 'string' ? { targetHandle: edge.targetHandle } : {}),
                ...(typeof edge.label === 'string' ? { label: edge.label } : {}),
              };
              baseEdges.push(newEdge);
              createdEdges.push(newEdge.id);
            }

            return {
              patch: { nodes: baseNodes, edges: baseEdges },
              meta: { createdIds, refMap, createdEdges },
            };
          },
        );
        emitEvent({ type: 'canvas:updated', projectId, canvasId: updatedCanvas.id, payload: { canvas: updatedCanvas } });
        return {
          createdNodeIds: meta.createdIds,
          refIdMap: Object.fromEntries(meta.refMap.entries()),
          createdEdges: meta.createdEdges,
          canvasRevision: updatedCanvas.revision,
        };
      }

      case 'run_node': {
        if (!this.executor) {
          return { error: 'WorkflowExecutor is not attached to AgentRuntime.' };
        }
        const res = await this.executor.runNode(projectId, canvasId, String(rawArgs.nodeId));
        return {
          node: summarizeNode(res.node),
          jobStatus: res.job.status,
          costUsd: res.node.data.lastCostUsd ?? 0,
        };
      }

      case 'run_workflow': {
        if (!this.executor) {
          return { error: 'WorkflowExecutor is not attached to AgentRuntime.' };
        }
        const res = await this.executor.runWorkflow(projectId, canvasId, {
          nodeIds: Array.isArray(rawArgs.nodeIds) ? rawArgs.nodeIds.map(String) : undefined,
          concurrency: typeof rawArgs.concurrency === 'number' ? rawArgs.concurrency : undefined,
        });
        return {
          jobId: res.job.id,
          status: res.job.status,
          totalCostUsd: res.job.totalCostUsd,
          nodeCount: res.canvas.nodes.length,
        };
      }

      case 'stitch_video': {
        const project = await this.projectStore.getProject(projectId);
        const allAssets = await this.projectStore.listProjectAssets(projectId);
        const clipPaths = Array.isArray(rawArgs.clipPaths) && rawArgs.clipPaths.length
          ? rawArgs.clipPaths.map(String)
          : allAssets.filter((a) => a.kind === 'video' && a.category !== 'final').map((a) => a.relativePath);
        if (!clipPaths.length) {
          return { error: 'No video clips found in project to stitch.' };
        }
        const audioPaths = Array.isArray(rawArgs.audioPaths)
          ? rawArgs.audioPaths.map(String)
          : allAssets.filter((a) => a.kind === 'audio').map((a) => a.relativePath);

        const resolvedClips = await Promise.all(
          clipPaths.map(async (p) => ({
            path: path.isAbsolute(p) ? p : await this.projectStore.resolveAssetAbsolutePath(projectId, p),
          })),
        );
        const resolvedAudio = await Promise.all(
          audioPaths.map(async (p) => ({
            path: path.isAbsolute(p) ? p : await this.projectStore.resolveAssetAbsolutePath(projectId, p),
            role: 'voiceover' as const,
          })),
        );

        const aspect = (typeof rawArgs.aspectRatio === 'string' ? rawArgs.aspectRatio : project.aspectRatio) as AspectRatio;
        const dims = dimensionsForAspectRatio(aspect);
        const outName = typeof rawArgs.outputFilename === 'string' && rawArgs.outputFilename.trim()
          ? rawArgs.outputFilename.trim()
          : `final-${Date.now()}.mp4`;
        const outAbs = path.join(project.rootDir, 'assets', 'videos', outName);

        const stitched = await ffmpegMedia.stitchClips({
          clips: resolvedClips,
          audioTracks: resolvedAudio,
          outputPath: outAbs,
          width: dims.width,
          height: dims.height,
        });
        const saved = await this.projectStore.registerExistingAsset(projectId, path.relative(project.rootDir, stitched.outputPath), {
          kind: 'video',
          category: 'final',
          role: 'final',
          width: stitched.width,
          height: stitched.height,
          durationSec: stitched.durationSec,
          source: 'generated',
        });
        emitEvent({ type: 'assets:updated', projectId, payload: { asset: saved } });
        return { asset: saved, durationSec: stitched.durationSec, width: stitched.width, height: stitched.height };
      }

      case 'list_assets': {
        const assets = await this.projectStore.listProjectAssets(
          projectId,
          typeof rawArgs.category === 'string' ? { category: rawArgs.category as AssetCategory } : undefined,
        );
        return assets.map((a) => ({
          id: a.id,
          name: a.name,
          kind: a.kind,
          category: a.category,
          role: a.role,
          relativePath: a.relativePath,
          durationSec: a.durationSec,
        }));
      }

      case 'extract_entities': {
        let sourceText = typeof rawArgs.text === 'string' ? rawArgs.text.trim() : '';
        if (!sourceText && typeof rawArgs.nodeId === 'string') {
          const canvas = await this.projectStore.getCanvas(projectId, canvasId);
          const node = canvas.nodes.find((n) => n.id === String(rawArgs.nodeId));
          if (!node) {
            throw new Error(`Node not found: ${rawArgs.nodeId}`);
          }
          const shotsText = node.data.scriptShots?.length
            ? node.data.scriptShots.map((s) => `${s.title}: ${s.scene} (${s.dialogue ?? ''})`).join('\n')
            : '';
          sourceText = [node.data.outputText, node.data.prompt, shotsText].filter(Boolean).join('\n\n').trim();
        }
        const result = await extractProjectEntities(
          this.projectStore,
          createWorkflowProviderAdapter(this.providers),
          projectId,
          {
            text: sourceText || undefined,
            canvasId,
            createCharacterNodes: rawArgs.createCharacterNodes === true,
            createMaterialPresets: rawArgs.createMaterialPresets === true,
            model: typeof rawArgs.model === 'string' ? rawArgs.model : undefined,
          },
        );
        return {
          entities: result.entities,
          canvasId: result.canvas?.id,
          createdNodes: result.createdNodes,
        };
      }

      case 'list_templates': {
        const category = typeof rawArgs.category === 'string' ? (rawArgs.category as any) : undefined;
        const templates = await this.templateStore.listTemplates(category);
        return {
          templates: templates.map((t) => ({
            id: t.id,
            name: t.name,
            category: t.category,
            aspectRatio: t.aspectRatio,
            description: t.description,
            nodeCount: t.nodes.length,
            builtin: t.builtin,
          })),
          totalCount: templates.length,
        };
      }

      case 'instantiate_template': {
        const templateId = String(rawArgs.templateId);
        const res = await this.templateStore.instantiateCanvas(
          this.projectStore,
          projectId,
          templateId,
          { name: typeof rawArgs.name === 'string' ? rawArgs.name : undefined },
        );
        emitEvent({
          type: 'canvas:updated',
          projectId: res.canvas.projectId,
          canvasId: res.canvas.id,
          payload: { canvas: res.canvas },
        });
        return {
          canvasId: res.canvas.id,
          name: res.canvas.name,
          nodeCount: res.canvas.nodes.length,
          edgeCount: res.canvas.edges.length,
          canvasRevision: res.canvas.revision,
        };
      }

      case 'get_node': {
        const nodeId = typeof rawArgs.nodeId === 'string' ? rawArgs.nodeId.trim() : '';
        if (!nodeId) return { error: 'get_node requires a non-empty nodeId' };
        const canvas = await this.projectStore.getCanvas(projectId, canvasId);
        const node = canvas.nodes.find((n) => n.id === nodeId);
        if (!node) return { error: `Node not found: ${nodeId}` };
        return {
          node,
          incomingEdges: canvas.edges.filter((e) => e.target === nodeId),
          outgoingEdges: canvas.edges.filter((e) => e.source === nodeId),
          takeCount: node.data.takeHistory?.length ?? 0,
          activeTakeIndex: node.data.activeTakeIndex,
          canvasRevision: canvas.revision,
        };
      }

      case 'get_job': {
        if (!this.executor) {
          return { error: 'WorkflowExecutor is not attached to AgentRuntime.' };
        }
        const jobId = typeof rawArgs.jobId === 'string' ? rawArgs.jobId.trim() : '';
        if (!jobId) {
          return { error: 'get_job requires a non-empty jobId' };
        }
        const foundJob = this.executor.getJob(jobId);
        const job = foundJob && foundJob.projectId === projectId ? foundJob : null;
        return { found: Boolean(job), jobId, job };
      }

      case 'list_jobs': {
        if (!this.executor) {
          return { error: 'WorkflowExecutor is not attached to AgentRuntime.' };
        }
        let jobs = this.executor.listJobs(projectId);
        if (typeof rawArgs.status === 'string') {
          jobs = jobs.filter((j) => j.status === rawArgs.status);
        }
        const limit = typeof rawArgs.limit === 'number' && rawArgs.limit > 0 ? Math.min(rawArgs.limit, 100) : 30;
        return { jobs: jobs.slice(0, limit), totalCount: jobs.length };
      }

      case 'inspect_media': {
        const rel = typeof rawArgs.relativePath === 'string' ? rawArgs.relativePath.trim() : '';
        const nodeId = typeof rawArgs.nodeId === 'string' ? rawArgs.nodeId.trim() : '';
        if (rel) {
          const abs = await this.projectStore.resolveAssetAbsolutePath(projectId, rel);
          return inspectLocalMediaFile(abs, rel);
        }
        if (nodeId) {
          const canvas = await this.projectStore.getCanvas(projectId, canvasId);
          const node = canvas.nodes.find((n) => n.id === nodeId);
          if (!node) return { error: `Node not found: ${nodeId}` };
          const outputs = node.data.outputAssets ?? [];
          const assets = await Promise.all(
            outputs.map(async (out) => {
              const abs = await this.projectStore.resolveAssetAbsolutePath(projectId, out.relativePath);
              return inspectLocalMediaFile(abs, out.relativePath);
            }),
          );
          return {
            ok: assets.length > 0 && assets.every((a) => a.ok === true),
            nodeId,
            assetCount: assets.length,
            assets,
          };
        }
        return { error: 'inspect_media requires relativePath or nodeId' };
      }

      case 'import_asset': {
        const result = await importProjectAssetAndAttach({
          projectStore: this.projectStore,
          projectId,
          canvasId,
          sourcePath: typeof rawArgs.sourcePath === 'string' ? rawArgs.sourcePath : undefined,
          assetRelativePath:
            typeof rawArgs.assetRelativePath === 'string' ? rawArgs.assetRelativePath : undefined,
          category: typeof rawArgs.category === 'string' ? (rawArgs.category as AssetCategory) : undefined,
          role: typeof rawArgs.role === 'string' ? (rawArgs.role as any) : undefined,
          attachToNodeId:
            typeof rawArgs.attachToNodeId === 'string' ? rawArgs.attachToNodeId : undefined,
          createNode: rawArgs.createNode === true,
          nodeLabel: typeof rawArgs.nodeLabel === 'string' ? rawArgs.nodeLabel : undefined,
        });
        return {
          ok: true,
          asset: result.asset,
          ...(result.node ? { node: summarizeNode(result.node) } : {}),
        };
      }

      case 'cancel_job': {
        if (!this.executor) {
          return { error: 'WorkflowExecutor is not attached to AgentRuntime.' };
        }
        const jobId = String(rawArgs.jobId);
        const cancelled = this.executor.cancelJob(jobId);
        const job = this.executor.getJob(jobId);
        return { ok: true, jobId, cancelled, job };
      }

      case 'feishu_check_status': {
        const status = await this.pluginRegistry.checkFeishuStatus({ verifyOpenApi: false });
        return {
          ok: status.ok,
          recommendedMode: status.recommendedMode,
          preferredMode: status.preferredMode,
          larkCli: status.larkCli,
          openApi: status.openApi,
          checkedAt: status.checkedAt,
        };
      }

      case 'feishu_fetch_doc': {
        const docUrl = typeof rawArgs.docUrl === 'string' ? rawArgs.docUrl.trim() : '';
        if (!docUrl) {
          return { ok: false, error: 'feishu_fetch_doc requires a non-empty docUrl' };
        }
        const rawMode = rawArgs.mode;
        const mode: FeishuAuthMode | undefined =
          rawMode === 'auto' || rawMode === 'lark-cli' || rawMode === 'openapi'
            ? rawMode
            : undefined;
        const maxPreviewChars =
          typeof rawArgs.maxPreviewChars === 'number' && Number.isFinite(rawArgs.maxPreviewChars)
            ? Math.max(500, Math.min(40_000, Math.round(rawArgs.maxPreviewChars)))
            : 12_000;
        try {
          const doc = await this.pluginRegistry.fetchFeishuDoc({ docUrl, mode });
          const shotsPreviewCount =
            doc.shotsPreviewCount ?? parseStructuredShotsFromMarkdown(doc.markdown).length;
          const truncatedPreview = doc.markdown.length > maxPreviewChars;
          return {
            ok: true,
            title: doc.title,
            docType: doc.docType ?? 'unknown',
            mode: doc.mode,
            sourceUrl: doc.sourceUrl,
            charCount: doc.charCount,
            lineCount: doc.lineCount,
            shotsPreviewCount,
            ...(doc.tablePreview ? { tablePreview: doc.tablePreview } : {}),
            imageCount: doc.imageTokens?.length ?? 0,
            truncatedPreview,
            markdownPreview: truncatedPreview
              ? `${doc.markdown.slice(0, maxPreviewChars)}\n\n...[truncated for preview]`
              : doc.markdown,
            warnings: doc.warnings ?? [],
          };
        } catch (error) {
          const code = error instanceof PluginError ? error.code : 'FEISHU_FETCH_FAILED';
          const msg = redactSecrets(error instanceof Error ? error.message : String(error), process.env);
          const status = await this.pluginRegistry.checkFeishuStatus({ verifyOpenApi: false }).catch(() => null);
          return {
            ok: false,
            code,
            error: msg,
            ...(status
              ? {
                  setupGuide: {
                    setupState: status.larkCli.setupState,
                    recommendedCommand: status.larkCli.recommendedCommand,
                    openApiConfigured: status.openApi.configured,
                  },
                }
              : {}),
          };
        }
      }

      case 'feishu_import_to_canvas': {
        const docUrl = typeof rawArgs.docUrl === 'string' ? rawArgs.docUrl.trim() : '';
        if (!docUrl) {
          return { ok: false, error: 'feishu_import_to_canvas requires a non-empty docUrl' };
        }
        const rawMode = rawArgs.mode;
        const feishuMode: FeishuAuthMode | undefined =
          rawMode === 'auto' || rawMode === 'lark-cli' || rawMode === 'openapi'
            ? rawMode
            : undefined;
        try {
          const res = await this.pluginRegistry.importToProject({
            source: 'feishu',
            docUrl,
            feishuMode,
            target: 'existing-project',
            projectId,
            canvasId,
            nodeType: rawArgs.nodeType === 'text' ? 'text' : 'script',
            title: typeof rawArgs.title === 'string' ? rawArgs.title : undefined,
            extractEntities: rawArgs.extractEntities === true,
            ...(typeof rawArgs.createCharacterNodes === 'boolean'
              ? { createCharacterNodes: rawArgs.createCharacterNodes }
              : {}),
            downloadImages: rawArgs.downloadImages === true,
          });
          return {
            ok: true,
            projectId: res.project.id,
            canvasId: res.canvas.id,
            node: summarizeNode(res.node),
            document: res.document,
            scriptAssetPath: res.scriptAsset?.relativePath,
            downloadedImagesCount: res.downloadedAssets.length,
            entityCount: res.entities.length,
            createdCharacterNodeIds: res.createdCharacterNodes.map((n) => n.id),
          };
        } catch (error) {
          const code = error instanceof PluginError ? error.code : 'FEISHU_IMPORT_FAILED';
          const msg = redactSecrets(error instanceof Error ? error.message : String(error), process.env);
          const status = await this.pluginRegistry.checkFeishuStatus({ verifyOpenApi: false }).catch(() => null);
          return {
            ok: false,
            code,
            error: msg,
            ...(status
              ? {
                  setupGuide: {
                    setupState: status.larkCli.setupState,
                    recommendedCommand: status.larkCli.recommendedCommand,
                    openApiConfigured: status.openApi.configured,
                  },
                }
              : {}),
          };
        }
      }

      default:
        return { error: `Unknown tool: ${name}` };
    }
  }

  private async runNativeTurn(
    session: AgentSession,
    assistantMsg: AgentMessage,
    resolved: ResolvedMentions,
    signal?: AbortSignal,
  ): Promise<void> {
    const project = await this.projectStore.getProject(session.projectId);
    const canvas = await this.projectStore.getCanvas(session.projectId, session.canvasId);
    const targetModel = resolved.textModelOverride || session.modelId || DEFAULT_MODEL_BY_MODALITY.text;
    assistantMsg.modelId = targetModel;

    const latestUserEntry = session.messages[session.messages.length - 2];
    const pluginGuidance = buildPluginContextGuidance(
      latestUserEntry?.plugins ?? [],
      latestUserEntry?.content ?? '',
      'native',
    );

    const systemPrompt = [
      'You are OpenTV Studio Agent, an AI film/short-drama/motion-comic director and workflow architect.',
      `Active Project: "${project.name}" (id=${project.id}, kind=${project.kind}, aspectRatio=${project.aspectRatio}, rootDir=${project.rootDir}).`,
      `Active Canvas: "${canvas.name}" (id=${canvas.id}, nodes=${canvas.nodes.length}, edges=${canvas.edges.length}).`,
      `Execution Mode: ${session.mode}.`,
      'Default low-cost high-efficiency models: Text=`deepseek-ai/deepseek-v4.1-flash`, Image=`google/nano-banana-3/text-to-image` (or `openai/gpt-image-2.5-flare/text-to-image`), Video=`minimax/h3-developer/image-to-video` ($0.015/s) or `alibaba/happywan/image-to-video`, Audio=`google/gemini-2.5-flash-tts`.',
      pluginGuidance,
      resolved.preferredMediaModels.length
        ? `User @mentioned media models (prefer using these): ${resolved.preferredMediaModels.join(', ')}`
        : '',
      resolved.contextLines.length ? `Referenced Context:\n${resolved.contextLines.join('\n')}` : '',
      'When asked to create or modify workflows, call the provided canvas tools (`batch_build_workflow`, `add_node`, `connect_nodes`, `run_node`, `run_workflow`, `stitch_video`, `feishu_fetch_doc`, `feishu_import_to_canvas`, etc.) directly, then report concise results in the user language.',
    ]
      .filter(Boolean)
      .join('\n\n');

    const history: ChatMessage[] = [{ role: 'system', content: systemPrompt }];
    const recent = session.messages.slice(-16, -1);
    for (const msg of recent) {
      if (msg.role === 'user' || msg.role === 'assistant') {
        history.push({ role: msg.role, content: msg.content });
      }
    }

    const maxSteps = 10;
    for (let step = 0; step < maxSteps; step++) {
      let stepText = '';
      const llmRes = await this.providers.generateText({
        model: targetModel,
        messages: history,
        tools: NATIVE_AGENT_TOOLS,
        stream: true,
        signal,
        onDelta: (delta) => {
          stepText += delta;
          assistantMsg.content += delta;
          emitEvent({
            type: 'agent:delta',
            projectId: session.projectId,
            canvasId: session.canvasId,
            sessionId: session.id,
            payload: { messageId: assistantMsg.id, delta },
          });
        },
      });

      if (!stepText && llmRes.content) {
        assistantMsg.content += llmRes.content;
        emitEvent({
          type: 'agent:delta',
          projectId: session.projectId,
          canvasId: session.canvasId,
          sessionId: session.id,
          payload: { messageId: assistantMsg.id, delta: llmRes.content },
        });
      }

      if (!llmRes.toolCalls.length) {
        break;
      }

      history.push({
        role: 'assistant',
        content: llmRes.content || null,
        tool_calls: llmRes.toolCalls,
      });

      for (const tc of llmRes.toolCalls) {
        let parsedArgs: Record<string, unknown> = {};
        try {
          parsedArgs = tc.function.arguments ? JSON.parse(tc.function.arguments) : {};
        } catch {
          parsedArgs = {};
        }

        const toolRecord: AgentToolCall = {
          id: tc.id,
          name: tc.function.name,
          arguments: parsedArgs,
          status: 'running',
        };
        assistantMsg.toolCalls = [...(assistantMsg.toolCalls ?? []), toolRecord];
        emitEvent({
          type: 'agent:tool',
          projectId: session.projectId,
          canvasId: session.canvasId,
          sessionId: session.id,
          payload: { messageId: assistantMsg.id, toolCall: toolRecord },
        });

        let toolResult: unknown;
        try {
          toolResult = await this.executeNativeTool(session, tc.function.name, parsedArgs);
          const resultObj =
            toolResult && typeof toolResult === 'object' && !Array.isArray(toolResult)
              ? (toolResult as Record<string, unknown>)
              : null;
          const logicalError =
            resultObj &&
            (resultObj.ok === false || (typeof resultObj.error === 'string' && resultObj.error.trim().length > 0));
          if (logicalError) {
            toolRecord.status = 'error';
            toolRecord.error =
              typeof resultObj.error === 'string'
                ? resultObj.error.slice(0, 400)
                : JSON.stringify(toolResult).slice(0, 400);
          } else {
            toolRecord.status = 'completed';
            toolRecord.resultSummary = JSON.stringify(toolResult).slice(0, 400);
          }
        } catch (err) {
          const errStr = redactSecrets(err instanceof Error ? err.message : String(err), process.env);
          toolRecord.status = 'error';
          toolRecord.error = errStr;
          toolResult = { error: errStr };
        }

        emitEvent({
          type: 'agent:tool',
          projectId: session.projectId,
          canvasId: session.canvasId,
          sessionId: session.id,
          payload: { messageId: assistantMsg.id, toolCall: toolRecord },
        });
        await this.saveSession(session);

        history.push({
          role: 'tool',
          tool_call_id: tc.id,
          name: tc.function.name,
          content: JSON.stringify(toolResult),
        });
      }
    }
  }

  private async runLocalCliTurn(
    session: AgentSession,
    assistantMsg: AgentMessage,
    resolved: ResolvedMentions,
    mcpUrl: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const project = await this.projectStore.getProject(session.projectId);
    const agents = await discoverLocalAgents({ refresh: false });
    const agentInfo = agents.find((a) => a.id === session.agentId);
    const bin =
      (await resolveDiscoveredAgentBinary(session.agentId)) ??
      (agentInfo ? await resolveCliBinary(agentInfo.bin) : await resolveCliBinary(session.agentId));

    if (!bin) {
      throw new Error(`Local CLI agent "${session.agentId}" is not installed on this machine.`);
    }

    const latestUserEntry = session.messages[session.messages.length - 2];
    const latestUserMsg = latestUserEntry?.content ?? '';
    const pluginGuidance = buildPluginContextGuidance(
      latestUserEntry?.plugins ?? [],
      latestUserMsg,
      'local-cli',
    );
    const instructions = [
      `You are operating inside OpenTV project "${project.name}" (id=${project.id}, rootDir=${project.rootDir}, activeCanvasId=${session.canvasId ?? project.activeCanvasId}).`,
      `Project files: project.json, canvases/*.canvas.json, assets/{characters,images,videos,audio,scripts}/*, sessions/*.json.`,
      `OpenTV MCP Server URL: ${mcpUrl} (you can inspect or mutate canvases, import Feishu docs/tables via opentv_import_feishu_doc, run nodes, and stitch video via OpenTV MCP tools or directly edit the project files cleanly).`,
      pluginGuidance,
      resolved.preferredMediaModels.length
        ? `Preferred @mentioned models: ${resolved.preferredMediaModels.join(', ')}`
        : '',
      resolved.contextLines.length ? `Context:\n${resolved.contextLines.join('\n')}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    const switchedModel = await readSwitchedAgentModel(session.agentId);
    if (switchedModel) assistantMsg.modelId = switchedModel;
    const invocation = buildLocalCliInvocation({
      agentId: session.agentId,
      mode: session.mode,
      modelId: session.modelId,
      switchedModel,
      agentInfo,
      projectRootDir: project.rootDir,
      instructions,
      latestUserMsg,
      mcpUrl,
    });
    const { args, stdinPayload, env: spawnEnv, requiresAgyMcpPlugin } = invocation;

    const agyPlugin =
      requiresAgyMcpPlugin && mcpUrl
        ? await stageAgySessionMcpPlugin(project.rootDir, mcpUrl)
        : null;

    const emitDelta = (delta: string) => {
      if (!delta) return;
      assistantMsg.content += delta;
      emitEvent({
        type: 'agent:delta',
        projectId: session.projectId,
        canvasId: session.canvasId,
        sessionId: session.id,
        payload: { messageId: assistantMsg.id, delta },
      });
    };

    const upsertTool = (toolCall: AgentToolCall) => {
      const list = assistantMsg.toolCalls ?? [];
      const idx = list.findIndex((t) => t.id === toolCall.id);
      if (idx >= 0) list[idx] = toolCall;
      else list.push(toolCall);
      assistantMsg.toolCalls = list;
      emitEvent({
        type: 'agent:tool',
        projectId: session.projectId,
        canvasId: session.canvasId,
        sessionId: session.id,
        payload: { messageId: assistantMsg.id, toolCall },
      });
    };

    try {
      await new Promise<void>((resolve, reject) => {
        const child = spawn(bin, args, {
          cwd: project.rootDir,
          env: spawnEnv,
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        });

      let buffer = '';
      let stderr = '';
      let lastCliError = '';
      let settled = false;

      const onAbort = () => {
        try {
          child.kill('SIGTERM');
        } catch {
          /* ignore */
        }
        if (!settled) {
          settled = true;
          reject(new Error('Local agent run cancelled'));
        }
      };
      signal?.addEventListener('abort', onAbort, { once: true });

      const timeout = setTimeout(() => {
        try {
          child.kill('SIGTERM');
        } catch {
          /* ignore */
        }
        if (!settled) {
          settled = true;
          reject(new Error(`Local agent "${session.agentId}" timed out after 10 minutes`));
        }
      }, 10 * 60_000);
      timeout.unref();

      const processLine = (line: string) => {
        if (session.agentId === 'dsh') {
          const parsed = parseDshOutputLine(line);
          if (parsed.kind === 'delta' && parsed.text) {
            emitDelta(parsed.text);
          } else if (parsed.kind === 'tool' && parsed.toolCall) {
            upsertTool(parsed.toolCall);
          } else if (parsed.kind === 'error' && parsed.text) {
            lastCliError = parsed.text;
          }
          return;
        }
        const trimmed = line.trim();
        if (!trimmed) return;
        let ev: any;
        try {
          ev = JSON.parse(trimmed);
        } catch {
          if (session.agentId !== 'codex' && session.agentId !== 'agy' && session.agentId !== 'claude') {
            emitDelta(`${trimmed}\n`);
          }
          return;
        }

        // Codex exec --json events
        if (ev.type === 'turn.failed' || (ev.type === 'error' && typeof ev.message === 'string')) {
          const msg = ev.error?.message || ev.message;
          if (typeof msg === 'string' && msg.trim()) {
            lastCliError = msg.trim();
          }
          return;
        }
        if (ev.type === 'item.completed' && ev.item) {
          const item = ev.item;
          if (item.type === 'agent_message' && typeof item.text === 'string') {
            emitDelta(assistantMsg.content ? `\n${item.text}` : item.text);
          } else if (item.type === 'command_execution' || item.type === 'mcp_tool_call' || item.type === 'file_change') {
            upsertTool({
              id: String(item.id || randomUUID()),
              name: String(item.tool || item.name || item.type),
              arguments: item.arguments ?? (item.command ? { command: item.command } : {}),
              status: item.status === 'failed' || item.exit_code ? 'error' : 'completed',
              resultSummary: typeof item.aggregated_output === 'string' ? item.aggregated_output.slice(0, 300) : undefined,
            });
          }
          return;
        }
        if (ev.type === 'item.started' && ev.item && ev.item.type !== 'agent_message') {
          upsertTool({
            id: String(ev.item.id || randomUUID()),
            name: String(ev.item.tool || ev.item.name || ev.item.type),
            arguments: ev.item.arguments ?? (ev.item.command ? { command: ev.item.command } : {}),
            status: 'running',
          });
          return;
        }

        // Antigravity (agy) stream-json events
        if (ev.event === 'step_update' && ev.step_update) {
          const s = ev.step_update;
          if (s.step_type === 'agent_response' && typeof s.text_delta === 'string') {
            emitDelta(s.text_delta);
          } else if (s.step_type === 'tool') {
            upsertTool({
              id: `agy-step-${s.step_index ?? 0}`,
              name: String(s.tool_name || s.tool_info?.name || 'tool'),
              arguments: (s.tool_info?.parameters as Record<string, unknown>) ?? {},
              status: s.state === 'DONE' ? 'completed' : s.state === 'ERROR' ? 'error' : 'running',
              resultSummary: typeof s.tool_info?.output === 'string' ? s.tool_info.output.slice(0, 300) : undefined,
            });
          }
          return;
        }
        if (ev.event === 'result' && ev.result && !assistantMsg.content && typeof ev.result.response === 'string') {
          emitDelta(ev.result.response);
          return;
        }

        // Claude stream-json events
        if (ev.type === 'assistant' && Array.isArray(ev.message?.content)) {
          for (const block of ev.message.content) {
            if (block?.type === 'text' && typeof block.text === 'string') {
              emitDelta(block.text);
            } else if (block?.type === 'tool_use') {
              upsertTool({
                id: String(block.id || randomUUID()),
                name: String(block.name || 'tool'),
                arguments: (block.input as Record<string, unknown>) ?? {},
                status: 'completed',
              });
            }
          }
          return;
        }
        if (ev.type === 'result' && !assistantMsg.content && typeof ev.result === 'string') {
          emitDelta(ev.result);
        }
      };

      child.stdout?.setEncoding('utf8');
      child.stdout?.on('data', (chunk: string) => {
        buffer += chunk;
        let idx: number;
        while ((idx = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 1);
          processLine(line);
        }
      });

      child.stderr?.setEncoding('utf8');
      child.stderr?.on('data', (chunk: string) => {
        stderr = (stderr + chunk).slice(-4000);
      });

      child.once('error', (err) => {
        clearTimeout(timeout);
        signal?.removeEventListener('abort', onAbort);
        if (!settled) {
          settled = true;
          reject(err);
        }
      });

      child.once('close', (code) => {
        clearTimeout(timeout);
        signal?.removeEventListener('abort', onAbort);
        if (buffer.trim()) processLine(buffer);
        if (settled) return;
        settled = true;
        if (code !== 0 && !assistantMsg.content.trim()) {
          reject(new Error(lastCliError || stderr.trim() || `${session.agentId} exited with code ${code ?? 'unknown'}`));
        } else {
          resolve();
        }
      });

      child.stdin?.on('error', () => {});
      if (stdinPayload !== undefined) {
        child.stdin?.end(stdinPayload);
      } else {
        child.stdin?.end();
      }
      });
    } finally {
      if (agyPlugin) {
        await agyPlugin.cleanup();
      }
    }

    // Refresh canvas state in case the local CLI agent modified project files or called MCP.
    const refreshedCanvas = await this.projectStore.getCanvas(session.projectId, session.canvasId).catch(() => null);
    if (refreshedCanvas) {
      emitEvent({
        type: 'canvas:updated',
        projectId: session.projectId,
        canvasId: refreshedCanvas.id,
        payload: { canvas: refreshedCanvas },
      });
    }
  }
}
