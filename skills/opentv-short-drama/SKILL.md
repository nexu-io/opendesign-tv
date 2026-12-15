---
name: opentv-short-drama
description: End-to-end 9:16 vertical AI short drama (短剧) production playbook for OpenTV: premise -> entity extraction & consistency lock -> character sheet -> keyframes -> H3/HappyWan/lipsync/extend clips -> multi-speaker TTS/BGM -> FFmpeg + SRT final.mp4.
---

# OpenTV Short Drama (9:16 竖屏短剧) Playbook

Use this playbook whenever the user asks to produce a live-action style or cinematic vertical short drama (`aspectRatio: '9:16'`, target resolution `1080x1920` or `720x1280`).

## 1. Recommended 1/10-Cost & Specialty Model Stack

| Stage | Recommended Model (`budget-10x`) | Standard / Flagship Alternative | Notes |
| --- | --- | --- | --- |
| Script & Entity Extraction (`text` / `director`) | `deepseek-ai/deepseek-v4.1-flash` ($0.14/1M tok) | `openai/gpt-6.3-astra-codex` | Strong Chinese/English drama hooks & structured `StoryEntity` JSON |
| Keyframes & Character Sheets (`image`) | `google/nano-banana-3/text-to-image` ($0.017/img) | `openai/gpt-image-2.6-flare/text-to-image` | Use `google/nano-banana-3/edit` with locked character refs |
| Image Upscale (`image` `mode: 'upscale'`) | `atlascloud/image-upscaler` ($0.01/img) | — | Sharpen hero keyframes before I2V |
| Shot Video Clips (`video`) | `minimax/h3-developer/image-to-video` ($0.015/s) or `alibaba/happywan/image-to-video` ($0.045/s) | `sand-ai/magi-2/image-to-video` ($0.08/s) or `bytedance/seedance-2.5/image-to-video` ($0.125/s) | H3 Developer is ~1/8–1/10 the cost of Seedance 2.5 |
| Reference / First-Last / Extend (`video`) | `minimax/h3-fast/reference-to-video` ($0.044/s), `alibaba/happywan/video-extend` ($0.045/s) | `black-forest-labs/flux-3/first-last-frame-to-video` ($0.17) | Lock character appearance or bridge keyframes seamlessly |
| Lip-Sync & Video Upscale (`video`) | `veed/lipsync` ($0.013), `atlascloud/video-upscaler` ($0.018) | `sync/lipsync-v3` ($0.22) | Sync close-up dialogue clips to TTS audio |
| Multi-Speaker TTS (`audio`) | `google/gemini-2.5-flash-tts` ($0.004/req) or `alibaba/qwen-audio-3.1-tts-flash/text-to-speech` ($0.003/req) | `elevenlabs/v4-turbo/text-to-speech` | Assign distinct `voiceId` (`Zephyr`, `Puck`, `Kore`, `Fenrir`) per character |
| SFX & BGM (`audio`) | `elevenlabs/sfx-v3/text-to-sound-effects` / `minimax/music-3.0` | `elevenlabs/music-v2.5/text-to-music` | Tag `audioTrackKind: 'bgm'` (auto-ducked 0.25) or `'sfx'` |

## 2. Short Drama Production Discipline

1. **3-Second Viral Hook (`rhythm-hook-3s`)**: Shot 1 must open with immediate visual/emotional stakes and a sharp opening line.
2. **Vertical 9:16 Safe Zone (`comp-vertical-rule-thirds`)**: Frame characters in the upper two-thirds; leave the bottom 20–25% uncluttered for SRT dialogue subtitles.
3. **Entity Extraction + Consistency Lock**:
   - Run `opentv_extract_entities` on the premise/script first (`createCharacterNodes: true`) to generate `StoryEntity` records with fixed `voiceId`s and turnaround reference images.
   - Enable `consistencyLock` (`locked: true`) on the canvas so every shot keyframe and Ref2V clip automatically inherits character descriptions and reference images.
4. **A/B Branching & Take History**:
   - Compare `minimax/h3-developer` vs `alibaba/happywan` on pivotal shots using A/B sibling `video` nodes wired to the same keyframe `image`.
   - Iterate prompts freely: every re-run saves a new entry in `takeHistory` (`v1 / v2`) so you can roll back anytime.
5. **Lip-Sync + Multi-Track Audio + SRT Subtitles**:
   - For close-up speaking shots, chain `shot-video` + `vo-audio` into a `video` node with `mode: 'lipsync'` (`veed/lipsync`).
   - Tag dialogue `audio` nodes with `audioTrackKind: 'voiceover'` + character `voiceId`, underscore with `audioTrackKind: 'bgm'`, and pass `subtitlesSrt` into `opentv_stitch_video` / `editor` to burn/mux `.srt` tracks into `final.mp4`.

## 3. Canvas Graph Blueprint (4-Shot Short Drama)

1. `premise` (`text`) + `director` (`director`) — Or instantiate the built-in `9:16 都市悬疑短剧模板` via `opentv_instantiate_template`.
2. `char-lead` (`image`) — Character turnaround sheet (`role: 'character'`), locked via `consistencyLock`.
3. `shot-1-img` .. `shot-N-img` (`image`) — Keyframe for each shot, wired from `char-lead` + `director`.
4. `shot-1-vid` .. `shot-N-vid` (`video`) — Wired from `shot-k-img`, optionally chained into `lipsync` (`veed/lipsync`), `extend` (`alibaba/happywan/video-extend`), or `upscale` (`atlascloud/video-upscaler`).
5. `vo-1` .. `vo-N` (`audio`, `audioTrackKind: 'voiceover'`, per-character `voiceId`) + `bgm-main` (`audio`, `audioTrackKind: 'bgm'`) + `sfx-*` (`audio`, `audioTrackKind: 'sfx'`).
6. `final-editor` (`editor`) — Wired from all final `video` clips and `audio` stems, outputting `720x1280` or `1080x1920` `final.mp4` + `.srt`.

## 4. Execution Gate & Verification Checklist

- **Build First, Spend After Confirmation**: Construct the complete 9:16 DAG with `opentv_extract_entities` and `opentv_batch_build_workflow`, list every shot's model, duration, and estimated USD cost, and pause for user confirmation before running `opentv_run_node` or `opentv_run_workflow` (unless the user explicitly asked to run generation immediately).
- Check every generated asset exists inside `<projectRoot>/assets/` and validate playability via `opentv_inspect_media`.
- Run `opentv_stitch_video` (or execute the `editor` node) and verify `final.mp4` has valid `h264` + `aac` streams, optional `mov_text` subtitle track, and non-zero duration.
- Calculate total cost and compare against Seedance 2.5 (`totalSeconds * $0.125`) to surface the cost-savings ratio.
