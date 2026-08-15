#!/usr/bin/env python3
"""Engine-free tests for scripts/seed_soundscapes.py.

Runs the ENTIRE seeding path -- argv construction, subprocess launch, guardrail
screen, accept/reject routing, sidecar writing, paste snippet -- against a FAKE
launcher that synthesises WAV files with numpy. No MLX, no Apple Silicon, no
model weights, no network. This is what makes the seeding script testable in CI
and in a Linux container.

    python3 scripts/test_seed_soundscapes.py

Deliberately stdlib-only (unittest), because the whole point is that it runs
where the real engine cannot.
"""

from __future__ import annotations

import json
import math
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest
import wave

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import seed_soundscapes as seed  # noqa: E402

try:
    import numpy as np
except ImportError:  # pragma: no cover
    print("numpy is required to run these tests: python3 -m pip install numpy",
          file=sys.stderr)
    raise SystemExit(3)


SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                      "seed_soundscapes.py")

# A fake sa3: parses the SAME argv the real launcher takes, and writes a WAV
# whose character is chosen by an env var so each test can steer the guardrails.
FAKE_LAUNCHER = r'''#!/usr/bin/env python3
import argparse, math, os, struct, sys, wave

parser = argparse.ArgumentParser()
parser.add_argument("--prompt", required=True)
parser.add_argument("--negative-prompt", default="")
parser.add_argument("--dit", required=True)
parser.add_argument("--decoder", required=True)
parser.add_argument("--seconds", type=int, required=True)
parser.add_argument("--steps", type=int, required=True)
parser.add_argument("--cfg", type=float, required=True)
parser.add_argument("--seed", type=int, required=True)
parser.add_argument("--out", required=True)
args = parser.parse_args()

# Record the argv we were handed so the test can assert on the real interface.
log = os.environ.get("FAKE_SA3_LOG")
if log:
    with open(log, "a", encoding="utf-8") as handle:
        handle.write(" ".join(sys.argv[1:]) + "\n")

mode = os.environ.get("FAKE_SA3_MODE", "calm")
if mode == "fail":
    sys.stderr.write("simulated engine failure\n")
    sys.exit(1)
if mode == "nofile":
    sys.exit(0)

rate = 44100
n = rate * args.seconds
rng = [args.seed & 0xFFFFFFFF]
def rand():
    rng[0] = (1103515245 * rng[0] + 12345) & 0x7FFFFFFF
    return rng[0] / 0x7FFFFFFF * 2.0 - 1.0

frames = bytearray()
amp = {"calm": 0.05, "loud": 0.9, "quiet": 0.0005}.get(mode, 0.05)
prev = 0.0
for i in range(n):
    # One-pole low-passed noise: a steady, transient-free bed.
    prev = 0.98 * prev + 0.02 * rand()
    value = prev * amp * 12.0
    if mode == "bang" and rate * 5 <= i < rate * 5 + 400:
        value += 0.85 * math.sin(2 * math.pi * 900 * i / rate)
    value = max(-1.0, min(1.0, value))
    sample = int(value * 32767)
    frames += struct.pack("<hh", sample, sample)

os.makedirs(os.path.dirname(args.out) or ".", exist_ok=True)
with wave.open(args.out, "wb") as handle:
    handle.setnchannels(2)
    handle.setsampwidth(2)
    handle.setframerate(rate)
    handle.writeframes(bytes(frames))
'''


