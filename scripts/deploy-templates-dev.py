#!/usr/bin/env python3
"""Plan or publish staged OpenTV templates into the Prism dev/default preview catalog.

Design goals:
- Idempotent & editorial-safe: preserves manual Prism card order, `isVisible`,
  CMS-only cards, custom cover/preview media URLs, and SEO copy.
- Safe by default: newly synced Git templates default to `isVisible: false`
  so editors can review new templates before promotion.
- Uses Prism Machine API v1 (`create-version` -> `replace-contents` -> `publish-dev`)
  with deterministic version/request IDs and dynamic resource locale detection.
- Production releases require a separate manual review and confirmation step.
"""

from __future__ import annotations

import argparse
import copy
import hashlib
import json
import re
import sys
import uuid
from pathlib import Path
from typing import Any, Sequence

from prism_dev_warp import PrismDevWarpClient, PrismWarpConfig, PrismWarpError

PAGE_ID = "templates.opentv"
DEFAULT_LOCALE = "zh-CN"


def _extract_localized(card: dict[str, Any], locale: str) -> dict[str, Any]:
    i18n = card.get("i18n")
    if isinstance(i18n, dict):
        exact = i18n.get(locale)
        if isinstance(exact, dict):
            return exact
        base = locale.split("-")[0].lower()
        for k, v in i18n.items():
            if isinstance(v, dict) and k.lower().startswith(f"{base}-"):
                return v
    return {}


def _build_git_card_for_locale(
    entry: dict[str, Any],
    locale: str,
    existing: dict[str, Any] | None,
) -> dict[str, Any]:
    raw = entry["card"]
    bundle = entry.get("bundle") or {}
    loc = _extract_localized(raw, locale)

    nodes = raw.get("nodes") if isinstance(raw.get("nodes"), list) else []
    edges = raw.get("edges") if isinstance(raw.get("edges"), list) else []

    merged: dict[str, Any] = copy.deepcopy(existing) if isinstance(existing, dict) else {}

    # Preserve editorial fields if already customized in Prism; fill sensible defaults for new cards.
    is_new = existing is None
    merged["id"] = entry["id"]
    merged["source"] = "git"
    merged["isVisible"] = bool(existing.get("isVisible", False)) if not is_new else False

    def set_if_missing_or_empty(key: str, value: Any) -> None:
        if value is None or value == "":
            return
        if is_new or not merged.get(key):
            merged[key] = value

    set_if_missing_or_empty("name", loc.get("name") or raw.get("name") or entry["id"])
    set_if_missing_or_empty("summary", loc.get("description") or raw.get("description") or "")
    set_if_missing_or_empty("badge", loc.get("badge") or raw.get("badge"))
    set_if_missing_or_empty("coverImageUrl", raw.get("coverImageUrl"))
    set_if_missing_or_empty("previewVideoUrl", raw.get("previewVideoUrl"))

    # Git-owned technical metadata stays synced on every deploy.
    merged["category"] = raw.get("category") or "short-drama"
    if raw.get("kind"):
        merged["kind"] = raw["kind"]
    merged["aspectRatio"] = raw.get("aspectRatio") or "9:16"
    merged["author"] = raw.get("author") or "OpenTV"
    if raw.get("estCost"):
        merged["estCost"] = raw["estCost"]
    merged["nodeCount"] = int(raw.get("nodeCount") or len(nodes))
    merged["canvasCount"] = int(raw.get("canvasCount") or 1)
    tags = loc.get("tags") or raw.get("tags") or []
    if isinstance(tags, list):
        merged["tags"] = [str(t) for t in tags if str(t).strip()]
    if raw.get("posterGradient"):
        merged["posterGradient"] = raw["posterGradient"]
    if raw.get("posterAccent"):
        merged["posterAccent"] = raw["posterAccent"]
    if loc.get("posterTag") or raw.get("posterTag"):
        merged["posterTag"] = loc.get("posterTag") or raw.get("posterTag")
    if isinstance(raw.get("creationPrompt"), str):
        prompt = raw["creationPrompt"].strip()[:8000]
        if prompt:
            merged["creationPrompt"] = prompt
    set_if_missing_or_empty("durationLabel", raw.get("durationLabel"))
    set_if_missing_or_empty("episodesLabel", raw.get("episodesLabel"))
    set_if_missing_or_empty("sourceUrl", raw.get("sourceUrl"))
    if isinstance(raw.get("models"), list):
        models = [str(m).strip() for m in raw["models"] if isinstance(m, str) and m.strip()]
        if models:
            merged["models"] = models
    if isinstance(raw.get("beats"), list) and raw["beats"]:
        if is_new or not merged.get("beats"):
            merged["beats"] = copy.deepcopy(raw["beats"])
    if raw.get("workflowMode") in ("canvas", "agent-remix"):
        merged["workflowMode"] = raw["workflowMode"]
    if isinstance(raw.get("featured"), bool) and (is_new or "featured" not in merged):
        merged["featured"] = raw["featured"]

    if bundle.get("sha256"):
        merged["bundleUrl"] = bundle["url"]
        merged["bundleSha256"] = bundle["sha256"]
        merged["bundleBytes"] = int(bundle["bytes"])
    else:
        merged.pop("bundleUrl", None)
        merged.pop("bundleSha256", None)
        merged.pop("bundleBytes", None)

    if nodes:
        merged["workflow"] = {"nodes": nodes, "edges": edges}

    if raw.get("createdAt") and not merged.get("createdAt"):
        merged["createdAt"] = raw["createdAt"]
    if raw.get("updatedAt"):
        merged["updatedAt"] = raw["updatedAt"]

    return merged


