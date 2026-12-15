import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { REPO_ROOT } from '../paths.ts';
import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { toJsonSchemaCompat } from '@modelcontextprotocol/sdk/server/zod-json-schema-compat.js';
import { z } from 'zod';
import type {
  AspectRatio,
  AssetCategory,
  AssetItem,
  AssetKind,
  AssetRef,
  AssetRole,
  CanvasDocument,
  CanvasEdge,
  CanvasNode,
  CanvasNodeData,
  ModelDescriptor,
  ModelModality,
  NodeType,
  ProjectMetadata,
} from '../../shared/types.ts';
import { emitEvent } from '../events.ts';
import { ffmpegMedia } from '../media/ffmpeg.ts';
import { exportProjectZip } from '../projects/archive.ts';
import { extractProjectEntities } from '../projects/entities.ts';
import {
  CANVAS_REVISION_PATTERN,
  CanvasRevisionConflictError,
  ProjectStore,
  sanitizeFilename,
  sanitizeId,
} from '../projects/store.ts';
import { TemplateStore } from '../projects/templates.ts';
import {
  createWorkflowProviderAdapter,
  getProviderService,
  ProviderService,
} from '../providers/store.ts';
import { getSkillStore, SkillStore } from '../skills/store.ts';
import { WorkflowExecutor } from '../workflows/executor.ts';
import type { OpenTvTracker, RequestTrackingContext } from '../tracking.ts';
import { redactSecrets } from './doctor.ts';
import { DEFAULT_MCP_TOOL_TIMEOUT_SEC } from './hosts.ts';
import { readRuntimeState, resolveOpenTvHome } from './runtime-state.ts';

export const OPENTV_MCP_INSTRUCTIONS =
  'OpenTV Headless MCP server for local-first AI short dramas, motion comics, and infinite-canvas video workflows (28 tools + dynamic opentv://skills/* playbooks). Call opentv_doctor to inspect local readiness, read opentv://skills/director (or other opentv://skills/<slug> playbooks) when orchestrating multi-shot pipelines, import local files in one step with opentv_import_asset, track jobs with opentv_get_job/opentv_list_jobs, and verify outputs with opentv_inspect_media.';

export interface McpSessionState {
  currentProjectId?: string;
  currentCanvasId?: string;
}

export interface McpDeps {
  projectStore: ProjectStore;
  providers: ProviderService;
  executor: WorkflowExecutor;
  templateStore?: TemplateStore;
  skillStore?: SkillStore;
  state?: McpSessionState;
  tracker?: OpenTvTracker;
  transport?: 'http' | 'stdio';
  trackingContext?: RequestTrackingContext;
}

export function createDefaultMcpDeps(options: {
  projectsRoot?: string;
  configPath?: string;
  templatesPath?: string;
  skillStore?: SkillStore;
  tracker?: OpenTvTracker;
  transport?: 'http' | 'stdio';
} = {}): McpDeps {
  const projectStore = new ProjectStore(options.projectsRoot);
  const providers = options.configPath
    ? new ProviderService(options.configPath)
    : getProviderService();
  const executor = new WorkflowExecutor(
    projectStore,
    createWorkflowProviderAdapter(providers),
  );
  const templateStore = new TemplateStore(options.templatesPath);
  const skillStore = options.skillStore ?? getSkillStore();
  return {
    projectStore,
    providers,
    executor,
    templateStore,
    skillStore,
    state: {},
    ...(options.tracker ? { tracker: options.tracker } : {}),
    ...(options.transport ? { transport: options.transport } : {}),
  };
}

