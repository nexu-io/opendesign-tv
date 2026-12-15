import { createAdaptorServer } from '@hono/node-server';
import { randomUUID } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { agentRoutes } from './agent-models/routes.ts';
import { createAgentService } from './agent-models/service.ts';
import { mcpArgs, REPO_ROOT } from './paths.ts';
import { Hono } from 'hono';
import JSZip from 'jszip';
import type {
  AspectRatio,
  AssetCategory,
  AssetKind,
  AssetRef,
  AssetRole,
  CanvasDocument,
  FeishuAuthMode,
  ImportDocumentToProjectInput,
  LocalAgentInfo,
  MaterialCategory,
  ModelModality,
  ProjectMetadata,
  ProviderConfig,
  UserSettingsConfig,
  WorkflowTemplate,
} from '../shared/types.ts';
import {
  clearAgentDiscoveryCache,
  deleteCustomAgent,
  discoverLocalAgents,
  saveCustomAgent,
} from './agents/discovery.ts';
import { AgentRuntime } from './agents/runtime.ts';
import { emitEvent, eventBus } from './events.ts';
import { checkHttpMcpEndpoint, checkStdioMcpTransport } from './mcp/doctor.ts';
import { McpSetupError, resolveExternalNodeRuntime, setupMcpHost } from './mcp/hosts.ts';
import { getClientConfigs, handleMcpHttp } from './mcp/http.ts';
import {
  clearRuntimeStateIfOwned,
  DEFAULT_OPENTV_PORT,
  resolveRuntimeStatePath,
  writeRuntimeState,
} from './mcp/runtime-state.ts';
import {
  buildSrtFromCues,
  buildSrtFromShots,
  ffmpegMedia,
  getMediaToolStatus,
  type SubtitleCue,
} from './media/ffmpeg.ts';
import { PluginError } from './plugins/errors.ts';
import type { FeishuPluginDeps } from './plugins/feishu-doc.ts';
import { PluginRegistry } from './plugins/registry.ts';
import {
  buildScultaAsset,
  getScultaStatus,
  renderScultaGlbView,
  SCULTA_PRESETS,
} from './media/sculta.ts';
import { isSafeRelativeAssetPath } from '../shared/asset-urls.ts';
import { storedAsset } from './projects/asset-paths.ts';
import { computeUsageAnalytics } from './projects/analytics.ts';
import { exportProjectZip, importProjectZip } from './projects/archive.ts';
import { extractProjectEntities } from './projects/entities.ts';
import {
  CanvasRevisionConflictError,
  inferAssetKindFromFilename,
  mimeTypeFromFilename,
  ProjectStore,
} from './projects/store.ts';
import { ProjectSchemaError } from './projects/schema.ts';
import { TemplateStore } from './projects/templates.ts';
import { ProjectWatcher } from './projects/watcher.ts';
import {
  DEFAULT_LOCAL_H3_URL,
  getLocalH3LaunchStatus,
  launchLocalH3StartScript,
  runLocalH3Doctor,
} from './providers/local-video.ts';
import {
  createWorkflowProviderAdapter,
  getProviderService,
  loadLocalEnvOnce,
  ProviderService,
} from './providers/store.ts';
import { getCachedAccountUserId } from './providers/opendesign.ts';
import {
  extractRequestTrackingContext,
  OpenTvTracker,
  type OpenTvTrackerOptions,
} from './tracking.ts';
import { injectTrackingRuntimeConfigIntoHtml } from '../shared/tracking-config.ts';
import { WorkflowExecutor } from './workflows/executor.ts';

const __filename = fileURLToPath(import.meta.url);

const STATIC_MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
};

export interface ServerOptions {
  port?: number;
  host?: string;
  projectsDir?: string;
  templatesPath?: string;
  configPath?: string;
  webDistDir?: string;
  enableWatcher?: boolean;
  writeRuntimeState?: boolean;
  runtimeStatePath?: string;
  tracking?: OpenTvTrackerOptions;
  feishuDeps?: FeishuPluginDeps;
}

export interface OpenTvServerHandle {
  app: Hono;
  server: ReturnType<typeof createAdaptorServer>;
  port: number;
  host: string;
  url: string;
  store: ProjectStore;
  templateStore: TemplateStore;
  providers: ProviderService;
  pluginRegistry: PluginRegistry;
  executor: WorkflowExecutor;
  agentRuntime: AgentRuntime;
  watcher: ProjectWatcher;
  tracker: OpenTvTracker;
  listen: (port?: number, host?: string) => Promise<{ port: number; url: string }>;
  close: () => Promise<void>;
}

function resolveRequestOrigin(req: Request, fallbackUrl: string): string {
  const host = req.headers.get('host');
  if (host) {
    const proto = req.headers.get('x-forwarded-proto') || 'http';
    return `${proto}://${host}`;
  }
  return fallbackUrl;
}

function validateLoopbackMcpEndpoint(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new McpSetupError('MCP_ENDPOINT_INVALID', `Invalid MCP endpoint URL: ${rawUrl}`, 400);
  }
  const allowedHosts = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
  if (
    parsed.protocol !== 'http:' ||
    !allowedHosts.has(parsed.hostname.toLowerCase()) ||
    parsed.pathname !== '/mcp' ||
    parsed.search ||
    parsed.hash
  ) {
    throw new McpSetupError(
      'MCP_ENDPOINT_INVALID',
      'Only loopback http://127.0.0.1:<port>/mcp or http://localhost:<port>/mcp endpoints are allowed.',
      400,
    );
  }
  return parsed.toString();
}

function isJsonRequest(req: Request): boolean {
  const ct = req.headers.get('content-type') || '';
  return ct.toLowerCase().includes('application/json');
}

function dimensionsForAspectRatio(aspectRatio: AspectRatio | undefined): {
  width: number;
  height: number;
} {
  switch (aspectRatio) {
    case '16:9':
      return { width: 1280, height: 720 };
    case '1:1':
      return { width: 1080, height: 1080 };
    case '4:3':
      return { width: 1440, height: 1080 };
    case '3:4':
      return { width: 1080, height: 1440 };
    case '9:16':
    case 'auto':
    default:
      return { width: 1080, height: 1920 };
  }
}