def resolve_target_locales(
    resource_info: dict[str, Any] | None = None,
    current_doc: dict[str, Any] | None = None,
) -> tuple[str, ...]:
    """Determine the exact locales enabled on the Prism resource instead of hardcoding locales."""
    candidates: list[str] = []

    if isinstance(resource_info, dict):
        res_obj = resource_info.get("resource") if isinstance(resource_info.get("resource"), dict) else {}
        for source in (
            res_obj.get("locales"),
            res_obj.get("localesOverride"),
            resource_info.get("locales"),
        ):
            if isinstance(source, list):
                cleaned = [str(loc).strip() for loc in source if isinstance(loc, str) and loc.strip()]
                if cleaned:
                    candidates = cleaned
                    break

    if not candidates and isinstance(current_doc, dict):
        content = current_doc.get("content")
        if isinstance(content, dict):
            cleaned = [str(k).strip() for k in content.keys() if isinstance(k, str) and k.strip()]
            if cleaned:
                candidates = cleaned

    if not candidates:
        default_locale = None
        if isinstance(current_doc, dict) and isinstance(current_doc.get("defaultLocale"), str):
            default_locale = current_doc["defaultLocale"].strip() or None
        candidates = [default_locale or DEFAULT_LOCALE]

    return tuple(dict.fromkeys(candidates))


def next_dev_semantic_version(current_version: str | None, commit_sha: str) -> str:
    """Derive a valid, collision-free SemVer string for the next dev preview publication."""
    raw_sha = re.sub(r"[^0-9a-fA-F]", "", str(commit_sha or ""))[:8].lower() or "manual"
    match = re.match(r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)", str(current_version or "").strip())
    if match:
        major, minor, patch = int(match.group(1)), int(match.group(2)), int(match.group(3))
        next_core = f"{major}.{minor}.{patch + 1}"
    else:
        next_core = "0.1.0"
    # Prefix SHA with `g` so the prerelease identifier is never an invalid leading-zero numeric token.
    return f"{next_core}-dev.g{raw_sha}"


def resolve_latest_schema_id(
    client: PrismDevWarpClient,
    fallback_schema_id: str | None,
) -> str:
    """Prefer the latest approved/active schema version if available, else keep the dev head schema."""
    try:
        resp = client.query_editorial("schemas")
        items = resp.get("items") if isinstance(resp, dict) else None
        if isinstance(items, list):
            approved = [
                item
                for item in items
                if isinstance(item, dict)
                and isinstance(item.get("id"), str)
                and item.get("status") in ("approved", "active", "published")
            ]
            if approved:
                approved.sort(key=lambda item: int(item.get("version") or 0), reverse=True)
                latest_id = approved[0]["id"].strip()
                if latest_id:
                    return latest_id
    except PrismWarpError:
        pass

    if fallback_schema_id and fallback_schema_id.strip():
        return fallback_schema_id.strip()
    raise PrismWarpError("Unable to determine Prism schemaId for dev publication")