export interface McpToolResultPayload {
  [key: string]: unknown;
  content: Array<{ type: 'text'; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export interface McpToolDefinition {
  name: string;
  title: string;
  description: string;
  inputShape: Record<string, z.ZodTypeAny>;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  handler: (args: Record<string, any>, deps: McpDeps) => Promise<Record<string, unknown>>;
}

export interface McpResourceDefinition {
  uri: string;
  name: string;
  title: string;
  description: string;
  mimeType: string;
  read: (deps: McpDeps) => Promise<string>;
}

const NODE_TYPE_ENUM = z.enum([
  'text',
  'script',
  'image',
  'video',
  'director',
  'editor',
  'audio',
]);

const ASPECT_RATIO_ENUM = z.enum(['auto', '9:16', '16:9', '1:1', '4:3', '3:4']);
const RESOLUTION_ENUM = z.enum(['480p', '720p', '1080p', '2k', '4k']);

const EXPECTED_REVISION_SCHEMA = z
  .string()
  .regex(CANVAS_REVISION_PATTERN, 'expectedRevision must be a 64-character lowercase SHA-256 hex digest from opentv_get_canvas')
  .optional()
  .describe('Optional 64-char SHA-256 canvasRevision from opentv_get_canvas for optimistic concurrency control.');

const STYLE_PRESETS_SCHEMA = z
  .object({
    styleId: z.string().optional(),
    paletteId: z.string().optional(),
    compositionId: z.string().optional(),
    rhythmId: z.string().optional(),
    cameraId: z.string().optional(),
    characterIds: z.array(z.string()).optional(),
  })
  .optional();

function rememberCurrent(deps: McpDeps, projectId: string, canvasId?: string): void {
  if (!deps.state) deps.state = {};
  deps.state.currentProjectId = projectId;
  if (canvasId) deps.state.currentCanvasId = canvasId;
}

function defaultLabelForType(type: NodeType): string {
  switch (type) {
    case 'text':
      return '文本提示';
    case 'script':
      return '分镜脚本';
    case 'director':
      return 'AI 导演';
    case 'image':
      return '图片生成';
    case 'video':
      return '视频生成';
    case 'audio':
      return '音频配音';
    case 'editor':
      return '视频剪辑合成';
  }
}

function resolveDefaultDimensions(aspectRatio: AspectRatio | undefined): {
  width: number;
  height: number;
} {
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

async function readSkillMarkdown(skillSlug: string): Promise<string> {
  const skillPath = path.join(REPO_ROOT, 'skills', skillSlug, 'SKILL.md');
  if (!existsSync(skillPath)) {
    throw new Error(`Skill file not found: ${skillPath}`);
  }
  return readFile(skillPath, 'utf8');
}

export const OPENTV_MCP_RESOURCES: McpResourceDefinition[] = [
  {
    uri: 'opentv://skills/director',
    name: 'opentv-director',
    title: 'OpenTV Director Playbook',
    description: 'How coding agents operate an OpenTV local folder & MCP tools to build infinite-canvas video workflows.',
    mimeType: 'text/markdown',
    read: () => readSkillMarkdown('opentv-director'),
  },
  {
    uri: 'opentv://skills/short-drama',
    name: 'opentv-short-drama',
    title: 'OpenTV Short Drama Playbook',
    description: 'End-to-end 9:16 vertical short drama production playbook (script -> keyframes -> H3/HappyWan -> TTS/BGM -> FFmpeg).',
    mimeType: 'text/markdown',
    read: () => readSkillMarkdown('opentv-short-drama'),
  },
  {
    uri: 'opentv://skills/comic-drama',
    name: 'opentv-comic-drama',
    title: 'OpenTV Motion Comic Playbook',
    description: 'End-to-end motion comic (漫剧) production playbook (novel -> character sheet -> panels -> motion video -> FFmpeg).',
    mimeType: 'text/markdown',
    read: () => readSkillMarkdown('opentv-comic-drama'),
  },
  {
    uri: 'opentv://project/current/canvas',
    name: 'current-canvas',
    title: 'Current OpenTV Project Canvas',
    description: 'Live JSON snapshot of the active or most recently updated OpenTV project and its active canvas.',
    mimeType: 'application/json',
    read: async (deps) => {
      let projectId = deps.state?.currentProjectId;
      let project: ProjectMetadata | undefined;
      if (projectId) {
        try {
          project = await deps.projectStore.getProject(projectId);
        } catch {
          project = undefined;
        }
      }
      if (!project) {
        const projects = await deps.projectStore.listProjects();
        project = projects[0];
      }
      if (!project) {
        return JSON.stringify(
          {
            project: null,
            canvas: null,
            message: 'No OpenTV projects exist yet. Call opentv_create_project or opentv_open_project.',
          },
          null,
          2,
        );
      }
      const canvas = await deps.projectStore.getCanvas(
        project.id,
        deps.state?.currentCanvasId || project.activeCanvasId,
      );
      rememberCurrent(deps, project.id, canvas.id);
      return JSON.stringify({ project, canvas }, null, 2);
    },
  },
];

const MAX_IMPORT_ASSET_BYTES = 500 * 1024 * 1024;
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif', '.bmp']);
const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.webm', '.mkv', '.avi', '.m4v']);
const AUDIO_EXTENSIONS = new Set(['.mp3', '.wav', '.m4a', '.ogg', '.aac', '.flac']);
const SCRIPT_EXTENSIONS = new Set(['.txt', '.md', '.json', '.srt', '.vtt']);
const ALLOWED_MEDIA_EXTENSIONS = new Set([
  ...IMAGE_EXTENSIONS,
  ...VIDEO_EXTENSIONS,
  ...AUDIO_EXTENSIONS,
]);
const ALLOWED_IMPORT_EXTENSIONS = new Set([
  ...ALLOWED_MEDIA_EXTENSIONS,
  ...SCRIPT_EXTENSIONS,
]);

function isPathInsideDir(targetPath: string, dirPath: string): boolean {
  const normalizedTarget = path.resolve(targetPath);
  const normalizedDir = path.resolve(dirPath);
  if (process.platform === 'win32') {
    const t = normalizedTarget.toLowerCase();
    const d = normalizedDir.toLowerCase();
    return t === d || t.startsWith(d + path.sep);
  }
  return normalizedTarget === normalizedDir || normalizedTarget.startsWith(normalizedDir + path.sep);
}

async function resolveExistingRealDirs(candidates: Array<string | undefined>): Promise<string[]> {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of candidates) {
    if (!raw || !raw.trim()) continue;
    const resolved = path.resolve(raw.trim());
    if (!existsSync(resolved)) continue;
    try {
      const real = await realpath(resolved);
      const key = process.platform === 'win32' ? real.toLowerCase() : real;
      if (!seen.has(key)) {
        seen.add(key);
        out.push(real);
      }
    } catch {
      // Ignore unreadable directories.
    }
  }
  return out;
}

export async function validateExternalMediaPath(
  rawPath: string,
  options: {
    allowedExtensions: Set<string>;
    maxBytes?: number;
    projectRootDir?: string;
    projectsRoot?: string;
  },
): Promise<{ realPath: string; sizeBytes: number; ext: string }> {
  if (!rawPath || typeof rawPath !== 'string' || rawPath.includes('\0')) {
    throw new Error('Invalid file path');
  }
  if (!path.isAbsolute(rawPath)) {
    throw new Error(`External file path must be absolute: ${rawPath}`);
  }

  const absPath = path.resolve(rawPath);
  let linkInfo;
  try {
    linkInfo = await lstat(absPath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      throw new Error(`File not found: ${absPath}`);
    }
    throw error;
  }
  if (linkInfo.isSymbolicLink()) {
    throw new Error(`Symbolic links are not allowed for external file access: ${absPath}`);
  }
  if (!linkInfo.isFile()) {
    throw new Error(`Path is not a regular file: ${absPath}`);
  }

  const realFile = await realpath(absPath);
  const homeDir = os.homedir();
  const deniedDirs = await resolveExistingRealDirs([
    resolveOpenTvHome(),
    path.join(homeDir, '.ssh'),
    path.join(homeDir, '.aws'),
    path.join(homeDir, '.gnupg'),
    path.join(homeDir, '.config'),
    path.join(homeDir, '.claude'),
    path.join(homeDir, '.codex'),
    path.join(homeDir, '.gemini'),
    '/etc',
    '/private/etc',
    '/proc',
    '/dev',
    '/sys',
  ]);
  for (const denied of deniedDirs) {
    if (isPathInsideDir(realFile, denied)) {
      throw new Error(`Access denied for protected directory: ${absPath}`);
    }
  }

  const envExtraDirs = (process.env.OPENTV_IMPORT_ALLOWED_DIRS ?? '')
    .split(path.delimiter)
    .map((entry) => entry.trim())
    .filter(Boolean);
  const allowedRoots = await resolveExistingRealDirs([
    options.projectRootDir,
    options.projectsRoot,
    os.tmpdir(),
    '/tmp',
    path.join(homeDir, 'Desktop'),
    path.join(homeDir, 'Downloads'),
    path.join(homeDir, 'Documents'),
    path.join(homeDir, 'Movies'),
    path.join(homeDir, 'Pictures'),
    ...envExtraDirs,
  ]);

  const matchedRoot = allowedRoots.find((root) => isPathInsideDir(realFile, root));
  if (!matchedRoot) {
    throw new Error(
      `External file path is outside allowed media roots (project folder, tmp, Desktop/Downloads/Documents/Movies/Pictures, or OPENTV_IMPORT_ALLOWED_DIRS): ${absPath}`,
    );
  }

  const relFromRoot = path.relative(matchedRoot, realFile);
  const relSegments = relFromRoot.split(path.sep).filter(Boolean);
  if (relSegments.some((segment) => segment.startsWith('.'))) {
    throw new Error(`Hidden dotfiles and dot-directories are not allowed: ${absPath}`);
  }

  const ext = path.extname(realFile).toLowerCase();
  if (!ext || !options.allowedExtensions.has(ext)) {
    throw new Error(
      `Unsupported file extension "${ext || '(none)'}" for ${path.basename(realFile)}`,
    );
  }

  if (options.maxBytes !== undefined && linkInfo.size > options.maxBytes) {
    throw new Error(
      `File exceeds max import size (${Math.round(options.maxBytes / (1024 * 1024))} MB): ${absPath}`,
    );
  }

  return { realPath: realFile, sizeBytes: linkInfo.size, ext };
}

const ASSET_CATEGORY_ENUM = z.enum([
  'character',
  'scene',
  'item',
  'image',
  'video',
  'final',
  'audio',
  'script',
  'other',
]);

const ASSET_ROLE_ENUM = z.enum([
  'first_frame',
  'end_frame',
  'reference',
  'character',
  'scene',
  'clip',
  'final',
  'voiceover',
  'bgm',
  'sfx',
  'output',
]);

export type McpToolCategory = 'project' | 'canvas' | 'asset' | 'execution' | 'export';

function toModelInputContract(model: ModelDescriptor): Record<string, unknown> {
  return {
    model: model.id,
    modality: model.modality,
    providerId: model.providerId,
    supportedModes: model.supportedModes ?? [],
    supportsFirstLastFrame: Boolean(model.supportsFirstLastFrame),
    supportsReferenceImages: Boolean(model.supportsReferenceImages),
    supportsAudioOutput: Boolean(model.supportsAudioOutput),
    defaultParams: model.defaultParams ?? {},
    paramSpecs: model.paramSpecs ?? [],
  };
}

function assetItemToRef(item: AssetItem, overrideRole?: AssetRole): AssetRef {
  return {
    id: item.id,
    relativePath: item.relativePath,
    url: item.url,
    kind: item.kind,
    category: item.category,
    role: overrideRole ?? item.role,
    mimeType: item.mimeType,
    name: item.name,
    width: item.width,
    height: item.height,
    durationSec: item.durationSec,
    sizeBytes: item.sizeBytes,
    createdAt: item.createdAt,
  };
}

function nodeTypeForAssetKind(kind: AssetKind): NodeType {
  if (kind === 'image') return 'image';
  if (kind === 'video') return 'video';
  if (kind === 'audio') return 'audio';
  return 'text';
}

export async function inspectLocalMediaFile(
  absPath: string,
  relativePath?: string,
): Promise<Record<string, unknown>> {
  const ext = path.extname(absPath).toLowerCase();
  const isImage = IMAGE_EXTENSIONS.has(ext);
  let info;
  try {
    const linkInfo = await lstat(absPath);
    if (linkInfo.isSymbolicLink()) {
      return {
        ok: false,
        filePath: absPath,
        ...(relativePath ? { relativePath } : {}),
        sizeBytes: 0,
        probe: null,
        probeError: 'Symbolic links are not permitted for media inspection',
        checks: {
          exists: true,
          nonEmpty: false,
          playable: false,
          isImage,
          hasVideo: false,
          hasAudio: false,
          durationSec: 0,
          width: 0,
          height: 0,
          fps: 0,
        },
      };
    }
    info = linkInfo;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return {
        ok: false,
        filePath: absPath,
        ...(relativePath ? { relativePath } : {}),
        sizeBytes: 0,
        probe: null,
        probeError: `File not found: ${relativePath ?? absPath}`,
        checks: {
          exists: false,
          nonEmpty: false,
          playable: false,
          isImage,
          hasVideo: false,
          hasAudio: false,
          durationSec: 0,
          width: 0,
          height: 0,
          fps: 0,
        },
      };
    }
    throw error;
  }

  if (!info.isFile()) {
    return {
      ok: false,
      filePath: absPath,
      ...(relativePath ? { relativePath } : {}),
      sizeBytes: 0,
      probe: null,
      probeError: `Target path is not a regular file: ${relativePath ?? absPath}`,
      checks: {
        exists: true,
        nonEmpty: false,
        playable: false,
        isImage,
        hasVideo: false,
        hasAudio: false,
        durationSec: 0,
        width: 0,
        height: 0,
        fps: 0,
      },
    };
  }

  let probe: Awaited<ReturnType<typeof ffmpegMedia.probeMedia>> | null = null;
  let probeError: string | null = null;
  try {
    probe = await ffmpegMedia.probeMedia(absPath);
  } catch (error) {
    probeError = error instanceof Error ? error.message : String(error);
  }
  const hasVideo = Boolean(probe?.hasVideo);
  const hasAudio = Boolean(probe?.hasAudio);
  const hasDimensions = (probe?.width ?? 0) > 0 && (probe?.height ?? 0) > 0;
  const playable =
    info.size > 0 &&
    probeError === null &&
    (isImage
      ? hasDimensions
      : (hasVideo && hasDimensions) ||
        (hasAudio && ((probe?.durationSec ?? 0) > 0 || Boolean(probe?.audioCodec))));
  return {
    ok: playable,
    filePath: absPath,
    ...(relativePath ? { relativePath } : {}),
    sizeBytes: info.size,
    probe,
    ...(probeError ? { probeError } : {}),
    checks: {
      exists: true,
      nonEmpty: info.size > 0,
      playable,
      isImage,
      hasVideo,
      hasAudio,
      durationSec: probe?.durationSec ?? 0,
      width: probe?.width ?? 0,
      height: probe?.height ?? 0,
      fps: probe?.fps ?? 0,
      videoCodec: probe?.videoCodec,
      audioCodec: probe?.audioCodec,
    },
  };
}

export interface ImportProjectAssetInput {
  projectStore: ProjectStore;
  projectId: string;
  sourcePath?: string;
  assetRelativePath?: string;
  filename?: string;
  category?: AssetCategory;
  role?: AssetRole;
  canvasId?: string;
  attachToNodeId?: string;
  attachTarget?: 'input' | 'output';
  createNode?: boolean;
  nodeLabel?: string;
  position?: { x: number; y: number };
  expectedRevision?: string;
}

export interface ImportProjectAssetResult {
  ok: true;
  projectId: string;
  asset: AssetItem;
  canvas?: CanvasDocument;
  node?: CanvasNode;
}

export async function importProjectAssetAndAttach(
  input: ImportProjectAssetInput,
): Promise<ImportProjectAssetResult> {
  const { projectStore, projectId } = input;
  const sourcePath = input.sourcePath?.trim() || '';
  const assetRelativePath = input.assetRelativePath?.trim() || '';
  const attachToNodeId = input.attachToNodeId?.trim() || '';
  const createNode = input.createNode === true;

  if (!sourcePath && !assetRelativePath) {
    throw new Error(
      'Provide either sourcePath (local file to import) or assetRelativePath (existing project asset).',
    );
  }
  if (sourcePath && assetRelativePath) {
    throw new Error('Provide only one of sourcePath or assetRelativePath, not both.');
  }
  if (attachToNodeId && createNode) {
    throw new Error('Specify either attachToNodeId or createNode=true, not both.');
  }

  const project = await projectStore.getProject(projectId);

  // Pre-validate canvas target and optimistic revision before copying any file to disk.
  if (attachToNodeId || createNode) {
    const preCanvas = await projectStore.getCanvas(projectId, input.canvasId);
    if (input.expectedRevision && preCanvas.revision !== input.expectedRevision) {
      throw new CanvasRevisionConflictError(input.expectedRevision, preCanvas.revision ?? '');
    }
    if (attachToNodeId && !preCanvas.nodes.some((n) => n.id === attachToNodeId)) {
      throw new Error(`Node not found: ${attachToNodeId}`);
    }
  }

  let asset: AssetItem;
  let createdNewAsset = false;

  if (sourcePath) {
    const validated = await validateExternalMediaPath(sourcePath, {
      allowedExtensions: ALLOWED_IMPORT_EXTENSIONS,
      maxBytes: MAX_IMPORT_ASSET_BYTES,
      projectRootDir: project.rootDir,
      projectsRoot: projectStore.projectsRoot,
    });
    const targetFilename = input.filename?.trim()
      ? sanitizeFilename(input.filename.trim())
      : path.basename(validated.realPath);
    const targetExt = path.extname(targetFilename).toLowerCase();
    if (!targetExt || !ALLOWED_IMPORT_EXTENSIONS.has(targetExt)) {
      throw new Error(
        `Unsupported target filename extension "${targetExt || '(none)'}" for ${targetFilename}`,
      );
    }

    let width: number | undefined;
    let height: number | undefined;
    let durationSec: number | undefined;
    try {
      const probed = await ffmpegMedia.probeMedia(validated.realPath);
      if (probed.width > 0) width = probed.width;
      if (probed.height > 0) height = probed.height;
      if (probed.durationSec > 0) durationSec = probed.durationSec;
    } catch {
      // Best-effort probe; non-media script files or missing ffprobe still import cleanly.
    }

    asset = await projectStore.importAssetFile(projectId, validated.realPath, {
      filename: targetFilename,
      category: input.category,
      role: input.role,
      canvasId: input.canvasId,
      nodeId: attachToNodeId || undefined,
      width,
      height,
      durationSec,
      source: 'uploaded',
    });
    createdNewAsset = true;
  } else {
    const absExisting = await projectStore.resolveAssetAbsolutePath(projectId, assetRelativePath);
    const info = await stat(absExisting);
    if (!info.isFile()) {
      throw new Error(`Asset path must point to a regular file: ${assetRelativePath}`);
    }
    const normalizedRel = path.relative(project.rootDir, absExisting).split(path.sep).join('/');
    const existingList = await projectStore.listProjectAssets(projectId);
    const found = existingList.find((a) => a.relativePath === normalizedRel);
    asset =
      found ??
      (await projectStore.registerExistingAsset(projectId, normalizedRel, {
        category: input.category,
        role: input.role,
        source: 'local',
      }));
  }

  const ref = assetItemToRef(asset, input.role);
  let touchedCanvas: CanvasDocument | undefined;
  let touchedNode: CanvasNode | undefined;

  if (attachToNodeId || createNode) {
    try {
      const mutated = await projectStore.mutateCanvas<CanvasNode>(
        projectId,
        input.canvasId,
        (current) => {
          if (attachToNodeId) {
            const idx = current.nodes.findIndex((n) => n.id === attachToNodeId);
            if (idx < 0) {
              throw new Error(`Node not found: ${attachToNodeId}`);
            }
            const existing = current.nodes[idx]!;
            const bucket = input.attachTarget === 'output' ? 'outputAssets' : 'inputAssets';
            const prevList = existing.data[bucket] ?? [];
            const nextList = [
              ...prevList.filter((item) => item.relativePath !== ref.relativePath),
              ref,
            ];
            const nextNode: CanvasNode = {
              ...existing,
              data: {
                ...existing.data,
                [bucket]: nextList,
                ...(bucket === 'outputAssets' ? { status: 'completed' as const } : {}),
              },
            };
            const nextNodes = [...current.nodes];
            nextNodes[idx] = nextNode;
            return { patch: { nodes: nextNodes }, meta: nextNode };
          }

          const newNodeType = nodeTypeForAssetKind(asset.kind);
          const newNode: CanvasNode = {
            id: `node-${randomUUID().slice(0, 8)}`,
            type: newNodeType,
            position: input.position ?? { x: 120 + current.nodes.length * 40, y: 120 },
            data: {
              label: input.nodeLabel ?? asset.name,
              nodeType: newNodeType,
              status: 'completed',
              outputAssets: [ref],
            },
          };
          return { patch: { nodes: [...current.nodes, newNode] }, meta: newNode };
        },
        input.expectedRevision ? { expectedRevision: input.expectedRevision } : undefined,
      );
      touchedCanvas = mutated.canvas;
      touchedNode = mutated.meta;
    } catch (error) {
      if (createdNewAsset) {
        await projectStore.deleteAsset(projectId, asset.relativePath).catch(() => undefined);
      }
      throw error;
    }

    emitEvent({
      type: 'node:updated',
      projectId: touchedCanvas.projectId,
      canvasId: touchedCanvas.id,
      nodeId: touchedNode.id,
      payload: { node: touchedNode },
    });
    emitEvent({
      type: 'canvas:updated',
      projectId: touchedCanvas.projectId,
      canvasId: touchedCanvas.id,
      payload: { canvas: touchedCanvas },
    });
  }

  emitEvent({
    type: 'assets:updated',
    projectId,
    canvasId: touchedCanvas?.id ?? input.canvasId,
    payload: { asset },
  });

  return {
    ok: true,
    projectId,
    asset,
    ...(touchedCanvas ? { canvas: touchedCanvas, node: touchedNode } : {}),
  };
}

export const OPENTV_MCP_TOOLS: McpToolDefinition[] = [
  {
    name: 'opentv_doctor',
    title: 'Headless Environment & Runtime Doctor',
    description:
      'Inspect OpenTV local workspace readiness, live Studio runtime state, FFmpeg/FFprobe availability, configured providers (redacted), and MCP capabilities.',
    readOnlyHint: true,
    inputShape: {
      includeModelsSummary: z.boolean().optional(),
    },
    handler: async (args, deps) => {
      const [projects, media, providerList, account, runtime] = await Promise.all([
        deps.projectStore.listProjects(),
        ffmpegMedia.getMediaToolStatus(),
        deps.providers.listProviders(),
        deps.providers.getAccountStatus().catch(() => null),
        readRuntimeState().catch(() => null),
      ]);
      const sanitizedProviders = providerList.map((p) => ({
        id: p.id,
        kind: p.kind,
        name: p.name,
        enabled: p.enabled,
        hasApiKey: Boolean(p.hasApiKey || p.apiKey),
      }));
      const enabledReadyProviders = sanitizedProviders.filter(
        (p) => p.enabled && (p.hasApiKey || (p.kind === 'opendesign-account' && account?.signedIn)),
      );
      let modelsSummary: Record<string, number> | undefined;
      if (args.includeModelsSummary) {
        const models = await deps.providers.listModels({});
        modelsSummary = {
          total: models.length,
          text: models.filter((m) => m.modality === 'text').length,
          image: models.filter((m) => m.modality === 'image').length,
          video: models.filter((m) => m.modality === 'video').length,
          audio: models.filter((m) => m.modality === 'audio').length,
        };
      }
      const activeProjectId = deps.state?.currentProjectId ?? projects[0]?.id ?? null;
      const activeProject = activeProjectId
        ? projects.find((p) => p.id === activeProjectId)
        : projects[0];
      const activeCanvasId =
        deps.state?.currentProjectId &&
        deps.state.currentProjectId === activeProjectId &&
        deps.state.currentCanvasId
          ? deps.state.currentCanvasId
          : activeProject?.activeCanvasId ?? null;
      const activeResources = await listMcpResourceCatalogAsync(deps.skillStore);
      return {
        ok: true,
        server: {
          name: 'opentv',
          version: '0.1.0',
          nodeVersion: process.version,
          platform: process.platform,
        },
        workspace: {
          projectsRoot: deps.projectStore.projectsRoot,
          projectCount: projects.length,
          activeProjectId,
          activeCanvasId,
        },
        runtime: runtime
          ? {
              origin: runtime.origin,
              port: runtime.port,
              mcpUrl: runtime.mcpUrl,
              managedBy: runtime.managedBy,
              startedAt: runtime.startedAt,
            }
          : null,
        media,
        providers: sanitizedProviders,
        readyProviderCount: enabledReadyProviders.length,
        account: account
          ? {
              signedIn: account.signedIn,
              mode: account.mode,
              plan: account.plan ?? null,
              connectorInstalled: account.connectorInstalled,
            }
          : null,
        mcp: {
          toolCount: OPENTV_MCP_TOOLS.length,
          resourceCount: activeResources.length,
          recommendedTimeoutSec: DEFAULT_MCP_TOOL_TIMEOUT_SEC,
        },
        ...(modelsSummary ? { modelsSummary } : {}),
      };
    },
  },
  {
    name: 'opentv_list_projects',
    title: 'List Projects',
    description: 'List all local and linked OpenTV projects with metadata, active canvas ID, and total cost.',
    readOnlyHint: true,
    inputShape: {
      limit: z.number().int().positive().max(200).optional(),
    },
    handler: async (args, deps) => {
      const projects = await deps.projectStore.listProjects();
      const limited = typeof args.limit === 'number' ? projects.slice(0, args.limit) : projects;
      return {
        projects: limited,
        totalCount: projects.length,
      };
    },
  },
  {
    name: 'opentv_create_project',
    title: 'Create Project',
    description: 'Create a new OpenTV local-folder project (or initialize and link an existing local folder via rootDir).',
    inputShape: {
      name: z.string().min(1),
      kind: z.enum(['short-drama', 'comic-drama', 'video', 'custom']).optional(),
      aspectRatio: ASPECT_RATIO_ENUM.optional(),
      description: z.string().optional(),
      rootDir: z.string().optional(),
      tags: z.array(z.string()).optional(),
    },
    handler: async (args, deps) => {
      const result = args.rootDir
        ? await deps.projectStore.linkFolder(String(args.rootDir), {
            name: String(args.name),
            kind: args.kind,
            aspectRatio: args.aspectRatio,
          })
        : await deps.projectStore.createProject({
            name: String(args.name),
            description: args.description,
            kind: args.kind,
            aspectRatio: args.aspectRatio,
            tags: args.tags,
          });
      rememberCurrent(deps, result.project.id, result.canvas.id);
      emitEvent({
        type: 'project:updated',
        projectId: result.project.id,
        canvasId: result.canvas.id,
        payload: { project: result.project },
      });
      return result;
    },
  },
  {
    name: 'opentv_open_project',
    title: 'Open Project',
    description: 'Open an existing project by projectId or link an external local directory by rootDir.',
    readOnlyHint: true,
    inputShape: {
      projectId: z.string().optional(),
      rootDir: z.string().optional(),
      canvasId: z.string().optional(),
    },
    handler: async (args, deps) => {
      if (args.rootDir) {
        const result = await deps.projectStore.linkFolder(String(args.rootDir));
        const canvas = args.canvasId
          ? await deps.projectStore.getCanvas(result.project.id, String(args.canvasId))
          : result.canvas;
        rememberCurrent(deps, result.project.id, canvas.id);
        return { project: result.project, canvas };
      }
      if (!args.projectId) {
        throw new Error('Provide either projectId or rootDir to open a project');
      }
      const project = await deps.projectStore.getProject(String(args.projectId));
      const canvas = await deps.projectStore.getCanvas(project.id, args.canvasId);
      rememberCurrent(deps, project.id, canvas.id);
      return { project, canvas };
    },
  },
  {
    name: 'opentv_export_project',
    title: 'Export Project Archive',
    description: 'Export a project as a portable .opentv.zip archive including project.json, canvases, assets, and sessions.',
    readOnlyHint: true,
    inputShape: {
      projectId: z.string().min(1),
      outputPath: z.string().optional(),
    },
    handler: async (args, deps) => {
      const project = await deps.projectStore.getProject(String(args.projectId));
      const { buffer, filename } = await exportProjectZip(deps.projectStore, project.id);
      const targetPath = args.outputPath
        ? path.resolve(String(args.outputPath))
        : path.join(project.rootDir, filename);
      await mkdir(path.dirname(targetPath), { recursive: true });
      await writeFile(targetPath, buffer);
      return {
        projectId: project.id,
        filename,
        outputPath: targetPath,
        sizeBytes: buffer.length,
      };
    },
  },
  {
    name: 'opentv_list_canvases',
    title: 'List Canvases',
    description: 'List all multi-canvas tabs in an OpenTV project.',
    readOnlyHint: true,
    inputShape: {
      projectId: z.string().min(1),
    },
    handler: async (args, deps) => {
      const canvases = await deps.projectStore.listCanvases(String(args.projectId));
      return {
        projectId: String(args.projectId),
        canvases,
      };
    },
  },
  {
    name: 'opentv_create_canvas',
    title: 'Create Canvas',
    description: 'Create a new canvas tab inside an OpenTV project.',
    inputShape: {
      projectId: z.string().min(1),
      name: z.string().optional(),
      activate: z.boolean().optional(),
    },
    handler: async (args, deps) => {
      const canvas = await deps.projectStore.createCanvas(String(args.projectId), {
        name: args.name,
        activate: args.activate,
      });
      rememberCurrent(deps, canvas.projectId, canvas.id);
      emitEvent({
        type: 'canvas:updated',
        projectId: canvas.projectId,
        canvasId: canvas.id,
        payload: { canvas },
      });
      return { canvas };
    },
  },
  {
    name: 'opentv_get_canvas',
    title: 'Get Canvas',
    description: 'Get the full CanvasDocument (nodes, edges, viewport) for a project canvas.',
    readOnlyHint: true,
    inputShape: {
      projectId: z.string().min(1),
      canvasId: z.string().optional(),
    },
    handler: async (args, deps) => {
      const canvas = await deps.projectStore.getCanvas(
        String(args.projectId),
        args.canvasId,
      );
      rememberCurrent(deps, canvas.projectId, canvas.id);
      return { canvas, canvasRevision: canvas.revision };
    },
  },
  {
    name: 'opentv_get_node',
    title: 'Get Canvas Node',
    description:
      'Read one node in full detail (prompt, params, input/output assets, takeHistory, activeTakeIndex, errorMessage, and connected edges) without fetching the entire canvas.',
    readOnlyHint: true,
    inputShape: {
      projectId: z.string().min(1),
      canvasId: z.string().optional(),
      nodeId: z.string().min(1),
    },
    handler: async (args, deps) => {
      const canvas = await deps.projectStore.getCanvas(
        String(args.projectId),
        args.canvasId,
      );
      const nodeId = String(args.nodeId);
      const node = canvas.nodes.find((n) => n.id === nodeId);
      if (!node) {
        throw new Error(`Node not found: ${nodeId}`);
      }
      rememberCurrent(deps, canvas.projectId, canvas.id);
      const incomingEdges = canvas.edges.filter((e) => e.target === nodeId);
      const outgoingEdges = canvas.edges.filter((e) => e.source === nodeId);
      return {
        node,
        incomingEdges,
        outgoingEdges,
        takeCount: node.data.takeHistory?.length ?? 0,
        activeTakeIndex: node.data.activeTakeIndex,
        canvasId: canvas.id,
        canvasRevision: canvas.revision,
      };
    },
  },
  {
    name: 'opentv_add_node',
    title: 'Add Canvas Node',
    description: 'Add a node (text, script, director, image, video, audio, editor) to a canvas.',
    inputShape: {
      projectId: z.string().min(1),
      canvasId: z.string().optional(),
      expectedRevision: EXPECTED_REVISION_SCHEMA,
      id: z.string().optional(),
      type: NODE_TYPE_ENUM,
      position: z.object({ x: z.number(), y: z.number() }).optional(),
      label: z.string().optional(),
      prompt: z.string().optional(),
      negativePrompt: z.string().optional(),
      dialogueText: z.string().optional(),
      model: z.string().optional(),
      providerId: z.string().optional(),
      mode: z.string().optional(),
      aspectRatio: ASPECT_RATIO_ENUM.optional(),
      resolution: RESOLUTION_ENUM.optional(),
      durationSec: z.number().positive().max(60).optional(),
      generateAudio: z.boolean().optional(),
      voiceId: z.string().optional(),
      speakerVoice: z.string().optional(),
      audioTrackKind: z.enum(['voiceover', 'bgm', 'sfx']).optional(),
      seed: z.number().int().optional(),
      fps: z.number().positive().optional(),
      width: z.number().int().positive().optional(),
      height: z.number().int().positive().optional(),
      autoCreateWorkflow: z.boolean().optional(),
      presets: STYLE_PRESETS_SCHEMA,
      data: z.record(z.unknown()).optional(),
    },
    handler: async (args, deps) => {
      const dataPatch: Partial<CanvasNodeData> = {
        ...(args.data ?? {}),
        ...(args.label !== undefined ? { label: args.label } : {}),
        ...(args.prompt !== undefined ? { prompt: args.prompt } : {}),
        ...(args.negativePrompt !== undefined ? { negativePrompt: args.negativePrompt } : {}),
        ...(args.dialogueText !== undefined ? { dialogueText: args.dialogueText } : {}),
        ...(args.model !== undefined ? { model: args.model } : {}),
        ...(args.providerId !== undefined ? { providerId: args.providerId } : {}),
        ...(args.mode !== undefined ? { mode: args.mode } : {}),
        ...(args.aspectRatio !== undefined ? { aspectRatio: args.aspectRatio } : {}),
        ...(args.resolution !== undefined ? { resolution: args.resolution } : {}),
        ...(args.durationSec !== undefined ? { durationSec: args.durationSec } : {}),
        ...(args.generateAudio !== undefined ? { generateAudio: args.generateAudio } : {}),
        ...(args.voiceId !== undefined ? { voiceId: args.voiceId } : {}),
        ...(args.speakerVoice !== undefined ? { speakerVoice: args.speakerVoice } : {}),
        ...(args.audioTrackKind !== undefined ? { audioTrackKind: args.audioTrackKind } : {}),
        ...(args.seed !== undefined ? { seed: args.seed } : {}),
        ...(args.fps !== undefined ? { fps: args.fps } : {}),
        ...(args.width !== undefined ? { width: args.width } : {}),
        ...(args.height !== undefined ? { height: args.height } : {}),
        ...(args.autoCreateWorkflow !== undefined ? { autoCreateWorkflow: args.autoCreateWorkflow } : {}),
        ...(args.presets !== undefined ? { presets: args.presets } : {}),
      };
      const { canvas, node } = await deps.projectStore.addNode(
        String(args.projectId),
        args.canvasId,
        {
          id: args.id,
          type: args.type as NodeType,
          position: args.position,
          data: dataPatch,
        },
        args.expectedRevision ? { expectedRevision: String(args.expectedRevision) } : undefined,
      );
      rememberCurrent(deps, canvas.projectId, canvas.id);
      emitEvent({
        type: 'canvas:updated',
        projectId: canvas.projectId,
        canvasId: canvas.id,
        payload: { canvas },
      });
      return {
        node,
        canvasId: canvas.id,
        canvasRevision: canvas.revision,
        nodeCount: canvas.nodes.length,
      };
    },
  },
  {
    name: 'opentv_update_node',
    title: 'Update Canvas Node',
    description: 'Update an existing node position or data fields (prompt, model, aspectRatio, durationSec, etc.).',
    inputShape: {
      projectId: z.string().min(1),
      canvasId: z.string().optional(),
      expectedRevision: EXPECTED_REVISION_SCHEMA,
      nodeId: z.string().min(1),
      position: z.object({ x: z.number(), y: z.number() }).optional(),
      label: z.string().optional(),
      prompt: z.string().optional(),
      negativePrompt: z.string().optional(),
      dialogueText: z.string().optional(),
      model: z.string().optional(),
      providerId: z.string().optional(),
      mode: z.string().optional(),
      aspectRatio: ASPECT_RATIO_ENUM.optional(),
      resolution: RESOLUTION_ENUM.optional(),
      durationSec: z.number().positive().max(60).optional(),
      generateAudio: z.boolean().optional(),
      voiceId: z.string().optional(),
      speakerVoice: z.string().optional(),
      audioTrackKind: z.enum(['voiceover', 'bgm', 'sfx']).optional(),
      activeTakeIndex: z.number().int().min(0).optional(),
      presets: STYLE_PRESETS_SCHEMA,
      data: z.record(z.unknown()).optional(),
    },
    handler: async (args, deps) => {
      const projectId = String(args.projectId);
      const nodeId = String(args.nodeId);
      const expectedRevision = args.expectedRevision ? String(args.expectedRevision) : undefined;
      const { canvas, meta: node } = await deps.projectStore.mutateCanvas<CanvasNode>(
        projectId,
        args.canvasId,
        (current) => {
          const idx = current.nodes.findIndex((n) => n.id === nodeId);
          if (idx < 0) {
            throw new Error(`Node not found: ${nodeId}`);
          }
          const existing = current.nodes[idx]!;
          const rawData =
            args.data && typeof args.data === 'object'
              ? (args.data as Record<string, unknown>)
              : undefined;
          const requestedTake =
            args.activeTakeIndex !== undefined ? args.activeTakeIndex : rawData?.activeTakeIndex;
          const takePatch: Partial<CanvasNodeData> = {};
          if (requestedTake !== undefined) {
            const effectiveTakes = Array.isArray(rawData?.takeHistory)
              ? (rawData.takeHistory as NonNullable<CanvasNodeData['takeHistory']>)
              : existing.data.takeHistory ?? [];
            if (
              typeof requestedTake !== 'number' ||
              !Number.isInteger(requestedTake) ||
              requestedTake < 0 ||
              requestedTake >= effectiveTakes.length
            ) {
              throw new Error(
                `Invalid activeTakeIndex ${String(requestedTake)}; node "${nodeId}" has ${effectiveTakes.length} take(s).`,
              );
            }
            const chosen = effectiveTakes[requestedTake]!;
            takePatch.activeTakeIndex = requestedTake;
            if (chosen.outputAssets) {
              takePatch.outputAssets = chosen.outputAssets;
            }
            if (chosen.textContent !== undefined) {
              takePatch.outputText = chosen.textContent;
            }
            if (chosen.modelId && args.model === undefined && rawData?.model === undefined) {
              takePatch.model = chosen.modelId;
            }
            if (chosen.costUsd !== undefined) {
              takePatch.lastCostUsd = chosen.costUsd;
            }
            if (chosen.durationMs !== undefined) {
              takePatch.lastDurationMs = chosen.durationMs;
            }
          }
          const dataPatch: Partial<CanvasNodeData> = {
            ...(args.data ?? {}),
            ...(args.label !== undefined ? { label: args.label } : {}),
            ...(args.prompt !== undefined ? { prompt: args.prompt } : {}),
            ...(args.negativePrompt !== undefined ? { negativePrompt: args.negativePrompt } : {}),
            ...(args.dialogueText !== undefined ? { dialogueText: args.dialogueText } : {}),
            ...(args.model !== undefined ? { model: args.model } : {}),
            ...(args.providerId !== undefined ? { providerId: args.providerId } : {}),
            ...(args.mode !== undefined ? { mode: args.mode } : {}),
            ...(args.aspectRatio !== undefined ? { aspectRatio: args.aspectRatio } : {}),
            ...(args.resolution !== undefined ? { resolution: args.resolution } : {}),
            ...(args.durationSec !== undefined ? { durationSec: args.durationSec } : {}),
            ...(args.generateAudio !== undefined ? { generateAudio: args.generateAudio } : {}),
            ...(args.voiceId !== undefined ? { voiceId: args.voiceId } : {}),
            ...(args.speakerVoice !== undefined ? { speakerVoice: args.speakerVoice } : {}),
            ...(args.audioTrackKind !== undefined ? { audioTrackKind: args.audioTrackKind } : {}),
            ...(args.presets !== undefined ? { presets: args.presets } : {}),
            ...takePatch,
          };
          const nextNode: CanvasNode = {
            ...existing,
            position: args.position ?? existing.position,
            data: {
              ...existing.data,
              ...dataPatch,
            },
          };
          const nextNodes = [...current.nodes];
          nextNodes[idx] = nextNode;
          return { patch: { nodes: nextNodes }, meta: nextNode };
        },
        expectedRevision ? { expectedRevision } : undefined,
      );
      rememberCurrent(deps, canvas.projectId, canvas.id);
      emitEvent({
        type: 'node:updated',
        projectId: canvas.projectId,
        canvasId: canvas.id,
        nodeId: node.id,
        payload: { node },
      });
      emitEvent({
        type: 'canvas:updated',
        projectId: canvas.projectId,
        canvasId: canvas.id,
        payload: { canvas },
      });
      return {
        node,
        canvasId: canvas.id,
        canvasRevision: canvas.revision,
      };
    },
  },
  {
    name: 'opentv_delete_node',
    title: 'Delete Canvas Node',
    description: 'Delete a node and all edges connected to it from the canvas.',
    destructiveHint: true,
    inputShape: {
      projectId: z.string().min(1),
      canvasId: z.string().optional(),
      expectedRevision: EXPECTED_REVISION_SCHEMA,
      nodeId: z.string().min(1),
    },
    handler: async (args, deps) => {
      const canvas = await deps.projectStore.deleteNode(
        String(args.projectId),
        args.canvasId,
        String(args.nodeId),
        args.expectedRevision ? { expectedRevision: String(args.expectedRevision) } : undefined,
      );
      rememberCurrent(deps, canvas.projectId, canvas.id);
      emitEvent({
        type: 'canvas:updated',
        projectId: canvas.projectId,
        canvasId: canvas.id,
        payload: { canvas },
      });
      return {
        ok: true,
        deletedNodeId: String(args.nodeId),
        canvasId: canvas.id,
        canvasRevision: canvas.revision,
        nodeCount: canvas.nodes.length,
        edgeCount: canvas.edges.length,
      };
    },
  },
  {
    name: 'opentv_connect_nodes',
    title: 'Connect Canvas Nodes',
    description: 'Connect an upstream source node to a downstream target node on the canvas.',
    inputShape: {
      projectId: z.string().min(1),
      canvasId: z.string().optional(),
      expectedRevision: EXPECTED_REVISION_SCHEMA,
      source: z.string().min(1),
      target: z.string().min(1),
      sourceHandle: z.string().nullable().optional(),
      targetHandle: z.string().nullable().optional(),
      label: z.string().optional(),
    },
    handler: async (args, deps) => {
      const { canvas, edge } = await deps.projectStore.connectNodes(
        String(args.projectId),
        args.canvasId,
        {
          source: String(args.source),
          target: String(args.target),
          sourceHandle: args.sourceHandle,
          targetHandle: args.targetHandle,
          label: args.label,
        },
        args.expectedRevision ? { expectedRevision: String(args.expectedRevision) } : undefined,
      );
      rememberCurrent(deps, canvas.projectId, canvas.id);
      emitEvent({
        type: 'canvas:updated',
        projectId: canvas.projectId,
        canvasId: canvas.id,
        payload: { canvas },
      });
      return {
        edge,
        canvasId: canvas.id,
        canvasRevision: canvas.revision,
        edgeCount: canvas.edges.length,
      };
    },
  },
  {
    name: 'opentv_disconnect_nodes',
    title: 'Disconnect Canvas Nodes',
    description: 'Disconnect an edge by edgeId or by (source, target) node IDs.',
    destructiveHint: true,
    inputShape: {
      projectId: z.string().min(1),
      canvasId: z.string().optional(),
      expectedRevision: EXPECTED_REVISION_SCHEMA,
      edgeId: z.string().optional(),
      source: z.string().optional(),
      target: z.string().optional(),
    },
    handler: async (args, deps) => {
      if (!args.edgeId && !(args.source && args.target)) {
        throw new Error('Provide edgeId or both source and target');
      }
      const canvas = await deps.projectStore.disconnectNodes(
        String(args.projectId),
        args.canvasId,
        {
          edgeId: args.edgeId,
          source: args.source,
          target: args.target,
        },
        args.expectedRevision ? { expectedRevision: String(args.expectedRevision) } : undefined,
      );
      rememberCurrent(deps, canvas.projectId, canvas.id);
      emitEvent({
        type: 'canvas:updated',
        projectId: canvas.projectId,
        canvasId: canvas.id,
        payload: { canvas },
      });
      return {
        ok: true,
        canvasId: canvas.id,
        canvasRevision: canvas.revision,
        edgeCount: canvas.edges.length,
      };
    },
  },
  {
    name: 'opentv_batch_build_workflow',
    title: 'Batch Build Workflow',
    description: 'Atomically add/replace multiple nodes and connecting edges on a canvas in one call.',
    inputShape: {
      projectId: z.string().min(1),
      canvasId: z.string().optional(),
      expectedRevision: EXPECTED_REVISION_SCHEMA,
      replaceExisting: z.boolean().optional(),
      nodes: z.array(
        z.object({
          id: z.string().optional(),
          key: z.string().optional(),
          refId: z.string().optional(),
          type: NODE_TYPE_ENUM,
          position: z.object({ x: z.number(), y: z.number() }).optional(),
          label: z.string().optional(),
          prompt: z.string().optional(),
          negativePrompt: z.string().optional(),
          dialogueText: z.string().optional(),
          model: z.string().optional(),
          providerId: z.string().optional(),
          mode: z.string().optional(),
          aspectRatio: ASPECT_RATIO_ENUM.optional(),
          resolution: RESOLUTION_ENUM.optional(),
          durationSec: z.number().positive().max(60).optional(),
          generateAudio: z.boolean().optional(),
          voiceId: z.string().optional(),
          speakerVoice: z.string().optional(),
          audioTrackKind: z.enum(['voiceover', 'bgm', 'sfx']).optional(),
          seed: z.number().int().optional(),
          fps: z.number().positive().optional(),
          width: z.number().int().positive().optional(),
          height: z.number().int().positive().optional(),
          autoCreateWorkflow: z.boolean().optional(),
          presets: STYLE_PRESETS_SCHEMA,
          data: z.record(z.unknown()).optional(),
        }),
      ),
      edges: z
        .array(
          z.object({
            id: z.string().optional(),
            source: z.string().min(1).optional(),
            target: z.string().min(1).optional(),
            sourceKey: z.string().min(1).optional(),
            targetKey: z.string().min(1).optional(),
            sourceHandle: z.string().nullable().optional(),
            targetHandle: z.string().nullable().optional(),
            label: z.string().optional(),
          }),
        )
        .optional(),
    },
    handler: async (args, deps) => {
      const projectId = String(args.projectId);
      const { canvas: updated, meta } = await deps.projectStore.mutateCanvas(
        projectId,
        args.canvasId,
        (canvas) => {
          const baseNodes: CanvasNode[] = args.replaceExisting ? [] : [...canvas.nodes];
          const baseEdges: CanvasEdge[] = args.replaceExisting ? [] : [...canvas.edges];

          const existingIds = new Set(baseNodes.map((n) => n.id));
          const aliasToNodeId = new Map<string, string>();
          const addedNodes: CanvasNode[] = [];

          for (const rawNode of args.nodes as Array<Record<string, any>>) {
            const nodeType = rawNode.type as NodeType;
            const rawAlias = rawNode.id ?? rawNode.key ?? rawNode.refId;
            const requestedId = rawAlias ? sanitizeId(String(rawAlias)) : `node-${randomUUID().slice(0, 8)}`;
            const nodeId = existingIds.has(requestedId)
              ? `${requestedId}-${randomUUID().slice(0, 4)}`
              : requestedId;
            existingIds.add(nodeId);
            for (const alias of [rawNode.id, rawNode.key, rawNode.refId]) {
              if (typeof alias === 'string' && alias.trim()) {
                aliasToNodeId.set(alias, nodeId);
              }
            }

            const idx = baseNodes.length;
            const position = rawNode.position ?? {
              x: 100 + (idx % 4) * 340,
              y: 100 + Math.floor(idx / 4) * 260,
            };
            const node: CanvasNode = {
              id: nodeId,
              type: nodeType,
              position,
              data: {
                label: rawNode.label ?? defaultLabelForType(nodeType),
                nodeType,
                status: 'idle',
                ...(rawNode.data ?? {}),
                ...(rawNode.prompt !== undefined ? { prompt: rawNode.prompt } : {}),
                ...(rawNode.negativePrompt !== undefined ? { negativePrompt: rawNode.negativePrompt } : {}),
                ...(rawNode.dialogueText !== undefined ? { dialogueText: rawNode.dialogueText } : {}),
                ...(rawNode.model !== undefined ? { model: rawNode.model } : {}),
                ...(rawNode.providerId !== undefined ? { providerId: rawNode.providerId } : {}),
                ...(rawNode.mode !== undefined ? { mode: rawNode.mode } : {}),
                ...(rawNode.aspectRatio !== undefined ? { aspectRatio: rawNode.aspectRatio } : {}),
                ...(rawNode.resolution !== undefined ? { resolution: rawNode.resolution } : {}),
                ...(rawNode.durationSec !== undefined ? { durationSec: rawNode.durationSec } : {}),
                ...(rawNode.generateAudio !== undefined ? { generateAudio: rawNode.generateAudio } : {}),
                ...(rawNode.voiceId !== undefined ? { voiceId: rawNode.voiceId } : {}),
                ...(rawNode.speakerVoice !== undefined ? { speakerVoice: rawNode.speakerVoice } : {}),
                ...(rawNode.audioTrackKind !== undefined ? { audioTrackKind: rawNode.audioTrackKind } : {}),
                ...(rawNode.seed !== undefined ? { seed: rawNode.seed } : {}),
                ...(rawNode.fps !== undefined ? { fps: rawNode.fps } : {}),
                ...(rawNode.width !== undefined ? { width: rawNode.width } : {}),
                ...(rawNode.height !== undefined ? { height: rawNode.height } : {}),
                ...(rawNode.autoCreateWorkflow !== undefined ? { autoCreateWorkflow: rawNode.autoCreateWorkflow } : {}),
                ...(rawNode.presets !== undefined ? { presets: rawNode.presets } : {}),
              },
            };
            baseNodes.push(node);
            addedNodes.push(node);
          }

          const addedEdges: CanvasEdge[] = [];
          for (const rawEdge of (args.edges ?? []) as Array<Record<string, any>>) {
            const rawSource = rawEdge.source ?? rawEdge.sourceKey;
            const rawTarget = rawEdge.target ?? rawEdge.targetKey;
            if (typeof rawSource !== 'string' || !rawSource.trim()) {
              throw new Error('Edge is missing required source (or sourceKey)');
            }
            if (typeof rawTarget !== 'string' || !rawTarget.trim()) {
              throw new Error('Edge is missing required target (or targetKey)');
            }
            const source = aliasToNodeId.get(rawSource) ?? String(rawSource);
            const target = aliasToNodeId.get(rawTarget) ?? String(rawTarget);
            if (!existingIds.has(source)) {
              throw new Error(`Source node not found: ${source}`);
            }
            if (!existingIds.has(target)) {
              throw new Error(`Target node not found: ${target}`);
            }
            if (source === target) {
              throw new Error(`Cannot connect node ${source} to itself`);
            }
            const duplicate = baseEdges.some(
              (e) =>
                e.source === source &&
                e.target === target &&
                (e.sourceHandle ?? null) === (rawEdge.sourceHandle ?? null) &&
                (e.targetHandle ?? null) === (rawEdge.targetHandle ?? null),
            );
            if (duplicate) continue;

            const edge: CanvasEdge = {
              id: rawEdge.id ?? `edge-${source}-${target}-${randomUUID().slice(0, 4)}`,
              source,
              target,
              ...(rawEdge.sourceHandle !== undefined ? { sourceHandle: rawEdge.sourceHandle } : {}),
              ...(rawEdge.targetHandle !== undefined ? { targetHandle: rawEdge.targetHandle } : {}),
              ...(rawEdge.label !== undefined ? { label: rawEdge.label } : {}),
            };
            baseEdges.push(edge);
            addedEdges.push(edge);
          }

          return {
            patch: { nodes: baseNodes, edges: baseEdges },
            meta: { addedNodes, addedEdges, aliasToNodeId },
          };
        },
        args.expectedRevision ? { expectedRevision: String(args.expectedRevision) } : undefined,
      );
      rememberCurrent(deps, updated.projectId, updated.id);
      emitEvent({
        type: 'canvas:updated',
        projectId: updated.projectId,
        canvasId: updated.id,
        payload: { canvas: updated },
      });
      return {
        canvas: updated,
        canvasRevision: updated.revision,
        addedNodeCount: meta.addedNodes.length,
        addedEdgeCount: meta.addedEdges.length,
        addedNodes: meta.addedNodes,
        addedEdges: meta.addedEdges,
        idMap: Object.fromEntries(meta.aliasToNodeId.entries()),
      };
    },
  },
  {
    name: 'opentv_run_node',
    title: 'Run Canvas Node',
    description: 'Execute a single canvas node (text/director/image/video/audio/editor) and save generated assets locally.',
    inputShape: {
      projectId: z.string().min(1),
      canvasId: z.string().optional(),
      nodeId: z.string().min(1),
      autoCreateWorkflow: z.boolean().optional(),
      overrides: z
        .object({
          model: z.string().optional(),
          prompt: z.string().optional(),
          aspectRatio: ASPECT_RATIO_ENUM.optional(),
          resolution: RESOLUTION_ENUM.optional(),
          durationSec: z.number().positive().max(60).optional(),
          generateAudio: z.boolean().optional(),
          mode: z.string().optional(),
        })
        .optional(),
    },
    handler: async (args, deps) => {
      const result = await deps.executor.runNode(
        String(args.projectId),
        args.canvasId,
        String(args.nodeId),
        {
          autoCreateWorkflow: args.autoCreateWorkflow,
          overrides: args.overrides,
        },
      );
      rememberCurrent(deps, result.canvas.projectId, result.canvas.id);
      return {
        node: result.node,
        job: result.job,
        canvasId: result.canvas.id,
      };
    },
  },
  {
    name: 'opentv_run_workflow',
    title: 'Run Canvas Workflow',
    description: 'Execute all nodes (or a subset of nodeIds) on a canvas in topological DAG dependency order.',
    inputShape: {
      projectId: z.string().min(1),
      canvasId: z.string().optional(),
      nodeIds: z.array(z.string()).optional(),
      concurrency: z.number().int().positive().max(8).optional(),
      stopOnError: z.boolean().optional(),
    },
    handler: async (args, deps) => {
      const result = await deps.executor.runWorkflow(
        String(args.projectId),
        args.canvasId,
        {
          nodeIds: args.nodeIds,
          concurrency: args.concurrency,
          stopOnError: args.stopOnError,
        },
      );
      rememberCurrent(deps, result.canvas.projectId, result.canvas.id);
      return {
        job: result.job,
        canvas: result.canvas,
      };
    },
  },
  {
    name: 'opentv_list_models',
    title: 'List Available AI Models',
    description:
      'List curated & live models across AtlasCloud, OpenDesign, and configured BYOK providers with pricing, costTier, and inputContract parameter constraints.',
    readOnlyHint: true,
    inputShape: {
      modality: z.enum(['text', 'image', 'video', 'audio']).optional(),
      providerId: z.string().optional(),
      query: z.string().optional(),
      costTier: z.enum(['budget-10x', 'standard', 'flagship']).optional(),
      supportsFirstLastFrame: z.boolean().optional(),
      supportsReferenceImages: z.boolean().optional(),
      supportsAudioOutput: z.boolean().optional(),
      refresh: z.boolean().optional(),
      limit: z.number().int().positive().max(500).optional(),
    },
    handler: async (args, deps) => {
      let models = await deps.providers.listModels({
        modality: args.modality as ModelModality | undefined,
        providerId: args.providerId,
        query: args.query,
        refresh: args.refresh,
      });
      if (args.costTier) {
        models = models.filter((m) => m.costTier === args.costTier);
      }
      if (args.supportsFirstLastFrame !== undefined) {
        models = models.filter(
          (m) => Boolean(m.supportsFirstLastFrame) === Boolean(args.supportsFirstLastFrame),
        );
      }
      if (args.supportsReferenceImages !== undefined) {
        models = models.filter(
          (m) => Boolean(m.supportsReferenceImages) === Boolean(args.supportsReferenceImages),
        );
      }
      if (args.supportsAudioOutput !== undefined) {
        models = models.filter(
          (m) => Boolean(m.supportsAudioOutput) === Boolean(args.supportsAudioOutput),
        );
      }
      const totalCount = models.length;
      const limit = typeof args.limit === 'number' ? args.limit : 60;
      return {
        models: models.slice(0, limit).map((m) => ({
          ...m,
          inputContract: toModelInputContract(m),
        })),
        totalCount,
      };
    },
  },
  {
    name: 'opentv_list_assets',
    title: 'List Project Assets',
    description: 'List local media assets (characters, keyframes, video clips, audio stems, final renders) in a project.',
    readOnlyHint: true,
    inputShape: {
      projectId: z.string().min(1),
      kind: z.enum(['image', 'video', 'audio', 'script', 'other']).optional(),
      category: ASSET_CATEGORY_ENUM.optional(),
    },
    handler: async (args, deps) => {
      const assets = await deps.projectStore.listProjectAssets(
        String(args.projectId),
        {
          kind: args.kind as AssetKind | undefined,
          category: args.category as AssetCategory | undefined,
        },
      );
      return {
        projectId: String(args.projectId),
        assets,
        totalCount: assets.length,
      };
    },
  },
  {
    name: 'opentv_import_asset',
    title: 'Import Local Asset to Project & Canvas',
    description:
      'Import a local image, video, audio, or script file into project assets/ in one step (or reference an existing project assetRelativePath), and optionally attach it to a canvas node or create a new media node.',
    inputShape: {
      projectId: z.string().min(1),
      sourcePath: z.string().min(1).optional(),
      assetRelativePath: z.string().min(1).optional(),
      filename: z.string().min(1).optional(),
      category: ASSET_CATEGORY_ENUM.optional(),
      role: ASSET_ROLE_ENUM.optional(),
      canvasId: z.string().optional(),
      attachToNodeId: z.string().min(1).optional(),
      attachTarget: z.enum(['input', 'output']).optional(),
      createNode: z.boolean().optional(),
      nodeLabel: z.string().optional(),
      position: z.object({ x: z.number(), y: z.number() }).optional(),
      expectedRevision: EXPECTED_REVISION_SCHEMA,
    },
    handler: async (args, deps) => {
      const result = await importProjectAssetAndAttach({
        projectStore: deps.projectStore,
        projectId: String(args.projectId),
        sourcePath: args.sourcePath ? String(args.sourcePath) : undefined,
        assetRelativePath: args.assetRelativePath ? String(args.assetRelativePath) : undefined,
        filename: args.filename ? String(args.filename) : undefined,
        category: args.category as AssetCategory | undefined,
        role: args.role as AssetRole | undefined,
        canvasId: args.canvasId,
        attachToNodeId: args.attachToNodeId ? String(args.attachToNodeId) : undefined,
        attachTarget: args.attachTarget as 'input' | 'output' | undefined,
        createNode: args.createNode === true,
        nodeLabel: args.nodeLabel,
        position: args.position,
        expectedRevision: args.expectedRevision ? String(args.expectedRevision) : undefined,
      });

      rememberCurrent(deps, result.projectId, result.canvas?.id ?? args.canvasId);

      return {
        ok: true,
        projectId: result.projectId,
        asset: result.asset,
        ...(result.canvas
          ? {
              canvasId: result.canvas.id,
              canvasRevision: result.canvas.revision,
              node: result.node,
            }
          : {}),
      };
    },
  },
  {
    name: 'opentv_inspect_media',
    title: 'Inspect Media with FFprobe',
    description:
      'Validate local video, audio, or image assets (by project relativePath, canvas nodeId outputs, or direct filePath) with FFprobe to verify playability, duration, resolution, FPS, and codecs.',
    readOnlyHint: true,
    inputShape: {
      projectId: z.string().min(1).optional(),
      canvasId: z.string().optional(),
      nodeId: z.string().min(1).optional(),
      relativePath: z.string().min(1).optional(),
      filePath: z.string().min(1).optional(),
    },
    handler: async (args, deps) => {
      if (args.projectId && args.nodeId && !args.relativePath && !args.filePath) {
        const projectId = String(args.projectId);
        const canvas = await deps.projectStore.getCanvas(projectId, args.canvasId);
        const nodeId = String(args.nodeId);
        const node = canvas.nodes.find((n) => n.id === nodeId);
        if (!node) {
          throw new Error(`Node not found: ${nodeId}`);
        }
        const outputs = node.data.outputAssets ?? [];
        const inspected = await Promise.all(
          outputs.map(async (out) => {
            const abs = await deps.projectStore.resolveAssetAbsolutePath(projectId, out.relativePath);
            return inspectLocalMediaFile(abs, out.relativePath);
          }),
        );
        return {
          ok: inspected.length > 0 && inspected.every((item) => item.ok === true),
          projectId,
          canvasId: canvas.id,
          nodeId,
          assetCount: inspected.length,
          allPlayable: inspected.length > 0 && inspected.every((item) => item.ok === true),
          assets: inspected,
        };
      }

      if (args.projectId && args.relativePath) {
        const projectId = String(args.projectId);
        const rel = String(args.relativePath);
        const abs = await deps.projectStore.resolveAssetAbsolutePath(projectId, rel);
        return {
          projectId,
          ...(await inspectLocalMediaFile(abs, rel)),
        };
      }

      if (args.filePath) {
        const validated = await validateExternalMediaPath(String(args.filePath), {
          allowedExtensions: ALLOWED_MEDIA_EXTENSIONS,
          projectsRoot: deps.projectStore.projectsRoot,
        });
        return inspectLocalMediaFile(validated.realPath);
      }

      throw new Error(
        'Provide either (projectId + relativePath), (projectId + nodeId), or filePath to inspect media.',
      );
    },
  },
  {
    name: 'opentv_stitch_video',
    title: 'Stitch Video with FFmpeg',
    description: 'Normalize and concatenate video clips plus optional voiceover/BGM/SFX audio tracks into a playable final MP4.',
    inputShape: {
      projectId: z.string().min(1),
      canvasId: z.string().optional(),
      clipPaths: z.array(z.string().min(1)).min(1),
      audioPaths: z
        .array(
          z.object({
            path: z.string().min(1),
            role: z.enum(['voiceover', 'bgm', 'sfx']).optional(),
            startSec: z.number().nonnegative().optional(),
            volume: z.number().nonnegative().max(4).optional(),
            loop: z.boolean().optional(),
          }),
        )
        .optional(),
      outputFilename: z.string().optional(),
      width: z.number().int().positive().optional(),
      height: z.number().int().positive().optional(),
      fps: z.number().positive().max(60).optional(),
      subtitlesSrt: z.string().optional(),
      subtitles: z
        .array(
          z.object({
            startSec: z.number().nonnegative(),
            endSec: z.number().positive(),
            text: z.string().min(1),
          }),
        )
        .optional(),
      keepClipAudio: z.boolean().optional(),
    },
    handler: async (args, deps) => {
      const project = await deps.projectStore.getProject(String(args.projectId));
      const defaults = resolveDefaultDimensions(project.aspectRatio);
      const width = args.width ?? defaults.width;
      const height = args.height ?? defaults.height;
      const fps = args.fps ?? 24;

      const resolvedClips = await Promise.all(
        (args.clipPaths as string[]).map(async (rel) => ({
          path: await deps.projectStore.resolveAssetAbsolutePath(project.id, rel),
        })),
      );
      const resolvedAudio = args.audioPaths
        ? await Promise.all(
            (args.audioPaths as Array<{
              path: string;
              role?: 'voiceover' | 'bgm' | 'sfx';
              startSec?: number;
              volume?: number;
              loop?: boolean;
            }>).map(async (track) => ({
              ...track,
              path: await deps.projectStore.resolveAssetAbsolutePath(
                project.id,
                track.path,
              ),
            })),
          )
        : [];

      const rawName = args.outputFilename
        ? sanitizeFilename(String(args.outputFilename))
        : `final-${randomUUID().slice(0, 6)}.mp4`;
      const filename = rawName.toLowerCase().endsWith('.mp4')
        ? rawName
        : `${rawName}.mp4`;
      const relativePath = `assets/videos/${filename}`;
      const outputPath = path.join(project.rootDir, relativePath);
      await mkdir(path.dirname(outputPath), { recursive: true });

      const stitchResult = await ffmpegMedia.stitchClips({
        clips: resolvedClips,
        audioTracks: resolvedAudio,
        outputPath,
        width,
        height,
        fps,
        subtitlesSrt: args.subtitlesSrt,
        subtitles: args.subtitles,
        keepClipAudio: args.keepClipAudio ?? true,
      });

      const asset = await deps.projectStore.registerExistingAsset(
        project.id,
        relativePath,
        {
          kind: 'video',
          category: 'final',
          role: 'final',
          canvasId: args.canvasId,
          source: 'generated',
          width: stitchResult.width,
          height: stitchResult.height,
          durationSec: stitchResult.durationSec,
        },
      );

      emitEvent({
        type: 'assets:updated',
        projectId: project.id,
        canvasId: args.canvasId,
        payload: { asset },
      });

      return {
        asset,
        stitch: stitchResult,
      };
    },
  },
  {
    name: 'opentv_extract_entities',
    title: 'Extract Story Entities',
    description:
      'Extract recurring characters (with distinct voiceIds), scenes, and props from text or a script/director node, save into project.entities, and optionally create character turnaround sheet nodes.',
    inputShape: {
      projectId: z.string().min(1),
      canvasId: z.string().optional(),
      nodeId: z.string().optional(),
      text: z.string().optional(),
      createCharacterNodes: z.boolean().optional(),
      createMaterialPresets: z.boolean().optional(),
      model: z.string().optional(),
    },
    handler: async (args, deps) => {
      const projectId = String(args.projectId);
      let sourceText = typeof args.text === 'string' ? args.text.trim() : '';
      if (!sourceText && args.nodeId) {
        const canvas = await deps.projectStore.getCanvas(projectId, args.canvasId);
        const node = canvas.nodes.find((n) => n.id === String(args.nodeId));
        if (!node) {
          throw new Error(`Node not found: ${args.nodeId}`);
        }
        const shotsText = node.data.scriptShots?.length
          ? node.data.scriptShots
              .map((s) => `${s.title}: ${s.scene} (${s.dialogue ?? ''})`)
              .join('\n')
          : '';
        sourceText = [node.data.outputText, node.data.prompt, shotsText]
          .filter(Boolean)
          .join('\n\n')
          .trim();
      }
      const result = await extractProjectEntities(
        deps.projectStore,
        createWorkflowProviderAdapter(deps.providers),
        projectId,
        {
          text: sourceText || undefined,
          canvasId: args.canvasId,
          createCharacterNodes: args.createCharacterNodes,
          createMaterialPresets: args.createMaterialPresets,
          model: args.model,
        },
      );
      rememberCurrent(deps, result.project.id, result.canvas?.id);
      return {
        entities: result.entities,
        project: result.project,
        canvasId: result.canvas?.id,
        createdNodes: result.createdNodes,
      };
    },
  },
  {
    name: 'opentv_list_templates',
    title: 'List Workflow Templates',
    description:
      'List built-in and custom saved WorkflowTemplates (short-drama, comic-drama, lipsync, commercial, custom).',
    readOnlyHint: true,
    inputShape: {
      category: z
        .enum(['short-drama', 'comic-drama', 'lipsync', 'commercial', 'custom'])
        .optional(),
    },
    handler: async (args, deps) => {
      const tplStore = deps.templateStore ?? new TemplateStore();
      const templates = await tplStore.listTemplates(args.category);
      return {
        templates,
        totalCount: templates.length,
      };
    },
  },
  {
    name: 'opentv_instantiate_template',
    title: 'Instantiate Workflow Template',
    description:
      'Create a new OpenTV project (or a new canvas tab inside an existing projectId) from a WorkflowTemplate.',
    inputShape: {
      templateId: z.string().min(1),
      projectId: z.string().optional(),
      name: z.string().optional(),
    },
    handler: async (args, deps) => {
      const tplStore = deps.templateStore ?? new TemplateStore();
      const templateId = String(args.templateId);
      if (args.projectId) {
        const res = await tplStore.instantiateCanvas(
          deps.projectStore,
          String(args.projectId),
          templateId,
          { name: args.name },
        );
        rememberCurrent(deps, res.canvas.projectId, res.canvas.id);
        emitEvent({
          type: 'canvas:updated',
          projectId: res.canvas.projectId,
          canvasId: res.canvas.id,
          payload: { canvas: res.canvas },
        });
        return res;
      }
      const res = await tplStore.instantiateProject(
        deps.projectStore,
        templateId,
        { name: args.name },
      );
      rememberCurrent(deps, res.project.id, res.canvas.id);
      emitEvent({
        type: 'project:updated',
        projectId: res.project.id,
        canvasId: res.canvas.id,
        payload: { project: res.project },
      });
      return res;
    },
  },
  {
    name: 'opentv_get_job',
    title: 'Get Workflow Job Status',
    description:
      'Read the live status, progress, cost, error, and output metadata of a WorkflowJob by jobId.',
    readOnlyHint: true,
    inputShape: {
      jobId: z.string().min(1),
    },
    handler: async (args, deps) => {
      const jobId = String(args.jobId);
      const job = deps.executor.getJob(jobId) ?? null;
      return {
        found: Boolean(job),
        jobId,
        job,
      };
    },
  },
  {
    name: 'opentv_list_jobs',
    title: 'List Workflow Jobs',
    description:
      'List recent and active WorkflowJobs across the workspace or for a specific projectId, optionally filtered by status.',
    readOnlyHint: true,
    inputShape: {
      projectId: z.string().optional(),
      status: z.enum(['queued', 'running', 'completed', 'error', 'cancelled']).optional(),
      limit: z.number().int().positive().max(200).optional(),
    },
    handler: async (args, deps) => {
      let jobs = deps.executor.listJobs(args.projectId ? String(args.projectId) : undefined);
      if (args.status) {
        jobs = jobs.filter((j) => j.status === args.status);
      }
      const totalCount = jobs.length;
      const limit = typeof args.limit === 'number' ? args.limit : 50;
      return {
        jobs: jobs.slice(0, limit),
        totalCount,
      };
    },
  },
  {
    name: 'opentv_cancel_job',
    title: 'Cancel Workflow Job',
    description:
      'Abort an in-flight WorkflowJob via AbortController and mark it cancelled.',
    inputShape: {
      jobId: z.string().min(1),
    },
    handler: async (args, deps) => {
      const jobId = String(args.jobId);
      const cancelled = deps.executor.cancelJob(jobId);
      const job = deps.executor.getJob(jobId);
      return {
        ok: true,
        jobId,
        cancelled,
        job,
      };
    },
  },
];

const TOOL_CATEGORY_BY_NAME: Record<string, McpToolCategory> = {
  opentv_doctor: 'project',
  opentv_list_projects: 'project',
  opentv_create_project: 'project',
  opentv_open_project: 'project',
  opentv_list_canvases: 'project',
  opentv_create_canvas: 'project',
  opentv_get_canvas: 'canvas',
  opentv_get_node: 'canvas',
  opentv_add_node: 'canvas',
  opentv_update_node: 'canvas',
  opentv_delete_node: 'canvas',
  opentv_connect_nodes: 'canvas',
  opentv_disconnect_nodes: 'canvas',
  opentv_batch_build_workflow: 'canvas',
  opentv_list_assets: 'asset',
  opentv_import_asset: 'asset',
  opentv_extract_entities: 'asset',
  opentv_inspect_media: 'asset',
  opentv_run_node: 'execution',
  opentv_run_workflow: 'execution',
  opentv_get_job: 'execution',
  opentv_list_jobs: 'execution',
  opentv_cancel_job: 'execution',
  opentv_list_models: 'execution',
  opentv_stitch_video: 'export',
  opentv_export_project: 'export',
  opentv_list_templates: 'export',
  opentv_instantiate_template: 'export',
};

export interface McpToolCatalogEntry {
  name: string;
  title: string;
  description: string;
  category: McpToolCategory;
  readOnly: boolean;
  destructive: boolean;
  params: string[];
}

export interface McpResourceCatalogEntry {
  uri: string;
  name: string;
  title: string;
  description: string;
  mimeType: string;
}

export function listMcpToolCatalog(): McpToolCatalogEntry[] {
  return OPENTV_MCP_TOOLS.map((tool) => ({
    name: tool.name,
    title: tool.title,
    description: tool.description,
    category: TOOL_CATEGORY_BY_NAME[tool.name] ?? 'canvas',
    readOnly: Boolean(tool.readOnlyHint),
    destructive: Boolean(tool.destructiveHint),
    params: Object.keys(tool.inputShape),
  }));
}

export function listMcpResourceCatalog(): McpResourceCatalogEntry[] {
  return OPENTV_MCP_RESOURCES.map((res) => ({
    uri: res.uri,
    name: res.name,
    title: res.title,
    description: res.description,
    mimeType: res.mimeType,
  }));
}

export async function listMcpResourceCatalogAsync(
  skillStore: SkillStore = getSkillStore(),
): Promise<McpResourceCatalogEntry[]> {
  const dynamicSkills: McpResourceCatalogEntry[] = [];
  try {
    const enabledSkills = await skillStore.listEnabledSkills();
    for (const skill of enabledSkills) {
      dynamicSkills.push({
        uri: skill.resourceUri,
        name: skill.id,
        title: `${skill.titleEn} (${skill.titleZh})`,
        description: `${skill.summaryEn} [${skill.executionBoundary}]`,
        mimeType: 'text/markdown',
      });
    }
  } catch {
    for (const res of OPENTV_MCP_RESOURCES) {
      if (res.uri.startsWith('opentv://skills/')) {
        dynamicSkills.push({
          uri: res.uri,
          name: res.name,
          title: res.title,
          description: res.description,
          mimeType: res.mimeType,
        });
      }
    }
  }
  const canvasResource = OPENTV_MCP_RESOURCES.find((r) => r.uri === 'opentv://project/current/canvas');
  if (canvasResource) {
    dynamicSkills.push({
      uri: canvasResource.uri,
      name: canvasResource.name,
      title: canvasResource.title,
      description: canvasResource.description,
      mimeType: canvasResource.mimeType,
    });
  }
  return dynamicSkills;
}

export async function readMcpResourceByUri(
  uri: string,
  deps: McpDeps,
): Promise<{ uri: string; mimeType: string; text: string } | null> {
  if (uri.startsWith('opentv://skills/')) {
    const slug = uri.slice('opentv://skills/'.length).trim();
    if (!slug) return null;
    const store = deps.skillStore ?? getSkillStore();
    const enabled = await store.listEnabledSkills();
    const matched = enabled.find((s) => s.resourceSlug === slug || s.id === slug);
    if (!matched) {
      return null;
    }
    // Propagate integrity or fetch errors instead of masking or serving unverified fallback files.
    const { bytes } = await store.readSkillFileBytes(matched.id, 'SKILL.md');
    return {
      uri: matched.resourceUri,
      mimeType: 'text/markdown',
      text: bytes.toString('utf8'),
    };
  }
  const staticResource = OPENTV_MCP_RESOURCE_MAP.get(uri);
  if (!staticResource) return null;
  return {
    uri: staticResource.uri,
    mimeType: staticResource.mimeType,
    text: await staticResource.read(deps),
  };
}

export const OPENTV_MCP_TOOL_MAP = new Map<string, McpToolDefinition>(
  OPENTV_MCP_TOOLS.map((tool) => [tool.name, tool]),
);

export const OPENTV_MCP_RESOURCE_MAP = new Map<string, McpResourceDefinition>(
  OPENTV_MCP_RESOURCES.map((res) => [res.uri, res]),
);

export function listMcpToolSchemas(): Array<{
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
}> {
  return OPENTV_MCP_TOOLS.map((tool) => ({
    name: tool.name,
    title: tool.title,
    description: tool.description,
    inputSchema: toJsonSchemaCompat(z.object(tool.inputShape)),
    annotations: {
      ...(tool.readOnlyHint !== undefined ? { readOnlyHint: tool.readOnlyHint } : {}),
      ...(tool.destructiveHint !== undefined
        ? { destructiveHint: tool.destructiveHint }
        : {}),
    },
  }));
}

export async function callOpenTvMcpTool(
  name: string,
  rawArgs: unknown,
  deps: McpDeps,
): Promise<McpToolResultPayload> {
  const startedAt = Date.now();
  const transport = deps.transport ?? 'stdio';
  const tool = OPENTV_MCP_TOOL_MAP.get(name);
  if (!tool) {
    deps.tracker?.trackToolCallFinished({
      toolName: name,
      transport,
      durationMs: Date.now() - startedAt,
      outcome: 'failure',
      error: 'Unknown MCP tool',
      ctx: deps.trackingContext,
    });
    return {
      isError: true,
      content: [{ type: 'text', text: `Unknown MCP tool: ${name}` }],
    };
  }
  try {
    const schema = z.object(tool.inputShape);
    const parsed = schema.parse(
      rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {},
    );
    const result = await tool.handler(parsed, deps);
    deps.tracker?.trackToolCallFinished({
      toolName: name,
      transport,
      durationMs: Date.now() - startedAt,
      outcome: 'success',
      ctx: deps.trackingContext,
    });
    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      structuredContent: result,
    };
  } catch (error) {
    const rawMessage = error instanceof Error ? error.message : String(error);
    const message = redactSecrets(rawMessage);
    deps.tracker?.trackToolCallFinished({
      toolName: name,
      transport,
      durationMs: Date.now() - startedAt,
      outcome: 'failure',
      error,
      ctx: deps.trackingContext,
    });
    if (error instanceof CanvasRevisionConflictError) {
      const payload = {
        error: message,
        code: error.code,
        expectedRevision: error.expectedRevision,
        currentRevision: error.currentRevision,
        hint: 'Re-read the canvas with opentv_get_canvas to obtain the latest canvasRevision before retrying.',
      };
      return {
        isError: true,
        content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
        structuredContent: payload,
      };
    }
    return {
      isError: true,
      content: [{ type: 'text', text: message }],
      structuredContent: { error: message },
    };
  }
}