export async function createServer(
  options: ServerOptions = {},
): Promise<OpenTvServerHandle> {
  loadLocalEnvOnce(REPO_ROOT);

  const host = options.host ?? '127.0.0.1';
  const configuredPort =
    options.port ?? Number(process.env.OPENTV_PORT || process.env.PORT || DEFAULT_OPENTV_PORT);
  const webDistDir = path.resolve(
    options.webDistDir ?? path.join(REPO_ROOT, 'web', 'dist'),
  );

  const store = new ProjectStore(options.projectsDir);
  await store.ensureRoot();
  const templateStore = new TemplateStore(options.templatesPath);

  const watcher = new ProjectWatcher(250);
  store.onWrite = (projectId: string) => {
    watcher.markInternalWrite(projectId);
  };
  if (options.enableWatcher !== false) {
    await watcher.syncProjects(store).catch(() => undefined);
  }

  const providers = options.configPath
    ? new ProviderService(options.configPath)
    : getProviderService();

  const tracker = new OpenTvTracker({
    configFilePath: providers.configPath,
    configDir: path.dirname(providers.configPath),
    getUserId: getCachedAccountUserId,
    ...options.tracking,
  });

  const executor = new WorkflowExecutor(
    store,
    createWorkflowProviderAdapter(providers),
  );

  const pluginRegistry = new PluginRegistry({
    store,
    providers,
    feishuDeps: options.feishuDeps,
    onProjectCreated: (project) => {
      if (options.enableWatcher !== false) {
        watcher.watchProject(project);
      }
    },
  });

  let currentBaseUrl = `http://${host}:${configuredPort || DEFAULT_OPENTV_PORT}`;
  const shouldWriteRuntimeState =
    options.writeRuntimeState ?? process.env.OPENTV_WRITE_RUNTIME_STATE === '1';
  const runtimeStatePath = options.runtimeStatePath ?? resolveRuntimeStatePath();
  const agentRuntime = new AgentRuntime({
    projectStore: store,
    providers,
    executor,
    templateStore,
    pluginRegistry,
    mcpUrl: `${currentBaseUrl}/mcp`,
  });

  const app = new Hono();
  const agentModels = createAgentService();
  await agentModels.recover().catch(() => console.warn('Agent configuration recovery pending'));
  app.route('/api/agent-models', agentRoutes(agentModels));

  // Global error handler
  app.onError((err, c) => {
    if (err instanceof ProjectSchemaError) {
      return c.json({ error: err.message }, 400);
    }
    if (err instanceof CanvasRevisionConflictError) {
      return c.json(
        {
          error: err.message,
          code: err.code,
          expectedRevision: err.expectedRevision,
          currentRevision: err.currentRevision,
        },
        409,
      );
    }
    if (err instanceof McpSetupError) {
      return c.json(
        {
          error: err.message,
          code: err.code,
        },
        err.statusCode as 400 | 409,
      );
    }
    if (err instanceof PluginError) {
      return c.json(
        {
          error: err.message,
          code: err.code,
        },
        err.statusCode as 400 | 401 | 403 | 404 | 413 | 415 | 422 | 502 | 504,
      );
    }
    const message = err instanceof Error ? err.message : String(err);
    const status = message.includes('not found') || message.includes('Not found')
      ? 404
      : message.includes('Unsafe') || message.includes('Invalid') || message.includes('Cannot')
        ? 400
        : 500;
    return c.json({ error: message }, status);
  });

  // ==================== HEALTH & SSE ====================

  app.get('/api/health', async (c) => {
    const media = await getMediaToolStatus();
    return c.json({
      ok: true,
      version: '0.1.0',
      projectsDir: store.projectsRoot,
      ...media,
    });
  });

  app.get('/api/tracking/config', (c) => {
    return c.json(tracker.getBrowserRuntimeConfig(), 200, {
      'Cache-Control': 'no-store',
    });
  });

  app.get('/api/events', (c) => {
    const encoder = new TextEncoder();
    let unsubscribe: (() => void) | null = null;
    let heartbeat: ReturnType<typeof setInterval> | null = null;
    let closed = false;

    const cleanup = () => {
      if (closed) return;
      closed = true;
      if (heartbeat) {
        clearInterval(heartbeat);
        heartbeat = null;
      }
      if (unsubscribe) {
        unsubscribe();
        unsubscribe = null;
      }
    };

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const sendEvent = (evt: { type: string; [key: string]: unknown }) => {
          if (closed) return;
          const chunk = `event: ${evt.type}\ndata: ${JSON.stringify(evt)}\n\n`;
          controller.enqueue(encoder.encode(chunk));
        };

        sendEvent({
          type: 'connected',
          timestamp: new Date().toISOString(),
          payload: { ok: true },
        });

        unsubscribe = eventBus.subscribe((evt) => {
          try {
            sendEvent(evt as unknown as { type: string; [key: string]: unknown });
          } catch {
            cleanup();
          }
        });

        heartbeat = setInterval(() => {
          try {
            controller.enqueue(encoder.encode(': ping\n\n'));
          } catch {
            cleanup();
          }
        }, 15_000);

        c.req.raw.signal?.addEventListener(
          'abort',
          () => {
            cleanup();
            try {
              controller.close();
            } catch {
              // Stream already closed
            }
          },
          { once: true },
        );
      },
      cancel() {
        cleanup();
      },
    });

    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      },
    });
  });

  // ==================== PROJECTS ====================

  app.get('/api/projects', async (c) => {
    const warnings = new Set<string>();
    const projects = await store.listProjects((message) => warnings.add(message));
    return c.json({ projects, warnings: warnings.size ? [...warnings] : undefined });
  });

  app.post('/api/projects', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      id?: string;
      name?: string;
      kind?: ProjectMetadata['kind'];
      aspectRatio?: AspectRatio;
      description?: string;
      rootDir?: string;
      initialPrompt?: string;
      tags?: string[];
    };

    const result = body.rootDir?.trim()
      ? await store.linkFolder(body.rootDir.trim(), {
          name: body.name,
          kind: body.kind,
          aspectRatio: body.aspectRatio,
        })
      : await store.createProject({
          id: body.id,
          name: body.name || '未命名创作项目',
          kind: body.kind,
          aspectRatio: body.aspectRatio,
          description: body.description,
          tags: body.tags,
        });

    if (body.initialPrompt?.trim() && result.canvas.nodes.length === 0) {
      const updated = await store.addNode(result.project.id, result.canvas.id, {
        type: 'director',
        position: { x: 140, y: 140 },
        data: {
          label: 'AI 导演台',
          prompt: body.initialPrompt.trim(),
          aspectRatio: result.project.aspectRatio,
        },
      });
      result.canvas = updated.canvas;
    }

    if (options.enableWatcher !== false) {
      watcher.watchProject(result.project);
    }

    emitEvent({
      type: 'project:updated',
      projectId: result.project.id,
      payload: { project: result.project },
    });

    tracker.trackWorkCreated({
      source: body.rootDir?.trim() ? 'link_folder' : 'blank',
      kind: result.project.kind,
      aspectRatio: result.project.aspectRatio,
      ctx: extractRequestTrackingContext(c.req.raw),
    });

    return c.json(result, 201);
  });

  app.post('/api/projects/link', async (c) => {
    const body = (await c.req.json()) as {
      rootDir: string;
      name?: string;
      kind?: ProjectMetadata['kind'];
      aspectRatio?: AspectRatio;
    };
    if (!body?.rootDir?.trim()) {
      return c.json({ error: 'rootDir is required' }, 400);
    }
    const result = await store.linkFolder(body.rootDir.trim(), {
      name: body.name,
      kind: body.kind,
      aspectRatio: body.aspectRatio,
    });
    if (options.enableWatcher !== false) {
      watcher.watchProject(result.project);
    }
    emitEvent({
      type: 'project:updated',
      projectId: result.project.id,
      payload: { project: result.project },
    });
    tracker.trackWorkCreated({
      source: 'link_folder',
      kind: result.project.kind,
      aspectRatio: result.project.aspectRatio,
      ctx: extractRequestTrackingContext(c.req.raw),
    });
    return c.json(result, 201);
  });

  app.post('/api/projects/import', async (c) => {
    const contentType = c.req.header('content-type') || '';
    let buffer: Buffer;
    let customName: string | undefined;

    if (contentType.includes('multipart/form-data')) {
      const form = await c.req.formData();
      const fileEntry = form.get('file');
      if (!fileEntry || typeof fileEntry === 'string') {
        return c.json({ error: 'Missing ZIP file field "file"' }, 400);
      }
      buffer = Buffer.from(await fileEntry.arrayBuffer());
      const nameEntry = form.get('name');
      if (typeof nameEntry === 'string' && nameEntry.trim()) {
        customName = nameEntry.trim();
      }
    } else {
      buffer = Buffer.from(await c.req.arrayBuffer());
      customName = c.req.query('name') || undefined;
    }

    const result = await importProjectZip(store, buffer, { name: customName });
    if (options.enableWatcher !== false) {
      watcher.watchProject(result.project);
    }
    emitEvent({
      type: 'project:updated',
      projectId: result.project.id,
      payload: { project: result.project },
    });
    tracker.trackWorkCreated({
      source: 'import_zip',
      kind: result.project.kind,
      aspectRatio: result.project.aspectRatio,
      ctx: extractRequestTrackingContext(c.req.raw),
    });
    return c.json(result, 201);
  });

  app.get('/api/projects/:id', async (c) => {
    const projectId = c.req.param('id');
    const project = await store.getProject(projectId);
    await store.readAssetIndex(project.rootDir);
    const canvasRefs = await store.listCanvases(projectId);
    const canvases: CanvasDocument[] = [];
    for (const ref of canvasRefs) {
      const doc = await store.getCanvas(projectId, ref.id).catch((error) => {
        if (error instanceof ProjectSchemaError) throw error;
        return null;
      });
      if (doc) canvases.push(doc);
    }
    const activeCanvas =
      canvases.find((cv) => cv.id === project.activeCanvasId) ?? canvases[0];
    return c.json({ project, canvases, activeCanvas });
  });

  const handleProjectUpdate = async (c: { req: { param: (k: string) => string; json: () => Promise<unknown> }; json: (d: unknown) => Response }) => {
    const projectId = c.req.param('id');
    const patch = (await c.req.json()) as Partial<
      Pick<
        ProjectMetadata,
        'name' | 'description' | 'kind' | 'aspectRatio' | 'activeCanvasId' | 'coverAssetPath' | 'entities' | 'tags'
      >
    >;
    const project = await store.updateProject(projectId, patch);
    emitEvent({
      type: 'project:updated',
      projectId: project.id,
      payload: { project },
    });
    return c.json({ project });
  };

  app.patch('/api/projects/:id', handleProjectUpdate);
  app.put('/api/projects/:id', handleProjectUpdate);

  app.post('/api/projects/:id/extract-entities', async (c) => {
    const projectId = c.req.param('id');
    const body = (await c.req.json().catch(() => ({}))) as {
      text?: string;
      canvasId?: string;
      createCharacterNodes?: boolean;
      createMaterialPresets?: boolean;
      model?: string;
    };
    const result = await extractProjectEntities(
      store,
      createWorkflowProviderAdapter(providers),
      projectId,
      {
        text: body.text,
        canvasId: body.canvasId,
        createCharacterNodes: body.createCharacterNodes,
        createMaterialPresets: body.createMaterialPresets,
        model: body.model,
      },
    );
    return c.json(result);
  });

  app.delete('/api/projects/:id', async (c) => {
    const projectId = c.req.param('id');
    const deleteFiles = c.req.query('deleteFiles') === 'true';
    watcher.unwatchProject(projectId);
    await store.deleteProject(projectId, { deleteFiles });
    emitEvent({
      type: 'project:updated',
      projectId,
      payload: { deleted: true },
    });
    return c.json({ ok: true });
  });

  app.get('/api/projects/:id/export', async (c) => {
    const projectId = c.req.param('id');
    const startedAt = Date.now();
    const ctx = extractRequestTrackingContext(c.req.raw);
    try {
      const { buffer, filename } = await exportProjectZip(store, projectId);
      tracker.trackExportFinished({
        exportKind: 'project_zip',
        durationMs: Date.now() - startedAt,
        outcome: 'success',
        ctx,
      });
      return new Response(new Uint8Array(buffer), {
        status: 200,
        headers: {
          'Content-Type': 'application/zip',
          'Content-Disposition': `attachment; filename="${encodeURIComponent(filename)}"`,
          'Content-Length': String(buffer.length),
        },
      });
    } catch (error) {
      tracker.trackExportFinished({
        exportKind: 'project_zip',
        durationMs: Date.now() - startedAt,
        outcome: 'failure',
        error,
        ctx,
      });
      throw error;
    }
  });

  // ==================== CANVASES ====================

  app.get('/api/projects/:id/canvases', async (c) => {
    const projectId = c.req.param('id');
    const refs = await store.listCanvases(projectId);
    const canvases: CanvasDocument[] = [];
    for (const ref of refs) {
      const doc = await store.getCanvas(projectId, ref.id).catch((error) => {
        if (error instanceof ProjectSchemaError) throw error;
        return null;
      });
      if (doc) canvases.push(doc);
    }
    return c.json({ canvases });
  });

  app.post('/api/projects/:id/canvases', async (c) => {
    const projectId = c.req.param('id');
    const body = (await c.req.json().catch(() => ({}))) as {
      name?: string;
      duplicateFromCanvasId?: string;
      nodes?: CanvasDocument['nodes'];
      edges?: CanvasDocument['edges'];
    };
    const canvas = body.duplicateFromCanvasId
      ? await store.duplicateCanvas(projectId, body.duplicateFromCanvasId, body.name)
      : await store.createCanvas(projectId, {
          name: body.name,
          nodes: body.nodes,
          edges: body.edges,
        });

    const project = await store.getProject(projectId);
    emitEvent({
      type: 'project:updated',
      projectId,
      payload: { project },
    });
    emitEvent({
      type: 'canvas:updated',
      projectId,
      canvasId: canvas.id,
      payload: { canvas },
    });
    return c.json({ canvas }, 201);
  });

  app.get('/api/projects/:id/canvases/:cid', async (c) => {
    const projectId = c.req.param('id');
    const canvasId = c.req.param('cid');
    const canvas = await store.getCanvas(projectId, canvasId);
    return c.json({ canvas });
  });

  app.put('/api/projects/:id/canvases/:cid', async (c) => {
    const projectId = c.req.param('id');
    const canvasId = c.req.param('cid');
    const body = (await c.req.json()) as Partial<
      Pick<CanvasDocument, 'name' | 'nodes' | 'edges' | 'viewport' | 'consistencyLock'>
    > & { expectedRevision?: string };
    const headerRevision = c.req
      .header('if-match')
      ?.trim()
      .replace(/^W\//i, '')
      .replace(/^"|"$/g, '')
      .trim();
    const expectedRevision = body.expectedRevision?.trim() || headerRevision || undefined;
    const canvas = await store.updateCanvas(
      projectId,
      canvasId,
      {
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.nodes !== undefined ? { nodes: body.nodes } : {}),
        ...(body.edges !== undefined ? { edges: body.edges } : {}),
        ...(body.viewport !== undefined ? { viewport: body.viewport } : {}),
        ...(body.consistencyLock !== undefined
          ? { consistencyLock: body.consistencyLock }
          : {}),
      },
      expectedRevision ? { expectedRevision } : undefined,
    );
    emitEvent({
      type: 'canvas:updated',
      projectId,
      canvasId,
      payload: { canvas },
    });
    return c.json({ canvas });
  });

  app.post('/api/projects/:id/canvases/:cid/duplicate', async (c) => {
    const projectId = c.req.param('id');
    const canvasId = c.req.param('cid');
    const body = (await c.req.json().catch(() => ({}))) as { name?: string };
    const canvas = await store.duplicateCanvas(projectId, canvasId, body.name);
    emitEvent({
      type: 'canvas:updated',
      projectId,
      canvasId: canvas.id,
      payload: { canvas },
    });
    return c.json({ canvas }, 201);
  });

  app.delete('/api/projects/:id/canvases/:cid', async (c) => {
    const projectId = c.req.param('id');
    const canvasId = c.req.param('cid');
    const result = await store.deleteCanvas(projectId, canvasId);
    const project = await store.getProject(projectId);
    emitEvent({
      type: 'project:updated',
      projectId,
      payload: { project },
    });
    return c.json({ ok: true, activeCanvasId: result.activeCanvasId });
  });

  // ==================== ASSETS ====================

  app.get('/api/assets', async (c) => {
    const kind = (c.req.query('kind') as AssetKind | undefined) || undefined;
    const category =
      (c.req.query('category') as AssetCategory | undefined) || undefined;
    const assets = await store.listAssets(undefined, { kind, category });
    return c.json({ assets });
  });

  app.get('/api/projects/:id/assets', async (c) => {
    const projectId = c.req.param('id');
    const kind = (c.req.query('kind') as AssetKind | undefined) || undefined;
    const category =
      (c.req.query('category') as AssetCategory | undefined) || undefined;
    const assets = await store.listAssets(projectId, { kind, category });
    return c.json({ assets });
  });

  app.post('/api/projects/:id/assets/copy', async (c) => {
    const projectId = c.req.param('id');
    const { sourceProjectId, relativePath } = await c.req.json<{ sourceProjectId: string; relativePath: string }>();
    if (typeof sourceProjectId !== 'string' || !sourceProjectId || !isSafeRelativeAssetPath(relativePath)) {
      return c.json({ error: 'A source project and a relative asset path are required' }, 400);
    }
    const source = (await store.listProjectAssets(sourceProjectId))
      .find((item) => item.relativePath === relativePath);
    if (!source) return c.json({ error: 'Source asset not found' }, 404);
    const file = await store.resolveAssetAbsolutePath(sourceProjectId, relativePath);
    const asset = await store.importAssetFile(projectId, file, {
      filename: source.name,
      kind: source.kind,
      category: source.category,
      role: source.role,
      mimeType: source.mimeType,
      width: source.width,
      height: source.height,
      durationSec: source.durationSec,
      model: source.model,
      prompt: source.prompt,
    });
    emitEvent({ type: 'assets:updated', projectId, payload: { asset } });
    return c.json({ asset }, 201);
  });

  app.post('/api/projects/:id/assets', async (c) => {
    const projectId = c.req.param('id');
    const contentType = c.req.header('content-type') || '';

    let buffer: Buffer;
    let filename = `upload-${Date.now()}.bin`;
    let kind: AssetKind | undefined;
    let category: AssetCategory | undefined;
    let role: AssetRole | undefined;
    let mimeType: string | undefined;
    let canvasId: string | undefined;
    let nodeId: string | undefined;

    if (contentType.includes('multipart/form-data')) {
      const form = await c.req.formData();
      const fileEntry = form.get('file');
      if (!fileEntry || typeof fileEntry === 'string') {
        return c.json({ error: 'Missing file in multipart form data' }, 400);
      }
      filename = fileEntry.name || filename;
      mimeType = fileEntry.type || undefined;
      buffer = Buffer.from(await fileEntry.arrayBuffer());
      const cat = form.get('category');
      const rl = form.get('role');
      const kd = form.get('kind');
      const cid = form.get('canvasId');
      const nid = form.get('nodeId');
      if (typeof cat === 'string' && cat) category = cat as AssetCategory;
      if (typeof rl === 'string' && rl) role = rl as AssetRole;
      if (typeof kd === 'string' && kd) kind = kd as AssetKind;
      if (typeof cid === 'string' && cid) canvasId = cid;
      if (typeof nid === 'string' && nid) nodeId = nid;
    } else if (contentType.includes('application/json')) {
      const body = (await c.req.json()) as {
        filename?: string;
        name?: string;
        dataBase64?: string;
        contentBase64?: string;
        base64?: string;
        kind?: AssetKind;
        category?: AssetCategory;
        role?: AssetRole;
        mimeType?: string;
        canvasId?: string;
        nodeId?: string;
      };
      filename = body.filename || body.name || filename;
      const b64Raw = body.dataBase64 || body.contentBase64 || body.base64 || '';
      if (!b64Raw) {
        return c.json({ error: 'Missing dataBase64 in JSON upload' }, 400);
      }
      const dataUriMatch = b64Raw.match(/^data:([^;]+);base64,(.+)$/);
      if (dataUriMatch) {
        mimeType = body.mimeType ?? dataUriMatch[1];
        buffer = Buffer.from(dataUriMatch[2], 'base64');
      } else {
        mimeType = body.mimeType;
        buffer = Buffer.from(b64Raw, 'base64');
      }
      kind = body.kind;
      category = body.category;
      role = body.role;
      canvasId = body.canvasId;
      nodeId = body.nodeId;
    } else {
      filename = c.req.query('filename') || filename;
      mimeType = contentType || undefined;
      buffer = Buffer.from(await c.req.arrayBuffer());
    }

    const asset = await store.saveAssetBuffer(projectId, {
      buffer,
      filename,
      kind: kind ?? inferAssetKindFromFilename(filename),
      category,
      role,
      mimeType,
      canvasId,
      nodeId,
      source: 'uploaded',
    });

    emitEvent({
      type: 'assets:updated',
      projectId,
      canvasId,
      payload: { asset },
    });

    return c.json({ asset }, 201);
  });

  app.delete('/api/projects/:id/assets', async (c) => {
    const projectId = c.req.param('id');
    const relPath = c.req.query('path') || '';
    if (!relPath) {
      return c.json({ error: 'Query param "path" is required' }, 400);
    }
    await store.deleteAsset(projectId, relPath);
    emitEvent({
      type: 'assets:updated',
      projectId,
      payload: { deletedPath: relPath },
    });
    return c.json({ ok: true });
  });

  app.get('/api/projects/:id/assets/file', async (c) => {
    const projectId = c.req.param('id');
    const relPath = c.req.query('path') || '';
    if (!relPath) {
      return c.json({ error: 'Query param "path" is required' }, 400);
    }

    let absPath: string;
    try {
      absPath = await store.resolveAssetAbsolutePath(projectId, relPath);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Forbidden path' },
        403,
      );
    }

    if (!existsSync(absPath)) {
      return c.json({ error: 'Asset file not found' }, 404);
    }

    const info = await stat(absPath);
    if (!info.isFile()) {
      return c.json({ error: 'Not a regular file' }, 404);
    }

    const fileSize = info.size;
    const contentType = mimeTypeFromFilename(absPath);
    const rangeHeader = c.req.header('range');

    if (rangeHeader && rangeHeader.startsWith('bytes=')) {
      const [startRaw, endRaw] = rangeHeader.replace('bytes=', '').split('-');
      let start = startRaw ? Number.parseInt(startRaw, 10) : 0;
      let end = endRaw ? Number.parseInt(endRaw, 10) : fileSize - 1;

      if (Number.isNaN(start) && !Number.isNaN(end)) {
        // suffix-byte-range-spec: bytes=-500
        start = Math.max(0, fileSize - end);
        end = fileSize - 1;
      }
      if (
        Number.isNaN(start) ||
        Number.isNaN(end) ||
        start < 0 ||
        start >= fileSize ||
        end < start
      ) {
        return new Response(null, {
          status: 416,
          headers: { 'Content-Range': `bytes */${fileSize}` },
        });
      }
      end = Math.min(end, fileSize - 1);
      const chunkSize = end - start + 1;
      const nodeStream = createReadStream(absPath, { start, end });
      const webStream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;
      return new Response(webStream, {
        status: 206,
        headers: {
          'Content-Type': contentType,
          'Content-Range': `bytes ${start}-${end}/${fileSize}`,
          'Content-Length': String(chunkSize),
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'no-cache',
        },
      });
    }

    const nodeStream = createReadStream(absPath);
    const webStream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;
    return new Response(webStream, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Content-Length': String(fileSize),
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-cache',
      },
    });
  });

  // ==================== WORKFLOWS, STITCHING & JOBS ====================

  app.post('/api/projects/:id/canvases/:cid/nodes/:nid/run', async (c) => {
    const projectId = c.req.param('id');
    const canvasId = c.req.param('cid');
    const nodeId = c.req.param('nid');
    const overrides = (await c.req.json().catch(() => ({}))) as Record<
      string,
      unknown
    >;
    const startedAt = Date.now();
    const ctx = extractRequestTrackingContext(c.req.raw);

    try {
      const result = await executor.runNode(projectId, canvasId, nodeId, {
        overrides: Object.keys(overrides).length > 0 ? overrides : undefined,
      });
      const outcome =
        result.job.status === 'cancelled'
          ? 'cancelled'
          : result.job.status === 'error'
            ? 'failure'
            : 'success';
      tracker.trackGenerationFinished({
        nodeType: result.node.type,
        model: result.node.data.model,
        durationMs: Date.now() - startedAt,
        estimatedCostUsd: result.node.data.lastCostUsd ?? result.job.totalCostUsd,
        outcome,
        ...(outcome !== 'success' && result.job.error ? { error: result.job.error } : {}),
        ctx,
      });
      return c.json({
        job: result.job,
        node: result.node,
        canvas: result.canvas,
      });
    } catch (error) {
      tracker.trackGenerationFinished({
        durationMs: Date.now() - startedAt,
        outcome: 'failure',
        error,
        ctx,
      });
      throw error;
    }
  });

  app.post('/api/projects/:id/canvases/:cid/nodes/:nid/takes/:index', async (c) => {
    const projectId = c.req.param('id');
    const canvasId = c.req.param('cid');
    const nodeId = c.req.param('nid');
    const index = Number.parseInt(c.req.param('index'), 10);
    if (!Number.isFinite(index)) {
      return c.json({ error: 'Invalid take index' }, 400);
    }
    const result = await executor.selectNodeTake(
      projectId,
      canvasId,
      nodeId,
      index,
    );
    return c.json(result);
  });

  app.post('/api/projects/:id/canvases/:cid/run', async (c) => {
    const projectId = c.req.param('id');
    const canvasId = c.req.param('cid');
    const body = (await c.req.json().catch(() => ({}))) as {
      nodeIds?: string[];
      concurrency?: number;
      stopOnError?: boolean;
    };
    const startedAt = Date.now();
    const ctx = extractRequestTrackingContext(c.req.raw);
    try {
      const result = await executor.runWorkflow(projectId, canvasId, {
        nodeIds: body.nodeIds,
        concurrency: body.concurrency,
        stopOnError: body.stopOnError,
      });
      const outcome =
        result.job.status === 'cancelled'
          ? 'cancelled'
          : result.job.status === 'error'
            ? 'failure'
            : 'success';
      tracker.trackWorkflowRunFinished({
        totalNodes: body.nodeIds?.length ?? result.canvas.nodes.length,
        durationMs: Date.now() - startedAt,
        outcome,
        ...(outcome !== 'success' && result.job.error ? { error: result.job.error } : {}),
        ctx,
      });
      return c.json({ job: result.job, canvas: result.canvas });
    } catch (error) {
      tracker.trackWorkflowRunFinished({
        totalNodes: body.nodeIds?.length ?? 0,
        durationMs: Date.now() - startedAt,
        outcome: 'failure',
        error,
        ctx,
      });
      throw error;
    }
  });

  app.post('/api/projects/:id/canvases/:cid/stitch', async (c) => {
    const projectId = c.req.param('id');
    const canvasId = c.req.param('cid');
    const body = (await c.req.json().catch(() => ({}))) as {
      nodeId?: string;
      clipPaths?: string[];
      audioPaths?: string[];
      aspectRatio?: AspectRatio;
      outputName?: string;
      subtitlesSrt?: string;
      subtitles?: SubtitleCue[];
      generateSrt?: boolean;
      burnSubtitles?: boolean;
    };

    const project = await store.getProject(projectId);
    let canvas = await store.getCanvas(projectId, canvasId);

    const clipRelPaths: string[] = body.clipPaths?.length
      ? body.clipPaths
      : [...canvas.nodes]
          .filter((n) => n.type === 'video' && n.data.outputAssets?.length)
          .sort((a, b) =>
            Math.abs(a.position.y - b.position.y) > 20
              ? a.position.y - b.position.y
              : a.position.x - b.position.x,
          )
          .flatMap((n) => n.data.outputAssets!.map((a) => a.relativePath));

    if (clipRelPaths.length === 0) {
      // Fall back to generated image frames if no video clips exist yet
      for (const n of [...canvas.nodes].sort((a, b) =>
        Math.abs(a.position.y - b.position.y) > 20
          ? a.position.y - b.position.y
          : a.position.x - b.position.x,
      )) {
        if (n.type === 'image' && n.data.outputAssets?.length) {
          clipRelPaths.push(n.data.outputAssets[0].relativePath);
        }
      }
    }

    if (clipRelPaths.length === 0) {
      return c.json(
        { error: '没有可合并的视频或画面片段，请先生成镜头。' },
        400,
      );
    }

    const audioRelPaths: Array<{ path: string; role?: 'voiceover' | 'bgm' | 'sfx' }> =
      body.audioPaths?.length
        ? body.audioPaths.map((p) => ({ path: p, role: 'voiceover' as const }))
        : [...canvas.nodes]
            .filter((n) => n.type === 'audio' && n.data.outputAssets?.length)
            .sort((a, b) =>
              Math.abs(a.position.y - b.position.y) > 20
                ? a.position.y - b.position.y
                : a.position.x - b.position.x,
            )
            .flatMap((n) =>
              n.data.outputAssets!.map((a) => ({
                path: a.relativePath,
                role:
                  n.data.audioTrackKind ??
                  (a.role === 'bgm'
                    ? ('bgm' as const)
                    : a.role === 'sfx'
                      ? ('sfx' as const)
                      : ('voiceover' as const)),
              })),
            );

    const absClips: Array<{ path: string }> = [];
    for (const rel of clipRelPaths) {
      const abs = path.isAbsolute(rel)
        ? rel
        : await store.resolveAssetAbsolutePath(projectId, rel);
      absClips.push({ path: abs });
    }

    const rawAudios: Array<{ path: string; role?: 'voiceover' | 'bgm' | 'sfx'; volume?: number }> = [];
    for (const entry of audioRelPaths) {
      const abs = path.isAbsolute(entry.path)
        ? entry.path
        : await store.resolveAssetAbsolutePath(projectId, entry.path);
      rawAudios.push({
        path: abs,
        role: entry.role,
        volume: entry.role === 'bgm' ? 0.25 : 1.0,
      });
    }
    const absAudios = await ffmpegMedia.alignSequentialAudioTracks(
      absClips,
      rawAudios,
    );

    const dims = dimensionsForAspectRatio(body.aspectRatio ?? project.aspectRatio);
    const outName = body.outputName?.trim()
      ? body.outputName.trim().endsWith('.mp4')
        ? body.outputName.trim()
        : `${body.outputName.trim()}.mp4`
      : `final-${Date.now()}.mp4`;
    const relativePath = `assets/videos/${outName}`;
    const absOutputPath = path.join(project.rootDir, relativePath);

    let resolvedSrt = body.subtitlesSrt;
    if (!resolvedSrt && body.subtitles?.length) {
      resolvedSrt = buildSrtFromCues(body.subtitles);
    }
    if (!resolvedSrt && (body.generateSrt || body.burnSubtitles)) {
      const shots = canvas.nodes.flatMap((n) => n.data.scriptShots ?? []);
      if (shots.length > 0) {
        resolvedSrt = buildSrtFromShots(shots);
      }
    }

    const jobId = `stitch-${randomUUID().slice(0, 8)}`;
    const startedAt = new Date().toISOString();

    emitEvent({
      type: 'job:progress',
      projectId,
      canvasId,
      nodeId: body.nodeId,
      jobId,
      payload: {
        job: {
          id: jobId,
          projectId,
          canvasId,
          nodeId: body.nodeId,
          kind: 'stitch',
          status: 'running',
          progress: 30,
          message: 'FFmpeg 正在合成最终成片...',
          startedAt,
        },
      },
    });

    const stitchStartedMs = Date.now();
    const stitchCtx = extractRequestTrackingContext(c.req.raw);

    let stitched;
    try {
      stitched = await ffmpegMedia.stitchClips({
        clips: absClips,
        audioTracks: absAudios,
        outputPath: absOutputPath,
        width: dims.width,
        height: dims.height,
        fps: 24,
        subtitlesSrt: resolvedSrt,
        subtitles: body.subtitles,
      });
    } catch (error) {
      tracker.trackExportFinished({
        exportKind: 'video_stitch',
        durationMs: Date.now() - stitchStartedMs,
        outcome: 'failure',
        clipCount: absClips.length,
        hasSubtitles: Boolean(resolvedSrt || body.subtitles?.length),
        error,
        ctx: stitchCtx,
      });
      throw error;
    }

    if (stitched.srtPath) {
      const srtRel = path
        .relative(project.rootDir, stitched.srtPath)
        .split(path.sep)
        .join('/');
      await store
        .registerExistingAsset(projectId, srtRel, {
          kind: 'script',
          category: 'script',
          name: path.basename(stitched.srtPath),
          canvasId,
          nodeId: body.nodeId,
          source: 'generated',
        })
        .catch(() => undefined);
    }

    const asset = await store.registerExistingAsset(projectId, relativePath, {
      kind: 'video',
      category: 'final',
      role: 'final',
      name: outName,
      width: stitched.width,
      height: stitched.height,
      durationSec: stitched.durationSec,
      canvasId,
      nodeId: body.nodeId,
      source: 'generated',
    });

    if (body.nodeId) {
      const assetRef: AssetRef = {
        id: asset.id,
        relativePath: asset.relativePath,
        kind: 'video',
        category: 'final',
        role: 'final',
        mimeType: 'video/mp4',
        name: asset.name,
        width: asset.width,
        height: asset.height,
        durationSec: asset.durationSec,
        sizeBytes: asset.sizeBytes,
        createdAt: asset.createdAt,
      };
      const updated = await store.updateNode(projectId, canvasId, body.nodeId, {
        data: {
          status: 'completed',
          outputAssets: [assetRef],
        },
      });
      canvas = updated.canvas;
      emitEvent({
        type: 'node:updated',
        projectId,
        canvasId,
        nodeId: body.nodeId,
        payload: { node: updated.node },
      });
      emitEvent({
        type: 'canvas:updated',
        projectId,
        canvasId,
        payload: { canvas },
      });
    }

    emitEvent({
      type: 'assets:updated',
      projectId,
      canvasId,
      payload: { asset },
    });

    const completedJob = {
      id: jobId,
      projectId,
      canvasId,
      nodeId: body.nodeId,
      kind: 'stitch' as const,
      status: 'completed' as const,
      progress: 100,
      message: '成片导出完成',
      startedAt,
      finishedAt: new Date().toISOString(),
    };

    emitEvent({
      type: 'job:progress',
      projectId,
      canvasId,
      nodeId: body.nodeId,
      jobId,
      payload: { job: completedJob },
    });

    tracker.trackExportFinished({
      exportKind: 'video_stitch',
      durationMs: Date.now() - stitchStartedMs,
      outcome: 'success',
      clipCount: absClips.length,
      hasSubtitles: Boolean(resolvedSrt || body.subtitles?.length),
      ctx: stitchCtx,
    });

    return c.json({ job: completedJob, asset, canvas });
  });

  app.get('/api/jobs', (c) => {
    const projectId = c.req.query('projectId') || undefined;
    return c.json({ jobs: executor.listJobs(projectId) });
  });

  app.get('/api/jobs/:jid', (c) => {
    const job = executor.getJob(c.req.param('jid'));
    if (!job) {
      return c.json({ error: 'Job not found' }, 404);
    }
    return c.json({ job });
  });

  app.post('/api/jobs/:jid/cancel', (c) => {
    const jid = c.req.param('jid');
    const ok = executor.cancelJob(jid);
    return c.json({ ok, job: executor.getJob(jid) });
  });

  // ==================== TEMPLATES & USAGE ANALYTICS ====================

  app.get('/api/templates', async (c) => {
    const category =
      (c.req.query('category') as WorkflowTemplate['category'] | undefined) ||
      undefined;
    const templates = await templateStore.listTemplates(category);
    return c.json({ templates });
  });

  app.post('/api/templates', async (c) => {
    const body = (await c.req.json()) as {
      id?: string;
      name: string;
      description?: string;
      category?: WorkflowTemplate['category'];
      aspectRatio?: AspectRatio;
      tags?: string[];
      nodes: CanvasDocument['nodes'];
      edges: CanvasDocument['edges'];
    };
    const template = await templateStore.saveTemplate(body);
    return c.json({ template }, 201);
  });

  app.delete('/api/templates/:id', async (c) => {
    const ok = await templateStore.deleteTemplate(c.req.param('id'));
    return c.json({ ok });
  });

  app.post('/api/projects/from-template', async (c) => {
    const body = (await c.req.json()) as {
      templateId: string;
      name?: string;
    };
    const result = await templateStore.instantiateProject(
      store,
      body.templateId,
      { name: body.name },
    );
    if (options.enableWatcher !== false) {
      watcher.watchProject(result.project);
    }
    emitEvent({
      type: 'project:updated',
      projectId: result.project.id,
      payload: { project: result.project },
    });
    tracker.trackWorkCreated({
      source: 'template',
      kind: result.project.kind,
      templateId: body.templateId,
      aspectRatio: result.project.aspectRatio,
      ctx: extractRequestTrackingContext(c.req.raw),
    });
    return c.json(result, 201);
  });

  app.post('/api/projects/:id/canvases/from-template', async (c) => {
    const projectId = c.req.param('id');
    const body = (await c.req.json()) as {
      templateId: string;
      name?: string;
    };
    const result = await templateStore.instantiateCanvas(
      store,
      projectId,
      body.templateId,
      { name: body.name },
    );
    const project = await store.getProject(projectId);
    emitEvent({
      type: 'project:updated',
      projectId,
      payload: { project },
    });
    emitEvent({
      type: 'canvas:updated',
      projectId,
      canvasId: result.canvas.id,
      payload: { canvas: result.canvas },
    });
    return c.json(result, 201);
  });

  app.get('/api/analytics/usage', async (c) => {
    const summary = await computeUsageAnalytics(store);
    return c.json({ summary });
  });

  // ==================== MATERIALS ====================

  app.get('/api/materials', async (c) => {
    const category =
      (c.req.query('category') as MaterialCategory | undefined) || undefined;
    const materials = await store.listMaterials(category);
    return c.json({ materials });
  });

  app.post('/api/materials', async (c) => {
    const body = (await c.req.json()) as Omit<
      import('../shared/types.ts').MaterialPreset,
      'id' | 'source'
    >;
    const material = await store.createUserMaterial(body);
    return c.json({ material }, 201);
  });

  app.delete('/api/materials/:id', async (c) => {
    await store.deleteUserMaterial(c.req.param('id'));
    return c.json({ ok: true });
  });

  // ==================== PROVIDERS, MODELS & ACCOUNT ====================

  app.get('/api/providers', async (c) => {
    const list = await providers.listProviders();
    return c.json({ providers: list });
  });

  app.post('/api/providers', async (c) => {
    const body = (await c.req.json()) as Partial<ProviderConfig> & { id: string };
    const provider = await providers.upsertProvider(body);
    return c.json({ provider });
  });

  app.delete('/api/providers/:id', async (c) => {
    const ok = await providers.deleteProvider(c.req.param('id'));
    return c.json({ ok });
  });

  app.post('/api/providers/:id/test', async (c) => {
    const result = await providers.testProvider(c.req.param('id'));
    return c.json(result);
  });

  app.get('/api/models', async (c) => {
    const modality =
      (c.req.query('modality') as ModelModality | undefined) || undefined;
    const providerId = c.req.query('providerId') || undefined;
    const query = c.req.query('q') || undefined;
    const refresh = c.req.query('refresh') === 'true';
    const models = await providers.listModels({
      modality,
      providerId,
      query,
      refresh,
    });
    return c.json({ models });
  });

  app.get('/api/account/status', async (c) => {
    const refresh = c.req.query('refresh') === 'true';
    const account = await providers.getAccountStatus(refresh);
    return c.json({ account });
  });

  app.post('/api/account/login', async (c) => {
    const account = await providers.startAccountLogin();
    return c.json({ account });
  });

  app.post('/api/account/logout', async (c) => {
    const account = await providers.logoutAccount();
    return c.json({ account });
  });

  // ==================== SCULTA 3D ENGINE ====================

  app.get('/api/3d/sculta/status', async (c) => {
    const status = await getScultaStatus();
    return c.json(status);
  });

  app.get('/api/3d/sculta/presets', (c) => {
    return c.json({ presets: SCULTA_PRESETS });
  });

  app.post('/api/projects/:id/3d/sculta/build', async (c) => {
    const projectId = c.req.param('id');
    const body = (await c.req.json()) as {
      name?: string;
      code: string;
      unit?: 'm' | 'mm';
      views?: 'quad' | 'front' | 'back' | 'right' | 'left' | 'top' | 'iso';
      strict?: boolean;
      drawBlueprint?: boolean;
      canvasId?: string;
    };
    if (!body?.code?.trim()) {
      return c.json({ error: 'Sculta-Pipe code is required.' }, 400);
    }
    const result = await buildScultaAsset(store, projectId, {
      name: body.name,
      code: body.code,
      unit: body.unit,
      views: body.views,
      strict: body.strict,
      drawBlueprint: body.drawBlueprint,
      canvasId: body.canvasId,
    });
    return c.json(result, 201);
  });

  app.post('/api/projects/:id/3d/sculta/render', async (c) => {
    const projectId = c.req.param('id');
    const body = (await c.req.json()) as {
      glbRelativePath: string;
      views?: 'quad' | 'front' | 'back' | 'right' | 'left' | 'top' | 'iso';
      outputName?: string;
      canvasId?: string;
    };
    if (!body?.glbRelativePath?.trim()) {
      return c.json({ error: 'glbRelativePath is required.' }, 400);
    }
    const result = await renderScultaGlbView(store, projectId, {
      glbRelativePath: body.glbRelativePath,
      views: body.views,
      outputName: body.outputName,
      canvasId: body.canvasId,
    });
    return c.json(result);
  });

  // ==================== LOCAL MINIMAX H3 ====================

  app.get('/api/local-h3/status', async (c) => {
    const refresh = c.req.query('refresh') === 'true';
    const report = await runLocalH3Doctor(REPO_ROOT, { refresh });
    return c.json(report);
  });

  app.post('/api/local-h3/connect', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      baseUrl?: string;
      engine?: 'freevideo' | 'comfyui' | 'sglang' | 'h3c';
      h3cBin?: string;
      h3cModelDir?: string;
    };
    const report = await runLocalH3Doctor(REPO_ROOT, { refresh: true });
    const engine =
      body.engine ??
      report.activeEngine ??
      (report.recommendedEngine !== 'cloud-fallback'
        ? report.recommendedEngine
        : 'freevideo');
    const baseUrl =
      body.baseUrl?.trim() ||
      report.activeEndpoint ||
      (engine === 'h3c'
        ? `h3c://${body.h3cBin || 'h3'}`
        : DEFAULT_LOCAL_H3_URL);
    const noteParts = [`engine=${engine}`];
    if (body.h3cBin?.trim()) noteParts.push(`h3cBin=${body.h3cBin.trim()}`);
    if (body.h3cModelDir?.trim()) noteParts.push(`h3cModelDir=${body.h3cModelDir.trim()}`);

    const provider = await providers.upsertProvider({
      id: 'local-minimax-h3',
      kind: 'local-video',
      name: 'Local MiniMax H3 (Free)',
      enabled: true,
      baseUrl,
      defaultVideoModel: 'local/minimax-h3-fl2va',
      defaultImageModel: 'local/minimax-h3-image',
      notes: noteParts.join('; '),
    });
    return c.json({ provider, report });
  });

  app.post('/api/local-h3/start', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      mirror?: 'default' | 'cn';
      engine?: 'auto' | 'freevideo' | 'comfyui' | 'h3c';
      port?: number;
    };
    const result = await launchLocalH3StartScript(REPO_ROOT, body);
    return c.json(result);
  });

  app.get('/api/local-h3/logs', async (c) => {
    const status = await getLocalH3LaunchStatus();
    return c.json(status);
  });

  // ==================== USER SETTINGS & DIAGNOSTICS ====================

  app.get('/api/settings', async (c) => {
    const settings = await providers.getUserSettings();
    return c.json({ settings });
  });

  app.patch('/api/settings', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Partial<UserSettingsConfig>;
    const settings = await providers.updateUserSettings(body);
    if (body.telemetryEnabled !== undefined) {
      tracker.setTelemetryEnabled(Boolean(settings.telemetryEnabled));
    }
    if (body.customAgentModels) {
      clearAgentDiscoveryCache();
    }
    return c.json({ settings });
  });

  app.get('/api/diagnostics/export', async (c) => {
    const [media, settings, providerList, agents, account] = await Promise.all([
      getMediaToolStatus(),
      providers.getUserSettings(),
      providers.listProviders(),
      discoverLocalAgents({ refresh: false }),
      providers.getAccountStatus(false),
    ]);
    const zip = new JSZip();
    zip.file(
      'health.json',
      JSON.stringify(
        {
          ok: true,
          version: '0.1.0',
          generatedAt: new Date().toISOString(),
          platform: process.platform,
          arch: process.arch,
          nodeVersion: process.version,
          ...media,
        },
        null,
        2,
      ),
    );
    zip.file('settings.json', JSON.stringify(settings, null, 2));
    zip.file(
      'providers-redacted.json',
      JSON.stringify(
        providerList.map((p) => ({
          id: p.id,
          kind: p.kind,
          name: p.name,
          enabled: p.enabled,
          baseUrl: p.baseUrl,
          hasApiKey: p.hasApiKey,
          defaultTextModel: p.defaultTextModel,
          defaultImageModel: p.defaultImageModel,
          defaultVideoModel: p.defaultVideoModel,
          defaultAudioModel: p.defaultAudioModel,
        })),
        null,
        2,
      ),
    );
    zip.file('agents.json', JSON.stringify(agents, null, 2));
    zip.file(
      'account-redacted.json',
      JSON.stringify(
        {
          signedIn: account.signedIn,
          mode: account.mode,
          plan: account.plan,
          connectorInstalled: account.connectorInstalled,
          connectorVersion: account.connectorVersion,
        },
        null,
        2,
      ),
    );
    zip.file('jobs.json', JSON.stringify(executor.listJobs().slice(0, 50), null, 2));

    const buf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    return new Response(new Uint8Array(buf), {
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': 'attachment; filename="opentv-diagnostics.zip"',
        'Cache-Control': 'no-store',
      },
    });
  });

  // ==================== LOCAL AGENTS & SESSIONS ====================

  app.get('/api/agents', async (c) => {
    const refresh = c.req.query('refresh') === 'true';
    const agents = await discoverLocalAgents({ refresh });
    return c.json({ agents });
  });

  app.post('/api/agents/custom', async (c) => {
    const body = (await c.req.json()) as LocalAgentInfo & {
      argsTemplate?: string[];
    };
    const agents = await saveCustomAgent({
      id: body.id,
      label: body.label,
      bin: body.bin,
      argsTemplate: body.argsTemplate,
      models: body.models,
      supportsMcp: body.supportsMcp,
      description: body.description,
    });
    const saved = agents.find((a) => a.id === body.id) ?? body;
    return c.json({ agent: saved, agents });
  });

  app.delete('/api/agents/custom/:id', async (c) => {
    const ok = await deleteCustomAgent(c.req.param('id'));
    return c.json({ ok });
  });

  app.get('/api/projects/:id/agent/sessions', async (c) => {
    const sessions = await agentRuntime.listSessions(c.req.param('id'));
    return c.json({ sessions });
  });

  app.post('/api/projects/:id/agent/sessions', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      id?: string;
      title?: string;
      agentId?: string;
      modelId?: string;
      mode?: 'auto' | 'plan' | 'canvas-only';
      canvasId?: string;
    };
    const session = await agentRuntime.createSession(c.req.param('id'), body);
    return c.json({ session }, 201);
  });

  app.get('/api/projects/:id/agent/sessions/:sid', async (c) => {
    const session = await agentRuntime.getSession(
      c.req.param('id'),
      c.req.param('sid'),
    );
    if (!session) {
      return c.json({ error: 'Session not found' }, 404);
    }
    return c.json({ session });
  });

  app.delete('/api/projects/:id/agent/sessions/:sid', async (c) => {
    const ok = await agentRuntime.deleteSession(
      c.req.param('id'),
      c.req.param('sid'),
    );
    return c.json({ ok });
  });

  app.post('/api/projects/:id/agent/sessions/:sid/messages', async (c) => {
    const projectId = c.req.param('id');
    const sessionId = c.req.param('sid');
    const body = (await c.req.json()) as {
      content: string;
      agentId?: string;
      modelId?: string;
      mode?: 'auto' | 'plan' | 'canvas-only';
      mentions?: Array<{
        kind: 'model' | 'node' | 'asset' | 'file';
        id: string;
        label: string;
        value: string;
      }>;
      attachments?: AssetRef[];
      plugins?: Array<'feishu-doc-importer' | 'web-markdown-importer'>;
      canvasId?: string;
    };
    const origin = resolveRequestOrigin(c.req.raw, currentBaseUrl);
    const startedAt = Date.now();
    const ctx = extractRequestTrackingContext(c.req.raw);
    try {
      const session = await agentRuntime.sendMessage(projectId, sessionId, {
        content: body.content,
        agentId: body.agentId,
        modelId: body.modelId,
        mode: body.mode,
        mentions: body.mentions,
        attachments: body.attachments?.map((asset) => storedAsset(asset, projectId)),
        plugins: body.plugins,
        canvasId: body.canvasId,
        mcpUrl: `${origin}/mcp`,
      });
      tracker.trackTurnFinished({
        agentId: body.agentId,
        mode: body.mode,
        durationMs: Date.now() - startedAt,
        outcome: 'success',
        ctx,
      });
      return c.json({ session });
    } catch (error) {
      tracker.trackTurnFinished({
        agentId: body.agentId,
        mode: body.mode,
        durationMs: Date.now() - startedAt,
        outcome: 'failure',
        error,
        ctx,
      });
      throw error;
    }
  });

  app.get('/api/mcp/config', (c) => {
    const origin = resolveRequestOrigin(c.req.raw, currentBaseUrl);
    return c.json(getClientConfigs(origin, REPO_ROOT));
  });

  app.post('/api/mcp/check', async (c) => {
    if (!isJsonRequest(c.req.raw)) {
      return c.json({ error: 'Content-Type must be application/json' }, 415);
    }
    const origin = resolveRequestOrigin(c.req.raw, currentBaseUrl);
    const body = (await c.req.json().catch(() => ({}))) as {
      mode?: 'both' | 'http' | 'stdio';
      endpoint?: string;
    };
    const mode = body.mode ?? 'both';
    if (mode !== 'both' && mode !== 'http' && mode !== 'stdio') {
      return c.json({ error: 'Invalid mode; expected both, http, or stdio' }, 400);
    }
    const defaultEndpoint = `${origin.replace(/\/+$/, '')}/mcp`;
    const endpoint = body.endpoint?.trim()
      ? validateLoopbackMcpEndpoint(body.endpoint.trim())
      : defaultEndpoint;
    const nodeRuntime = resolveExternalNodeRuntime();
    const [httpCheck, stdioCheck] = await Promise.all([
      mode === 'stdio' ? Promise.resolve(null) : checkHttpMcpEndpoint(endpoint),
      mode === 'http'
        ? Promise.resolve(null)
        : checkStdioMcpTransport({
            type: 'stdio',
            command: nodeRuntime.command,
            args: mcpArgs(),
            cwd: REPO_ROOT,
            env: {
              ...(nodeRuntime.env ?? {}),
              OPENTV_PROJECTS_DIR: store.projectsRoot,
              ...(options.configPath ? { OPENTV_CONFIG_PATH: options.configPath } : {}),
            },
          }),
    ]);
    const ok = (httpCheck ? httpCheck.ok : true) && (stdioCheck ? stdioCheck.ok : true);
    return c.json({
      ok,
      endpoint,
      http: httpCheck,
      stdio: stdioCheck,
      checkedAt: new Date().toISOString(),
    });
  });

  app.post('/api/mcp/setup', async (c) => {
    if (!isJsonRequest(c.req.raw)) {
      return c.json({ error: 'Content-Type must be application/json' }, 415);
    }
    const origin = resolveRequestOrigin(c.req.raw, currentBaseUrl);
    const body = (await c.req.json().catch(() => ({}))) as {
      host?: string;
      transport?: 'stdio' | 'http';
      installSkills?: boolean;
      dryRun?: boolean;
      force?: boolean;
      verify?: boolean;
    };
    if (!body.host || typeof body.host !== 'string') {
      return c.json({ error: 'host is required (e.g. codex, claude, agy, cursor, opencode)' }, 400);
    }
    if (body.transport !== undefined && body.transport !== 'stdio' && body.transport !== 'http') {
      return c.json({ error: 'Invalid transport; expected "stdio" or "http"' }, 400);
    }
    const result = await setupMcpHost({
      host: body.host,
      transport: body.transport ?? 'stdio',
      endpoint: `${origin.replace(/\/+$/, '')}/mcp`,
      repoRoot: REPO_ROOT,
      projectsDir: store.projectsRoot,
      installSkills: body.installSkills ?? true,
      dryRun: body.dryRun ?? false,
      force: body.force ?? false,
    });
    let verification = null;
    if (body.verify !== false && !result.dryRun) {
      verification =
        result.transport === 'http'
          ? await checkHttpMcpEndpoint(result.endpoint)
          : await checkStdioMcpTransport(result.transportConfig as any);
    }
    return c.json({ setup: result, verification });
  });

  // ==================== PLUGINS ====================

  const readJsonObjectBody = async (
    req: Request,
    opts?: { allowEmpty?: boolean },
  ): Promise<Record<string, unknown>> => {
    const raw = await req.text();
    if (!raw.trim()) {
      if (opts?.allowEmpty) return {};
      throw new PluginError('PLUGIN_INVALID_JSON', 'Request body must be a JSON object.', 400);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new PluginError('PLUGIN_INVALID_JSON', 'Request body is not valid JSON.', 400);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new PluginError('PLUGIN_INVALID_JSON', 'Request body must be a JSON object.', 400);
    }
    return parsed as Record<string, unknown>;
  };

  app.get('/api/plugins', async (c) => {
    const includeFeishuCheck = c.req.query('check') === 'true';
    const plugins = await pluginRegistry.listPlugins({ includeFeishuCheck });
    return c.json({ plugins });
  });

  app.get('/api/plugins/feishu/config', async (c) => {
    const config = await pluginRegistry.getFeishuConfigPublic();
    return c.json({ config });
  });

  app.put('/api/plugins/feishu/config', async (c) => {
    if (!isJsonRequest(c.req.raw)) {
      return c.json({ error: 'Content-Type must be application/json' }, 415);
    }
    const body = await readJsonObjectBody(c.req.raw);
    const config = await pluginRegistry.updateFeishuConfig({
      appId: body.appId,
      appSecret: body.appSecret,
      clearAppSecret: body.clearAppSecret,
      apiBase: body.apiBase,
      preferredMode: body.preferredMode,
    });
    return c.json({ config });
  });

  app.post('/api/plugins/feishu/check', async (c) => {
    const body = isJsonRequest(c.req.raw)
      ? await readJsonObjectBody(c.req.raw, { allowEmpty: true })
      : {};
    const status = await pluginRegistry.checkFeishuStatus({
      verifyOpenApi: Boolean(body.verifyOpenApi),
    });
    return c.json(status);
  });

  app.post('/api/plugins/feishu/fetch', async (c) => {
    if (!isJsonRequest(c.req.raw)) {
      return c.json({ error: 'Content-Type must be application/json' }, 415);
    }
    const body = await readJsonObjectBody(c.req.raw);
    if (typeof body.docUrl !== 'string') {
      throw new PluginError('FEISHU_INVALID_INPUT', 'docUrl must be a string.', 400);
    }
    if (body.mode !== undefined && typeof body.mode !== 'string') {
      throw new PluginError('FEISHU_INVALID_MODE', 'mode must be a string.', 400);
    }
    const document = await pluginRegistry.fetchFeishuDoc({
      docUrl: body.docUrl,
      mode: body.mode as FeishuAuthMode | undefined,
    });
    return c.json({ document });
  });

  app.post('/api/plugins/import-to-project', async (c) => {
    if (!isJsonRequest(c.req.raw)) {
      return c.json({ error: 'Content-Type must be application/json' }, 415);
    }
    const body = (await readJsonObjectBody(c.req.raw)) as unknown as ImportDocumentToProjectInput;
    const startedAt = Date.now();
    const ctx = extractRequestTrackingContext(c.req.raw);
    const pluginId =
      body.source === 'feishu' ? 'feishu-doc-importer' : 'web-markdown-importer';
    const target = body.target === 'existing-project' ? 'existing-project' : 'new-project';
    const nodeType = body.nodeType === 'text' ? 'text' : 'script';
    const extractEntities = Boolean(body.extractEntities);

    try {
      const result = await pluginRegistry.importToProject(body);
      if (target === 'new-project') {
        tracker.trackWorkCreated({
          source: body.source === 'feishu' ? 'import_feishu' : 'import_markdown',
          kind: result.project.kind,
          aspectRatio: result.project.aspectRatio,
          ctx,
        });
      }
      tracker.trackPluginImportFinished({
        pluginId,
        importMode: result.document.mode,
        target,
        nodeType,
        extractEntities,
        charCount: result.document.charCount,
        durationMs: Date.now() - startedAt,
        outcome: 'success',
        ctx,
      });
      return c.json(result, target === 'new-project' ? 201 : 200);
    } catch (error) {
      tracker.trackPluginImportFinished({
        pluginId,
        target,
        nodeType,
        extractEntities,
        durationMs: Date.now() - startedAt,
        outcome: 'failure',
        error,
        ctx,
      });
      throw error;
    }
  });

  app.all('/mcp', async (c) => {
    return handleMcpHttp(c.req.raw, {
      store,
      executor,
      providers,
      templateStore,
      pluginRegistry,
      agentRuntime,
      tracker,
    });
  });

  // ==================== STATIC WEB UI & SPA FALLBACK ====================

  app.get('*', async (c) => {
    const reqPath = c.req.path;
    if (
      reqPath === '/api' ||
      reqPath.startsWith('/api/') ||
      reqPath === '/mcp' ||
      reqPath.startsWith('/mcp/')
    ) {
      return c.json({ error: 'Not found' }, 404);
    }

    const isStaticAssetRequest =
      reqPath.startsWith('/assets/') && reqPath.length > '/assets/'.length;

    const indexPath = path.join(webDistDir, 'index.html');
    const hasDist = existsSync(webDistDir);

    const publicOrigin = process.env.OPENTV_PUBLIC_ORIGIN?.trim().replace(/\/+$/, '');
    const hasPublicOrigin = Boolean(publicOrigin && /^https?:\/\//i.test(publicOrigin));

    if (hasDist) {
      const safeRel = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
      if (safeRel !== 'index.html' && !safeRel.includes('..') && !safeRel.includes('\\')) {
        const candidate = path.resolve(webDistDir, safeRel);
        if (candidate.startsWith(webDistDir + path.sep) && existsSync(candidate)) {
          const info = await stat(candidate);
          if (info.isFile()) {
            const ext = path.extname(candidate).toLowerCase();
            const mime = STATIC_MIME_TYPES[ext] ?? 'application/octet-stream';
            if (hasPublicOrigin && (safeRel === 'robots.txt' || safeRel === 'sitemap.xml')) {
              const text = (await readFile(candidate, 'utf8')).replaceAll(
                'https://opendesign.tv',
                publicOrigin!,
              );
              return new Response(text, {
                status: 200,
                headers: {
                  'Content-Type': mime,
                  'Cache-Control': 'no-cache',
                },
              });
            }
            const bytes = await readFile(candidate);
            return new Response(new Uint8Array(bytes), {
              status: 200,
              headers: {
                'Content-Type': mime,
                'Cache-Control': safeRel.startsWith('assets/')
                  ? 'public, max-age=31536000, immutable'
                  : 'no-cache',
              },
            });
          }
        }
      }
    }

    if (isStaticAssetRequest) {
      return c.text('Asset not found', 404, {
        'Cache-Control': 'no-store',
      });
    }

    if (!hasDist || !existsSync(indexPath)) {
      return c.html(
        `<!doctype html><html><body style="font-family:sans-serif;padding:32px;background:#0d0d0f;color:#eee"><h2>OpenTV Server Running</h2><p>Web UI build not found at <code>${webDistDir}</code>. Run <code>npm run build</code> or <code>npm run dev</code>.</p></body></html>`,
      );
    }

    let html = await readFile(indexPath, 'utf8');
    if (hasPublicOrigin) {
      html = html.replaceAll('https://opendesign.tv', publicOrigin!);
    }
    html = injectTrackingRuntimeConfigIntoHtml(html, tracker.getBrowserRuntimeConfig());
    return new Response(html, {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache',
      },
    });
  });

  const server = createAdaptorServer({ fetch: app.fetch });

  let actualPort = configuredPort;

  const listen = async (
    portOverride?: number,
    hostOverride?: string,
  ): Promise<{ port: number; url: string }> => {
    const targetPort = portOverride ?? configuredPort;
    const targetHost = hostOverride ?? host;
    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => {
        server.off('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        server.off('error', onError);
        const addr = server.address() as AddressInfo | null;
        if (addr && typeof addr.port === 'number') {
          actualPort = addr.port;
        }
        currentBaseUrl = `http://${targetHost}:${actualPort}`;
        agentRuntime.setMcpUrl(`${currentBaseUrl}/mcp`);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(targetPort, targetHost);
    });
    if (shouldWriteRuntimeState) {
      await writeRuntimeState(
        {
          pid: process.pid,
          port: actualPort,
          host: targetHost,
          origin: currentBaseUrl,
          mcpUrl: `${currentBaseUrl}/mcp`,
          projectsDir: store.projectsRoot,
          version: '0.1.0',
          startedAt: new Date().toISOString(),
          managedBy: process.env.OPENTV_DESKTOP_APP === '1' ? 'desktop-sidecar' : 'server',
        },
        runtimeStatePath,
      ).catch(() => undefined);
    }
    return { port: actualPort, url: currentBaseUrl };
  };

  const close = async (): Promise<void> => {
    watcher.closeAll();
    if (shouldWriteRuntimeState) {
      await clearRuntimeStateIfOwned(process.pid, runtimeStatePath).catch(() => undefined);
    }
    await tracker.shutdown(3000);
    if (server.listening) {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
  };

  return {
    app,
    server,
    get port() {
      return actualPort;
    },
    host,
    get url() {
      return currentBaseUrl;
    },
    store,
    templateStore,
    providers,
    pluginRegistry,
    executor,
    agentRuntime,
    watcher,
    tracker,
    listen,
    close,
  };
}

export async function startServer(
  options: ServerOptions = {},
): Promise<OpenTvServerHandle> {
  const handle = await createServer({
    ...options,
    writeRuntimeState: options.writeRuntimeState ?? true,
  });
  await handle.listen(options.port, options.host);
  return handle;
}

const entryArg = process.argv[1];
if (entryArg && path.resolve(entryArg) === path.resolve(__filename)) {
  startServer()
    .then((handle) => {
      console.log(`OpenTV server listening on ${handle.url}`);
      let closing = false;
      const shutdown = async () => {
        if (closing) return;
        closing = true;
        await handle.close();
        process.exit(0);
      };
      if (process.env.OPENTV_DESKTOP_APP === '1' && process.connected) {
        process.on('message', message => {
          if (message === 'opentv:shutdown') void shutdown();
        });
        process.once('disconnect', shutdown);
      }
      process.once('SIGINT', shutdown);
      process.once('SIGTERM', shutdown);
    })
    .catch((err) => {
      console.error('Failed to start OpenTV server:', err);
      process.exit(1);
    });
}
