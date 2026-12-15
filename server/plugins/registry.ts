import type {
  AspectRatio,
  AssetRef,
  CanvasDocument,
  CanvasNode,
  FeishuApiBase,
  FeishuAuthMode,
  FeishuCheckResult,
  FeishuDocType,
  FeishuPluginPublicConfig,
  FetchedDocumentResult,
  ImportDocumentToProjectInput,
  ImportDocumentToProjectResult,
  PluginCatalogItem,
  PluginId,
  PluginStatus,
  ProjectMetadata,
  StoryEntity,
} from '../../shared/types.ts';
import { emitEvent } from '../events.ts';
import { redactSecrets } from '../mcp/doctor.ts';
import { extractProjectEntities } from '../projects/entities.ts';
import { ProjectStore, sanitizeFilename } from '../projects/store.ts';
import { createWorkflowProviderAdapter, ProviderService } from '../providers/store.ts';
import type { ProviderGatewayLike } from '../workflows/executor.ts';
import { PluginError } from './errors.ts';
import {
  acquireFeishuTenantToken,
  checkFeishuReadiness,
  checkLarkCliStatus,
  downloadFeishuMediaImage,
  fetchFeishuDocument,
  MAX_FEISHU_DOWNLOAD_IMAGES,
  parseFeishuDocInput,
  type FeishuOpenApiCredentials,
  type FeishuPluginDeps,
} from './feishu-doc.ts';
import { prepareMarkdownScript } from './markdown-import.ts';

export interface RegisteredPluginDefinition {
  id: PluginId;
  status: PluginStatus;
  category: 'workspace' | 'document';
  version?: string;
  skillName?: string;
  titleZh: string;
  titleEn: string;
  descZh: string;
  descEn: string;
  capabilities: string[];
}

export interface PluginRegistryOptions {
  store: ProjectStore;
  providers: ProviderService;
  workflowProviders?: ProviderGatewayLike;
  feishuDeps?: FeishuPluginDeps;
  onProjectCreated?: (project: ProjectMetadata) => void;
}

const DEFAULT_PLUGINS: RegisteredPluginDefinition[] = [
  {
    id: 'local-folder-sync',
    status: 'active',
    category: 'workspace',
    version: '1.0.0',
    titleZh: '本地文件夹双向同步 & 项目包',
    titleEn: 'Local Folder Sync & .opentv.zip',
    descZh:
      '挂载任意本地目录并通过 fs.watch 实时双向同步画布 JSON、素材与会话，支持单文件 .opentv.zip 打包迁移。',
    descEn:
      'Mount any local folder with live fs.watch canvas/asset sync and portable .opentv.zip archives.',
    capabilities: ['link-folder', 'fs-watch', 'zip-archive'],
  },
  {
    id: 'feishu-doc-importer',
    status: 'active',
    category: 'document',
    version: '1.1.0',
    skillName: 'feishu',
    titleZh: '飞书',
    titleEn: 'Feishu / Lark',
    descZh:
      '读取飞书云文档、Wiki、多维表格（Base）与电子表格（Sheets）分镜表，支持画布 Agent 对话按需授权与一键导入剧本/分镜节点和角色设定集。',
    descEn:
      'Read Feishu / Lark Docs, Wiki, Bitable (/base/), and Spreadsheets (/sheets/) via local lark-cli or OpenAPI — use directly in Canvas Agent or structured importer.',
    capabilities: ['lark-cli', 'feishu-openapi', 'docx', 'wiki', 'base', 'sheets', 'agent-plugin', 'entity-extract'],
  },
  {
    id: 'web-markdown-importer',
    status: 'active',
    category: 'document',
    version: '1.0.0',
    skillName: 'markdown-script',
    titleZh: 'Markdown 剧本导入',
    titleEn: 'Markdown & Script Importer',
    descZh:
      '零凭据开箱即用：支持直接粘贴 Markdown 剧本、上传本地 .md/.txt 文件或挂载到画布 Agent，自动解析分镜结构与角色设定集。',
    descEn:
      'Zero-config importer for pasted Markdown or local .md/.txt scripts — auto-extracts titles, shot sections, and story entities straight into a canvas.',
    capabilities: ['markdown-paste', 'file-upload', 'shot-parse', 'entity-extract', 'agent-plugin'],
  },
];