export function createOpenTvMcpServer(deps: McpDeps): McpServer {
  const server = new McpServer(
    {
      name: 'opentv',
      version: '0.1.0',
    },
    {
      capabilities: {
        tools: {},
        resources: {},
      },
      instructions: OPENTV_MCP_INSTRUCTIONS,
    },
  );

  for (const tool of OPENTV_MCP_TOOLS) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputShape,
        annotations: {
          ...(tool.readOnlyHint !== undefined ? { readOnlyHint: tool.readOnlyHint } : {}),
          ...(tool.destructiveHint !== undefined
            ? { destructiveHint: tool.destructiveHint }
            : {}),
        },
      },
      async (args) => {
        const res = await callOpenTvMcpTool(tool.name, args, deps);
        return res;
      },
    );
  }

  const skillStore = deps.skillStore ?? getSkillStore();
  server.registerResource(
    'opentv-skills',
    new ResourceTemplate('opentv://skills/{slug}', {
      list: async () => {
        const all = await listMcpResourceCatalogAsync(skillStore);
        return {
          resources: all
            .filter((r) => r.uri.startsWith('opentv://skills/'))
            .map((r) => ({
              uri: r.uri,
              name: r.name,
              title: r.title,
              description: r.description,
              mimeType: r.mimeType,
            })),
        };
      },
    }),
    {
      title: 'OpenTV Skill Playbooks',
      description: 'Dynamic OpenTV skill playbooks (SKILL.md) enabled in the local Skill Marketplace.',
      mimeType: 'text/markdown',
    },
    async (uri) => {
      const resolved = await readMcpResourceByUri(uri.toString(), { ...deps, skillStore });
      if (!resolved) {
        throw new Error(`Resource not found or disabled: ${uri.toString()}`);
      }
      return {
        contents: [
          {
            uri: resolved.uri,
            mimeType: resolved.mimeType,
            text: resolved.text,
          },
        ],
      };
    },
  );

  const canvasRes = OPENTV_MCP_RESOURCES.find((r) => r.uri === 'opentv://project/current/canvas');
  if (canvasRes) {
    server.registerResource(
      canvasRes.name,
      canvasRes.uri,
      {
        title: canvasRes.title,
        description: canvasRes.description,
        mimeType: canvasRes.mimeType,
      },
      async () => ({
        contents: [
          {
            uri: canvasRes.uri,
            mimeType: canvasRes.mimeType,
            text: await canvasRes.read(deps),
          },
        ],
      }),
    );
  }

  return server;
}