def merge_editorial_content(
    current_content: dict[str, Any],
    manifest: dict[str, Any],
    *,
    locales: Sequence[str] | None = None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Merge staged manifest entries into existing Prism editorial content for active locales."""
    base_content: dict[str, Any] = copy.deepcopy(current_content) if isinstance(current_content, dict) else {}
    if locales is not None:
        target_locales = tuple(dict.fromkeys(str(loc).strip() for loc in locales if str(loc).strip()))
    else:
        existing_locales = [str(k).strip() for k in base_content.keys() if isinstance(k, str) and k.strip()]
        target_locales = tuple(existing_locales) if existing_locales else (DEFAULT_LOCALE,)

    next_content: dict[str, Any] = {}
    entries: list[dict[str, Any]] = manifest.get("templates", [])
    withdrawn_ids = set(manifest.get("withdrawn", []))

    summary: dict[str, Any] = {
        "locales": {},
        "totalChanged": 0,
    }

    for locale in target_locales:
        page = base_content.get(locale)
        if not isinstance(page, dict):
            page = {"pageId": PAGE_ID, "templates": []}
        page["pageId"] = PAGE_ID
        existing_list = page.get("templates")
        if not isinstance(existing_list, list):
            existing_list = []

        git_by_id = {e["id"]: e for e in entries}
        result_list: list[dict[str, Any]] = []
        seen: set[str] = set()
        added: list[str] = []
        updated: list[str] = []
        unchanged: list[str] = []
        removed: list[str] = []
        preserved_cms_only: list[str] = []

        # 1. Preserve existing order for cards still present or CMS-only.
        for item in existing_list:
            if not isinstance(item, dict) or not isinstance(item.get("id"), str):
                continue
            tid = item["id"]
            if tid in git_by_id:
                new_card = _build_git_card_for_locale(git_by_id[tid], locale, item)
                result_list.append(new_card)
                seen.add(tid)
                if new_card != item:
                    updated.append(tid)
                else:
                    unchanged.append(tid)
            elif tid in withdrawn_ids and item.get("source") == "git":
                removed.append(tid)
            else:
                result_list.append(copy.deepcopy(item))
                seen.add(tid)
                preserved_cms_only.append(tid)

        # 2. Append brand-new Git templates (default isVisible: false).
        for entry in entries:
            tid = entry["id"]
            if tid in seen:
                continue
            new_card = _build_git_card_for_locale(entry, locale, None)
            result_list.append(new_card)
            seen.add(tid)
            added.append(tid)

        page["templates"] = result_list
        next_content[locale] = page
        changed_count = len(added) + len(updated) + len(removed)
        summary["totalChanged"] += changed_count
        summary["locales"][locale] = {
            "added": added,
            "updated": updated,
            "unchanged": unchanged,
            "removed": removed,
            "preservedCmsOnly": preserved_cms_only,
        }

    return next_content, summary


def verify_dev_channel_readback(
    channel_doc: dict[str, Any],
    manifest: dict[str, Any],
    *,
    resource_id: str,
    expected_publication_id: str | None = None,
    expected_version_id: str | None = None,
    locales: Sequence[str] | None = None,
) -> str:
    pub_id = channel_doc.get("publicationId")
    if not isinstance(pub_id, str) or not pub_id.strip():
        raise PrismWarpError("preview catalog readback is missing a non-empty publicationId")
    if expected_publication_id and pub_id != expected_publication_id:
        raise PrismWarpError(
            f"preview catalog readback publicationId mismatch: got {pub_id}, expected {expected_publication_id}"
        )
    if expected_version_id and channel_doc.get("versionId") != expected_version_id:
        raise PrismWarpError(
            f"preview catalog readback versionId mismatch: got {channel_doc.get('versionId')}, expected {expected_version_id}"
        )
    if channel_doc.get("resourceId") and channel_doc.get("resourceId") != resource_id:
        raise PrismWarpError(
            f"preview catalog readback resourceId mismatch: got {channel_doc.get('resourceId')}, expected {resource_id}"
        )
    content = channel_doc.get("content")
    if not isinstance(content, dict) or not content:
        raise PrismWarpError("preview catalog readback is missing content map")

    target_locales = (
        tuple(dict.fromkeys(str(loc).strip() for loc in locales if str(loc).strip()))
        if locales
        else tuple(str(k).strip() for k in content.keys() if isinstance(k, str) and k.strip())
    )
    if not target_locales:
        raise PrismWarpError("preview catalog readback has no locales")

    expected_ids = {
        str(entry["id"])
        for entry in manifest.get("templates", [])
        if isinstance(entry, dict) and entry.get("id")
    }
    for locale in target_locales:
        page = content.get(locale)
        if not isinstance(page, dict) or page.get("pageId") != PAGE_ID:
            raise PrismWarpError(f"preview catalog readback missing page {PAGE_ID} for locale {locale}")
        cards = page.get("templates")
        if not isinstance(cards, list):
            raise PrismWarpError(f"preview catalog readback templates for locale {locale} is not a list")
        present_ids = {str(c.get("id")) for c in cards if isinstance(c, dict) and c.get("id")}
        missing_ids = sorted(expected_ids - present_ids)
        if missing_ids:
            raise PrismWarpError(
                f"preview catalog readback for locale {locale} is missing synced templates: {missing_ids}"
            )
    return pub_id


def verify_dev_heads(
    resource_info: dict[str, Any],
    live_doc: dict[str, Any],
    *,
    resource_id: str,
    workspace_id: str,
) -> dict[str, dict[str, Any]]:
    res_obj = resource_info.get("resource")
    if not isinstance(res_obj, dict) or res_obj.get("id") != resource_id or res_obj.get("workspace_id") != workspace_id:
        raise PrismWarpError("Unexpected Prism resource or workspace metadata")
    heads_list = resource_info.get("heads")
    if not isinstance(heads_list, list):
        raise PrismWarpError("Prism resource query omitted heads")
    heads: dict[str, dict[str, Any]] = {
        str(h["environment"]): h
        for h in heads_list
        if isinstance(h, dict) and h.get("environment") and h.get("channel", "default") == "default"
    }
    if "dev" not in heads:
        raise PrismWarpError("Missing dev/default head for OpenTV templates resource")
    dev_head = heads["dev"]
    if (
        dev_head.get("current_publication_id") != live_doc.get("publicationId")
        or dev_head.get("version_id") != live_doc.get("versionId")
    ):
        raise PrismWarpError("Prism dev head differs from the delivered dev/default channel")
    return heads


def publish_dev_candidate(
    client: PrismDevWarpClient,
    *,
    config: PrismWarpConfig,
    actor: str | None,
    base_doc: dict[str, Any],
    heads: dict[str, dict[str, Any]],
    next_content: dict[str, Any],
    schema_id: str,
    commit_sha: str,
    semantic_version: str,
) -> tuple[str, str]:
    """Run the idempotent Prism Machine API v1 dev publication workflow."""
    identity = "/".join((config.resource_id, "dev/default", commit_sha, semantic_version))
    version_id = "ver_" + uuid.uuid5(uuid.NAMESPACE_URL, identity).hex
    digest = hashlib.sha256(
        json.dumps([schema_id, next_content], sort_keys=True, separators=(",", ":")).encode("utf-8")
    ).hexdigest()
    already_live = base_doc.get("versionId") == version_id

    def load_candidate() -> dict[str, Any] | None:
        resp = client.query_editorial("version", id=version_id)
        items = resp.get("items") if isinstance(resp, dict) else None
        if not items:
            return None
        row = items[0]
        raw_note = row.get("note")
        note = json.loads(raw_note) if isinstance(raw_note, str) and raw_note.strip() else {}
        if (
            row.get("id") != version_id
            or row.get("semantic_version") != semantic_version
            or note.get("commit") != commit_sha
            or note.get("sha256") != digest
            or (not already_live and note.get("base") != base_doc.get("publicationId"))
        ):
            raise PrismWarpError("Existing Prism candidate version belongs to a different plan")
        return row

    row = load_candidate()
    if not already_live:
        if not row:
            note_payload = json.dumps(
                {"commit": commit_sha, "base": base_doc.get("publicationId"), "sha256": digest},
                separators=(",", ":"),
            )
            prod_pub_id = heads.get("prod", {}).get("current_publication_id")
            created = client.command_editorial(
                "create-version",
                version_id,
                semanticVersion=semantic_version,
                note=note_payload,
                sourcePublicationId=prod_pub_id,
            )
            if created.get("id") != version_id or created.get("edit_revision") != 1:
                raise PrismWarpError(f"Unexpected Prism create-version result: {created}")
            row = load_candidate()

        if row and row.get("edit_revision") == 1:
            saved = client.command_editorial(
                "replace-contents",
                version_id,
                type="version",
                expectedRevision=1,
                schemaId=schema_id,
                contents={loc: json.dumps(page, ensure_ascii=False) for loc, page in next_content.items()},
            )
            if saved.get("id") != version_id or saved.get("edit_revision") != 2:
                raise PrismWarpError(f"Unexpected Prism replace-contents result: {saved}")
            row = load_candidate()

    if not row or row.get("edit_revision") != 2 or row.get("schema_id") != schema_id:
        raise PrismWarpError("Unexpected Prism candidate revision or schemaId after save")

    for locale, page in next_content.items():
        stored_resp = client.query_editorial("content", type="version", id=version_id, locale=locale)
        stored = stored_resp.get("content") if isinstance(stored_resp, dict) else None
        raw_stored = stored.get("content") if isinstance(stored, dict) else None
        if not isinstance(raw_stored, str) or json.loads(raw_stored) != page:
            raise PrismWarpError(f"Prism candidate content mismatch for locale {locale}")

    publication_id = str(base_doc.get("publicationId") or "")
    if not already_live:
        prior_resp = client.query_editorial(
            "publications",
            versionId=version_id,
            environment="dev",
            channel="default",
        )
        prior_items = prior_resp.get("items") if isinstance(prior_resp, dict) else None
        if prior_items:
            prior_pub = prior_items[0]
            if (
                (actor and prior_pub.get("created_by") != actor)
                or prior_pub.get("version_revision") != 2
                or prior_pub.get("delivery_status") not in ("preparing", "pending", "delivering", "failed")
            ):
                raise PrismWarpError("Inspect existing Prism dev publication before retrying")

        result = client.command_editorial(
            "publish-dev",
            version_id,
            channel="default",
            expectedRevision=2,
            requestId=str(uuid.uuid5(uuid.NAMESPACE_URL, f"{version_id}/dev/default")),
        )
        publication_id = str(result.get("id") or result.get("publicationId") or "")
        if not publication_id:
            raise PrismWarpError(f"Prism publish-dev response omitted publication id: {result}")

    return version_id, publication_id


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Plan or publish staged OpenTV templates to preview catalog")
    parser.add_argument("--staged-dir", required=True, help="Directory produced by template-publication.ts --stage-prism")
    parser.add_argument("--mode", choices=("plan", "publish"), default="plan")
    parser.add_argument("--commit-message", default="", help="Optional Prism editorial commit note")
    parser.add_argument("--version", default="", help="Optional explicit SemVer override for dev publication")
    args = parser.parse_args(argv)

    staged_dir = Path(args.staged_dir).resolve()
    manifest_path = staged_dir / "opentv-templates.json"
    if not manifest_path.is_file():
        print(f"ERROR: Missing staged manifest: {manifest_path}", file=sys.stderr)
        return 1

    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    config = PrismWarpConfig.from_env()
    client = PrismDevWarpClient(config)

    whoami = client.whoami()
    actor = whoami.get("id") if isinstance(whoami.get("id"), str) else None
    print(
        f"Authenticated Prism dev token (workspace={config.workspace_id}, "
        f"resource={config.resource_id}, subject={whoami.get('name') or actor or 'ok'})"
    )

    base_doc = client.get_dev_channel_main()
    resource_info = client.query_editorial("resource")
    heads = verify_dev_heads(
        resource_info,
        base_doc,
        resource_id=config.resource_id,
        workspace_id=config.workspace_id,
    )

    target_locales = resolve_target_locales(resource_info, base_doc)
    current_content = base_doc.get("content") if isinstance(base_doc.get("content"), dict) else {}
    target_schema_id = resolve_latest_schema_id(
        client,
        str(heads["dev"].get("schema_id") or base_doc.get("schemaId") or "") or None,
    )

    next_content, summary = merge_editorial_content(current_content, manifest, locales=target_locales)
    print(
        json.dumps(
            {
                "mode": args.mode,
                "commit": manifest.get("commit"),
                "targetLocales": list(target_locales),
                "schemaId": target_schema_id,
                **summary,
            },
            indent=2,
            ensure_ascii=False,
        )
    )

    if args.mode == "plan":
        print("Plan complete (no changes published).")
        return 0

    if summary["totalChanged"] == 0 and target_schema_id == base_doc.get("schemaId"):
        print("No editorial differences detected; skipping Prism dev publish.")
        return 0

    commit_sha = str(manifest.get("commit") or "manual")
    semantic_version = args.version.strip() or next_dev_semantic_version(base_doc.get("version"), commit_sha)

    version_id, publication_id = publish_dev_candidate(
        client,
        config=config,
        actor=actor,
        base_doc=base_doc,
        heads=heads,
        next_content=next_content,
        schema_id=target_schema_id,
        commit_sha=commit_sha,
        semantic_version=semantic_version,
    )
    print(
        f"Published OpenTV templates to preview catalog "
        f"(version={semantic_version}, versionId={version_id}, publicationId={publication_id})"
    )

    channel_doc = client.get_dev_channel_main()
    pub_id = verify_dev_channel_readback(
        channel_doc,
        manifest,
        resource_id=config.resource_id,
        expected_publication_id=publication_id,
        expected_version_id=version_id,
        locales=target_locales,
    )
    print(f"Verified preview catalog readback (publicationId={pub_id}, locales={list(target_locales)})")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except PrismWarpError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        raise SystemExit(1)
