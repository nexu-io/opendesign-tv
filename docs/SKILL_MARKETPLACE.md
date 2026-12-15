# OpenTV Skill Marketplace Architecture & Publishing Guide

OpenTV's Skill Marketplace delivers native creative playbooks (`SKILL.md` + optional `references/*.md`) bound to OpenTV's 28 Headless MCP tools and curated model stack (`shared/model-presets.ts`). It follows a static R2/CDN + `catalog.json` distribution architecture with strict integrity verification and offline fallback.

## 1. Dual-Mode Catalog Resolution (`repository` / `hosted`)

| Mode | Activation | Behavior |
| --- | --- | --- |
| `repository` | Default in a source checkout containing `skills/catalog.json` (or `OPENTV_SKILLS_SOURCE=repository`) | Reads `skills/catalog.json` and skill files directly from `skills/<id>/` with SHA-256 verification and symlink/path-traversal guards. |
| `hosted` | Set `OPENTV_SKILLS_SOURCE=hosted` or `OPENTV_SKILLS_CATALOG_URL=https://...` (or when local `skills/catalog.json` is absent) | Fetches moving pointer `catalog.json`, downloads content-addressed `objects/<sha256>` files on demand, verifies exact SHA-256 digests, and caches them under `~/.opentv/skills-cache/`. |
| Offline Fallback | Automatic when hosted pointer is unreachable | Serves the last verified disk snapshot from `~/.opentv/skills-cache/catalog.json` (`mode: "cached"`, `stale: true`), or falls back to bundled repository skills on a cold offline start (`mode: "bundled-fallback"`). |

## 2. Skill Package & Execution Boundary Contract

Every skill in `skills/catalog.json` declares:
- **Track (`category`)**: 7 categories (`film-directing`, `short-drama`, `comic-anime`, `commercial`, `gaming-pv`, `music-mv`, `workflow-ops`).
- **Execution & Cost Boundary (`executionBoundary` & `triggersGenerationCost`)**:
  - `plan-only`: Text/table/prompt deliverable only (`$0`). Never mutates canvas or invokes paid generation.
  - `canvas-confirm`: Extracts entities, imports local assets, builds/wires/audits canvas nodes at `$0`, then pauses for explicit user confirmation before invoking `opentv_run_node` or `opentv_run_workflow`.
  - `full-pipeline-confirm`: Plans and wires the full production DAG + USD budget estimate, pauses for confirmation, then runs generation and FFmpeg stitching (`opentv_stitch_video`).
- **Visual Cover (`coverImage` & `coverUrl`)**: Optional 16:9 raster cover image (`assets/cover.webp` / `cover.png` / `cover.jpg`), recorded inside `files[]` with SHA-256 and `objects/<sha256>` so both local repository and hosted R2 modes serve verified covers via `GET /api/skills/:id/asset?path=...` (SVG blocked from inline serving to prevent XSS).
- **Integrity (`files[]`)**: Every file inside `skills/<id>/` is recorded with relative `path`, `bytes`, `sha256`, `mediaType`, and content-addressed `objectKey` (`objects/<sha256>`).

## 3. Contributor Workflow

1. Create `skills/<skill-id>/SKILL.md` (with YAML frontmatter `name` matching `<skill-id>` and `description`), a 16:9 cover image at `skills/<skill-id>/assets/cover.webp` (recommended `960×540` WebP), and optional `references/*.md` files.
2. Add the metadata entry in [`skills/catalog.json`](../skills/catalog.json), binding only real MCP tool names from `server/mcp/tools.ts` and curated model IDs from `shared/model-presets.ts`.
3. Synchronize hashes and validate:
   ```bash
   npm run skills:sync
   npm run skills:check
   ```
4. Run unit and integration tests:
   ```bash
   node --experimental-strip-types --test tests/skill-marketplace.test.ts
   ```

## 4. Publishing Hosted Snapshots to Cloudflare R2

[`scripts/publish-skills-r2.ts`](../scripts/publish-skills-r2.ts) implements immutable blob + snapshot + moving pointer publication:

- Content-addressed blobs: `<prefix>/objects/<sha256>` (`Cache-Control: public, max-age=31536000, immutable`, `--if-none-match *`, HTTP 412 reused safely)
- Immutable commit snapshot: `<prefix>/snapshots/<commit>/catalog.json`
- Moving channel pointer: `<prefix>/<channel>/catalog.json` (`Cache-Control: no-cache, max-age=0, must-revalidate`), promoted only after public readback verification succeeds and `main` commit parity is confirmed.

Preview the upload plan locally without credentials:
```bash
npm run skills:publish:r2 -- --dry-run
```

Publish with configured R2 credentials:
```bash
OPENTV_R2_ENDPOINT="https://<account-id>.r2.cloudflarestorage.com/" \
OPENTV_R2_BUCKET="<bucket-name>" \
OPENTV_SKILLS_PUBLIC_ORIGIN="https://releases.open-design.ai" \
OPENTV_SKILLS_PREFIX="open-tv/skills" \
npm run skills:publish:r2 -- --channel main
```

## 5. Runtime Integration Points

- **REST API**: `GET /api/skills`, `POST /api/skills/sync`, `GET /api/skills/:id`, `GET /api/skills/:id/files?path=...`, `GET /api/skills/:id/asset?path=...`, `PATCH /api/skills/:id`, `POST /api/skills/:id/install`, `POST /api/skills/install`, `POST /api/skills/import`, `DELETE /api/skills/:id`.
- **Dynamic MCP Resources**: Every enabled official, hosted, or locally imported custom skill is automatically exposed at `opentv://skills/<resourceSlug>` over both Streamable HTTP `/mcp` and Stdio `mcp/index.ts`.
- **Studio Slash Mounting**: Typing `/` in either the Home Composer or Canvas `AgentPanel` filters enabled skills, mounts one or more removable skill chips, and injects their `SKILL.md` playbooks into Native and CLI Agent runs.