def write_fake_launcher(directory: str) -> str:
    path = os.path.join(directory, "sa3")
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(FAKE_LAUNCHER.replace("#!/usr/bin/env python3",
                                           f"#!{sys.executable}", 1))
    os.chmod(path, os.stat(path).st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
    return path


def write_wav(path: str, samples, rate: int = 44100) -> None:
    data = np.clip(np.asarray(samples, dtype=np.float64), -1.0, 1.0)
    if data.ndim == 1:
        data = data[:, None]
    pcm = (data * 32767.0).astype("<i2")
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    with wave.open(path, "wb") as handle:
        handle.setnchannels(data.shape[1])
        handle.setsampwidth(2)
        handle.setframerate(rate)
        handle.writeframes(pcm.tobytes())


def calm_bed(seconds: float = 6.0, rate: int = 44100, rms: float = 0.09):
    """Mildly low-passed noise, normalised to a target RMS.

    Level is set by RMS, not by peak: the guardrail's loudness window is an
    energy measure, so a peak-normalised fixture would land at an arbitrary
    LUFS depending only on the crest factor.
    """
    generator = np.random.default_rng(7)
    noise = generator.standard_normal(int(seconds * rate))
    # 8-tap moving average: rolls off above ~3 kHz but keeps real mid-band
    # energy, so the BS.1770 high-pass does not simply delete the signal.
    smoothed = np.convolve(noise, np.ones(8) / 8.0, mode="same")
    current = float(np.sqrt(np.mean(smoothed ** 2))) or 1.0
    return smoothed * (rms / current)


class SeedDerivationTests(unittest.TestCase):
    def test_seed_is_deterministic_across_processes(self):
        first = seed.derive_seed("meadow", 1)
        second = seed.derive_seed("meadow", 1)
        self.assertEqual(first, second)
        # A separate interpreter must agree -- this is the whole reason
        # derive_seed uses zlib.crc32 instead of the (per-process salted)
        # builtin hash().
        out = subprocess.run(
            [sys.executable, "-c",
             "import sys; sys.path.insert(0, %r); import seed_soundscapes as s;"
             " print(s.derive_seed('meadow', 1))" % os.path.dirname(SCRIPT)],
            capture_output=True, text=True, check=True)
        self.assertEqual(int(out.stdout.strip()), first)

    def test_seeds_differ_per_category_and_index(self):
        values = {seed.derive_seed(cat.id, n)
                  for cat in seed.CATEGORIES for n in (1, 2, 3)}
        self.assertEqual(len(values), len(seed.CATEGORIES) * 3)

    def test_seed_is_stable_against_category_reordering(self):
        # Derivation must depend on the id, not on the list position.
        self.assertNotEqual(seed.derive_seed("meadow", 1),
                            seed.derive_seed("garden", 1))


class CommandTests(unittest.TestCase):
    def test_argv_matches_the_real_launcher_interface(self):
        params = seed.GenParams(launcher="/tmp/sa3")
        argv = seed.build_command("a calm bed", 30, 123, "/tmp/out.wav", params)
        self.assertEqual(argv[0], "/tmp/sa3")
        flags = {argv[i]: argv[i + 1] for i in range(1, len(argv), 2)}
        # Every flag below appears verbatim in tools/install_stable_audio.sh's
        # smoke test or docs/STABLE_AUDIO_SETUP.md's parameter table.
        self.assertEqual(set(flags), {
            "--prompt", "--negative-prompt", "--dit", "--decoder",
            "--seconds", "--steps", "--cfg", "--seed", "--out",
        })
        self.assertEqual(flags["--prompt"], "a calm bed")
        self.assertEqual(flags["--negative-prompt"], seed.NEGATIVE_PROMPT)
        self.assertEqual(flags["--dit"], "sm-music")
        self.assertEqual(flags["--decoder"], "same-s")
        self.assertEqual(flags["--seconds"], "30")
        self.assertEqual(flags["--seed"], "123")
        self.assertEqual(flags["--out"], "/tmp/out.wav")

    def test_negative_prompt_covers_the_required_terms(self):
        for term in ("vocals", "speech", "drums", "sudden transients", "sharp attack"):
            self.assertIn(term, seed.NEGATIVE_PROMPT)

    def test_cfg_default_is_above_one(self):
        # At cfg == 1.0 classifier-free guidance never evaluates the negative
        # branch, so --negative-prompt would be silently inert.
        self.assertGreater(seed.DEFAULT_CFG, 1.0)


class LauncherStatusTests(unittest.TestCase):
    def test_missing_launcher_gives_install_hint_not_traceback(self):
        ok, message = seed.launcher_status("/definitely/not/here/sa3")
        self.assertFalse(ok)
        self.assertIn("install_stable_audio.sh", message)
        self.assertIn("STABLE_AUDIO_LAUNCHER", message)

    def test_non_executable_launcher_is_rejected_with_chmod_hint(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "sa3")
            with open(path, "w") as handle:
                handle.write("#!/bin/sh\n")
            os.chmod(path, 0o644)
            ok, message = seed.launcher_status(path)
            self.assertFalse(ok)
            self.assertIn("chmod +x", message)

    def test_generate_clip_reports_missing_launcher_without_raising(self):
        result = seed.generate_clip("x", 1, 1, "/tmp/never.wav",
                                    seed.GenParams(launcher="/nope/sa3"))
        self.assertFalse(result.ok)
        self.assertIn("launcher not found", result.error)


class GuardrailTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def _path(self, name: str) -> str:
        return os.path.join(self.tmp, name)

    def test_calm_bed_passes(self):
        path = self._path("calm.wav")
        write_wav(path, calm_bed())
        problems, metrics = seed.guardrail_check(path)
        self.assertEqual(problems, [], f"unexpected rejection: {problems}\n{metrics}")
        self.assertIsNotNone(metrics["loudness"]["integrated_lufs"])
        self.assertLessEqual(metrics["loudness"]["true_peak_dbtp"],
                             seed.TRUE_PEAK_MAX_DBTP)

    def test_too_loud_is_rejected(self):
        path = self._path("loud.wav")
        write_wav(path, calm_bed(rms=0.5))
        problems, _ = seed.guardrail_check(path)
        self.assertTrue(any(p.startswith("too_loud") or p.startswith("true_peak_over")
                            or p.startswith("clipping") for p in problems), problems)

    def test_too_quiet_is_rejected(self):
        path = self._path("quiet.wav")
        write_wav(path, calm_bed(rms=0.002))
        problems, _ = seed.guardrail_check(path)
        self.assertTrue(any(p.startswith("too_quiet") for p in problems), problems)

    def test_sudden_transient_is_rejected(self):
        rate = 44100
        signal = calm_bed(seconds=6.0, rate=rate)
        # A 10 ms burst -- the "thunder crack / door slam" failure mode.
        onset = int(3.0 * rate)
        t = np.arange(int(0.010 * rate)) / rate
        signal[onset:onset + t.size] += 0.5 * np.sin(2 * math.pi * 900 * t)
        path = self._path("bang.wav")
        write_wav(path, signal)
        problems, metrics = seed.guardrail_check(path)
        self.assertTrue(
            any(p.startswith("sudden_onset") or p.startswith("envelope_jump")
                or p.startswith("too_many_transients") for p in problems),
            f"{problems} / {metrics['transients']} / {metrics['envelope']}")

    def test_missing_file_is_a_problem_not_a_crash(self):
        problems, _ = seed.guardrail_check(self._path("nope.wav"))
        self.assertTrue(problems[0].startswith("missing_file"))

    def test_empty_file_is_a_problem_not_a_crash(self):
        path = self._path("empty.wav")
        open(path, "wb").close()
        problems, _ = seed.guardrail_check(path)
        self.assertTrue(problems[0].startswith("empty_file"))

    def test_metrics_carry_the_thresholds_they_were_judged_against(self):
        path = self._path("calm2.wav")
        write_wav(path, calm_bed())
        _, metrics = seed.guardrail_check(path)
        self.assertEqual(metrics["loudness"]["window_lufs"],
                         [seed.LUFS_MIN, seed.LUFS_MAX])
        self.assertEqual(metrics["transients"]["onset_peak_ratio_max"],
                         seed.ONSET_PEAK_RATIO_MAX)
        self.assertEqual(metrics["envelope"]["max_rise_db_ceiling"],
                         seed.ENVELOPE_JUMP_MAX_DB)

    def test_builtin_loudness_meter_tracks_a_known_level(self):
        # BS.1770 calibration: a 0 dBFS 1 kHz sine in ONE channel reads
        # -3.01 LKFS (the -0.691 offset cancels K-weighting's +0.69 dB at
        # 1 kHz). Here the sine is 0.5 amplitude in BOTH channels:
        #   z_ch = (0.5^2 / 2) * 10^0.069 = 0.1465, summed over 2 channels
        #   -0.691 + 10*log10(0.293) = -6.02 LUFS.
        # If this drifts, the meter is wrong -- not the expectation.
        rate = 44100
        t = np.arange(int(5 * rate)) / rate
        sine = 0.5 * np.sin(2 * math.pi * 1000 * t)
        path = self._path("sine.wav")
        write_wav(path, np.stack([sine, sine], axis=1))
        samples, read_rate = seed.read_audio(path)
        lufs, meter = seed.integrated_loudness(samples, read_rate)
        self.assertTrue(math.isfinite(lufs))
        self.assertAlmostEqual(lufs, -6.0, delta=0.6, msg=f"{lufs} via {meter}")


class CheckOnlyTests(unittest.TestCase):
    """--check-only is the contract the Node server depends on (B2)."""

    def setUp(self):
        self.tmp = tempfile.mkdtemp()

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def _run(self, *paths):
        return subprocess.run([sys.executable, SCRIPT, "--check-only", *paths],
                              capture_output=True, text=True)

    def test_pass_exits_zero_with_json(self):
        path = os.path.join(self.tmp, "calm.wav")
        write_wav(path, calm_bed())
        out = self._run(path)
        self.assertEqual(out.returncode, 0, out.stderr)
        payload = json.loads(out.stdout)
        self.assertTrue(payload["ok"])
        self.assertEqual(len(payload["results"]), 1)
        self.assertIn("integrated_lufs", payload["results"][0]["metrics"]["loudness"])
        self.assertIn("thresholds", payload)

    def test_reject_exits_two_with_reasons(self):
        path = os.path.join(self.tmp, "quiet.wav")
        write_wav(path, calm_bed(rms=0.00002))
        out = self._run(path)
        self.assertEqual(out.returncode, 2, out.stderr)
        payload = json.loads(out.stdout)
        self.assertFalse(payload["ok"])
        self.assertTrue(payload["results"][0]["problems"])

    def test_unreadable_file_exits_three_with_hint(self):
        path = os.path.join(self.tmp, "garbage.wav")
        with open(path, "wb") as handle:
            handle.write(b"not a wav at all")
        out = self._run(path)
        self.assertEqual(out.returncode, 3, out.stdout + out.stderr)
        payload = json.loads(out.stdout)
        self.assertFalse(payload["ok"])
        self.assertIn("hint", payload)

    def test_stdout_is_pure_json(self):
        # The server parses stdout directly; a stray print would break it.
        path = os.path.join(self.tmp, "calm.wav")
        write_wav(path, calm_bed())
        out = self._run(path)
        json.loads(out.stdout)  # raises if anything else was printed


class EndToEndSeedingTests(unittest.TestCase):
    """Full seeding loop against the fake launcher."""

    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.launcher = write_fake_launcher(self.tmp)
        self.log = os.path.join(self.tmp, "argv.log")
        self._pending = seed.PENDING_REVIEW_DIR
        seed.PENDING_REVIEW_DIR = os.path.join(self.tmp, "pending_review")
        os.environ["FAKE_SA3_LOG"] = self.log

    def tearDown(self):
        seed.PENDING_REVIEW_DIR = self._pending
        os.environ.pop("FAKE_SA3_LOG", None)
        os.environ.pop("FAKE_SA3_MODE", None)
        shutil.rmtree(self.tmp, ignore_errors=True)

    def _category(self, clips=1, seconds=4):
        return seed.Category("meadow", "open grassy meadow, soft breeze",
                             clips=clips, seconds=seconds)

    def test_accepted_clip_lands_in_pending_review_with_sidecar(self):
        os.environ["FAKE_SA3_MODE"] = "calm"
        category = self._category()
        params = seed.GenParams(launcher=self.launcher)
        produced = seed.seed_category(category, dry_run=False, params=params)
        self.assertEqual(produced, ["gen_meadow_1.wav"], produced)

        clip = os.path.join(seed.PENDING_REVIEW_DIR, "meadow", "gen_meadow_1.wav")
        self.assertTrue(os.path.exists(clip))
        with open(os.path.splitext(clip)[0] + ".json", encoding="utf-8") as handle:
            sidecar = json.load(handle)
        self.assertTrue(sidecar["guardrail_passed"])
        self.assertFalse(sidecar["human_reviewed"])
        self.assertEqual(sidecar["engine"]["model_version"], seed.MODEL_VERSION)
        self.assertEqual(sidecar["engine"]["backend"], seed.MODEL_BACKEND)
        self.assertEqual(sidecar["seed"], seed.derive_seed("meadow", 1))
        self.assertEqual(sidecar["negative_prompt"], seed.NEGATIVE_PROMPT)
        self.assertIn("--negative-prompt", sidecar["engine"]["command"])

    def test_output_never_lands_in_the_served_library_root(self):
        os.environ["FAKE_SA3_MODE"] = "calm"
        seed.seed_category(self._category(), dry_run=False,
                           params=seed.GenParams(launcher=self.launcher))
        # Everything must be under pending_review/<category>/, never top level:
        # /api/sounds lists top-level files only, so this is what keeps an
        # unreviewed clip out of the retrieval layer.
        top_level = [name for name in os.listdir(seed.PENDING_REVIEW_DIR)
                     if os.path.isfile(os.path.join(seed.PENDING_REVIEW_DIR, name))]
        self.assertEqual(top_level, [])

    def test_rejected_clip_is_moved_to_rejected_with_reasons(self):
        os.environ["FAKE_SA3_MODE"] = "loud"
        category = self._category()
        produced = seed.seed_category(category, dry_run=False,
                                      params=seed.GenParams(launcher=self.launcher))
        self.assertEqual(produced, [])
        accepted = os.path.join(seed.PENDING_REVIEW_DIR, "meadow", "gen_meadow_1.wav")
        rejected = os.path.join(seed.PENDING_REVIEW_DIR, "meadow", "rejected",
                                "gen_meadow_1.wav")
        self.assertFalse(os.path.exists(accepted))
        self.assertTrue(os.path.exists(rejected))
        with open(os.path.splitext(rejected)[0] + ".json", encoding="utf-8") as handle:
            sidecar = json.load(handle)
        self.assertFalse(sidecar["guardrail_passed"])
        self.assertTrue(sidecar["guardrail_problems"])

    def test_engine_failure_is_skipped_not_fatal(self):
        os.environ["FAKE_SA3_MODE"] = "fail"
        produced = seed.seed_category(self._category(), dry_run=False,
                                      params=seed.GenParams(launcher=self.launcher))
        self.assertEqual(produced, [])

    def test_engine_silently_producing_nothing_is_caught(self):
        os.environ["FAKE_SA3_MODE"] = "nofile"
        produced = seed.seed_category(self._category(), dry_run=False,
                                      params=seed.GenParams(launcher=self.launcher))
        self.assertEqual(produced, [])

    def test_launcher_receives_the_derived_seed(self):
        os.environ["FAKE_SA3_MODE"] = "calm"
        seed.seed_category(self._category(clips=2), dry_run=False,
                           params=seed.GenParams(launcher=self.launcher))
        with open(self.log, encoding="utf-8") as handle:
            lines = handle.read().strip().splitlines()
        self.assertEqual(len(lines), 2)
        for index, line in enumerate(lines, start=1):
            self.assertIn(f"--seed {seed.derive_seed('meadow', index)}", line)


class DryRunCliTests(unittest.TestCase):
    def test_dry_run_lists_the_seven_gap_categories(self):
        out = subprocess.run([sys.executable, SCRIPT, "--dry-run"],
                             capture_output=True, text=True)
        self.assertEqual(out.returncode, 0, out.stderr)
        gaps = [c.id for c in seed.CATEGORIES if c.is_gap]
        self.assertEqual(len(gaps), 7, gaps)
        for category_id in gaps:
            self.assertIn(f"[{category_id}]", out.stdout)
        for category in seed.CATEGORIES:
            if not category.is_gap:
                self.assertNotIn(f"[{category.id}]", out.stdout)
        self.assertIn("--negative-prompt", out.stdout)
        self.assertIn("pending_review", out.stdout)

    def test_dry_run_writes_nothing(self):
        before = os.path.exists(seed.PENDING_REVIEW_DIR)
        subprocess.run([sys.executable, SCRIPT, "--dry-run"],
                       capture_output=True, text=True)
        self.assertEqual(os.path.exists(seed.PENDING_REVIEW_DIR), before)

    def test_only_and_clips_flags(self):
        out = subprocess.run(
            [sys.executable, SCRIPT, "--dry-run", "--only", "meadow",
             "--clips", "2", "--seconds", "12"],
            capture_output=True, text=True)
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertIn("gen_meadow_1.wav", out.stdout)
        self.assertIn("gen_meadow_2.wav", out.stdout)
        self.assertNotIn("gen_meadow_3.wav", out.stdout)
        self.assertIn("--seconds 12", out.stdout)

    def test_unknown_category_is_rejected(self):
        out = subprocess.run([sys.executable, SCRIPT, "--dry-run", "--only", "nope"],
                             capture_output=True, text=True)
        self.assertEqual(out.returncode, 2)

    def test_missing_launcher_is_fatal_for_a_real_run(self):
        env = dict(os.environ, STABLE_AUDIO_LAUNCHER="/definitely/not/here/sa3")
        out = subprocess.run([sys.executable, SCRIPT, "--only", "meadow"],
                             capture_output=True, text=True, env=env)
        self.assertEqual(out.returncode, 3)
        self.assertIn("install_stable_audio.sh", out.stderr)


if __name__ == "__main__":
    unittest.main(verbosity=2)
