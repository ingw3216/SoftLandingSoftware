#!/usr/bin/env python3
"""Offline soundscape seeding for SoftLanding's R2 retrieval layer.

Purpose
-------
SoftLanding classifies a user's wish into one of 12 closed-list soundscape
categories and then deterministically retrieves the best LOCAL audio track. Some
categories have no local track yet (coverage GAPS, e.g. meadow, summer_night,
garden, breeze_trees, distant_thunder, neutral_bed, stream). This script fills
those gaps by generating a few short, loopable clips per category with
Stable Audio Open, writing them into ``public/audios/`` and printing JSON
snippets to paste into ``knowledge/evidence-base.v1.json``
(``sensory_mapping.soundscape.sound_library`` and each category's
``local_tracks``).

IMPORTANT
---------
* Run this OFFLINE on a machine with Stable Audio Open installed. SoftLanding
  does NOT generate audio at runtime -- the request path only ever *retrieves*
  local files and flags missing categories as ``needs_generation``.
* Stable Audio Open Small runs on CPU / Apple Silicon (Mac); the full
  ``stabilityai/stable-audio-open-1.0`` benefits from a GPU. Either is fine here
  because this is a one-off, offline seeding step.
* Every generated clip MUST be human-reviewed before use with vulnerable
  participants. The ``guardrail_check`` below is a scaffold, not a substitute for
  a person listening to each file.

This module is intentionally import-light: torch / stable_audio_tools are only
imported inside ``generate_clip`` so the file can be read, parsed and dry-run
without any heavy dependency installed.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from dataclasses import dataclass, field
from typing import List, Optional

# --- Configuration ---------------------------------------------------------

# Model + reproducibility metadata written into every sidecar .json.
MODEL_ID = "stabilityai/stable-audio-open-1.0"
# Stable Audio Open Small (CPU/Mac friendly) alternative:
#   "stabilityai/stable-audio-open-small"
MODEL_VERSION = "stable-audio-open-1.0"

# Output directory (relative to the app root). The engine reads local tracks
# from here via the server's /api/sounds listing.
OUTPUT_DIR = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    "public",
    "audios",
)

CLIPS_PER_CATEGORY = 3
TARGET_SECONDS = 30
# A fixed base seed keeps the whole run reproducible; each clip uses BASE_SEED+n.
BASE_SEED = 20260813


@dataclass
class Category:
    """One soundscape category to seed (mirrors evidence-base.v1.json)."""

    id: str
    gen_prompt: str
    clips: int = CLIPS_PER_CATEGORY
    seconds: int = TARGET_SECONDS
    # Categories that already have a real local track can be skipped by default.
    is_gap: bool = True


# Mirror of the 12 categories in
# knowledge/evidence-base.v1.json -> sensory_mapping.soundscape.categories.
# `is_gap=True` marks categories that currently have no local track and are the
# ones this script is meant to fill.
CATEGORIES: List[Category] = [
    Category("rain_window",
             "gentle steady rain on a window and roof, soft patter, no thunder, calm, seamless loopable ambience",
             is_gap=False),
    Category("ocean_waves",
             "calm ocean waves washing on a beach, rhythmic gentle surf, distant sea, seamless loop",
             is_gap=False),
    Category("forest_birds",
             "peaceful forest at dawn, gentle melodic songbirds, light rustling leaves and breeze, no harsh or alarm calls, loop",
             is_gap=False),
    Category("stream",
             "gentle babbling brook, water flowing over rocks, soft trickle, loop"),
    Category("meadow",
             "open grassy meadow, soft breeze through grass, scattered distant birds and insects, spacious, loop"),
    Category("fireplace",
             "cozy fireplace, gentle wood crackling and ember pops, warm, loop",
             is_gap=False),
    Category("summer_night",
             "calm summer night, crickets and a faint distant owl, gentle night breeze, loop"),
    Category("distant_thunder",
             "gentle rain with soft distant rolling thunder, sheltered indoors, non-startling, loop"),
    Category("garden",
             "quiet garden, songbirds, gentle insects, soft leaves, light fountain trickle, loop"),
    Category("breeze_trees",
             "gentle wind through trees, airy breeze and soft leaf movement, no rain, loop"),
    Category("waterfall",
             "steady gentle waterfall, soft cascade and light spray, calm pool, loop",
             is_gap=False),
    Category("neutral_bed",
             "soft neutral nature ambience, gentle broadband green-noise wash, unobtrusive, loop"),
]


@dataclass
class GenResult:
    """Return value of generate_clip (kept model-agnostic)."""

    path: str
    sample_rate: int
    seconds: int
    seed: int
    ok: bool = True
    error: Optional[str] = None
    warnings: List[str] = field(default_factory=list)


# --- Generation (STUB) -----------------------------------------------------

def generate_clip(prompt: str, seconds: int, seed: int, out_path: str) -> GenResult:
    """Generate ONE clip with Stable Audio Open. STUB -- implement offline.

    TODO(seed): wire the real Stable Audio Open call here. Two supported paths:

    1) diffusers StableAudioPipeline (simplest):

        import torch
        from diffusers import StableAudioPipeline
        import soundfile as sf

        pipe = StableAudioPipeline.from_pretrained(
            MODEL_ID, torch_dtype=torch.float16
        )
        pipe = pipe.to("cuda" if torch.cuda.is_available() else "cpu")
        generator = torch.Generator(pipe.device).manual_seed(seed)  # reproducible
        audio = pipe(
            prompt=prompt,
            negative_prompt="speech, voice, music, melody, singing, harsh, alarm",
            audio_end_in_s=float(seconds),
            num_inference_steps=200,
            generator=generator,
        ).audios[0]
        sf.write(out_path, audio.T.float().cpu().numpy(), pipe.vae.sampling_rate)

    2) stable-audio-tools (reference implementation from Stability AI):

        from stable_audio_tools import get_pretrained_model
        from stable_audio_tools.inference.generation import generate_diffusion_cond
        model, cfg = get_pretrained_model(MODEL_ID)
        # ... set conditioning {"prompt": prompt, "seconds_total": seconds}
        # ... torch.manual_seed(seed) for reproducibility, then write out_path

    Stable Audio Open Small runs on CPU / Apple Silicon; the full model prefers a
    GPU. This function must return a GenResult so the output loop can proceed.
    """
    # Lazy imports so the file parses/dry-runs without heavy deps installed.
    try:
        import torch  # noqa: F401
        import soundfile  # noqa: F401
        # from diffusers import StableAudioPipeline  # noqa: F401
    except Exception as exc:  # ImportError or backend init failure
        return GenResult(
            path=out_path, sample_rate=0, seconds=seconds, seed=seed,
            ok=False,
            error=(
                "Stable Audio Open dependencies are not installed "
                f"({exc}). Install torch + diffusers/stable-audio-tools + "
                "soundfile on an OFFLINE machine, then remove this guard."
            ),
        )

    # --- Real generation goes here (see TODO above). ---------------------
    raise NotImplementedError(
        "generate_clip is a stub. Implement the Stable Audio Open call before "
        "running the seeding loop for real."
    )


# --- Guardrails (STUB) -----------------------------------------------------

def guardrail_check(path: str) -> List[str]:
    """Automated safety screen for a generated clip. STUB -- implement offline.

    Returns a list of problem strings (empty == passed the automated screen).

    TODO(guardrails), all of these should be enforced before a clip is used:
      * Loudness ceiling: measure integrated loudness (e.g. pyloudnorm LUFS) and
        true-peak; reject or normalize anything above the target ceiling so no
        clip is startling.
      * No sudden onsets/transients: reject clips with sharp transients (e.g.
        onset-strength spikes) -- calming ambiences must not contain bangs,
        claps, thunder cracks, or alarm-like stabs.
      * Reject detected speech: run a VAD / speech classifier and reject any clip
        containing intelligible speech or lyrics.
      * Optional: verify seamless loopability (start/end continuity).

    IMPORTANT: passing this automated screen is necessary but NOT sufficient.
    Every clip MUST be human-reviewed (a person actually listening) before it is
    used with vulnerable participants.
    """
    problems: List[str] = []
    # TODO: measure loudness / true-peak and append a problem if over ceiling.
    # TODO: detect sudden onsets/transients and append a problem if present.
    # TODO: run speech/VAD detection and append a problem if speech is found.
    if not os.path.exists(path):
        problems.append(f"missing_file:{path}")
    return problems


# --- Output loop -----------------------------------------------------------

def write_sidecar(clip_path: str, category: Category, seed: int, seconds: int) -> str:
    """Write a reproducibility sidecar (.json) next to the audio clip."""
    sidecar = os.path.splitext(clip_path)[0] + ".json"
    payload = {
        "category_id": category.id,
        "prompt": category.gen_prompt,
        "model_id": MODEL_ID,
        "model_version": MODEL_VERSION,
        "seed": seed,
        "seconds": seconds,
        "file": os.path.basename(clip_path),
        "human_reviewed": False,
    }
    with open(sidecar, "w", encoding="utf-8") as handle:
        json.dump(payload, handle, indent=2)
    return sidecar


def seed_category(category: Category, dry_run: bool) -> List[str]:
    """Generate + guardrail + write all clips for one category.

    Returns the list of basenames successfully produced (for the JSON snippet).
    """
    produced: List[str] = []
    for n in range(1, category.clips + 1):
        seed = BASE_SEED + n
        basename = f"{category.id}_{n}.wav"
        clip_path = os.path.join(OUTPUT_DIR, basename)

        if dry_run:
            print(f"  [dry-run] would generate {basename} "
                  f"(seed={seed}, {category.seconds}s): {category.gen_prompt}")
            continue

        result = generate_clip(category.gen_prompt, category.seconds, seed, clip_path)
        if not result.ok:
            print(f"  [skip] {basename}: {result.error}", file=sys.stderr)
            continue

        problems = guardrail_check(clip_path)
        if problems:
            print(f"  [reject] {basename} failed guardrails: {problems}", file=sys.stderr)
            # Leave the raw file for manual inspection but do not advertise it.
            continue

        write_sidecar(clip_path, category, seed, category.seconds)
        produced.append(basename)
        print(f"  [ok] {basename} (seed={seed}) -- REMEMBER: human review required")
    return produced


def print_paste_snippet(category: Category, produced: List[str]) -> None:
    """Print JSON to paste into sound_library + the category's local_tracks."""
    if not produced:
        return
    # TODO: fill environment/elements from the category's tags in the evidence
    # base when pasting; this snippet seeds the keys with the category id.
    library_entries = {
        name: {"environment": category.id, "elements": []} for name in produced
    }
    print(f"\n// evidence-base.v1.json -> soundscape.categories[id={category.id}].local_tracks:")
    print(json.dumps(produced, indent=2))
    print("// evidence-base.v1.json -> soundscape.sound_library (merge these keys):")
    print(json.dumps(library_entries, indent=2))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dry-run", action="store_true",
                        help="List what would be generated without loading any model.")
    parser.add_argument("--all", action="store_true",
                        help="Seed every category, not just the coverage gaps.")
    parser.add_argument("--only", nargs="*", default=None,
                        help="Seed only these category ids.")
    args = parser.parse_args()

    if not args.dry_run:
        os.makedirs(OUTPUT_DIR, exist_ok=True)

    targets = CATEGORIES
    if args.only:
        wanted = set(args.only)
        targets = [c for c in CATEGORIES if c.id in wanted]
    elif not args.all:
        targets = [c for c in CATEGORIES if c.is_gap]

    if not targets:
        print("Nothing to seed (no matching categories).")
        return 0

    print(f"Seeding {len(targets)} categor{'y' if len(targets) == 1 else 'ies'} "
          f"into {OUTPUT_DIR}")
    print("Runtime generation is OFF in SoftLanding; this is an OFFLINE step.\n")

    all_snippets = []
    for category in targets:
        print(f"[{category.id}] {category.clips} clip(s) x {category.seconds}s")
        produced = seed_category(category, args.dry_run)
        all_snippets.append((category, produced))

    if not args.dry_run:
        print("\n=== Paste-ready snippets for knowledge/evidence-base.v1.json ===")
        for category, produced in all_snippets:
            print_paste_snippet(category, produced)
        print("\nReminder: every clip must be human-reviewed before use with "
              "vulnerable participants.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