function nextImportedNodePosition(canvas: CanvasDocument): { x: number; y: number } {
  if (!canvas.nodes.length) {
    return { x: 120, y: 120 };
  }
  const maxY = canvas.nodes.reduce((acc, node) => Math.max(acc, node.position?.y ?? 0), 0);
  return { x: 120, y: Math.round(maxY + 320) };
}

function buildScriptFilename(title: string, fallback = 'imported-script'): string {
  const cleaned = title
    .replace(/[\x00-\x1f/\\:*?"<>|]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64);
  const stem = cleaned || fallback;
  return sanitizeFilename(`${stem}.md`);
}

function normalizeProjectKind(raw?: string): ProjectMetadata['kind'] {
  if (raw === 'short-drama' || raw === 'comic-drama' || raw === 'video' || raw === 'custom') {
    return raw;
  }
  return 'short-drama';
}

function normalizeAspectRatio(raw?: string): AspectRatio {
  if (
    raw === 'auto' ||
    raw === '9:16' ||
    raw === '16:9' ||
    raw === '1:1' ||
    raw === '4:3' ||
    raw === '3:4'
  ) {
    return raw;
  }
  return '9:16';
}

export class PluginRegistry {
  private readonly store: ProjectStore;
  private readonly providers: ProviderService;
  private readonly workflowProviders: ProviderGatewayLike;
  private readonly feishuDeps: FeishuPluginDeps;
  private readonly onProjectCreated?: (project: ProjectMetadata) => void;
  private readonly plugins = new Map<string, RegisteredPluginDefinition>();

  constructor(options: PluginRegistryOptions) {
    this.store = options.store;
    this.providers = options.providers;
    this.workflowProviders =
      options.workflowProviders ?? createWorkflowProviderAdapter(options.providers);
    this.feishuDeps = options.feishuDeps ?? {};
    this.onProjectCreated = options.onProjectCreated;

    for (const def of DEFAULT_PLUGINS) {
      this.registerPlugin(def);
    }
  }

  registerPlugin(def: RegisteredPluginDefinition): void {
    this.plugins.set(def.id, { ...def, capabilities: [...def.capabilities] });
  }

  getPlugin(id: string): RegisteredPluginDefinition | undefined {
    return this.plugins.get(id);
  }

  private async loadFeishuCredentials(): Promise<FeishuOpenApiCredentials> {
    const env = this.feishuDeps.env ?? process.env;
    const [internal, pub] = await Promise.all([
      this.providers.getFeishuPluginConfigInternal(env),
      this.providers.getFeishuPluginConfigPublic(env),
    ]);
    return {
      appId: internal.appId,
      appSecret: internal.appSecret,
      apiBase: internal.apiBase,
      preferredMode: internal.preferredMode,
      source: internal.source,
      appSecretPreview: pub.appSecretPreview,
    };
  }

  async getFeishuConfigPublic(): Promise<FeishuPluginPublicConfig> {
    const env = this.feishuDeps.env ?? process.env;
    return this.providers.getFeishuPluginConfigPublic(env);
  }

  async updateFeishuConfig(patch: {
    appId?: unknown;
    appSecret?: unknown;
    clearAppSecret?: unknown;
    apiBase?: unknown;
    preferredMode?: unknown;
  }): Promise<FeishuPluginPublicConfig> {
    if (patch.apiBase !== undefined && patch.apiBase !== 'feishu' && patch.apiBase !== 'lark') {
      throw new PluginError(
        'FEISHU_INVALID_CONFIG',
        'Invalid apiBase; expected "feishu" or "lark".',
        400,
      );
    }
    if (
      patch.preferredMode !== undefined &&
      patch.preferredMode !== 'auto' &&
      patch.preferredMode !== 'lark-cli' &&
      patch.preferredMode !== 'openapi'
    ) {
      throw new PluginError(
        'FEISHU_INVALID_CONFIG',
        'Invalid preferredMode; expected "auto", "lark-cli", or "openapi".',
        400,
      );
    }
    if (patch.appId !== undefined && typeof patch.appId !== 'string') {
      throw new PluginError('FEISHU_INVALID_CONFIG', 'appId must be a string.', 400);
    }
    if (patch.appSecret !== undefined && typeof patch.appSecret !== 'string') {
      throw new PluginError('FEISHU_INVALID_CONFIG', 'appSecret must be a string.', 400);
    }
    if (patch.clearAppSecret !== undefined && typeof patch.clearAppSecret !== 'boolean') {
      throw new PluginError('FEISHU_INVALID_CONFIG', 'clearAppSecret must be a boolean.', 400);
    }
    if (typeof patch.appId === 'string') {
      const trimmedId = patch.appId.trim();
      if (trimmedId && !/^[A-Za-z0-9_-]{4,128}$/.test(trimmedId)) {
        throw new PluginError(
          'FEISHU_INVALID_CONFIG',
          'Invalid Feishu App ID format (expected alphanumeric / underscore / hyphen).',
          400,
        );
      }
    }
    const env = this.feishuDeps.env ?? process.env;
    return this.providers.updateFeishuPluginConfig(
      {
        appId: patch.appId as string | undefined,
        appSecret: patch.appSecret as string | undefined,
        clearAppSecret: patch.clearAppSecret as boolean | undefined,
        apiBase: patch.apiBase as FeishuApiBase | undefined,
        preferredMode: patch.preferredMode as FeishuAuthMode | undefined,
      },
      env,
    );
  }

  async checkFeishuStatus(opts: { verifyOpenApi?: boolean } = {}): Promise<FeishuCheckResult> {
    const creds = await this.loadFeishuCredentials();
    return checkFeishuReadiness(creds, opts, this.feishuDeps);
  }

  async listPlugins(opts: { includeFeishuCheck?: boolean } = {}): Promise<PluginCatalogItem[]> {
    const feishuConfig = await this.getFeishuConfigPublic();
    const feishuStatus = opts.includeFeishuCheck
      ? await this.checkFeishuStatus({ verifyOpenApi: false })
      : undefined;

    return [...this.plugins.values()].map((def) => {
      if (def.id === 'feishu-doc-importer') {
        return {
          ...def,
          config: feishuConfig,
          ...(feishuStatus ? { feishuStatus } : {}),
        };
      }
      return { ...def };
    });
  }

  async fetchFeishuDoc(input: {
    docUrl: string;
    mode?: FeishuAuthMode;
  }): Promise<FetchedDocumentResult> {
    if (
      input.mode !== undefined &&
      input.mode !== 'auto' &&
      input.mode !== 'lark-cli' &&
      input.mode !== 'openapi'
    ) {
      throw new PluginError(
        'FEISHU_INVALID_MODE',
        'Invalid Feishu mode; expected "auto", "lark-cli", or "openapi".',
        400,
      );
    }
    const creds = await this.loadFeishuCredentials();
    return fetchFeishuDocument(input.docUrl, creds, { mode: input.mode }, this.feishuDeps);
  }

  async importToProject(
    input: ImportDocumentToProjectInput,
  ): Promise<ImportDocumentToProjectResult> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new PluginError('PLUGIN_INVALID_INPUT', 'Import request must be a JSON object.', 400);
    }
    if (input.source !== 'feishu' && input.source !== 'markdown') {
      throw new PluginError(
        'PLUGIN_INVALID_SOURCE',
        'Invalid import source; expected "feishu" or "markdown".',
        400,
      );
    }
    if (input.target !== 'new-project' && input.target !== 'existing-project') {
      throw new PluginError(
        'PLUGIN_INVALID_TARGET',
        'Invalid import target; expected "new-project" or "existing-project".',
        400,
      );
    }
    for (const [field, value] of [
      ['docUrl', input.docUrl],
      ['title', input.title],
      ['markdown', input.markdown],
      ['filename', input.filename],
      ['projectId', input.projectId],
      ['canvasId', input.canvasId],
      ['projectName', input.projectName],
    ] as const) {
      if (value !== undefined && typeof value !== 'string') {
        throw new PluginError('PLUGIN_INVALID_INPUT', `Field "${field}" must be a string.`, 400);
      }
    }
    if (
      input.feishuMode !== undefined &&
      input.feishuMode !== 'auto' &&
      input.feishuMode !== 'lark-cli' &&
      input.feishuMode !== 'openapi'
    ) {
      throw new PluginError(
        'FEISHU_INVALID_MODE',
        'Invalid feishuMode; expected "auto", "lark-cli", or "openapi".',
        400,
      );
    }
    if (
      input.feishuApiBase !== undefined &&
      input.feishuApiBase !== 'feishu' &&
      input.feishuApiBase !== 'lark'
    ) {
      throw new PluginError(
        'FEISHU_INVALID_CONFIG',
        'Invalid feishuApiBase; expected "feishu" or "lark".',
        400,
      );
    }

    const nodeType: 'script' | 'text' = input.nodeType === 'text' ? 'text' : 'script';
    let fetchedDoc: FetchedDocumentResult | undefined;
    let rawMarkdown = typeof input.markdown === 'string' ? input.markdown : '';
    let docTitle = input.title;
    let docMode: 'lark-cli' | 'openapi' | 'paste' | 'file' =
      input.source === 'markdown' ? (input.inputMode === 'file' ? 'file' : 'paste') : 'lark-cli';
    let docType: FeishuDocType | undefined;
    let docToken: string | undefined;
    let docApiBase: FeishuApiBase | undefined = input.feishuApiBase;
    let imageTokens: string[] = Array.isArray(input.imageTokens)
      ? input.imageTokens.filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
      : [];
    const warnings: string[] = [];

    if (input.source === 'feishu' && !rawMarkdown.trim()) {
      if (!input.docUrl?.trim()) {
        throw new PluginError(
          'FEISHU_MISSING_INPUT',
          'Either docUrl or fetched markdown content is required for Feishu import.',
          400,
        );
      }
      fetchedDoc = await this.fetchFeishuDoc({
        docUrl: input.docUrl,
        mode: input.feishuMode,
      });
      rawMarkdown = fetchedDoc.markdown;
      if (!docTitle?.trim()) docTitle = fetchedDoc.title;
      docMode = fetchedDoc.mode;
      docType = fetchedDoc.docType;
      docToken = fetchedDoc.docToken;
      if (fetchedDoc.apiBase) docApiBase = fetchedDoc.apiBase;
      if (fetchedDoc.imageTokens?.length) {
        imageTokens = fetchedDoc.imageTokens;
      }
      if (fetchedDoc.warnings?.length) {
        warnings.push(...fetchedDoc.warnings);
      }
    } else if (input.source === 'feishu') {
      if (!docApiBase && input.docUrl?.trim()) {
        try {
          const parsedUrl = parseFeishuDocInput(input.docUrl);
          if (parsedUrl.host) docApiBase = parsedUrl.brand;
        } catch {
          // Ignore unparsed URL when pre-fetched markdown is supplied
        }
      }
      if (input.feishuMode === 'openapi') {
        docMode = 'openapi';
      } else if (input.feishuMode === 'lark-cli') {
        docMode = 'lark-cli';
      } else {
        // Resolve auto mode against actual readiness when markdown was pre-fetched
        const readiness = await this.checkFeishuStatus({ verifyOpenApi: false });
        docMode = readiness.recommendedMode === 'openapi' ? 'openapi' : 'lark-cli';
      }
    }

    const prepared = prepareMarkdownScript({
      markdown: rawMarkdown,
      title: docTitle,
      filename: input.filename,
      fallbackTitle: input.source === 'feishu' ? '飞书剧本' : 'Markdown 剧本',
    });
    warnings.push(...prepared.warnings);

    // 1. Resolve or create target project + canvas
    let project: ProjectMetadata;
    let canvas: CanvasDocument;

    if (input.target === 'new-project') {
      const created = await this.store.createProject({
        name: input.projectName?.trim() || prepared.title,
        description: prepared.summary,
        kind: normalizeProjectKind(input.projectKind),
        aspectRatio: normalizeAspectRatio(input.aspectRatio),
        tags: [input.source === 'feishu' ? 'feishu-import' : 'markdown-import'],
      });
      project = created.project;
      canvas = created.canvas;
      this.onProjectCreated?.(project);
    } else {
      const targetProjectId = input.projectId?.trim();
      if (!targetProjectId) {
        throw new PluginError(
          'PLUGIN_MISSING_PROJECT',
          'projectId is required when importing into an existing project.',
          400,
        );
      }
      project = await this.store.getProject(targetProjectId);
      canvas = await this.store.getCanvas(project.id, input.canvasId?.trim() || project.activeCanvasId);
    }

    // 2. Optionally save full Markdown into project assets/scripts/
    let scriptAsset: AssetRef | undefined;
    if (input.saveScriptAsset !== false) {
      const savedScript = await this.store.saveAssetBuffer(project.id, {
        buffer: Buffer.from(prepared.markdown, 'utf8'),
        filename: buildScriptFilename(prepared.title),
        kind: 'script',
        category: 'script',
        mimeType: 'text/markdown; charset=utf-8',
        canvasId: canvas.id,
        source: 'uploaded',
      });
      scriptAsset = savedScript;
    }

    // 3. Optionally download Feishu images into project assets/images/
    const downloadedAssets: AssetRef[] = [];
    if (input.downloadImages && input.source === 'feishu' && imageTokens.length > 0) {
      const creds = await this.loadFeishuCredentials();
      const mediaMode: 'lark-cli' | 'openapi' =
        docMode === 'openapi' ? 'openapi' : 'lark-cli';
      const effectiveApiBase: FeishuApiBase = docApiBase ?? creds.apiBase;
      let sharedTenantToken: string | undefined;

      if (mediaMode === 'openapi' && creds.appId && creds.appSecret) {
        try {
          sharedTenantToken = await acquireFeishuTenantToken(
            { appId: creds.appId, appSecret: creds.appSecret, apiBase: effectiveApiBase },
            this.feishuDeps,
          );
        } catch (error) {
          const safeMsg = redactSecrets(
            error instanceof Error ? error.message : String(error),
            { ...process.env, FEISHU_APP_SECRET: creds.appSecret },
          );
          warnings.push(`Skipped Feishu image download: ${safeMsg}`);
        }
      }

      if (mediaMode === 'lark-cli' || sharedTenantToken) {
        let cliIdentity: 'user' | 'bot' | undefined;
        if (mediaMode === 'lark-cli') {
          const cliStatus = await checkLarkCliStatus(this.feishuDeps);
          if (cliStatus.identity === 'user' || cliStatus.identity === 'bot') {
            cliIdentity = cliStatus.identity;
          }
        }
        const tokensToFetch = imageTokens.slice(0, MAX_FEISHU_DOWNLOAD_IMAGES);
        for (let i = 0; i < tokensToFetch.length; i += 1) {
          const token = tokensToFetch[i];
          try {
            const media = await downloadFeishuMediaImage(
              token,
              mediaMode,
              creds,
              this.feishuDeps,
              {
                apiBase: effectiveApiBase,
                tenantToken: sharedTenantToken,
                asIdentity: cliIdentity,
              },
            );
            const savedImg = await this.store.saveAssetBuffer(project.id, {
              buffer: media.buffer,
              filename: sanitizeFilename(`feishu-img-${i + 1}-${token.slice(0, 8)}${media.ext}`),
              kind: 'image',
              category: 'image',
              role: 'reference',
              mimeType: media.mimeType,
              canvasId: canvas.id,
              source: 'uploaded',
            });
            downloadedAssets.push(savedImg);
          } catch (error) {
            const safeMsg = redactSecrets(
              error instanceof Error ? error.message : String(error),
              {
                ...process.env,
                FEISHU_APP_SECRET: creds.appSecret,
                FEISHU_TENANT_TOKEN: sharedTenantToken,
              },
            );
            warnings.push(`Skipped Feishu image #${i + 1}: ${safeMsg}`);
          }
        }
      }
    }

    // 4. Create script or text node on canvas (populate prompt only so TextNode doesn't double-render
    //    and subsequent user edits to prompt aren't shadowed by a stale outputText).
    const nodePosition = nextImportedNodePosition(canvas);
    const labelPrefix = nodeType === 'script' ? '剧本' : '文本';
    const nodeLabel = `${labelPrefix} · ${prepared.title}`.slice(0, 64);

    const added = await this.store.addNode(project.id, canvas.id, {
      type: nodeType,
      position: nodePosition,
      data: {
        label: nodeLabel,
        prompt: prepared.nodePrompt,
        aspectRatio: project.aspectRatio,
        ...(nodeType === 'script' && prepared.shots.length > 0
          ? { scriptShots: prepared.shots }
          : {}),
        ...(downloadedAssets.length > 0 ? { inputAssets: downloadedAssets.slice(0, 4) } : {}),
      },
    });
    let createdNode: CanvasNode = added.node;
    canvas = added.canvas;
    project = await this.store.getProject(project.id);

    // 5. Optionally extract story entities (characters / scenes / props)
    let entities: StoryEntity[] = project.entities ?? [];
    let createdCharacterNodes: CanvasNode[] = [];
    if (input.extractEntities) {
      const extracted = await extractProjectEntities(
        this.store,
        this.workflowProviders,
        project.id,
        {
          text: prepared.markdown.slice(0, 24_000),
          canvasId: canvas.id,
          createCharacterNodes: input.createCharacterNodes ?? true,
          createMaterialPresets: true,
        },
      );
      entities = extracted.entities;
      project = extracted.project;
      if (extracted.canvas) canvas = extracted.canvas;
      createdCharacterNodes = extracted.createdNodes;
    }

    // Refresh createdNode ref from final canvas
    createdNode = canvas.nodes.find((n) => n.id === createdNode.id) ?? createdNode;

    emitEvent({
      type: 'project:updated',
      projectId: project.id,
      payload: { project },
    });
    emitEvent({
      type: 'canvas:updated',
      projectId: project.id,
      canvasId: canvas.id,
      payload: { canvas },
    });
    if (scriptAsset || downloadedAssets.length > 0) {
      emitEvent({
        type: 'assets:updated',
        projectId: project.id,
        payload: { projectId: project.id },
      });
    }

    return {
      project,
      canvas,
      node: createdNode,
      ...(scriptAsset ? { scriptAsset } : {}),
      downloadedAssets,
      entities,
      createdCharacterNodes,
      document: {
        source: input.source,
        mode: docMode,
        title: prepared.title,
        ...(docType ? { docType } : {}),
        ...(docToken ? { docToken } : {}),
        charCount: prepared.charCount,
        lineCount: prepared.lineCount,
        shotCount: nodeType === 'script' ? prepared.shots.length : 0,
        warnings,
      },
    };
  }
}
