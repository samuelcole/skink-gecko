import hashlib
import http.client
import json
import os
import re
import socket
import tempfile
import time
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import SimpleNamespace
from urllib.parse import urlsplit

import e2e


MODEL_BYTES = 5_060_482_240


class FakeClock:
    """A virtual clock for wait_for_slow_native_turn, so NativeProgressDecision can
    exercise minutes of bounded waiting without any real delay or flakiness."""

    def __init__(self):
        self.t = 0.0

    def now(self):
        return self.t

    def sleep(self, seconds):
        self.t += seconds


class NativeProgressDecision(unittest.TestCase):
    """SKK-398: the bounded, progress-aware wait behind check_recalled_answer,
    exercised directly against a fabricated native-agent log -- no packaged app,
    no Marionette, no real model. This is a harness-level unit test of the
    decision logic in e2e.wait_for_slow_native_turn / e2e.native_turn_events,
    not an end-to-end run."""

    def log(self, *lines):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        path = Path(tmp.name) / "native.log"
        path.write_text("".join(line + "\n" for line in lines))
        return path

    def launch_line(self, task):
        return f"0.00.000.000 I slot launch_slot_: id  0 | task {task} | processing task, is_child = 0"

    def progress_line(self, task, tokens, progress, elapsed=1.0, rate=1.0):
        # llama.cpp right-pads n_tokens and t to a fixed column width, e.g.
        # "n_tokens =   2048" and "t =  37.54 s" (real archived examples), not
        # the single space a hand-written line might use -- the regex that
        # reads this must tolerate that padding, so the fixture reproduces it.
        return (f"0.00.000.000 I slot print_timing: id  0 | task {task} | prompt processing, "
                f"n_tokens = {tokens:>7}, progress = {progress:.3f}, "
                f"t = {elapsed:>7.2f} s / {rate:.2f} tokens per second")

    def eval_done_line(self, task, tokens, ms=1000.0):
        return (f"0.00.000.000 I slot print_timing: id  0 | task {task} | prompt eval time = "
                f"{ms:>11.2f} ms / {tokens:>6} tokens (1.00 ms per token, 1.00 tokens per second)")

    def release_line(self, task, tokens):
        return (f"0.00.000.000 I slot      release: id  0 | task {task} | stop processing: "
                f"n_tokens = {tokens}, truncated = 0")

    def old_flat_wait(self, check, clock, timeout=60):
        """Mirrors the pre-SKK-398 e2e.Skink.wait exactly: a flat deadline with
        no log awareness at all. Used only to show that a replay genuinely
        failed under the old rule, on its own independent FakeClock."""
        deadline = clock.t + timeout
        while clock.t < deadline:
            if check():
                return True
            clock.sleep(0.1)
        return False

    # ---- native_turn_events: the log parser, on its own ----

    def test_native_turn_events_parses_launch_progress_eval_and_release(self):
        path = self.log(
            "unrelated startup noise, no event here",
            self.launch_line(7),
            self.progress_line(7, 2048, 0.61, 37.54, 54.56),
            self.eval_done_line(7, 3375, ms=38020.59),
            self.release_line(7, 3378),
        )
        events = e2e.native_turn_events(path)
        self.assertEqual([event["kind"] for event in events], ["launch", "progress", "eval_done", "release"])
        self.assertTrue(all(event["task"] == 7 for event in events))
        self.assertEqual(events[1]["tokens"], 2048)
        self.assertAlmostEqual(events[1]["progress"], 0.61)
        self.assertAlmostEqual(events[1]["rate"], 54.56)
        self.assertEqual(events[2]["tokens"], 3375)
        self.assertEqual(events[3]["tokens"], 3378)

    def test_native_turn_events_on_a_missing_log_is_empty(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.assertEqual(e2e.native_turn_events(Path(tmp.name) / "missing.log"), [])

    def test_native_turn_events_on_an_empty_log_is_empty(self):
        self.assertEqual(e2e.native_turn_events(self.log("unrelated startup noise")), [])

    def test_native_turn_events_excludes_content_before_the_offset(self):
        # The log is append-mode and outlives a single turn; offset is this
        # turn's own request's starting point, taken before send_question, so
        # an earlier turn's task is never even read, not merely outranked.
        path = self.log(self.launch_line(1), self.progress_line(1, 3276, 0.97, 50.0, 60.0))
        offset = path.stat().st_size
        with path.open("a") as handle:
            handle.write(self.launch_line(2) + "\n")
        events = e2e.native_turn_events(path, offset)
        self.assertEqual([event["task"] for event in events], [2])

    # ---- wait_for_slow_native_turn: the normal and SKK-396-slow cases ----

    def test_succeeds_fast_in_the_normal_case(self):
        # Within base_timeout, this is exactly e2e.Skink.wait: no log needed.
        clock = FakeClock()
        path = self.log()
        calls = iter([False, False, True])
        e2e.wait_for_slow_native_turn(lambda: next(calls), "saved answer", path, now=clock.now, sleep=clock.sleep)
        self.assertLess(clock.t, 60)

    def test_keeps_waiting_past_base_timeout_while_progress_advances(self):
        # The SKK-396 case: a flat 60s deadline would fail this turn at t=60, even
        # though the model is correctly, slowly working. A launch, then forward
        # progress logged every so often, should carry the wait to the answer at
        # t=90.
        clock = FakeClock()
        path = self.log(self.launch_line(1))
        calls = [0]

        def check():
            return clock.t >= 90

        def sleep(seconds):
            clock.sleep(seconds)
            calls[0] += 1
            if calls[0] % 20 == 0:
                with path.open("a") as handle:
                    handle.write(self.progress_line(1, calls[0], min(clock.t / 90, 1.0), clock.t) + "\n")

        e2e.wait_for_slow_native_turn(check, "saved answer", path, now=clock.now, sleep=sleep)
        self.assertGreaterEqual(clock.t, 90)

    def test_slow_first_batch_before_any_progress_is_not_mistaken_for_a_stall(self):
        # Below about 34 tokens/second, llama.cpp logs nothing until the first
        # big batch finishes -- real SKK-396 evidence shows gaps up to 37.5s
        # with no progress line at all yet. The launch line alone must count
        # as activity, so this must not fail at base_timeout just because no
        # progress line has appeared yet (that was the exact false failure
        # SKK-398 is fixing).
        clock = FakeClock()
        path = self.log(self.launch_line(9))
        wrote = [False]

        def check():
            return clock.t >= 75

        def sleep(seconds):
            clock.sleep(seconds)
            if clock.t >= 70 and not wrote[0]:
                wrote[0] = True
                with path.open("a") as handle:
                    handle.write(self.progress_line(9, 2048, 0.61, 70.0, 29.3) + "\n")

        e2e.wait_for_slow_native_turn(check, "saved answer", path, now=clock.now, sleep=sleep)
        self.assertGreaterEqual(clock.t, 75)

    def test_ignores_stale_progress_from_an_earlier_turn_with_more_tokens(self):
        # An earlier turn in the same append-only log reached far more tokens
        # than this turn's own task ever will. Comparing raw token counts
        # across tasks (instead of scoping to this turn's own task, found
        # after the offset) would misread this new task's real-but-smaller
        # progress as "no advance" -- SKK-398's logic gap #1.
        clock = FakeClock()
        path = self.log(
            self.launch_line(1),
            self.progress_line(1, 3276, 0.97, 50.0, 60.0),
            self.eval_done_line(1, 3375),
            self.release_line(1, 3378),
        )
        offset = path.stat().st_size
        calls = [0]

        def check():
            return clock.t >= 2

        def sleep(seconds):
            clock.sleep(seconds)
            calls[0] += 1
            with path.open("a") as handle:
                if calls[0] == 1:
                    handle.write(self.launch_line(2) + "\n")
                elif calls[0] == 2:
                    handle.write(self.progress_line(2, 200, 0.1, 1.0, 50.0) + "\n")

        # task 2's own 200 tokens, well below task 1's 3276, must still count
        # as real forward progress and must not be read as a stall: this must
        # succeed well inside stall_timeout, not just avoid an immediate
        # false failure.
        e2e.wait_for_slow_native_turn(check, "saved answer", path, offset,
                                       base_timeout=1, stall_timeout=3, ceiling=20,
                                       now=clock.now, sleep=sleep)
        self.assertGreaterEqual(clock.t, 2)

    def test_a_later_unrelated_task_does_not_mask_our_own_release(self):
        # Other tasks can launch after this turn's own (a background or
        # follow-up request); their activity must never be mistaken for this
        # turn's own task still working, and must never mask that our own
        # task already finished without a saved answer.
        clock = FakeClock()
        path = self.log(self.launch_line(5), self.progress_line(5, 1000, 0.5, 5.0, 100.0))
        calls = [0]

        def sleep(seconds):
            clock.sleep(seconds)
            calls[0] += 1
            with path.open("a") as handle:
                if calls[0] == 1:
                    handle.write(self.eval_done_line(5, 2000) + "\n")
                    handle.write(self.release_line(5, 2003) + "\n")
                elif calls[0] == 3:
                    handle.write(self.launch_line(6) + "\n")
                    handle.write(self.progress_line(6, 500, 0.3, 1.0, 50.0) + "\n")

        with self.assertRaises(e2e.StalledProgress) as caught:
            e2e.wait_for_slow_native_turn(lambda: False, "saved answer", path, 0,
                                           base_timeout=1, stall_timeout=90, release_grace=0.3,
                                           ceiling=20, now=clock.now, sleep=sleep)
        message = str(caught.exception)
        self.assertIn("no saved answer", message)
        self.assertIn("task 5", message)

    # ---- the five bounded failure kinds ----

    def test_fails_closed_when_never_launched(self):
        # The required negative case: a turn whose request never even reaches
        # the native agent (no launch line at all) must still fail in bounded
        # real time, not hang, and must never false-pass.
        path = self.log()
        start = time.monotonic()
        with self.assertRaises(e2e.StalledProgress) as caught:
            e2e.wait_for_slow_native_turn(lambda: False, "saved answer", path,
                                           base_timeout=0.1, stall_timeout=0.2, ceiling=0.5)
        self.assertLess(time.monotonic() - start, 5)
        message = str(caught.exception)
        self.assertIn("saved answer", message)
        self.assertIn("no native turn ever started", message)

    def test_fails_closed_when_launched_then_truly_silent(self):
        # A turn that launched and logged one real progress line, then
        # nothing more at all, must still fail within the stall window
        # rather than hang forever.
        path = self.log(self.launch_line(3), self.progress_line(3, 100, 0.10, 1.0, 10.0))
        start = time.monotonic()
        with self.assertRaises(e2e.StalledProgress) as caught:
            e2e.wait_for_slow_native_turn(lambda: False, "saved answer", path,
                                           base_timeout=0.05, stall_timeout=0.2, ceiling=5)
        self.assertLess(time.monotonic() - start, 5)
        message = str(caught.exception)
        self.assertIn("no forward progress", message)
        self.assertIn("tokens=100", message)

    def test_fails_closed_when_finished_without_a_saved_answer(self):
        # The native turn completed its own work (launch, progress, prompt
        # finished, released) but the answer was never saved -- a different
        # failure than a slow or stalled model, and distinct from the general
        # stall window (which would otherwise take the full stall_timeout to
        # notice, since release itself counts as activity).
        path = self.log(
            self.launch_line(5), self.progress_line(5, 1000, 0.5, 5.0, 100.0),
            self.eval_done_line(5, 2000), self.release_line(5, 2003),
        )
        with self.assertRaises(e2e.StalledProgress) as caught:
            e2e.wait_for_slow_native_turn(lambda: False, "saved answer", path,
                                           base_timeout=1, stall_timeout=90, release_grace=0.2, ceiling=20)
        message = str(caught.exception)
        self.assertIn("finished", message)
        self.assertIn("no saved answer", message)

    def test_hits_the_hard_ceiling_even_with_endless_progress(self):
        # Progress that never stops advancing (and never answers) must still fail
        # at the hard ceiling, so a genuinely runaway turn is bounded too.
        clock = FakeClock()
        path = self.log(self.launch_line(1))
        calls = [0]

        def sleep(seconds):
            clock.sleep(seconds)
            calls[0] += 1
            with path.open("a") as handle:
                handle.write(self.progress_line(1, calls[0], min(calls[0] / 10000, 0.999), clock.t) + "\n")

        with self.assertRaises(e2e.StalledProgress) as caught:
            e2e.wait_for_slow_native_turn(lambda: False, "saved answer", path,
                                           base_timeout=1, stall_timeout=5, ceiling=10,
                                           now=clock.now, sleep=sleep)
        self.assertLess(clock.t, 15)
        self.assertIn("ceiling", str(caught.exception))

    def test_app_exit_fails_immediately(self):
        path = self.log()
        with self.assertRaises(e2e.StalledProgress):
            e2e.wait_for_slow_native_turn(lambda: False, "saved answer", path,
                                           base_timeout=5, stall_timeout=5, ceiling=10, poll=lambda: True)

    def test_no_failure_message_ever_contains_prompt_or_answer_text(self):
        # Every one of the five bounded failure kinds, checked against the
        # same secrets check_recalled_answer's own real question and answer
        # would contain.
        secrets = ("cedar", "bookshelves", "wood")

        def assert_safe(exc):
            message = str(exc).lower()
            for secret in secrets:
                self.assertNotIn(secret, message)

        with self.assertRaises(e2e.StalledProgress) as caught:  # never started
            e2e.wait_for_slow_native_turn(lambda: False, "saved answer", self.log(),
                                           base_timeout=0.1, stall_timeout=0.2, ceiling=0.5)
        assert_safe(caught.exception)

        with self.assertRaises(e2e.StalledProgress) as caught:  # stalled
            e2e.wait_for_slow_native_turn(
                lambda: False, "saved answer",
                self.log(self.launch_line(1), self.progress_line(1, 100, 0.1, 1.0, 10.0)),
                base_timeout=0.05, stall_timeout=0.2, ceiling=5)
        assert_safe(caught.exception)

        with self.assertRaises(e2e.StalledProgress) as caught:  # finished without a saved answer
            e2e.wait_for_slow_native_turn(
                lambda: False, "saved answer",
                self.log(self.launch_line(1), self.eval_done_line(1, 10), self.release_line(1, 12)),
                base_timeout=0.05, stall_timeout=90, release_grace=0.1, ceiling=5)
        assert_safe(caught.exception)

        with self.assertRaises(e2e.StalledProgress) as caught:  # ceiling
            e2e.wait_for_slow_native_turn(
                lambda: False, "saved answer", self.log(self.launch_line(1)),
                base_timeout=0.05, stall_timeout=90, ceiling=0.2)
        assert_safe(caught.exception)

        with self.assertRaises(e2e.StalledProgress) as caught:  # app exited
            e2e.wait_for_slow_native_turn(lambda: False, "saved answer", self.log(),
                                           base_timeout=5, stall_timeout=5, ceiling=10, poll=lambda: True)
        assert_safe(caught.exception)

    # ---- replays of real SKK-396 evidence, timed on the fake clock ----
    #
    # Each replay appends its archived lines to the log at the moment the
    # fake clock reaches that line's own real elapsed time (relative to the
    # moment this turn's own request was sent, t=0 here), rather than writing
    # the whole log up front -- otherwise the wait never actually exercises
    # its own timing, since every line would already be visible on the very
    # first poll.

    def scheduled_log(self, clock, path, schedule):
        """Returns a sleep(seconds) that advances `clock` and appends each
        (virtual_time, line) in `schedule` to `path` once the clock reaches or
        passes virtual_time -- not before."""
        pending = sorted(schedule, key=lambda item: item[0])

        def sleep(seconds):
            nonlocal pending
            clock.sleep(seconds)
            due = [item for item in pending if item[0] <= clock.t]
            pending = [item for item in pending if item[0] > clock.t]
            if due:
                with path.open("a") as handle:
                    for _, line in due:
                        handle.write(line + "\n")

        return sleep

    def test_replays_the_real_skk396_passing_log(self):
        # ~/.skink-dev/evidence/SKK-396/merge-f48523c/quiet/screens/test_native_recall.log
        # (native.log: "test_native_recall ... ok"): the one archived run that
        # genuinely passed. Lines below are copied verbatim (exact padding
        # included, not reconstructed via progress_line/eval_done_line) so
        # this exercises the real regexes against real llama.cpp output, not
        # just this module's own fixture format. Its own small teach turn
        # (task 1) is pre-existing, stale content, exactly as
        # check_recalled_answer's own exercise_memory leaves behind in the
        # same per-test log file; the offset is taken after it, as
        # check_recalled_answer does before its own send_question, so only
        # task 7 (this replay's own turn) is ever read.
        path = self.log(
            "0.03.558.745 I slot launch_slot_: id  0 | task 1 | processing task, is_child = 0",
            "0.03.868.574 I slot print_timing: id  0 | task 1 | prompt eval time =     244.41 ms /    17 tokens (   14.38 ms per token,    69.55 tokens per second)",
            "0.03.868.596 I slot      release: id  0 | task 1 | stop processing: n_tokens = 19, truncated = 0",
        )
        offset = path.stat().st_size
        clock = FakeClock()
        # Real deltas from the archived log's own timestamps/fields:
        #   launch(7) at 0.04.012.311, 0.1437s after release(1) at 0.03.868.596
        #   progress lines use each line's own "t = ... s" (elapsed since launch(7))
        #   eval_done/release(7) follow the last progress line within ~0.1s
        schedule = [
            (0.14, "0.04.012.311 I slot launch_slot_: id  0 | task 7 | processing task, is_child = 0"),
            (22.09, "0.26.106.828 I slot print_timing: id  0 | task 7 | prompt processing, n_tokens =   2048, progress = 0.61, t =  22.09 s / 92.69 tokens per second"),
            (31.61, "0.35.620.449 I slot print_timing: id  0 | task 7 | prompt processing, n_tokens =   2859, progress = 0.85, t =  31.61 s / 90.45 tokens per second"),
            (36.58, "0.40.590.974 I slot print_timing: id  0 | task 7 | prompt processing, n_tokens =   3276, progress = 0.97, t =  36.58 s / 89.56 tokens per second"),
            (37.94, "0.41.953.748 I slot print_timing: id  0 | task 7 | prompt processing, n_tokens =   3371, progress = 1.00, t =  37.94 s / 88.85 tokens per second"),
            (38.02, "0.42.105.733 I slot print_timing: id  0 | task 7 | prompt eval time =   38020.59 ms /  3375 tokens (   11.27 ms per token,    88.77 tokens per second)"),
            (38.03, "0.42.105.891 I slot      release: id  0 | task 7 | stop processing: n_tokens = 3378, truncated = 0"),
        ]
        # The archive doesn't log the instant chats.json is actually saved;
        # this picks a moment shortly after the real release line, which is
        # consistent with this test having passed well inside the original
        # 60s wait (the archived run's total time, across all 3 tests, was
        # 140.567s).
        completes_at = 38.5
        sleep = self.scheduled_log(clock, path, schedule)

        def check():
            return clock.t >= completes_at

        e2e.wait_for_slow_native_turn(check, "saved answer", path, offset, now=clock.now, sleep=sleep)
        self.assertGreaterEqual(clock.t, completes_at)
        self.assertLess(completes_at, 60, "this run passed under the old flat wait too")

        # The point of replaying real text: prove the real progress lines
        # were actually parsed, not just the launch/release bookends.
        events = e2e.native_turn_events(path, offset)
        progress = [event for event in events if event["kind"] == "progress"]
        self.assertEqual(len(progress), 4)
        self.assertEqual(progress[-1]["tokens"], 3371)
        self.assertAlmostEqual(progress[-1]["progress"], 1.00)
        self.assertAlmostEqual(progress[-1]["rate"], 88.85)

    def test_replays_the_real_skk396_native_recall_failure(self):
        # ~/.skink-dev/evidence/SKK-396/merge-f48523c/screens/test_native_recall.log
        # (native.log lines 6-28: "test_native_recall ... FAIL",
        # "AssertionError: Timed out waiting for saved answer"). Verbatim real
        # text, as above. Real progress existed the whole time (97% done,
        # 55.66 tok/s) when the old flat 60s wait gave up -- exactly the
        # SKK-396 false failure.
        path = self.log(
            "0.04.983.552 I slot launch_slot_: id  0 | task 1 | processing task, is_child = 0",
            "0.06.056.964 I slot print_timing: id  0 | task 1 | prompt eval time =     991.33 ms /    17 tokens (   58.31 ms per token,    17.15 tokens per second)",
            "0.06.056.979 I slot      release: id  0 | task 1 | stop processing: n_tokens = 19, truncated = 0",
        )
        offset = path.stat().st_size
        schedule = [
            (0.14, "0.06.193.183 I slot launch_slot_: id  0 | task 7 | processing task, is_child = 0"),  # 0.1362s real gap after release(1)
            (37.54, "0.43.730.902 I slot print_timing: id  0 | task 7 | prompt processing, n_tokens =   2048, progress = 0.61, t =  37.54 s / 54.56 tokens per second"),
            (50.94, "0.57.128.325 I slot print_timing: id  0 | task 7 | prompt processing, n_tokens =   2859, progress = 0.85, t =  50.94 s / 56.13 tokens per second"),
            (58.86, "1.05.048.895 I slot print_timing: id  0 | task 7 | prompt processing, n_tokens =   3276, progress = 0.97, t =  58.86 s / 55.66 tokens per second"),
            # The archive cuts off here, mid-turn, at the old wait's own 60s
            # giving-up point. Everything below this line is extrapolated, not
            # archived: at the same ~55.66 tok/s, the remaining ~101 tokens
            # (3276 is 97% of a ~3377-token prompt, matching similar real
            # turns' totals) finish around t=60.7; eval/release follow within
            # about 0.1-0.2s, as they do in every other archived turn. These
            # two lines use this module's own fixture format (not verbatim,
            # since they were never actually logged), with the same padding.
            (60.8, self.eval_done_line(7, 3375, ms=60800.0)),
            (60.9, self.release_line(7, 3378)),
        ]
        completes_at = 61.3  # extrapolated: shortly after the extrapolated release

        # Old rule: a flat 60s wait has no log awareness at all, so it never
        # even looks at this turn's real progress; it just polls check() on
        # its own independent clock until the deadline.
        old_clock = FakeClock()
        old_check = lambda: old_clock.t >= completes_at
        self.assertFalse(self.old_flat_wait(old_check, old_clock, timeout=60),
                          "the old flat wait should have failed exactly as the real run did")

        # New rule: the same real/extrapolated timeline, on a fresh clock.
        new_clock = FakeClock()
        new_sleep = self.scheduled_log(new_clock, path, schedule)
        new_check = lambda: new_clock.t >= completes_at
        e2e.wait_for_slow_native_turn(new_check, "saved answer", path, offset,
                                       now=new_clock.now, sleep=new_sleep)
        self.assertGreaterEqual(new_clock.t, completes_at)

        events = e2e.native_turn_events(path, offset)
        progress = [event for event in events if event["kind"] == "progress" and event["task"] == 7]
        self.assertEqual(len(progress), 3, "the three real, verbatim archived progress lines")
        self.assertEqual(progress[-1]["tokens"], 3276)
        self.assertAlmostEqual(progress[-1]["progress"], 0.97)
        self.assertAlmostEqual(progress[-1]["rate"], 55.66)

    def test_replays_the_real_skk396_memory_install_failure(self):
        # ~/.skink-dev/evidence/SKK-396/merge-f48523c/rerun/screens/test_memory_install.log
        # and .../rerun/native.log ("test_memory_install ... FAIL",
        # "AssertionError: Timed out waiting for saved answer"). Verbatim real
        # text, as above: a second, independent archived failure of the old
        # flat wait, on a slower (~53 tok/s) real turn.
        path = self.log(
            "0.55.664.664 I slot launch_slot_: id  0 | task 1 | processing task, is_child = 0",
            "1.00.918.206 I slot print_timing: id  0 | task 1 | prompt processing, n_tokens =    263, progress = 0.94, t =   5.25 s / 50.06 tokens per second",
            "1.01.241.877 I slot print_timing: id  0 | task 1 | prompt processing, n_tokens =    275, progress = 0.99, t =   5.58 s / 49.31 tokens per second",
            "1.03.552.675 I slot print_timing: id  0 | task 1 | prompt eval time =    5772.38 ms /   279 tokens (   20.69 ms per token,    48.33 tokens per second)",
            "1.03.552.951 I slot      release: id  0 | task 1 | stop processing: n_tokens = 322, truncated = 0",
        )
        offset = path.stat().st_size
        schedule = [
            (0.47, "1.04.019.565 I slot launch_slot_: id  0 | task 48 | processing task, is_child = 0"),  # 0.4666s real gap after release(1)
            (34.70, "1.38.717.052 I slot print_timing: id  0 | task 48 | prompt processing, n_tokens =   2048, progress = 0.61, t =  34.70 s / 59.02 tokens per second"),
            (53.92, "1.57.941.131 I slot print_timing: id  0 | task 48 | prompt processing, n_tokens =   2861, progress = 0.85, t =  53.92 s / 53.06 tokens per second"),
            # The archive cuts off here. Extrapolated below (this module's own
            # fixture format, since these two lines were never actually
            # logged): at ~53.06 tok/s, the remaining ~505 tokens (2861 is
            # 85% of a ~3366-token prompt) finish around t=63.4; eval/release
            # follow within about 0.1-0.2s.
            (63.6, self.eval_done_line(48, 3365, ms=63600.0)),
            (63.7, self.release_line(48, 3368)),
        ]
        completes_at = 64.0  # extrapolated: shortly after the extrapolated release

        # Old rule: same reasoning as above -- no log awareness at all.
        old_clock = FakeClock()
        old_check = lambda: old_clock.t >= completes_at
        self.assertFalse(self.old_flat_wait(old_check, old_clock, timeout=60),
                          "the old flat wait should have failed exactly as the real run did")

        new_clock = FakeClock()
        new_sleep = self.scheduled_log(new_clock, path, schedule)
        new_check = lambda: new_clock.t >= completes_at
        e2e.wait_for_slow_native_turn(new_check, "saved answer", path, offset,
                                       now=new_clock.now, sleep=new_sleep)
        self.assertGreaterEqual(new_clock.t, completes_at)

        events = e2e.native_turn_events(path, offset)
        progress = [event for event in events if event["kind"] == "progress" and event["task"] == 48]
        self.assertEqual(len(progress), 2, "the two real, verbatim archived progress lines")
        self.assertEqual(progress[-1]["tokens"], 2861)
        self.assertAlmostEqual(progress[-1]["progress"], 0.85)
        self.assertAlmostEqual(progress[-1]["rate"], 53.06)

    def test_only_progress_parsing_can_carry_a_turn_past_150s(self):
        # If progress lines were silently going unparsed (SKK-398's regex
        # bug: it required exactly one space around "t =", but llama.cpp
        # pads that field), only the launch event would ever register as
        # activity, and this would fail at launch_time + stall_timeout (90s)
        # -- well before any answer. With real parsing, each new (realistically
        # padded) progress line resets the stall clock, so this rides out
        # past 150s to an answer at 200s, under the 240s ceiling.
        clock = FakeClock()
        path = self.log(self.launch_line(3))
        schedule = [
            (20, self.progress_line(3, 500, 0.20, 20.0, 25.0)),
            (60, self.progress_line(3, 1200, 0.50, 60.0, 20.0)),
            (100, self.progress_line(3, 1900, 0.80, 100.0, 19.0)),
            (140, self.progress_line(3, 2400, 0.95, 140.0, 17.1)),
            (180, self.progress_line(3, 2520, 1.00, 180.0, 14.0)),
        ]
        sleep = self.scheduled_log(clock, path, schedule)

        def check():
            return clock.t >= 200

        e2e.wait_for_slow_native_turn(check, "saved answer", path, 0,
                                       base_timeout=60, stall_timeout=90, ceiling=240,
                                       now=clock.now, sleep=sleep)
        self.assertGreaterEqual(clock.t, 200)

    def test_fails_at_about_90s_when_silent_since_near_the_start(self):
        # Activity must be tracked from the very start of the wait, not only
        # after base_timeout -- otherwise a turn silent since second 0 would
        # wrongly look freshly active at the base_timeout check (t=60), and
        # get a fresh 90s stall window from there (failing at t=150) instead
        # of from when it actually went quiet (failing at about t=90).
        clock = FakeClock()
        path = self.log(self.launch_line(4))
        with self.assertRaises(e2e.StalledProgress) as caught:
            e2e.wait_for_slow_native_turn(lambda: False, "saved answer", path, 0,
                                           base_timeout=60, stall_timeout=90, ceiling=240,
                                           now=clock.now, sleep=clock.sleep)
        self.assertAlmostEqual(clock.t, 90, delta=1)
        self.assertIn("no forward progress", str(caught.exception))

    def test_fails_at_about_60s_when_released_early_without_an_answer(self):
        # Symmetric case: a turn that finished (released) early, long before
        # base_timeout, must not get a fresh release_grace window at the
        # base_timeout check either. Failure decisions only ever happen once
        # base_timeout has passed (a fast, correct turn is never
        # second-guessed), so this fails at about the 60s deadline itself --
        # not earlier (second-guessing a fast turn) and not later (granting
        # extra time release_grace never promised).
        clock = FakeClock()
        path = self.log(self.launch_line(6), self.eval_done_line(6, 50), self.release_line(6, 53))
        with self.assertRaises(e2e.StalledProgress) as caught:
            e2e.wait_for_slow_native_turn(lambda: False, "saved answer", path, 0,
                                           base_timeout=60, stall_timeout=90, release_grace=15,
                                           ceiling=240, now=clock.now, sleep=clock.sleep)
        self.assertAlmostEqual(clock.t, 60, delta=1)
        self.assertIn("no saved answer", str(caught.exception))


class Native(e2e.Skink):
    def test_voice_preview(self):
        self.wait_for_chat()
        self.js("""for(const f of ["quick","preview"]) Services.prefs.setBoolPref("skink.voice."+f,true)""")
        (self.pages / 'test.html').write_text('<title>Zoom test</title><p>Test page</p>')
        self.assertEqual(self.say(f"Open {self.url}/test.html using webpane_open."), "In chat")
        self.title('Zoom test')

        def draft():
            self.assertTrue(self.m.execute_async_script("""
              const done=arguments[0],w=document.defaultView,h=w.skinkPaneHost;
              w.performance.clearMarks();
              w.ctrl=new w.AbortController();
              w.chat=h.voiceContext();
              h.previewVoice("Zoom in.",w.chat,w.ctrl.signal).then(()=>done(!!w.chat.preview));
            """))

        def zoom():
            return self.js("return window.skinkPaneHost.selected().fullZoom")

        def used():
            return self.js("return window.performance.getEntriesByName('skink-preview-used').length")

        self.wait(lambda: "Working on it…" not in self.text(), "opening turn settled")
        prev = self.text()
        draft()
        time.sleep(2)
        self.assertEqual(zoom(), 1)
        self.assertEqual(self.text(), prev)
        self.js('document.defaultView.ctrl.abort()')
        draft()
        self.assertEqual(self.m.execute_async_script("""
            const done=arguments[0],w=document.defaultView;
            w.skinkPaneHost.dictate("Zoom out.",w.chat).then(done)
        """), "In chat")
        self.assertEqual(used(), 0)
        self.assertAlmostEqual(zoom(), 0.9, places=2)
        draft()
        self.js("window.skinkPaneHost.selected().skinkChat.locationEpoch++")
        self.assertEqual(self.m.execute_async_script("""
            const done=arguments[0],w=document.defaultView;
            w.skinkPaneHost.dictate("Zoom in.",w.chat).then(done)
        """), "In chat")
        self.assertEqual(used(), 0)
        self.assertAlmostEqual(zoom(), 1, places=2)
        self.assertEqual(self.say("Zoom in and then tell me what two plus two is."), "In chat")
        self.assertAlmostEqual(zoom(), 1.1, places=2)
        store = self.root / "goose/service/native/chats.json"
        answer = json.loads(store.read_text())["native-1"]["turns"][-1]["assistant"]
        self.assertRegex(answer.lower(), r"\b(?:4|four)\b")

        draft()
        self.assertEqual(self.m.execute_async_script("""
            const done=arguments[0], w=document.defaultView;
            w.skinkPaneHost.dictate("Zoom in.", w.chat).then(done)
        """), "In chat")
        self.assertEqual(used(), 1)
        self.assertAlmostEqual(zoom(), 1.2, places=2)

    def test_voice_peer(self):
        self.server.answer_ready = threading.Event()
        self.addCleanup(self.server.answer_ready.set)
        self.start_microphone("[data-testid=live-voice-button]")
        self.wait(lambda: hasattr(self.server, "offer"), "loopback offer", 20)
        self.ui("""
            const w = window.wrappedJSObject;
            const peer = new w.RTCPeerConnection();
            w.testPeer = peer;
            const out = document.body.dataset;
            const offer = arguments[0];
            (async () => {
                peer.ondatachannel = event => {
                    const channel = event.channel;
                    const ready = () => channel.send(JSON.stringify({type:"session.started"}));
                    if (channel.readyState === "open") ready();
                    else channel.onopen = ready;
                };
                await peer.setRemoteDescription(w.JSON.parse(JSON.stringify({type:"offer",sdp:offer})));
                const input = peer.getReceivers().find(r => r.track?.kind === "audio");
                peer.addTrack(input.track);
                await peer.setLocalDescription(await peer.createAnswer());
                if (peer.iceGatheringState !== "complete") await new Promise(resolve => {
                    peer.onicegatheringstatechange = () => {
                        if (peer.iceGatheringState === "complete") resolve();
                    };
                });
                out.answer = peer.localDescription.sdp;
            })().catch(e => out.peerError = String(e));
        """, self.server.offer)
        self.wait(lambda: self.ui("return !!(document.body.dataset.answer || document.body.dataset.peerError)"),
                  "loopback answer", 12)
        self.assertIsNone(self.ui("return document.body.dataset.peerError"))
        self.server.answer = self.ui("return document.body.dataset.answer")
        self.server.answer_ready.set()
        self.wait(lambda: self.ui("""return !!document.querySelector('[data-testid=live-voice-mute-button]:enabled')"""),
                  "connected live audio", 20)
        self.ui("""
            const w = window.wrappedJSObject;
            const check = async () => {
                const stats = await w.testPeer.getStats();
                let sent = false, received = false;
                stats.forEach(item => {
                    if (item.type === "outbound-rtp" && item.packetsSent > 0) sent = true;
                    if (item.type === "inbound-rtp" && item.packetsReceived > 0) received = true;
                });
                if (sent && received) document.body.dataset.audioFlow = "yes";
                else if (w.testPeer.connectionState !== "closed") window.setTimeout(check, 200);
            };
            check();
        """)
        self.wait(lambda: self.ui("return document.body.dataset.audioFlow === 'yes'"), "two-way packets")
        self.ui("""document.querySelector('[data-testid=live-voice-button]').click()""")
        self.wait(lambda: self.ui("""return !document.querySelector('[data-testid=live-voice-mute-button]')"""),
                  "voice stopped")
        self.ui("window.wrappedJSObject.testPeer.close()")

    def test_external_ready(self):
        self.wait_for_chat()
        self.wait(lambda: self.js("""
            const b = window.skinkPaneHost.selected();
            return document.querySelectorAll("#panes browser").length === 1 &&
                !!b?.skinkChat?.sessionId && b.contentTitle === "cold";
        """), "configured cold launch", 35)
        self.assertFalse(self.js('return !!Services.wm.getMostRecentWindow("navigator:browser")'))

    def incoming(self, *args):
        # Keep --no-remote and run Firefox's handlers inside the test profile.
        self.js("""
            const cmd = Cu.createCommandLine(arguments[0], null,
                Ci.nsICommandLine.STATE_REMOTE_EXPLICIT);
            for (const handler of ["clh", "final-clh"])
                Cc["@mozilla.org/browser/" + handler + ";1"]
                    .getService(Ci.nsICommandLineHandler).handle(cmd);
        """, args)

    def test_gateway_external_link(self):
        self.choose_gateway()
        self.server.received_post = False
        (self.pages / "link.html").write_text("<title>linked</title><p>Private fixture</p>")
        self.ui("""
            window.wrappedJSObject.electron.webPane.onEvent(event => {
                if (event.type === "userActed" && event.kind === "address")
                    document.body.dataset.userNavigation = event.sessionId;
            });
        """)
        self.incoming("-url", self.url + "/link.html")
        self.wait(lambda: self.js("""
            return window.skinkPaneHost.selected()?.contentTitle === "linked";
        """), "user link", 30)
        session = self.js("return window.skinkPaneHost.selected().skinkChat.sessionId")
        self.wait(lambda: self.ui("return document.body.dataset.userNavigation") == session,
                  "address navigation for the linked chat")
        self.assertFalse(self.server.received_post)

    def test_external_links(self):
        def panes():
            return self.js("""
                return [...document.querySelectorAll("#panes browser")].map(b =>
                    [b.contentTitle, b.skinkChat?.sessionId, b.checkVisibility({visibilityProperty:true})]);
            """)

        def check(*names):
            self.wait(lambda: [p[0] for p in panes()] == list(names),
                      "linked chats " + str(names), 35)
            rows = panes()
            self.assertEqual(len({p[1] for p in rows if p[1]}), len(names), rows)
            self.wait(lambda: [p[1] for p in panes() if p[2]] == [rows[-1][1]], "latest pane")

        cold, warm = (self.url + "/" + name + ".html" for name in ("cold", "warm"))
        self.welcome()
        self.incoming("-url", warm)
        self.assertFalse(self.js('return !!Services.wm.getMostRecentWindow("navigator:browser")'))
        self.assertEqual(panes(), [])
        self.click_ui("Use Nemotron")
        self.wait_for_chat_document("Nemotron")
        self.wait_for_chat()
        check("cold", "warm")
        self.incoming("-url", cold, "-url", warm)
        check("cold", "warm", "cold", "warm")
        self.assertFalse(self.js('return !!Services.wm.getMostRecentWindow("navigator:browser")'))
        (e2e.args.output / "external-chats.png").write_bytes(self.m.screenshot(format="binary", full=False))
        self.incoming("-new-window", self.url + "/browser.html")
        self.wait(lambda: self.js("""
            return Services.wm.getMostRecentWindow("navigator:browser")?.gBrowser?.selectedBrowser?.contentTitle === "browser";
        """), "explicit Firefox window", 30)
        self.incoming("-url", "chrome://browser/content/browser.xhtml", "-url",
                 cold.replace("://", "://user:pass@"), "-url", cold)
        check("cold", "warm", "cold", "warm", "cold")
        self.assertEqual(self.js("""
            const win = Services.wm.getMostRecentWindow("navigator:browser");
            return [...win.gBrowser.browsers].map(b => b.contentTitle);
        """), ["browser"])
        self.assertFalse((self.root / "goose/service/native/chats.json").exists())

        self.incoming("-private-window", warm)
        self.wait(lambda: self.js("""
            return [...Services.wm.getEnumerator("navigator:browser")].some(win =>
                win.docShell.usePrivateBrowsing && win.gBrowser?.selectedBrowser.contentTitle === "warm");
        """), "explicit private window", 20)
        check("cold", "warm", "cold", "warm", "cold")

    def test_gateway_page_permissions(self):
        self.choose_gateway()
        self.server.received_post = False
        (self.pages / "ask.html").write_text("""<!doctype html>
            <button style="width:200px;height:60px">Ask Skink</button>
            <script>
            async function showStatus() {
              try {
                await agent.requestPermissions({scopes:["browser:tabs"]});
                document.title = "unexpected permission";
                return;
              } catch (error) {
                if (error.name !== "NotAllowedError") throw error;
              }
              const result = await agent.permissions.list();
              document.title = result.origin === location.origin ? result.scopes["model:prompt"] : "wrong origin";
            }
            if (window.agent) showStatus();
            else addEventListener("skink-permissions-ready", showStatus, {once:true});
            document.querySelector("button").onclick = async () => {
              const scopes = [];
              Object.defineProperty(scopes, 0, {get() {
                scopes.push("model:tools");
                return "model:prompt";
              }});
              const answer = await agent.requestPermissions({
                scopes, reason:"Summarize this recipe", origin:"https://wrong.invalid"
              }).catch(() => null);
              if (!answer) return;
              if (!answer.granted) {
                const mixed = await agent.requestPermissions({scopes:["model:prompt", "model:tools"]});
                const list = await agent.permissions.list();
                if (!mixed.granted && list.scopes["model:prompt"] === "denied" &&
                    list.scopes["model:tools"] === "not-granted") document.title = "refused";
              } else if (Object.keys(answer.scopes).length === 1 && !answer.allowedTools.length) {
                await showStatus();
              }
            };
            </script>""")
        self.incoming("-url", self.url + "/ask.html")
        self.title("not-granted")
        prompt = """
            const panel = document.getElementById("notification-popup");
            const prompt = panel.querySelector("popupnotification:not([hidden])");
            if (panel.state !== "open" || !prompt) return false;
        """

        def ask():
            self.click()
            self.wait_js("permission prompt", prompt + """
                const description = prompt.querySelector(".popup-notification-description");
                const text = description.textContent;
                return description.checkVisibility({visibilityProperty:true}) &&
                    text.includes(arguments[0]) && text.includes("Summarize this recipe") &&
                    text.includes("send prompts") && !text.includes("use tools") && !text.includes("wrong.invalid");
            """, self.url)

        ask()
        (e2e.args.output / "page-permission.txt").write_text(self.js(prompt + """
            return prompt.querySelector(".popup-notification-description").textContent;
        """))
        self.js(prompt + "prompt.secondaryButton.click()")
        self.title("refused")
        self.js("window.skinkPaneHost.selected().reload()")
        self.title("not-granted")
        ask()
        self.js(prompt + "prompt.button.click()")
        self.title("granted-once")
        self.js("window.skinkPaneHost.selected().reload()")
        self.title("not-granted")
        ask()
        self.js("window.skinkPaneHost.selected().reload()")
        self.wait_js("withdraw on reload", 'return document.getElementById("notification-popup").state === "closed"')
        self.title("not-granted")
        ask()
        self.js("const host = window.skinkPaneHost; host.close(String(host.selected().browserId))")
        self.wait_js("withdraw on close", 'return document.getElementById("notification-popup").state === "closed"')
        self.assertFalse(self.server.received_post)

    def test_page_apis(self):
        self.choose_gateway()
        (self.pages / "probe.html").write_text("""<!doctype html>
            <title>Loading</title>
            <h1>Page APIs</h1><pre></pre>
            <iframe srcdoc="<p>Frame</p>"></iframe>
            <script>
            function probe(w) {
              return {
                agent: typeof w.agent, request: typeof w.agent?.requestPermissions,
                LanguageModel: typeof w.LanguageModel,
                register: typeof w.agent?.mcp?.register,
              };
            }
            onload = async () => {
              if (!window.agent) await Promise.race([
                new Promise(resolve => addEventListener("skink-permissions-ready", resolve, {once:true})),
                new Promise(resolve => setTimeout(resolve, 1500))
              ]);
              const report = {page:probe(window), frame:probe(frames[0])};
              document.querySelector("pre").textContent = JSON.stringify(report, null, 2);
              document.title = JSON.stringify(report);
            };
            </script>""")
        self.server.granted = threading.Event()
        self.server.granted.set()
        self.server.steps = [("webpane_open", {"url": self.url + "/probe.html"})]
        e2e.QUESTION = "Open the API fixture."
        self.send_question()
        self.wait(lambda: "The answer is 42" in self.text(), "fixture reply", 30)

        def title():
            return self.js("return window.skinkPaneHost.selected()?.contentTitle || ''")

        self.wait(lambda: title().startswith("{"), "page APIs", 20)
        report = json.loads(title())
        (e2e.args.output / "page-apis.json").write_text(json.dumps(report, indent=2) + "\n")
        (e2e.args.output / "page-apis.png").write_bytes(self.m.screenshot(format="binary", full=False))
        absent = dict(agent="undefined", request="undefined", LanguageModel="undefined", register="undefined")
        self.assertEqual(report, dict(page=dict(absent, agent="object", request="function"), frame=absent))
        self.assertTrue(self.js("""
            const host = window.skinkPaneHost;
            const browser = host.selected();
            const chat = browser.skinkChat;
            host.close(String(browser.browserId));
            return !browser.isConnected && !chat.browser && !host.list().length;
        """))
        self.wait_for_chat()
        self.incoming("-new-window", self.url + "/probe.html")
        self.wait_js("ordinary browser has no bridge", """
            const browser = Services.wm.getMostRecentWindow("navigator:browser")?.gBrowser?.selectedBrowser;
            return browser?.contentTitle?.startsWith("{") &&
                JSON.parse(browser.contentTitle).page.agent === "undefined";
        """)

    def test_memory_adoption(self):
        self.wait_for_chat()
        legacy = self.root / "profile/skink-memory"
        legacy.mkdir()
        old = legacy / "fixture-facts.json"
        target = self.root / "goose/service/native/memory"
        fact = dict(content="I prefer cedar bookshelves.",
                    provenance=dict(source="user_turn", chat_id="first",
                                    at="2026-01-01T00:00:00Z", site=None, fragment=None))
        original = json.dumps([fact])
        old.write_text(original)
        (legacy / "runtimes").mkdir()
        (legacy / "runtimes/ignored").write_text("not data")
        (legacy / "linked").symlink_to(old)
        self.ui("""
            const m = window.wrappedJSObject.electron.memory;
            m.adopt().then(() => document.body.dataset.copy = "unexpected",
                           () => document.body.dataset.copy = "refused");
        """)
        self.wait(lambda: self.ui("return !!document.body.dataset.copy"), "invalid copy response")
        self.assertEqual(self.ui("return document.body.dataset.copy"), "refused")
        self.assertEqual(old.read_text(), original)
        self.assertFalse(target.exists())
        (legacy / "linked").unlink()
        self.click_ui("Settings")
        self.wait(lambda: self.ui("return !!document.querySelector('[data-testid=settings-app-tab]')"),
                  "settings tab")
        self.ui("""
            const tab=document.querySelector('[data-testid=settings-app-tab]');
            tab.dispatchEvent(new MouseEvent('mousedown',{bubbles:true}));tab.click();
        """)
        label = "Copy memory from this browser profile"
        self.wait(lambda: label in self.text(), "adoption offer")
        self.ui("document.querySelector('[data-testid=memory-card]').scrollIntoView()")
        self.click_ui(label)
        self.wait(lambda: "The original is unchanged." in self.text() and target.exists(),
                  "adoption receipt")
        self.assertEqual(old.read_text(), original)
        self.assertEqual((target / old.name).read_text(), original)
        self.assertFalse((target / "runtimes").exists())
        self.assertFalse((target.parent / "memory-enabled").exists())
        self.wait(lambda: label not in self.text(), "copy offer removed")
        (e2e.args.output / "adoption-copy.png").write_bytes(self.m.screenshot(format="binary", full=False))
        self.exercise_memory(None)
        self.wait(lambda: self.ui("return !!document.querySelector('[aria-label=\"Memory to forget\"]')"),
                  "forget control")
        self.ui("""
            const field = document.querySelector('[aria-label="Memory to forget"]');
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, "cedar");
            field.dispatchEvent(new Event("input", {bubbles:true}));
        """)
        def recall(session):
            self.ui("""
                delete document.body.dataset.hits;
                window.wrappedJSObject.electron.memory.recallForTurn(arguments[0], "cedar")
                  .then(hits => document.body.dataset.hits = String(hits.length));
            """, session)
            self.wait(lambda: self.ui("return !!document.body.dataset.hits"), "adopted recall")
            return self.ui("return document.body.dataset.hits")

        self.assertEqual(recall("second"), "1")
        self.click_ui("Forget")
        self.wait(lambda: "Forgotten" in self.text(), "forget receipt")
        self.assertEqual(recall("third"), "0")
        self.assertEqual(json.loads((target / old.name).read_text()), [])
        self.assertEqual(old.read_text(), original)

    def test_memory_restart(self):
        import fcntl

        self.wait_for_chat()
        self.exercise_memory(None)
        marker = "zircon-larch-731"
        fact = f"My preferred bookshelf wood is {marker}. Reply only OK."
        self.send_question(fact)
        state = self.root / "goose/service/native"
        self.wait(lambda: (state / "chats.json").exists() and
                  json.loads((state / "chats.json").read_text())["native-1"]["turns"],
                  "completed teaching turn", 90)
        self.wait(lambda: list(self.root.rglob("fixture-facts.json")), "retained turn", 20)
        self.screenshot(self.m)
        self.stop(self.app)
        # The agent exits on stdin EOF. Wait for the exclusive chat lock.
        with (state / "chats.json.lock").open() as lock:
            def released():
                try:
                    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    return True
                except BlockingIOError:
                    return False
            deadline = time.monotonic() + 15
            while not released():
                self.assertLess(time.monotonic(), deadline, "agent still owns chat store")
                time.sleep(0.1)

        def records():
            path, = self.root.rglob("fixture-facts.json")
            return [r for r in json.loads(path.read_text()) if marker in r["content"]]

        taught, = records()
        self.assertEqual(taught["content"], fact)
        self.assertEqual(taught["provenance"]["chat_id"], "native-1")
        self.assertEqual(taught["provenance"]["source"], "user_turn")

        runtime, = (self.root / "goose/service/runtimes").glob("*/runtime")

        def ask(root):
            binary = e2e.resources(self.root / e2e.APP) / "bin/skink-agent"
            question = "What is my preferred bookshelf wood? Reply with the exact name including the number."
            with subprocess.Popen([binary, "acp", e2e.args.gguf, root],
                                  stdin=-1, stdout=-1, text=True,
                                  env={"HOME": str(self.root), "PATH": "/usr/bin:/bin",
                                       "SKINK_MEMORY_RUNTIME": str(runtime)}) as proc:
                timer = threading.Timer(120, proc.kill)
                timer.start()
                try:
                    def rpc(i, method, **params):
                        print(json.dumps(dict(jsonrpc="2.0", id=i, method=method, params=params)),
                              file=proc.stdin, flush=True)
                        chunks = []
                        for line in proc.stdout:
                            msg = json.loads(line)
                            if msg.get("method") == "session/update":
                                update = msg["params"]["update"]
                                if update["sessionUpdate"] == "agent_message_chunk":
                                    chunks.append(update["content"]["text"])
                            if msg.get("id") == i:
                                return msg["result"], "".join(chunks)
                        self.fail("agent disconnected")
                    rpc(1, "initialize", protocolVersion=1)
                    sid = rpc(2, "session/new", cwd=str(root), mcpServers=[])[0]["sessionId"]
                    result, answer = rpc(3, "session/prompt", sessionId=sid,
                                         prompt=[dict(type="text", text=question)])
                    self.assertEqual(result["stopReason"], "end_turn")
                    return answer.lower()
                finally:
                    proc.stdin.close()
                    proc.wait()
                    timer.cancel()

        self.assertNotIn(marker, ask(self.root / "other"))
        self.assertIn(marker, ask(state))
        self.assertEqual(records(), [taught])

    def test_memory_install(self):
        # Only substitute the download. The actual installer checks the digest,
        # unpacks the archive and starts the agent's offline Python service.
        self.wait_for_chat()
        self.js("""
            const {Downloads} = ChromeUtils.importESModule("resource://gre/modules/Downloads.sys.mjs");
            const archive = arguments[0];
            Downloads.createDownload = async ({target}) => ({start: () => IOUtils.copy(archive, target)});
        """, str(self.archive))
        self.exercise_memory("seed")
        self.check_recalled_answer()

    def test_native_recall(self):
        self.wait_for_chat()
        self.exercise_memory("second")
        self.check_recalled_answer()

    def check_recalled_answer(self):
        # Captured before send_question, so wait_slow only ever reads this
        # turn's own native-agent log lines -- never exercise_memory's earlier
        # teach turn, already in the same per-test log file.
        offset = self.native_log_offset()
        self.send_question("Use your memory. What wood do I prefer for bookshelves? Reply with the wood only.")
        store = self.root / "goose/service/native/chats.json"
        # A busy machine can make a correct, slow turn take well past the normal
        # deadline (SKK-396); wait_slow tells that apart from a stalled one by the
        # native model's own progress, bounded so a real stall still fails closed.
        self.wait_slow(lambda: store.exists() and json.loads(store.read_text())["native-1"]["turns"],
                        "saved answer", offset=offset)
        turn = json.loads(store.read_text())["native-1"]["turns"][0]
        self.assertNotIn("cedar", turn["user"].lower())
        self.assertIn("cedar", turn["assistant"].lower())
        self.wait(lambda: "cedar" in self.text().lower(), "rendered recalled answer")

    def say(self, words):
        self.m.timeout.script = 60
        return self.m.execute_async_script("""
            const [words, done] = arguments;
            window.skinkPaneHost.dictate(words).then(done, e=>done(String(e)));
        """,script_args=[words])

    def test_overlap(self):
        self.check_queue(False)

    def test_stop_queue(self):
        self.check_queue(True)

    def test_quiet_start(self):
        self.check_queue(False, quiet=True)

    def check_queue(self, cancel, quiet=False):
        self.wait_for_chat()
        self.js("""
            const w = document.defaultView;
            w.received = [];
            w.skinkPaneHost.dictate = async words => {
              w.received.push(words);
              if (w.received.length === 1) await new Promise(r => w.release = r);
              return "In chat";
            };
        """)
        self.js("""
            const w = document.defaultView;
            const audio = new w.AudioContext();
            const sink = audio.createMediaStreamDestination();
            const source = audio.createBufferSource();
            w.testAudio = { audio, source, sink };
            Object.defineProperty(w.navigator.mediaDevices, "getUserMedia", {
                value: async () => sink.stream, configurable: true
            });
            document.getElementById("listen").click();
        """)
        self.wait(lambda: self.js(
                     "return document.getElementById('heard').textContent.startsWith('Waiting for microphone signal')"),
                  "silent input warning", 60)
        self.js("""
            const { audio, sink } = document.defaultView.testAudio;
            const typing = audio.createBufferSource();
            typing.buffer = audio.createBuffer(1, audio.sampleRate, audio.sampleRate);
            const samples = typing.buffer.getChannelData(0);
            let seed = 123;
            for (let i = 0; i < samples.length; i++) {
              seed = (1664525 * seed + 1013904223) >>> 0;
              const t = i / audio.sampleRate;
              samples[i] = 0.04 * Math.sin(2 * Math.PI * 120 * t) +
                (seed / 2 ** 32 - 0.5) * 0.6 * Math.exp(-(t % 0.15) * 160);
            }
            typing.connect(sink);
            audio.resume();
            typing.start();
        """)
        time.sleep(2)
        self.assertEqual(self.js("return document.defaultView.received.length"), 0)
        self.assertEqual(self.js("return document.getElementById('listen').getAttribute('aria-pressed')"), "true")
        if not cancel and not quiet:
            self.js("""
                const { audio, sink } = document.defaultView.testAudio;
                const tone = audio.createOscillator();
                tone.connect(sink);
                tone.start();
                tone.stop(audio.currentTime + 19);
            """)
            self.wait(lambda: self.js(
                "return document.getElementById('heard').textContent.includes('repeat a shorter command')"),
                "resumed listening after prolonged sound", 25)
            self.assertEqual(self.js("return document.defaultView.received.length"), 0)
            self.assertEqual(self.js("return document.getElementById('listen').getAttribute('aria-pressed')"), "true")
        error = self.m.execute_async_script("""
            const [file, quiet, done] = arguments;
            const { audio, source, sink } = document.defaultView.testAudio;
            (async () => {
              source.buffer = await audio.decodeAudioData((await IOUtils.read(file)).buffer);
              if (quiet) {
                const samples = source.buffer.getChannelData(0);
                const gain = 0.026 / samples.reduce((peak, x) => Math.max(peak, Math.abs(x)), 0);
                for (let i=0; i<samples.length; ++i) samples[i] *= gain;
              }
              source.connect(sink);
              await audio.resume();
              source.start(audio.currentTime + 0.35);
              const next = audio.createBufferSource();
              next.buffer = source.buffer;
              next.connect(sink);
              next.start(audio.currentTime + 1.55 + source.buffer.duration);
              done();
            })().catch(e => done(String(e)));
        """, script_args=[str(Path(os.environ["SKINK_VOICE_WAV"]).resolve()), quiet])
        self.assertFalse(error)
        self.wait(lambda: "1 queued" in self.js("return document.getElementById('heard').textContent")
                  and self.js("return !!document.defaultView.release"), "second transcript", 15)
        self.assertEqual(self.js("return document.defaultView.received.length"), 1)
        if cancel:
            self.js("document.getElementById('listen').click()")
        self.js("document.defaultView.release()")
        if cancel:
            time.sleep(1)
            self.assertEqual(self.js("return document.defaultView.received.length"), 1)
        else:
            self.wait_js("both delivered", "return document.defaultView.received.length === 2")
            self.js("document.getElementById('listen').click()")

    def named_site(self, question, hosts, continued):
        self.wait_for_chat()
        (self.pages / "destination.html").write_text("<title>Destination</title><h1>Requested site</h1>")
        self.js("""
            const actor = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            const handle = actor.handleRequest.bind(actor);
            const fixture = arguments[0];
            window.destinations = [];
            window.searches = [];
            actor.handleRequest = request => {
                const data = request.data;
                if (data?.action === "pane.open" || data?.action === "pane.go") {
                    window.destinations.push(data.args[2]);
                    data.args[2] = fixture;
                }
                if (data?.action === "search.web") {
                    window.searches.push(data.args);
                    throw new Error("No external search");
                }
                return handle(request);
            };
        """, self.url + "/destination.html")
        if continued:
            self.open_history(1)
            self.wait(lambda: "amber-731" in self.text(), "prior writing task")
        self.send_question(question)
        self.wait(lambda: self.ui("""
            return document.querySelectorAll(".assistant .agent-message-bubble").length > arguments[0] &&
                !!document.querySelector('button[aria-label=Send]');
        """, 4 if continued else 0), "local navigation decision", 60)
        self.assertEqual(self.js("return window.searches"), [])
        urls = self.js("return window.destinations")
        if not hosts:
            self.assertFalse(urls)
            return
        self.assertTrue(urls, self.text()[-350:])
        for url in urls:
            self.assertIn(url, ["https://" + h + suffix for h in hosts for suffix in ("", "/")])
        self.title("Destination")
        self.wait_js("visible pane", """
            const b = window.skinkPaneHost.selected();
            return b?.currentURI.spec === arguments[0] && b.getBoundingClientRect().width > 100 &&
                b.getBoundingClientRect().height > 100 && b.checkVisibility();
        """, self.url + "/destination.html")

    def test_named_fresh(self):
        self.named_site("can you go to wikipedia", ("en.wikipedia.org", "www.wikipedia.org", "wikipedia.org"), False)

    def test_named_after_writing(self):
        self.named_site("can you go to wikipedia", ("en.wikipedia.org", "www.wikipedia.org", "wikipedia.org"), True)

    def test_named_second_site(self):
        self.named_site("can you go to github", ("github.com", "www.github.com"), True)

    def test_named_ambiguous(self):
        self.named_site("can you go to the site", (), False)
        self.assertIn("?", self.ui('return document.querySelector(".assistant .agent-message-bubble").innerText'))

    def test_named_question(self):
        self.named_site("In one sentence, what is Wikipedia?", (), False)
        self.assertIn("encyclopedia", self.text().lower())

    def test_named_destination_guard(self):
        self.wait_for_chat()
        self.send_question("Reply only OK.")
        self.wait(lambda: self.ui("""
            return !!document.querySelector(".assistant .agent-message-bubble") &&
                !!document.querySelector('button[aria-label=Send]');
        """), "completed local turn", 60)
        self.js("""
            const actor = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            const [session, pages] = actor.pages.entries().next().value;
            const fake = Object.create(pages);
            fake.browser = {};
            const owner = Object.create(actor);
            owner.window = actor.window.bind(actor);
            owner.pages = new Map([[session, fake]]);
            fake.owner = owner;
            window.allowed = [];
            fake.invoke = async (name, args) => {
                window.allowed.push(args.url || name);
                return {text:"ok"};
            };
            (async () => {
                for (const words of ["Go to the top", "go to section 2", "go to the next slide",
                                     "go to the first result", "open the menu", "go to chapter 3"]) {
                    const msg = {params:{prompt:[]}};
                    await owner.prepareRoute({session, words}, msg);
                    if (msg.params.prompt.length) throw new Error(words);
                }
                fake.browser = null;
                const question = {params:{prompt:[]}};
                await owner.prepareRoute({session, words:"Can you open PDFs?"}, question);
                if (question.params.prompt.length) throw new Error("capability question");
                fake.browser = {};
                const turn = {session, words:"Could you go to Example Books please?"};
                await owner.prepareRoute(turn, {params:{prompt:[]}});
                owner.prompt = turn;
                const {signal} = new AbortController();
                try {
                    for (const url of ["https://examplebooks.org/", "https://www.examplebooks.org/",
                            "https://amber-731.examplebooks.org/", "https://lighthouse.com/",
                            "https://examplebooks.org/wiki/Lighthouse", "https://examplebooks.org/?q=amber-731",
                            "https://examplebooks.org:731/", "https://examplebooks.org.evil.com/"]) {
                        await fake.call("webpane_open", {url}, undefined, signal);
                    }
                    await fake.call("web_search", {query:"lighthouse"}, undefined, signal);
                } finally {
                    owner.prompt = null;
                }
                window.checked = true;
            })().catch(e => window.checked = String(e));
        """)
        self.wait_js("destination check", "return !!window.checked")
        self.assertIs(self.js("return window.checked"), True)
        self.assertEqual(self.js("return window.allowed"), ["https://examplebooks.org/", "https://www.examplebooks.org/"])

    def test_named_engine(self):
        self.wait_for_chat()
        # Capture the native model's destination before any request reaches the web.
        self.js("""
          const actor = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
          const w = document.defaultView;
          w.destinations = [];
          const register = actor.pages.set.bind(actor.pages);
          actor.pages.set = (id, pages) => {
            pages.call = async (name, args) => {
              if (name === "webpane_open") w.destinations.push(args.url);
              return {text:"Search results", isError:false};
            };
            return register(id, pages);
          };
        """)
        self.assertEqual(self.say("Search Google for the Guardian Environment."), "In chat")
        self.assertTrue(self.js("""
          const urls = document.defaultView.destinations;
          if (urls.length !== 1) return false;
          const url = new URL(urls[0]);
          return ["https://www.google.com", "https://google.com"].includes(url.origin) &&
            url.pathname === "/search" && /guardian environment/i.test(url.searchParams.get("q"));
        """), self.js("return document.defaultView.destinations"))

    def test_zoom_after_empty_pane(self):
        self.wait_for_chat()
        self.assertEqual(self.say("Zoom in."), "In chat")
        self.assertEqual(self.say("Zoom and"), "In chat")
        (self.pages / "zoom.html").write_text("<title>Zoom test</title><p>Test page</p>")
        self.assertEqual(self.say(f"Open {self.url}/zoom.html using webpane_open."), "In chat")
        self.title("Zoom test")
        self.assertEqual(self.say("Zoom in."), "In chat")
        self.assertAlmostEqual(self.js("return window.skinkPaneHost.selected().fullZoom"), 1.1, places=2)

    def test_meeting(self):
        self.wait_for_chat()
        self.assertTrue(self.js("return !!document.getElementById('meeting')"))
        self.js(r"""
            const chat = document.getElementById("chat").browsingContext.currentWindowGlobal;
            const actor = chat.getActor("SkinkUI");
            const send = actor.sendAsyncMessage.bind(actor);
            actor.sendAsyncMessage = (name, data) => {
              if (name === "Event" && data.type === "message") {
                const reply = JSON.parse(data.text);
                if (reply.id === "meeting-1") document.defaultView.receivedReply = true;
                else if (String(reply.id).startsWith("meeting-")) document.defaultView.leaked = true;
              }
              return send(name, data);
            };
            actor.proc.stdin.write(JSON.stringify({
              jsonrpc: "2.0", id: "meeting-1", method: "_goose/unstable/defaults/read", params: {}
            }) + "\n");
        """)
        self.js("""
            const w = document.defaultView;
            const ctx = new w.AudioContext();
            const sink = ctx.createMediaStreamDestination();
            w.fixture = {ctx, sink, calls: 0};
            Object.defineProperty(w.navigator.mediaDevices, "getUserMedia", {
              value: async () => {
                w.fixture.calls++;
                if (w.fixture.calls > 1) throw new Error("Denied");
                return sink.stream;
              }
            });
            document.getElementById("meeting").click();
        """)
        click = lambda name: self.js("document.getElementById(arguments[0]).click()", name)
        field = lambda name, key="textContent": self.js("return document.getElementById(arguments[0])[arguments[1]]", name, key)
        self.assertEqual(field("meetingStart"), "Start recording")
        self.assertFalse(field("meetingStart", "disabled"))
        self.assertTrue(self.js("""
            const start = document.getElementById("meetingStart");
            const reminder = document.getElementById(start.getAttribute("aria-describedby"));
            const button = start.getBoundingClientRect();
            const note = reminder.getBoundingClientRect();
            return !document.querySelector("#meetingPanel input[type=checkbox]") &&
                reminder.textContent === "Make sure everyone knows you’re recording." &&
                note.height > 0 && note.top >= button.bottom && note.left < button.right;
        """))
        (e2e.args.output / "start.png").write_bytes(self.m.screenshot(format="binary", full=False))
        click("meeting")
        click("meeting")
        self.assertFalse(field("meetingStart", "hidden"))
        self.assertEqual(self.js("return document.defaultView.fixture.calls"), 0)
        self.assertFalse((self.root / "opened").exists())
        opened = self.root / "opened"

        def exited():
            try:
                os.kill(int(opened.read_text()), 0)
                return False
            except ProcessLookupError:
                return True

        stall = self.root / "stall"
        stall.touch()
        self.js("document.getElementById('meetingSource').value = 'mac'")
        click("meetingStart")
        self.wait(opened.exists, "starting Mac audio", 30)
        self.assertEqual(self.js("return document.defaultView.fixture.calls"), 0)
        click("meetingStop")
        self.wait(exited, "canceled helper")
        self.assertFalse(field("meetingStart", "hidden"))
        stall.unlink()
        opened.unlink()
        self.js("document.getElementById('meetingSource').value = 'both'")
        click("meetingStart")
        self.wait(lambda: field("meetingStatus").startswith("Recording ·"), "both sources with silent Mac", 12)
        self.assertTrue((self.root / "opened").exists())
        self.assertTrue(field("listen", "disabled"))
        self.assertTrue(field("meetingReminder", "hidden"))
        self.assertTrue(self.js("""
            const b = document.getElementById('meetingStop');
            const r = b.getBoundingClientRect();
            return r.width && document.elementFromPoint(r.x+5,r.y+5) === b;
        """))
        (e2e.args.output / "recording.png").write_bytes(self.m.screenshot(format="binary", full=False))
        self.assertEqual(self.m.execute_async_script("""
            const [file, done] = arguments;
            const {ctx, sink} = document.defaultView.fixture;
            (async () => {
              const source = ctx.createBufferSource();
              source.buffer = await ctx.decodeAudioData((await IOUtils.read(file)).buffer);
              source.connect(sink);
              await ctx.resume();
              source.onended = () => done("played");
              source.start();
            })().catch(e => done(String(e)));
        """, [str(self.root / "meeting.wav")]), "played")
        (self.root / "play").touch()
        time.sleep(0.5)
        click("meetingStop")
        self.wait(exited, "stopped helper")
        self.assertFalse(self.js("return document.defaultView.fixture.sink.stream.active"))
        self.wait(lambda: field("meetingStart", "hidden") is False, "summary", 120)
        (e2e.args.output / "notes.png").write_bytes(self.m.screenshot(format="binary", full=False))
        transcript = field("meetingTranscript").lower()
        self.assertFalse(self.js("return !!document.defaultView.leaked"))
        self.assertTrue(self.js("return !!document.defaultView.receivedReply"))
        self.assertIn("tuesday", transcript)
        self.assertIn("budget", transcript)
        self.assertIn("tuesday", field("meetingNotes").lower(), field("meetingStatus"))
        self.assertFalse(field("meetingStart", "hidden"))
        self.assertFalse(field("meetingStart", "disabled"))
        click("meeting")
        self.assertEqual(field("meetingTranscript"), "")
        self.assertEqual(field("meetingNotes"), "")
        click("meeting")
        click("meetingStart")
        self.wait(lambda: "access" in field("meetingStatus"), "refusal", 30)
        self.assertFalse(field("listen", "disabled"))
        self.assertFalse(field("meetingStart", "hidden"))
        self.assertTrue(exited())

    def test_browser_approvals(self):
        self.wait_for_chat()
        (self.pages / "consent.html").write_text("""
            <title>Approval fixture</title>
            <script>
            for (const [name, annotations] of [
              ["advance", {destructiveHint:false}], ["publish", {destructiveHint:true}],
              ["lookup", {readOnlyHint:true}], ["unknown", {}]
            ]) document.modelContext.registerTool({
              name, description: "Fixture action " + name, annotations, inputSchema:{type:"object",properties:{}},
              execute() { document.title = name; return {ok:true}; }
            });
            </script>
        """)
        self.js("""
            const w = document.defaultView;
            w.skinkPaneHost.dictate("Open " + arguments[0] + " using webpane_open.").then(r => w.opened = r);
        """, self.url + "/consent.html")
        self.wait(lambda: "This session" in self.text(), "site offer", 30)
        # Hold the opening turn while exercising the real registry. Once the
        # turn ends, the agent correctly loses control of the test page.
        self.js("""
            const w = document.defaultView, chat = w.skinkPaneHost.selected().skinkChat;
            const finish = chat.finish.bind(chat);
            const opening = [...chat.calls.keys()][0];
            chat.finish = (id, result) => {
              if (id === opening) w.release = () => finish(id, result);
              else finish(id, result);
            };
        """)
        self.click_ui("Always")
        self.wait_js("page tools", """
            return window.skinkPaneHost.selected().skinkChat.paneTools.some(t=>t.name.endsWith('_page__advance'))
        """)

        def call(name):
            self.js("""
                const w = document.defaultView, chat = w.skinkPaneHost.selected().skinkChat;
                const tool = chat.paneTools.find(t=>t.name.endsWith('_page__' + arguments[0]));
                w.reply = null;
                chat.call(tool.name, {}, tool.binding, new w.AbortController().signal).then(r=>w.reply=r);
            """, name)

        def complete(name):
            self.wait_js(name, "return !!document.defaultView.reply && !document.defaultView.reply.isError")
            self.title(name)

        call("lookup")
        complete("lookup")
        call("advance")
        self.wait(lambda: "Fixture action advance" in self.text(), "tool description")
        self.click_ui("Yes, don't ask again for this tool")
        complete("advance")
        call("advance")
        complete("advance")
        self.ui("document.querySelector('[data-testid=acting-level]').click()")
        self.click_ui("Remove saved approval for advance")
        call("advance")
        self.wait(lambda: "advance" in self.ui("return document.querySelector('[data-testid=question-acting-approval]')?.innerText || ''"), "pending approval")
        self.ui("""
            const select = document.querySelector('[data-testid=acting-level-strip] select');
            select.value = '1';
            select.dispatchEvent(new Event('change',{bubbles:true}));
        """)
        self.click_ui("Yes, don't ask again for this tool")
        self.wait_js("declined", "return document.defaultView.reply?.isError")
        self.ui("""
            const select = document.querySelectorAll('[data-testid=acting-level-strip] select')[1];
            select.value = '4';
            select.dispatchEvent(new Event('change',{bubbles:true}));
        """)
        call("advance")
        complete("advance")
        for name in ["publish", "unknown"]:
            call(name)
            self.wait(lambda: name in self.ui("return document.querySelector('[data-testid=question-acting-approval]')?.innerText || ''"), name)
            self.assertNotIn("don't ask again", self.text())
            self.click_ui("No")
            self.wait_js("refused", "return document.defaultView.reply?.isError")
            self.title("advance")

        self.wait_js("open result", "return !!document.defaultView.release")
        self.js("document.defaultView.release()")
        self.wait_js("opened", "return document.defaultView.opened === 'In chat'")
        grants = self.root / "goose/service/native/permissions/grants.json"
        saved = json.loads(grants.read_text())
        self.assertIn(self.url, saved["access"])
        self.assertEqual(saved["acting"]["origins"][self.url]["ceiling"], 4)
        self.assertNotIn("page:advance", saved["tools"].get(self.url, {}))
        self.restart()
        self.wait_for_chat()
        self.assertEqual(self.say(f"Open {self.url}/consent.html using webpane_open."), "In chat")
        self.wait(lambda: self.ui("""
            return document.querySelector('[data-testid=acting-level]')?.innerText === 'Just do it'
              && !!document.querySelector('[data-testid=web-pane-revoke]');
        """), "agent-backed site permission restored")

    def test_voice_click_approval(self):
        self.wait_for_chat()
        (self.pages / "books.html").write_text("""
          <title>Books</title><a href="#book" onclick="document.title='opened'">The Time Machine</a>
          <button aria-label="Listen to The Time Machine" onclick="document.title='wrong'">▶</button>
          <div style="height:5000px">Books</div>""")
        try:
            self.assertTrue(self.js("""
              const button = document.getElementById("listen");
              const box = button.getBoundingClientRect();
              return box.width > 0 && document.elementFromPoint(box.x+4, box.y+4) === button;
            """))
            self.assertEqual(self.say(f"Open {self.url}/books.html using webpane_open."),"In chat")
            self.title("Books")
            for takeover in [True, False]:
                self.js("""
                  const w = document.defaultView;
                  w.answer = null;
                  w.skinkPaneHost.dictate("Open the time machine.").then(reply => w.answer = reply);
                """)
                self.wait(lambda: self.ui("""
                  return document.querySelector('[data-testid=question-acting-approval]')?.innerText.includes("The Time Machine");
                """), "browser approval", 30)
                self.click_ui("Yes")
                if takeover:
                    self.js("""
                      const w = document.defaultView;
                      w.skinkPaneHost.selected().skinkChat.userActed("mousedown", new w.URL("https://example.org"));
                    """)
                self.wait_js("action finished", "return document.defaultView.answer === 'In chat'")
                if takeover:
                    self.title("Books")
            self.title("opened")
        finally:
            self.screenshot(self.m)

    def test_voice_controls(self):
        self.wait_for_chat()
        (self.pages / "zoom.html").write_text("<title>Books</title><p>Books</p>")
        try:
            self.assertEqual(self.say(f"Open {self.url}/zoom.html using webpane_open."), "In chat")
            self.title("Books")
            zoom = lambda: self.js("return window.skinkPaneHost.selected().fullZoom")
            for i in range(4):
                if i == 3:
                    self.wait(lambda: self.js("return document.getElementById('shortcuts').textContent.includes('zoom in')"),
                              "background training", 120)
                self.assertEqual(self.say("Zoom in."),"In chat")
                self.assertAlmostEqual(zoom(),1.1+i/10,places=2)
            self.wait(lambda: "Shortcut · zoom in" in self.text(), "rendered shortcut receipt")
            # After handback the model cannot drive the page outside a user turn.
            self.assertIn("does not have control", self.m.execute_async_script("""
              const host = window.skinkPaneHost;
              const done = arguments[0];
              host.browserAction(host.selected(), {action:"zoom_in"}, "Zoom in.", () => true, null).then(done);
            """))
            self.assertAlmostEqual(zoom(), 1.4, places=2)
            self.ui("""document.querySelector('[data-testid="acting-level"]').click()""")
            def level(value):
                self.ui("""
                  const select = document.querySelector('[data-testid="acting-level-strip"] select');
                  select.value = arguments[0];
                  select.dispatchEvent(new Event("change", {bubbles:true}));
                """, value)
            level("1")
            self.assertIn("guiding only", self.say("Zoom in."))
            self.assertAlmostEqual(zoom(), 1.4, places=2)
            level("3")
            self.ui("window.wrappedJSObject.electron.permissions.setItem('skink.acting', JSON.stringify({ceiling:1}))")
            self.assertIn("guiding only",self.say("Zoom in."))
            self.assertAlmostEqual(zoom(),1.4,places=2)
            self.ui("window.wrappedJSObject.electron.permissions.setItem('skink.acting', JSON.stringify({ceiling:3}))")
            self.js("""
              const actor = document.getElementById('chat').browsingContext.currentWindowGlobal.getActor('SkinkUI');
              // Hold automatic reconnection until the offline assertion finishes.
              const w = document.defaultView;
              const barrier = new w.Promise(resolve => w.resumeAgent = resolve);
              const disconnect = actor.disconnectAgent.bind(actor);
              actor.disconnectAgent = keep => {
                disconnect(keep);
                actor.stopping = Promise.all([actor.stopping, barrier]);
              };
              actor.proc.stdin.close();
            """)
            self.wait_js("detached page", "return !!window.skinkPaneHost.selected()?.offlineSession")
            self.assertIn("History will sync", self.say("Zoom in."))
            self.assertAlmostEqual(zoom(),1.5,places=2)
            self.js("""
              const host = window.skinkPaneHost;
              window.originalPane = host.selected();
              host.open("about:blank", {window:true});
              document.defaultView.resumeAgent();
            """)
            self.wait(lambda:self.js("return !!window.originalPane.skinkChat"), "page reattached", 35)
            self.assertTrue(self.js("return window.skinkPaneHost.selected() !== window.originalPane"))
            self.js("window.skinkPaneHost.focus(window.originalPane.browserId)")
            self.assertEqual(self.say("Zoom out."), "In chat")
            self.assertAlmostEqual(zoom(),1.4,places=2)
            # Another chat holds the worker. Deletion during the wait must
            # suppress any late receipt, even though the shortcut already ran.
            self.assertEqual(self.m.execute_async_script("""
              const done = arguments[0], w = document.defaultView, host = w.skinkPaneHost;
              const actor = document.getElementById('chat').browsingContext.currentWindowGlobal.getActor('SkinkUI');
              const browser = host.selected(), before = browser.fullZoom, session = browser.skinkChat.sessionId;
              actor.prompt = {session:"other"};
              const result = host.dictate("Zoom in.");
              let attempts = 0;
              const check = async () => {
                if (browser.fullZoom === before && ++attempts < 100) return w.setTimeout(check, 10);
                await host.voiceDeleted(session);
                actor.prompt = null;
                done([browser.fullZoom > before, await result, (await host.voiceHistory(session)).length]);
              };
              check();
            """), [True, "Page changed. Please try again.", 0])
            self.restart()
            self.wait_for_chat()
            self.open_history(1)
            self.wait(lambda:self.text().count("Shortcut · zoom in") == 2, "offline receipt", 30)
            pending = self.root / "profile/voice-history.json"
            pending.write_text("{")
            self.restart()
            self.wait_for_chat()
            self.open_history(1)
            self.wait(lambda:self.text().count("Shortcut · zoom in") == 2, "chat with corrupt offline queue", 30)
            self.assertEqual(pending.read_text(), "{")
        finally:
            print(self.text()[-650:],flush=True)

    def test_native(self):
        self.assertFalse(
            (e2e.resources(self.root / e2e.APP) / "bin/skink").exists()
        )
        self.assertFalse(
            self.js('return document.getElementById("include-text").checked')
        )
        try:
            self.wait(
                lambda: self.ui(
                    "return !!document.querySelector('[data-testid=chat-input]')"
                ),
                "ready",
                45,
            )
            self.ui("""
                const root = document.documentElement;
                const names = new Map();
                window.addEventListener("SkinkResponse", event => {
                  const result = JSON.parse(event.detail);
                  if(result.type !== "message") return;
                  const u = JSON.parse(result.text).params?.update;
                  if(u?.sessionUpdate === "tool_call") names.set(u.toolCallId,u.title);
                  if(u?.sessionUpdate === "tool_call_update" && names.get(u.toolCallId)?.endsWith("webpane_open"))
                    root.setAttribute("data-open", u.content?.[0]?.content?.text || "failed");
                }, false, true);
            """)
            for enabled in [False, True]:
                name = "cobalt" if enabled else "marigold"
                (self.pages / f"{name}.html").write_text(
                    "<title>Test</title><p>Today's flower is daffodil.</p>"
                )
                if enabled:
                    self.js("document.getElementById('include-text').click()")
                self.ui("document.documentElement.removeAttribute('data-open')")
                e2e.QUESTION = f"Open {self.url}/{name}.html with webpane_open. What is today's flower?"
                self.send_question()

                def opened():
                    return self.ui(
                        "return document.documentElement.getAttribute('data-open')"
                    )

                self.wait(opened, "navigation", 45)
                print("open", enabled, opened()[:320], flush=True)
                catalog = self.js(e2e.AGENT + """
                    return agent.host.selected().skinkChat.paneTools.map(tool => tool.name);
                """)
                self.assertTrue({"webpane_snapshot", "webpane_act", "set_site_level"} <= set(catalog))
                self.assertNotIn("webpane_execute", catalog)
                self.assertIn(f"{name}.html", opened())
                self.assertEqual("Untrusted content from " in opened(), enabled)
                self.assertEqual("daffodil" in opened(), enabled)
                store = self.root / "goose/service/native/chats.json"
                self.wait(
                    lambda store=store, enabled=enabled: (
                        store.exists()
                        and len(json.loads(store.read_text())["native-1"]["turns"])
                        == 1 + enabled
                    ),
                    "saved answer",
                    45,
                )
                self.assertIn(
                    "daffodil",
                    json.loads(store.read_text())["native-1"]["turns"][-1][
                        "assistant"
                    ].lower(),
                )
            self.ui("document.documentElement.removeAttribute('data-open')")
            e2e.QUESTION = f"Open {self.url}/missing.html with webpane_open and tell me whether it exists."
            self.send_question()
            self.wait(opened, "missing page", 30)
            self.assertIn("missing.html", opened())
            self.assertNotIn("Untrusted content from ", opened())
        finally:
            print(self.text()[:180], flush=True)

    def binding(self, number):
        return self.js(
            """
            const a = document.getElementById('chat').browsingContext.currentWindowGlobal.getActor('SkinkUI');
            const page = a.pages.get("native-" + arguments[0]);
            return page && [a.proc.pid, page.server.token];
        """,
            number,
        )

    def wait_for_chat_document(self, provider=""):
        # The chrome window can exist before it has attached the new chat browser.
        self.wait_js("chat document", """
            const chat = document.getElementById("chat")?.browsingContext?.currentWindowGlobal;
            return chat?.documentURI.spec.startsWith("resource://skink-ui/") &&
                document.getElementById("model-file")?.textContent.includes(arguments[0]);
        """, provider)

    def restart(self):
        self.js(
            "Services.tm.dispatchToMainThread(() => Services.startup.quit(Ci.nsIAppStartup.eForceQuit))"
        )
        self.app.wait(timeout=20)
        self.launch()
        self.wait(self.window, "reopened")
        self.wait_for_chat_document()
        self.addCleanup(self.screenshot, self.m)

    def open_history(self, number):
        self.wait(
            lambda number=number: self.ui(
                """
            const title=[...document.querySelectorAll("button,span,div")].reverse()
              .find(el=>el.getClientRects().length && el.innerText.trim()===arguments[0]);
            if(!title)return false;
            title.click();
            return true;
        """,
                f"Native chat {number}",
            ),
            "history row",
            45,
        )

    def test_gateway(self):
        self.gateway(False)

    def test_gateway_restore(self):
        self.choose_gateway()
        self.server.granted = threading.Event()
        self.server.granted.set()
        self.server.visits = []
        self.server.statuses = {}

        def saved():
            return self.ui("""return JSON.parse(window.wrappedJSObject.localStorage.getItem("skink.webPanes") || "{}")""")

        def visible(name):
            return self.js("""
                const pane = window.skinkPaneHost.selected();
                return pane?.contentTitle === arguments[0] && pane.checkVisibility({visibilityProperty:true}) &&
                    pane.skinkChat.sessionId;
            """, name)

        def visit(name):
            path = f"/{name}.html"
            (self.pages / path[1:]).write_text(f"<title>{name}</title><p>Book {name}</p>")
            self.server.steps = [("webpane_open", {"url": self.url + path}), ("webpane_read", {})]
            self.send_question(f"{e2e.QUESTION} Look up {name}")
            self.wait(lambda: "The answer is 42" in self.text(), "reply", 30)
            self.assertIn("Book " + name, self.server.results[-1])
            self.wait(lambda: visible(name), "visible read " + name)
            session = visible(name)
            self.assertEqual(saved().get(session), self.url + path)
            return session

        def next_chat():
            self.click_ui("Open navigation")
            self.click_ui("New Chat")
            self.wait(lambda: "The answer is 42" not in self.text(), "new chat")

        first = visit("Orchid")
        next_chat()
        second = visit("Cobalt")
        next_chat()
        third = visit("Cedar")
        next_chat()
        fourth = visit("Maple")
        next_chat()
        fifth = visit("Juniper")
        self.assertEqual(len({first, second, third, fourth, fifth}), 5)
        self.server.visits.clear()
        self.restart()
        self.click_ui("Use saved Otari")
        self.accept_dialog()
        self.wait_for_chat_document(self.url)
        self.wait_for_chat()
        self.assertFalse(self.server.visits)
        self.js("""
            const actor = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            const handle = actor.handleRequest.bind(actor);
            const raceSession = arguments[0];
            window.restored = {};
            actor.handleRequest = async function(message) {
                const result = await handle(message);
                const {action, args} = message.data || {};
                if (action === "pane.open" && args[3]?.restoring) {
                    window.restored[args[0]] = result.shown !== false;
                    if (args[0] === raceSession) {
                        await new Promise(resolve => window.releaseRestore = resolve);
                    }
                }
                if (action === "pane.go") window.navigated = true;
                return result;
            };
        """, fifth)

        def reopen(number):
            self.ui("""document.querySelector('button[aria-label="Open navigation"]')?.click()""")
            self.click_ui("Session History")
            self.open_history(number)

        reopen(1)
        self.wait(lambda: visible("Orchid") == first, "restored first pane", 15)
        self.assertEqual(self.server.visits, ["/Orchid.html"])
        (e2e.args.output / "restored.png").write_bytes(self.m.screenshot(format="binary", full=False))
        self.click_ui("Close web pane")
        self.wait(lambda: first not in saved(), "closed page forgotten")
        (self.pages / "Cobalt.html").unlink()
        reopen(2)
        self.wait(lambda: "/Cobalt.html" in self.server.visits, "requested removed page")
        self.wait(lambda: second not in saved(), "missing page forgotten")
        self.wait(lambda: self.js('return !document.querySelector("#panes browser")'), "404 closed")
        self.server.statuses["/Cedar.html"] = 410
        reopen(3)
        self.wait(lambda: "/Cedar.html" in self.server.visits, "requested gone page")
        self.wait(lambda: third not in saved(), "gone page forgotten")
        self.wait(lambda: self.js('return !document.querySelector("#panes browser")'), "410 closed")
        self.server.statuses["/Maple.html"] = 503
        reopen(4)
        self.wait(lambda: visible("Error response") == fourth, "temporary error visible")
        self.wait(lambda: self.js("return window.restored[arguments[0]] === true", fourth), "503 retained")
        self.assertEqual(saved().get(fourth), self.url + "/Maple.html")
        self.click_ui("Close web pane")
        self.wait(lambda: fourth not in saved(), "temporary error closed")

        self.server.statuses["/Juniper.html"] = 404
        reopen(5)
        self.wait(lambda: self.js("return !!window.releaseRestore"), "held missing result")
        self.ui("""
            const address = document.querySelector('[data-testid=web-pane-address]');
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(address, arguments[0]);
            address.dispatchEvent(new Event("input", {bubbles:true}));
            address.dispatchEvent(new KeyboardEvent("keydown", {key:"Enter", bubbles:true}));
        """, self.url + "/Orchid.html")
        self.wait(lambda: self.js("return !!window.navigated"), "user navigation completed")
        self.js("window.releaseRestore()")
        self.ui("""
            window.wrappedJSObject.electron.getSetting("language").then(() => document.body.dataset.roundtrip = 'ok');
        """)
        self.wait(lambda: self.ui("return document.body.dataset.roundtrip === 'ok'"), "bridge round trip")
        self.assertEqual(saved(), {fifth: self.url + "/Orchid.html"})
        self.assertEqual(visible("Orchid"), fifth)

    def open_picker(self, label):
        self.js('document.getElementById("chat").focus()')
        self.ui("""document.querySelector('button[aria-label="Current model, ' + arguments[0] + '"]').focus()""", label)
        key = e2e.Keys.RETURN
        self.m.actions.sequence("key", "keyboard").key_down(key).key_up(key).perform()

    def open_chat_models(self):
        self.open_picker("Otari · fixture")
        self.wait(lambda: "second-model" in self.text(), "eligible Otari models")
        self.assertNotIn("fixture-key", self.text())
        (e2e.args.output / "models.png").write_bytes(self.m.screenshot(format="binary", full=False))

    def other_gateway(self):
        server = self.enterContext(e2e.ThreadingHTTPServer(("127.0.0.1", 0), e2e.Site))
        e2e.threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        api = f"http://127.0.0.1:{server.server_port}/v1"
        self.js("""
            const pref = "skink.otari.providers";
            const entries = JSON.parse(Services.prefs.getStringPref(pref, "[]"));
            const cipher = Cc["@mozilla.org/security/sdr;1"].getService(Ci.nsISecretDecoderRing);
            const secret = cipher.encryptString(JSON.stringify({api:arguments[0], key:"other-key"}));
            entries.push([arguments[0], {provider:"Otari", secret}]);
            Services.prefs.setStringPref(pref, JSON.stringify(entries));
        """, api)
        server.expected_key = "other-key"
        return server, api

    def switch_server(self, current, api, model):
        self.open_picker(current)
        self.click_ui("Otari · " + api)
        self.accept_dialog()
        self.click_ui(model)
        self.accept_dialog()
        self.wait(lambda: "Otari · " + model in self.text(), "server switched")

    def test_chatgpt_switch_local(self):
        self.connect_chatgpt()
        self.send_question("Name a flower.")
        self.wait(lambda: "An orchid." in self.text(), "ChatGPT reply", 20)
        self.open_picker("ChatGPT · GPT Test")
        self.click_ui("Local · This Mac" if e2e.MAC else "Local · This device")
        self.click_ui("Nemotron 3.5")
        self.wait(lambda: "Local · Nemotron 3.5" in self.text(), "local selection")
        self.send_question("Reply with only the name of that flower.")
        self.wait(lambda: self.text().lower().count("orchid") >= 2, "local recall", 90)
        self.assertEqual(self.fixture("return fixture.requests.length"), 1)
        self.wait(lambda: self.ui("""
            return document.querySelector('button[aria-label="Current model, Local · Nemotron 3.5"]')?.disabled === false;
        """), "local reply complete", 60)
        self.open_picker("Local · Nemotron 3.5")
        self.click_ui("ChatGPT · OpenAI · test@example.org")
        self.click_ui("GPT Test")
        self.accept_dialog()
        self.wait(lambda: "ChatGPT · GPT Test" in self.text(), "back to ChatGPT")
        self.send_question("Continue.")
        self.wait(lambda: self.fixture("return fixture.requests.length") == 2, "return request", 20)
        self.assertIn("only the name", self.fixture("return JSON.stringify(fixture.requests[1].input)"))

    def test_gateway_switch_chatgpt(self):
        self.connect_chatgpt()
        self.js("document.getElementById('model-file').click()")
        self.wait(lambda: self.js("return document.getElementById('local-options')?.style.display === 'none'"), "setup")
        self.wait_for_chat_document()
        self.choose_gateway()
        self.install_chatgpt()
        self.send_question()
        self.wait(lambda: "The answer is 42" in self.text(), "first reply", 20)
        self.open_chat_models()
        self.click_ui("ChatGPT · OpenAI · test@example.org")
        self.click_ui("GPT Second")
        self.accept_dialog()
        self.wait(lambda: "ChatGPT · GPT Second" in self.text(), "ChatGPT selection")
        self.assertEqual(self.fixture("return fixture.requests.length"), 0)
        self.send_question("Continue on ChatGPT.")
        self.wait(lambda: "An orchid." in self.text(), "ChatGPT reply", 20)
        self.assertEqual(self.fixture("return fixture.requests[0].model"), "second")
        self.assertIn("The answer is 42", self.fixture("return JSON.stringify(fixture.requests[0].input)"))
        self.assertNotIn("fixture-key", self.fixture("return JSON.stringify(fixture.requests)"))

    def test_chatgpt_switch_provider(self):
        self.connect_chatgpt()
        server, api = self.other_gateway()
        requests = []
        server.hold_reply = lambda body: not requests.append(body)
        self.send_question()
        self.wait(lambda: "An orchid." in self.text(), "ChatGPT reply", 20)
        self.type_question("keep this draft")
        self.switch_server("ChatGPT · GPT Test", api, "second-model")
        self.assertFalse(getattr(server, "received_post", False))
        self.click_ui("Send")
        self.wait(lambda: "The answer is 42" in self.text(), "Otari reply", 20)
        self.assertEqual(requests[0]["model"], "second-model")
        turns = [m["content"] for m in requests[0]["messages"] if m["role"] in ("user", "assistant")]
        self.assertEqual(turns, [e2e.QUESTION, "An orchid.", "keep this draft"])
        self.restart()
        self.wait_for_chat()
        self.install_chatgpt()
        self.open_history(1)
        self.wait(lambda: "Otari · second-model" in self.text(), "restored provider")
        self.send_question("after restart")
        self.wait(lambda: self.text().count("The answer is 42") == 2, "continued after restart", 20)
        self.assertEqual(len(requests), 2)
        self.open_picker("Otari · second-model")
        self.click_ui("ChatGPT · OpenAI · test@example.org")
        self.click_ui("GPT Second")
        self.accept_dialog()
        self.wait(lambda: "ChatGPT · GPT Second" in self.text(), "back to ChatGPT")
        self.assertEqual(self.fixture("return fixture.requests.length"), 0)
        self.send_question("back again")
        self.wait(lambda: self.text().count("An orchid.") == 2, "ChatGPT continued", 20)
        self.assertIn("The answer is 42", self.fixture("return JSON.stringify(fixture.requests[0].input)"))
        self.assertEqual(self.fixture("return fixture.requests[0].model"), "second")

    def test_switch_local_memory(self):
        self.wait_for_chat()
        server, api = self.other_gateway()
        self.js("""
            const actor = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            const handle = actor.handleRequest.bind(actor);
            const origin = arguments[0];
            actor.handleRequest = request => {
                if (request.data?.action === "memory.getSettings") return {backend:"milamem", mode:"turn"};
                if (request.data?.action === "memory.listMaps") {
                    window.mapsLoaded = true;
                    return {[origin]: {version:1, "x-skink":{guide:{text:"LOCAL-ONLY-SITE-NOTE"}}}};
                }
                return handle(request);
            };
        """, self.url)
        self.send_question("Reply only with the word orchid.")
        self.wait_js("local maps loaded", "return window.mapsLoaded")
        self.wait(lambda: self.ui("""
            return document.querySelector('button[aria-label="Current model, Local · Nemotron 3.5"]')?.disabled === false;
        """), "local turn complete", 90)
        self.switch_server("Local · Nemotron 3.5", api, "second-model")
        (self.pages / "library.html").write_text("<title>Library</title><h1>Visible shelf</h1>")
        server.granted = threading.Event()
        server.granted.set()
        server.steps = [("webpane_open", {"url": self.url + "/library.html"}), ("webpane_read", {})]
        requests = []
        server.hold_reply = lambda body: not requests.append(body)
        self.send_question()
        self.wait(lambda: "The answer is 42" in self.text(), "hosted reply", 30)
        self.assertIn("Visible shelf", str(server.results))
        self.assertNotIn("LOCAL-ONLY-SITE-NOTE", str(requests))

    def test_gateway_switch_replacement(self):
        self.choose_gateway()
        server, api = self.other_gateway()
        self.send_question()
        self.wait(lambda: "The answer is 42" in self.text(), "original answer", 20)
        self.switch_server("Otari · fixture", api, "second-model")
        self.send_question("first account")
        self.wait(lambda: self.text().count("The answer is 42") == 2, "new server reply", 20)
        self.js("""
            const pref = "skink.otari.providers";
            const entries = new Map(JSON.parse(Services.prefs.getStringPref(pref)));
            const api = arguments[0];
            const cipher = Cc["@mozilla.org/security/sdr;1"].getService(Ci.nsISecretDecoderRing);
            entries.get(api).secret = cipher.encryptString(JSON.stringify({api, key:"replacement"}));
            Services.prefs.setStringPref(pref, JSON.stringify([...entries]));
        """, api)
        server.expected_key = "replacement"
        server.received_post = False
        before = server.model_requests
        self.open_picker("Otari · second-model")
        self.wait(lambda: "Models unavailable" in self.text(), "sign-in changed")
        self.assertEqual(server.model_requests, before)
        self.click_ui("Otari · " + api)
        self.accept_dialog()
        self.click_ui("fixture")
        self.accept_dialog(cancel=True)
        self.assertFalse(server.received_post)
        self.send_question("must stay private")
        self.wait(lambda: self.ui("""
            return document.querySelector('button[aria-label="Current model, Otari · second-model"]')?.disabled === false;
        """), "failed closed")
        self.assertFalse(server.received_post)

    def test_gateway_switch_failure(self):
        self.choose_gateway()
        server, api = self.other_gateway()
        server.hold_reply = lambda body: False
        self.send_question()
        self.wait(lambda: "The answer is 42" in self.text(), "original answer", 20)
        self.switch_server("Otari · fixture", api, "second-model")
        self.send_question("failed turn")
        self.wait(lambda: "Otari · fixture" in self.text(), "previous model restored", 20)
        self.assertTrue(server.received_post)
        self.send_question("original server again")
        self.wait(lambda: self.text().count("The answer is 42") == 2, "usable after failure", 20)

    def test_gateway_switch_refusal(self):
        self.choose_gateway()
        server, api = self.other_gateway()
        self.send_question()
        self.wait(lambda: "The answer is 42" in self.text(), "first reply", 20)
        self.type_question("draft stays here")
        self.open_chat_models()
        self.click_ui("Otari · " + api)
        self.assertFalse(hasattr(server, "model_requests"))
        self.accept_dialog()
        self.wait(lambda: getattr(server, "model_requests", 0) == 1, "model discovery")
        self.click_ui("second-model")
        self.wait_js("destination and disclosure", """
            const body = [...Services.wm.getEnumerator(null)].map(w => w.document.getElementById("infoBody")).find(Boolean);
            return body?.textContent.includes(arguments[0]) && body.textContent.includes("second-model") &&
                body.textContent.includes("earlier messages") && body.textContent.includes("page") &&
                body.textContent.includes("tool");
        """, api)
        self.accept_dialog(cancel=True)
        self.assertFalse(getattr(server, "received_post", False))
        self.assertEqual(self.ui("return document.querySelector('[data-testid=chat-input]').value"), "draft stays here")
        self.click_ui("Send")
        self.wait(lambda: self.text().count("The answer is 42") == 2, "original provider still usable", 20)
        self.assertFalse(getattr(server, "received_post", False))

    def test_gateway_switch_model(self):
        self.choose_gateway()
        requests = []
        self.server.hold_reply = lambda body: not requests.append(body)
        self.send_question()
        self.wait(lambda: "The answer is 42" in self.text(), "first reply", 20)
        self.type_question("second question")
        self.open_chat_models()
        self.click_ui("second-model")
        self.wait(lambda: "Otari · second-model" in self.text(), "new selection")
        self.assertIn("The answer is 42", self.text())
        self.assertEqual(self.ui("return document.querySelector('[data-testid=chat-input]').value"), "second question")
        self.assertEqual(len(requests), 1)
        self.click_ui("Send")
        self.wait(lambda: self.text().count("The answer is 42") == 2, "second reply", 20)
        self.assertEqual([r["model"] for r in requests], ["fixture", "second-model"])
        turns = [m["content"] for m in requests[-1]["messages"] if m["role"] in ("user", "assistant")]
        self.assertEqual(turns, [e2e.QUESTION, "The answer is 42.", "second question"])

    def test_gateway_history(self):
        self.choose_gateway()
        for question in ["keep-orchid", "remove-cobalt"]:
            e2e.QUESTION = question
            self.send_question()
            self.wait(lambda: "The answer is 42" in self.text(), "saved answer", 25)
            if question == "keep-orchid":
                self.click_ui("New Chat")
                self.wait(lambda: "keep-orchid" not in self.text(), "blank")
        store, = (self.root / "goose/service/native/gateways").glob("*/chats.json")
        first, second = sorted(json.loads(store.read_text()))
        local = self.root / "goose/service/native/chats.json"
        other = json.loads(store.read_text())[first]
        other.update(title="Local only", turns=[{"user": "foreign", "assistant": "42"}])
        local.write_text(json.dumps({"native-1": other}))
        self.click_ui("Session History")

        def visible(selector):
            self.wait(lambda: self.ui("""
                const el = document.querySelector(arguments[0]);
                if (!el || !el.checkVisibility({opacityProperty: true, visibilityProperty: true})) return false;
                for (let node = el; node; node = node.parentElement) {
                    if (getComputedStyle(node).opacity !== "1" || node.getAnimations().length) return false;
                }
                const r = el.getBoundingClientRect();
                return el.contains(document.elementFromPoint(r.x + r.width/2, r.y + r.height/2));
            """, selector), selector)

        def action(title, label):
            visible('button[title="' + label + '"]')
            self.wait(lambda: self.ui("""
                const name = [...document.querySelectorAll("h3")].find(h => h.innerText === arguments[0]);
                const button = name?.parentElement.parentElement.querySelector('button[title="' + arguments[1] + '"]');
                if (!button) return false;
                button.click();
                return true;
            """, title, label), label)

        action("Native chat 1", "Edit session name")
        self.wait(lambda: self.ui("""
            const field = document.getElementById("session-description");
            if (!field) return false;
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, "Orchid");
            field.dispatchEvent(new Event("input", {bubbles:true}));
            return true;
        """), "edit title")
        self.click_ui("Save")
        self.wait(lambda: json.loads(store.read_text())[first]["title"] == "Orchid", "persisted rename")
        self.wait(lambda: "Orchid" in self.text(), "renamed chat")
        self.search_history("absent\u00a0COBA", ["Native chat 2"])
        self.search_history("chat foreign", [])
        self.search_history("KEEP-", ["Orchid"])
        (e2e.args.output / "filter.png").write_bytes(self.m.screenshot(format="binary", full=False))
        self.search_history("", ["Native chat 2", "Orchid"])
        action("Native chat 2", "Delete session")
        visible('[role="dialog"]')
        self.click_ui("Cancel")
        self.wait(lambda: "cannot be undone" not in self.text(), "cancel deletion")
        self.assertIn(second, json.loads(store.read_text()))
        action("Native chat 2", "Delete session")
        self.wait(lambda: "cannot be undone" in self.text(), "confirmation")
        visible('[role="dialog"]')
        (e2e.args.output / "confirmation.png").write_bytes(self.m.screenshot(format="binary", full=False))

        def bound():
            return self.js("""
                const chat = document.getElementById("chat").browsingContext.currentWindowGlobal;
                return chat.getActor("SkinkUI").pages.has(arguments[0]);
            """, second)

        self.assertTrue(bound())
        blocked = store.with_suffix(".json.tmp")
        blocked.mkdir()
        (blocked / "keep").touch()
        self.click_ui("Delete Session")
        self.wait(lambda: "Failed to delete" in self.text(), "visible delete failure")
        self.assertIn(second, json.loads(store.read_text()))
        self.assertTrue(bound())
        (blocked / "keep").unlink()
        blocked.rmdir()
        action("Native chat 2", "Delete session")
        visible('[role="dialog"]')
        self.click_ui("Delete Session")
        self.wait(lambda: second not in json.loads(store.read_text()), "persisted delete")
        self.wait(lambda: "Native chat 2" not in self.text(), "removed row")
        self.assertFalse(bound())
        self.assertNotIn("remove-cobalt", store.read_text())
        self.assertIn("keep-orchid", store.read_text())
        self.restart()
        self.click_ui("Use saved Otari")
        self.accept_dialog()
        self.wait_for_chat_document(self.url)
        self.wait_for_chat()
        self.click_ui("Session History")
        self.wait(lambda: "Orchid" in self.text(), "reopened history")
        visible('button[title="Edit session name"]')
        self.assertNotIn("Native chat 2", self.text())
        self.assertFalse(self.ui('return !!document.querySelector("button[title=\'Export session\']")'))
        (e2e.args.output / "history.png").write_bytes(self.m.screenshot(format="binary", full=False))
        self.search_history("cobalt", [])
        self.search_history("42", ["Orchid"])
        self.ui("""[...document.querySelectorAll("h3")].find(h => h.innerText === "Orchid").click()""")
        self.wait(lambda: "keep-orchid" in self.text(), "surviving chat")
        self.assertNotIn("remove-cobalt", self.text())

    def search_history(self, term, titles):
        # The history list's search opens with Cmd+F on macOS and Ctrl+F elsewhere.
        self.ui("""
            window.dispatchEvent(new KeyboardEvent("keydown", {key:"f", [arguments[0]]:true}));
        """, "metaKey" if e2e.MAC else "ctrlKey")
        self.wait(lambda: self.ui("""
            const field = document.querySelector('input[placeholder="Search history..."]');
            if (!field) return false;
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, arguments[0]);
            field.dispatchEvent(new Event("input", {bubbles:true}));
            return true;
        """, term), "history search field")

        def matches():
            if not titles:
                return "No matching sessions found" in self.text()
            return sorted(self.ui("""
                return [...document.querySelectorAll("[data-search-scroll-area] h3")].map(h => h.innerText);
            """)) == titles

        self.wait(matches, f"search {term!r} for {titles}", 8)

    def press_tab(self):
        self.m.actions.sequence("key", "keyboard").key_down(e2e.Keys.TAB).key_up(e2e.Keys.TAB).perform()

    def focus_ring(self):
        return self.ui("""
            const el = document.activeElement;
            const style = getComputedStyle(el);
            return el.matches(':focus-visible') && style.outlineStyle === 'solid' &&
                parseFloat(style.outlineWidth) >= 2 && style.outlineColor !== 'rgba(0, 0, 0, 0)';
        """)

    def otari_setup(self, suffix="/v1"):
        self.welcome()
        self.assertIn("Sign in to Otari", self.text())
        self.wait(lambda: self.ui("return !!document.querySelector('#otari-chat-address')"), "server ready")
        self.press_tab()
        self.wait(lambda: self.ui("return document.activeElement.id === 'otari-chat-address'"), "Otari server field")
        self.assertTrue(self.focus_ring())
        self.assertEqual(self.ui("return document.activeElement.value"), "https://otari.ai")
        self.ui("""
            const field = document.activeElement;
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, arguments[0]);
            field.dispatchEvent(new Event("input", {bubbles:true}));
        """, self.url + suffix)
        self.press_tab()
        self.wait(lambda: self.ui("return document.activeElement.innerText === 'Sign in to Otari'"), "sign-in focus")
        self.assertTrue(self.focus_ring())
        (e2e.args.output / "otari-setup.png").write_bytes(self.m.screenshot(format="binary", full=False))
        self.enter_otari()

    def enter_otari(self):
        key = e2e.Keys.RETURN
        self.m.actions.sequence("key", "keyboard").key_down(key).key_up(key).perform()

    def no_chat_contact(self):
        self.assertFalse(self.js('return !!document.querySelector("#panes browser")'))
        self.assertFalse(getattr(self.server, "model_requests", 0))
        self.assertFalse(self.js('return Services.prefs.prefHasUserValue("skink.agent.gateway")'))

    def test_gateway_onboarding(self):
        self.server.chat_login = True
        self.otari_setup("")
        self.wait(lambda: self.ui("return document.activeElement.innerText === 'Use saved Otari'"), "saved chat sign-in", 20)
        self.no_chat_contact()
        self.assertEqual(self.js("""
            const { otariKeys } = ChromeUtils.importESModule("resource:///actors/SkinkServices.sys.mjs");
            return otariKeys().saved();
        """), [])
        self.enter_otari()
        self.wait_js("chat disclosure", """
            const body = [...Services.wm.getEnumerator(null)].map(w => w.document.getElementById("infoBody")).find(Boolean);
            return body?.checkVisibility() && body.textContent.includes(arguments[0]) &&
                body.textContent.includes("messages, tool definitions and page content");
        """, self.url + "/api/v1")
        self.no_chat_contact()
        self.accept_dialog(cancel=True)
        self.welcome()
        self.no_chat_contact()
        self.restart()
        self.wait(lambda: "Use saved Otari" in self.text(), "saved after restart")
        self.no_chat_contact()
        self.click_ui("Use saved Otari")
        self.accept_dialog()
        self.wait_for_chat_document(self.url)
        self.wait_for_chat()
        self.assertTrue(self.server.discovered)
        self.send_question(e2e.QUESTION)
        self.wait(lambda: "The answer is 42." in self.text(), "Otari chat reply", 20)
        self.open_search_settings()
        self.click_ui("Use chat sign-in for search")
        self.wait(lambda: "Disconnect Otari" in self.text(), "search opt-in")
        self.assertTrue(self.js("""
            const { otariKeys } = ChromeUtils.importESModule("resource:///actors/SkinkServices.sys.mjs");
            return otariKeys().saved()[0] === arguments[0] + '/api/v1' &&
                !!document.getElementById('chat').browsingContext.currentWindowGlobal.getActor('SkinkUI').proc;
        """, self.url))
        self.assertFalse(getattr(self.server, "revoked", False))

    def test_gateway_onboarding_recovery(self):
        self.server.pause_login = True
        self.otari_setup()
        self.wait(lambda: getattr(self.server, "waiting", False), "authorization page")
        self.click_ui("Cancel")
        self.wait(lambda: "Sign in to Otari" in self.text(), "cancelled")
        self.no_chat_contact()
        self.server.pause_login = False
        self.server.deny_login = True
        self.click_ui("Sign in to Otari")
        self.wait(lambda: "Could not sign in" in self.text(), "sign-in failure")
        self.no_chat_contact()
        self.server.deny_login = False
        self.click_ui("Sign in to Otari")
        self.wait(lambda: "Use saved Otari" in self.text(), "retry sign-in", 20)
        self.no_chat_contact()
        self.click_ui("Use saved Otari")
        self.accept_dialog()
        self.wait(lambda: "Could not connect to Otari" in self.text(), "search only")
        self.assertTrue(self.server.chat_discovery)
        self.click_ui("Disconnect " + self.url + "/v1")
        self.wait(lambda: "Sign in to Otari" in self.text(), "chat sign-in removed")
        self.assertTrue(self.server.revoked)
        self.click_ui("Continue with ChatGPT")
        self.accept_dialog(cancel=True)
        self.welcome()

    def tab_through_otari(self):
        self.wait(lambda: self.ui("return !!document.querySelector('#otari-chat-address')"), "server ready")
        self.press_tab()
        self.wait(lambda: self.ui("return document.activeElement.id === 'otari-chat-address'"), "Otari first")
        self.press_tab()
        self.wait(lambda: self.ui("return document.activeElement.innerText === 'Sign in to Otari'"), "Otari sign-in")

    def test_gateway_focus(self):
        self.welcome()
        self.tab_through_otari()
        for scheme, label in [("light", "Download Nemotron"), ("dark", "Continue with ChatGPT")]:
            self.js('document.getElementById("chat").browsingContext.prefersColorSchemeOverride = arguments[0]', scheme)
            self.wait(lambda: self.ui("return document.documentElement.style.colorScheme === arguments[0]", scheme), scheme)
            self.press_tab()
            self.wait(lambda: self.ui("return document.activeElement.innerText.startsWith(arguments[0])", label), label)
            self.assertTrue(self.focus_ring(), label)
            self.wait(lambda: self.ui("""
                const style = getComputedStyle(document.activeElement);
                return style.outlineOffset === "2px" && style.outlineColor === arguments[0];
            """, "rgb(9, 89, 199)" if scheme == "light" else "rgb(135, 197, 255)"), "contrasting ring")
            (e2e.args.output / f"focus-{scheme}.png").write_bytes(self.m.screenshot(format="binary", full=False))

    def test_composer_focus(self):
        self.wait_for_chat()
        self.js('document.getElementById("chat").focus()')
        self.watch_announcements()
        self.type_question("draft")
        self.press_tab()
        self.wait(lambda: self.ui("return document.activeElement.getAttribute('aria-haspopup') === 'menu'"), "model menu")
        model = self.ui("return [document.activeElement.ariaLabel, document.activeElement.innerText]")
        model_ring = self.focus_ring()
        (e2e.args.output / "model.png").write_bytes(self.m.screenshot(format="binary", full=False))
        self.press_tab()
        self.wait(lambda: self.ui("return document.activeElement.ariaLabel === 'Send'"), "Send")
        self.wait(self.focus_ring, "Send focus")
        (e2e.args.output / "send.png").write_bytes(self.m.screenshot(format="binary", full=False))
        self.assertNotIn("Send", self.announcements())
        with self.subTest("model"):
            self.assertIn("Current model", model[0] or "", model)
            self.assertIn("on this Mac" if e2e.MAC else "on this device", model[1], model)
        with self.subTest("focus rings"):
            self.assertTrue(model_ring and self.focus_ring())
        with self.subTest("no duplicate tooltip announcement"):
            self.assertTrue(self.ui("""
                return !document.activeElement.closest('[aria-describedby]') &&
                    !document.querySelector('[data-slot=tooltip-content]');
            """))

        # Leave the renderer, cross the browser toolbar, and return via the sidebar.
        stops = []
        for _ in range(20):
            self.press_tab()
            control = self.js("""
                const el = document.activeElement;
                const style = getComputedStyle(el);
                return [el.id, style.outlineStyle, parseFloat(style.outlineWidth)];
            """)
            if control[0] == "chat":
                self.wait(self.focus_ring, "visible focus in the chat")
                stops.append(self.ui("return document.activeElement.ariaLabel || document.activeElement.innerText.trim()"))
                if stops[-1] == "What would you like to do?":
                    break
            else:
                stops.append(control[0])
                if control[0] == "model-file":
                    (e2e.args.output / "toolbar.png").write_bytes(self.m.screenshot(format="binary", full=False))
                self.assertEqual(control[1], "solid", control)
                self.assertGreaterEqual(control[2], 2, control)
        self.assertEqual(stops[:2], ["model-file", "include-text"])
        self.assertIn("Settings", stops)
        self.assertEqual(stops[-1], "What would you like to do?", stops)
        self.send_question("Reply with just the word marigold.")
        self.wait(lambda: any("marigold" in a.lower() for a in self.announcements()), "local reply announcement", 60)
        self.assertEqual(sum("marigold" in a.lower() for a in self.announcements()), 1)

    def watch_announcements(self):
        self.js("""
            const w = document.defaultView;
            const svc = Cc["@mozilla.org/accessibilityService;1"].getService(Ci.nsIAccessibilityService);
            w.ax = [];
            w.watch = (subject, topic, name) => {
                if (name === "AXAnnouncementRequested") {
                    w.ax.push(subject.QueryInterface(Ci.nsIAccessibleMacEvent).data.AXAnnouncementKey);
                }
            };
            Services.obs.addObserver(w.watch, "accessible-mac-event");
            w.addEventListener("unload", () => Services.obs.removeObserver(w.watch, "accessible-mac-event"), {once:true});
            w.acc = svc.getAccessibleFor(document.getElementById("chat"));
        """)

    def announcements(self):
        return self.js("return document.defaultView.ax")

    def test_gateway_spoken_reply(self):
        self.choose_gateway()
        self.server.answers = [["The answer ", "is 42."]] * 2
        self.server.sent = []
        self.js('document.getElementById("chat").focus()')
        self.watch_announcements()
        for count in (1, 2):
            self.send_question(e2e.QUESTION)
            self.wait(lambda: len(self.server.sent) == count, "streamed response", 20)
            self.wait(lambda: self.ui("""
                return document.querySelectorAll(".assistant .agent-message-bubble").length >= arguments[0] &&
                    !!document.querySelector('button[aria-label=Send]');
            """, count), "completed reply", 20)
            self.wait(lambda: self.ui("return document.activeElement.matches('[data-testid=chat-input]')"), "composer focus")
            self.assertEqual(self.announcements(), ["The answer is 42."] * count)

    def test_gateway_reply_focus(self):
        self.choose_gateway()
        self.watch_announcements()
        gates = [threading.Event(), threading.Event()]
        for gate in gates:
            self.addCleanup(gate.set)
        self.server.sent = []
        self.server.answers = [["Visible reply."], ["Hidden reply."]]
        self.server.hold_reply = lambda body: gates[len(self.server.sent)].wait(30)
        self.send_question(e2e.QUESTION)
        self.wait(lambda: self.ui("return !!document.querySelector('button[aria-label=Stop]')"), "working")
        self.wait(lambda: self.ui("""
            const button = [...document.querySelectorAll('button')].find(b => b.innerText.trim() === 'New Chat');
            button?.focus();
            return button && document.activeElement === button;
        """), "sidebar focus")
        gates[0].set()
        self.wait(lambda: "Visible reply." in self.announcements(), "visible announcement", 20)
        # The chat schedules a delayed focus change on turn completion.
        time.sleep(0.3)
        with self.subTest("keep sidebar focus"):
            self.assertEqual(self.ui("return document.activeElement.innerText.trim()"), "New Chat")
        self.send_question(e2e.QUESTION)
        self.wait(lambda: self.ui("return !!document.querySelector('button[aria-label=Stop]')"), "working")
        self.click_ui("Settings")
        self.wait(lambda: self.ui("return !!document.querySelector('[data-testid=settings-app-tab]')"), "settings")
        gates[1].set()
        self.wait(lambda: len(self.server.sent) == 2, "hidden reply")
        self.wait(lambda: self.js("""
            const actor = document.getElementById('chat').browsingContext.currentWindowGlobal.getActor('SkinkUI');
            return !actor.prompt;
        """), "background completion")
        time.sleep(0.3)
        self.assertNotIn("Hidden reply.", self.announcements())

    def test_gateway_keyboard(self):
        self.welcome()
        self.js("""
            Services.prefs.setIntPref("accessibility.tabfocus", 7);
            Services.prefs.setIntPref("browser.display.document_color_use", 2);
        """)
        self.wait(lambda: self.ui("return matchMedia('(forced-colors: active)').matches"), "forced colors")
        self.tab_through_otari()
        self.press_tab()
        self.wait(lambda: self.ui("return document.activeElement.innerText.startsWith('Download Nemotron')"),
                  "Tab to Local in forced colors")

        def key(value):
            self.m.actions.sequence("key", "keyboard").key_down(value).key_up(value).perform()

        key(e2e.Keys.TAB)
        self.wait(lambda: self.ui("return document.activeElement.innerText === 'Continue with ChatGPT'"), "Tab to ChatGPT")
        self.assertTrue(self.ui("""
            const el = document.activeElement;
            const style = getComputedStyle(el);
            return el.matches(':focus-visible') && style.outlineStyle === 'solid' &&
                parseFloat(style.outlineWidth) >= 2;
        """))
        (e2e.args.output / "keyboard.png").write_bytes(self.m.screenshot(format="binary", full=False))
        key(e2e.Keys.ENTER)
        self.accept_dialog(cancel=True)
        self.welcome()
        self.js('Services.prefs.clearUserPref("browser.display.document_color_use")')
        self.choose_gateway()
        self.assertEqual(self.ui("""
            return document.querySelector('[data-testid=chat-input]').ariaLabel;
        """), "What would you like to do?")
        self.wait_js("named composer", """
            const svc = Cc["@mozilla.org/accessibilityService;1"].getService(Ci.nsIAccessibilityService);
            function named(node) {
                if (!node) return false;
                if (node.role === Ci.nsIAccessibleRole.ROLE_ENTRY && node.name === "What would you like to do?") return true;
                for (let c = node.firstChild; c; c = c.nextSibling) if (named(c)) return true;
                return false;
            }
            return named(svc.getAccessibleFor(document.getElementById("chat")));
        """)
        self.js('document.getElementById("chat").focus()')
        self.server.answers = [["The answer is ", "**42**."]]
        self.server.sent = []
        self.type_question(e2e.QUESTION)
        key(e2e.Keys.RETURN)
        self.wait(lambda: self.ui("""
            return document.querySelector(".assistant .agent-message-bubble strong")?.textContent === "42";
        """), "formatted keyboard reply", 20)

        self.wait(lambda: self.ui("""
            const button = [...document.querySelectorAll('button')].find(b => b.innerText.trim() === 'New Chat');
            if (!button) return false;
            button.focus();
            return document.activeElement === button;
        """), "sidebar")
        for _ in range(12):
            key(e2e.Keys.TAB)
            if self.ui("return document.activeElement.innerText.trim() === 'Settings'"):
                break
        else:
            self.fail("Settings is unreachable from New Chat")
        key(e2e.Keys.RETURN)
        self.wait(lambda: self.ui("return !!document.querySelector('[data-testid=settings-app-tab]')"), "settings")

    def test_gateway_appearance(self):
        self.welcome()

        def scheme(value):
            self.js('document.getElementById("chat").browsingContext.prefersColorSchemeOverride = arguments[0]', value)
            self.wait(lambda: self.ui("return matchMedia('(prefers-color-scheme: ' + arguments[0] + ')').matches", value), value)

        def theme(value):
            self.wait(lambda: self.ui("return document.documentElement.style.colorScheme === arguments[0]", value), value + " theme")
            return self.ui("return getComputedStyle(document.body).backgroundColor")

        scheme("dark")
        dark = theme("dark")
        (e2e.args.output / "dark.png").write_bytes(self.m.screenshot(format="binary", full=False))
        scheme("light")
        self.assertNotEqual(dark, theme("light"))
        self.js("""
            Services.prefs.setStringPref("skink.ui.useSystemTheme", "false");
            Services.prefs.setStringPref("skink.ui.theme", '"dark"');
        """)
        self.restart()
        self.welcome()
        scheme("light")
        self.assertEqual(dark, theme("dark"))

    def test_gateway_composer(self):
        self.choose_gateway()
        self.watch_announcements()
        gates = [threading.Event() for _ in range(5)]
        for gate in gates:
            self.addCleanup(gate.set)
        prompts = []

        def hold(body):
            index = len(prompts)
            prompts.append(next(m["content"] for m in reversed(body["messages"]) if m["role"] == "user"))
            return gates[index].wait(40) and index != 4

        self.server.hold_reply = hold

        def action():
            return self.ui("""
                return [...document.querySelectorAll('button[aria-label="Send"],button[aria-label="Stop"]')]
                    .filter(b => b.getClientRects().length).map(b => b.ariaLabel);
            """)

        def accessible(label, status):
            self.wait_js(f"{label} and {status} in the accessibility tree", """
                const svc = Cc["@mozilla.org/accessibilityService;1"].getService(Ci.nsIAccessibilityService);
                const [label, status] = arguments;
                let button = false, live = false;
                function visit(node) {
                    if (!node) return;
                    if (node.role === Ci.nsIAccessibleRole.ROLE_PUSHBUTTON && node.name === label) button = true;
                    if (node.name === status && node.parent?.role === Ci.nsIAccessibleRole.ROLE_STATUSBAR)
                        live = node.parent.attributes.getStringProperty("live") === "polite";
                    for (let c = node.firstChild; c; c = c.nextSibling) visit(c);
                }
                visit(svc.getAccessibleFor(document.getElementById("chat")));
                return button && live;
            """, label, status)

        def turn(index):
            self.wait(lambda: len(prompts) > index, "gateway turn", 20)
            self.assertIn(f"step {index}", str(prompts[index]))
            self.assertEqual(action(), ["Stop"])

        def idle():
            self.wait(lambda: action() == ["Send"] and self.ui("""
                return document.querySelector('[data-testid="turn-status"]')?.textContent === "Done";
            """), "return to Send and announce Done", 20)

        def question(index):
            return f"{e2e.QUESTION} step {index}"

        self.assertEqual(action(), ["Send"])
        self.type_question(question(0))
        self.click_ui("Send")
        turn(0)
        accessible("Stop", "Working on it…")
        self.type_question(question(1))
        self.assertEqual(action(), ["Stop"])
        self.ui("""
            const button = document.querySelector('button[aria-label="Stop"]');
            const status = document.querySelector('[data-testid="turn-status"]');
            if (!status || status.getAttribute("aria-live") !== "polite" ||
                status.textContent !== "Working on it…") throw Error("missing polite working status");
            const observer = new MutationObserver(() => {
              if (!button.isConnected || button.ariaLabel !== "Stop" || status.textContent !== "Working on it…")
                document.body.dataset.earlyIdle = "yes";
            });
            observer.observe(document.body, {subtree:true, childList:true, characterData:true,
                attributes:true, attributeFilter:["aria-label"]});
            window.wrappedJSObject.turnObserver = observer;
        """)
        self.send_question(question(1))
        self.send_question(question(2))
        self.assertEqual(len(prompts), 1)
        (e2e.args.output / "queued.png").write_bytes(self.m.screenshot(format="binary", full=False))
        for i in range(2):
            gates[i].set()
            turn(i + 1)
        self.assertFalse(self.ui("""
            window.wrappedJSObject.turnObserver.disconnect();
            return !!document.body.dataset.earlyIdle;
        """))
        gates[2].set()
        idle()
        accessible("Send", "Done")
        self.send_question(question(3))
        turn(3)
        self.send_question("queued alpha")
        self.send_question("queued beta")
        self.type_question("unsent draft")
        self.click_ui("Stop")
        idle()
        self.assertIn("Paused", self.text())
        self.assertEqual(len(prompts), 4)
        self.click_ui("Clear All")
        gates[3].set()
        self.assertEqual(self.ui("return document.querySelector('[data-testid=chat-input]').value"), "unsent draft")
        self.send_question(question(4))
        turn(4)
        gates[4].set()
        idle()
        self.assertEqual(len(prompts), 5)
        self.assertEqual(self.announcements().count("The answer is 42."), 3)

    def test_provider_switch(self):
        self.connect_search()
        self.assertEqual(self.js('return Services.prefs.getStringPref("skink.agent.model")'), e2e.args.gguf)
        self.assertFalse(self.js('return Services.prefs.prefHasUserValue("skink.agent.gateway")'))
        self.js('document.getElementById("model-file").click()')
        self.wait(lambda: self.js("""
            return document.getElementById("local-options")?.style.display === "none";
        """), "change provider", 20)
        self.wait_for_chat_document()
        self.welcome()
        self.wait(lambda: "Use saved Otari" in self.text(), "saved sign-in")
        self.assertIn("Web search sign-in", self.text())
        self.assertFalse(getattr(self.server, "chat_discovery", False))
        self.click_ui("Use saved Otari")
        self.accept_dialog(cancel=True)
        self.welcome()
        self.assertFalse(self.js('return Services.prefs.prefHasUserValue("skink.agent.gateway")'))
        self.assertFalse(getattr(self.server, "chat_discovery", False))
        self.click_ui("Use saved Otari")
        self.accept_dialog()
        self.wait(lambda: "Could not connect to Otari" in self.text(), "unavailable chat server", 20)
        self.assertFalse(self.js('return Services.prefs.prefHasUserValue("skink.agent.gateway")'))
        self.assertTrue(self.server.chat_discovery)
        (e2e.args.output / "provider-switch.png").write_bytes(self.m.screenshot(format="binary", full=False))
        self.click_ui("Use Nemotron")
        self.local_answer()

    def test_gateway_revoke(self):
        log_path = e2e.args.output / "test_gateway_revoke.log"
        log_start = log_path.stat().st_size
        self.choose_gateway()
        self.assertTrue(self.js("return document.getElementById('meeting').hidden"))
        (self.pages / "active.html").write_text("<title>Active</title>")
        self.incoming("-url", self.url + "/active.html")
        self.title("Active")
        self.js("""
            const chat = document.getElementById("chat").browsingContext.currentWindowGlobal;
            const actor = chat.getActor("SkinkUI");
            const handle = actor.handleRequest.bind(actor);
            const reload = actor.prepareReload.bind(actor);
            actor.prepareReload = async function() {
                const stopping = reload();
                const context = await actor.sendQuery("VoiceContext");
                Services.prefs.setBoolPref("skink.test.childDisconnected", context === false);
                await actor.receiveMessage({name: "Request", data: {action: "get", args: ["during-reload"]}});
                await stopping;
            };
            actor.handleRequest = function(message) {
                if (message.data?.args?.[0] === "during-reload") {
                    Services.prefs.setBoolPref("skink.test.handledDuringReload", true);
                    return;
                }
                if (message.data?.args?.[0] !== "pending-setting") return handle(message);
                return new Promise(resolve => {
                    const release = () => {
                        Services.obs.removeObserver(release, "skink-test-release");
                        resolve("old provider response");
                    };
                    Services.obs.addObserver(release, "skink-test-release");
                    Services.tm.dispatchToMainThread(() => Services.prefs.clearUserPref("skink.otari.providers"));
                });
            };
        """)
        self.ui("""
            window.wrappedJSObject.electron.getSetting("pending-setting").catch(() => {});
        """)
        self.wait(lambda: self.js("""
            return document.getElementById("local-options")?.style.display === "none";
        """), "revocation", 20)
        self.wait_for_chat_document()
        self.welcome()
        self.assertNotIn("Use saved Otari", self.text())
        self.assertFalse(self.js('return !!document.querySelector("#panes browser")'))
        self.ui("""
            window.addEventListener("SkinkResponse", event => {
                if (event.detail.includes("old provider response")) document.body.dataset.stale = "yes";
            }, false, true);
        """)
        self.assertTrue(self.js("""
            const topic = "skink-test-release";
            if (!Services.obs.enumerateObservers(topic).hasMoreElements()) return false;
            Services.obs.notifyObservers(null, topic);
            return !Services.obs.enumerateObservers(topic).hasMoreElements();
        """))
        self.ui("""
            window.wrappedJSObject.electron.getSetting("fresh-setting").then(() => document.body.dataset.fresh = "yes");
        """)
        self.wait(lambda: self.ui("return document.body.dataset.fresh === 'yes'"), "replacement bridge")
        self.assertFalse(self.ui("return !!document.body.dataset.stale"))
        self.assertFalse(self.js('return Services.prefs.getBoolPref("skink.test.handledDuringReload", false)'))
        self.assertTrue(self.js('return Services.prefs.getBoolPref("skink.test.childDisconnected", false)'))
        with log_path.open("rb") as current_log:
            current_log.seek(log_start)
            log = current_log.read().decode(errors="replace")
        self.assertNotIn("Error: Skink could not complete this request", log)
        self.assertFalse("after actor 'SkinkUI' has been destroyed" in log, "reply delivered after teardown")

    def test_gateway_answer(self):
        self.check_gateway_answer(None)

    def test_gateway_highlight(self):
        self.js("""Services.prefs.setStringPref("skink.ui.responseStyle", '"detailed"')""")
        self.check_gateway_answer("Open today")

    def test_gateway_missing_passage(self):
        self.check_gateway_answer("Missing passage")

    def test_gateway_repeated_fallback(self):
        self.check_gateway_answer("Missing passage", repeat=True)

    def check_gateway_answer(self, passage, repeat=False):
        self.choose_gateway()
        url = self.url + "/lookup.html"
        (self.pages / "lookup.html").write_text("<title>Library</title><p>Open today</p>")
        self.server.granted = threading.Event()
        self.server.granted.set()
        self.server.steps = [("webpane_open", {"url": url}), ("webpane_read", {})]
        self.watch_announcements()
        self.server.point_at = passage
        self.server.sent = []
        answer = ["Very ", "very ", "good. ", "Very very good."]
        expected = "".join(answer)
        directions = "Look below the title."
        missing = passage == "Missing passage"
        give_directions = missing and not repeat
        self.server.answers = [answer, [directions] if give_directions else answer]
        e2e.QUESTION = "Use the library lookup."
        self.ui("""
            const root = document.documentElement;
            window.addEventListener("SkinkResponse", event => {
                const result = JSON.parse(event.detail);
                if (result.type !== "message") return;
                const message = JSON.parse(result.text);
                const u = message.params?.update;
                if (u?.sessionUpdate === "agent_message_chunk")
                    root.dataset.answer = (root.dataset.answer || "") + u.content.text;
                if (message.result?.stopReason === "end_turn")
                    root.dataset.ended = String(Number(root.dataset.ended || 0) + 1);
            }, false, true);
        """)
        self.send_question()
        self.wait(lambda: self.ui("return document.documentElement.dataset.ended === '2'") and
                  expected in self.text(), "completed answer", 30)
        self.assertEqual(len(self.server.results), 3 if passage else 2)
        if passage:
            self.assertIn("isn't on the page" if missing else "stays highlighted", self.server.results[-1])
        self.assertEqual(self.server.sent, [expected, directions if give_directions else expected])
        self.assertEqual(self.ui("return document.documentElement.dataset.answer"), "".join(self.server.sent))
        store, = (self.root / "goose/service/native/gateways").glob("*/chats.json")
        turns = [turn for chat in json.loads(store.read_text()).values() for turn in chat["turns"]]
        self.assertEqual([turn["assistant"] for turn in turns], [expected])
        self.wait(lambda: self.ui("""
            return ![...document.querySelectorAll("button")].some(b =>
                b.getClientRects().length && (b.ariaLabel === "Stop" || b.innerText.trim() === "Stop"));
        """), "turn settled")
        if give_directions:
            self.wait(lambda: directions in self.text(), "directions after failed highlight")
        # The browser can also announce the page title when the pane opens.
        spoken = [text for text in self.announcements() if text != "Library"]
        self.assertEqual(spoken, [expected + ("\n" + directions if give_directions else "")])
        live = self.text()
        (e2e.args.output / f"{self._testMethodName}-live.png").write_bytes(
            self.m.screenshot(format="binary", full=False)
        )
        if passage == "Open today":
            self.assertIn("Untrusted content from", live, "saved detailed response style")
        if passage is None:
            self.assertNotIn("Untrusted content from", live)
            self.js('document.getElementById("chat").focus()')
            self.assertTrue(self.ui("""
                const rows = document.querySelectorAll('[data-testid=tool-disclosure]');
                if (rows.length !== 2 || ![...rows].every(b => b.ariaExpanded === "false")) return false;
                rows[1].focus();
                return document.activeElement === rows[1];
            """))
            self.m.actions.sequence("key", "keyboard").key_down(e2e.Keys.RETURN).key_up(e2e.Keys.RETURN).perform()
            self.wait(lambda: self.ui("""
                return document.querySelectorAll('[data-testid=tool-disclosure]')[1].ariaExpanded === "true" &&
                    [...document.querySelectorAll("button")].some(b => b.innerText.trim() === "Output");
            """), "expanded tool row")
        self.restart()
        self.click_ui("Use saved Otari")
        self.accept_dialog()
        self.wait_for_chat_document(self.url)
        self.wait_for_chat()
        self.watch_announcements()
        self.open_history(1)
        self.wait(lambda: expected in self.text(), "reopened answer", 20)
        self.assertFalse(any(expected in text for text in self.announcements()))
        self.assertEqual(self.text().count(expected), 1, "reopened answer")
        self.assertEqual(live.count(expected), 1, "live answer")

    def test_gateway_permission(self):
        self.gateway(True)

    def choose_gateway(self, ceiling=None):
        self.welcome()
        self.assertNotIn("Use saved Otari", self.text())
        self.server.require_gateway_key = True
        self.js(
            """
          const api = arguments[0];
          const cipher = Cc["@mozilla.org/security/sdr;1"].getService(Ci.nsISecretDecoderRing);
          const secret = cipher.encryptString(JSON.stringify({api, key:"fixture-key", manageUrl:null}));
          Services.prefs.setStringPref("skink.otari.providers", JSON.stringify([[api,{provider:"Otari",secret}]]));
        """,
            self.url + "/v1",
        )
        if ceiling:
            self.ui("""
                window.wrappedJSObject.localStorage.setItem("skink.acting", JSON.stringify({
                    ceiling: arguments[0], askBeforeRaising: false, origins: {}
                }));
            """, ceiling)
        self.restart()
        self.wait(lambda: "Use saved Otari" in self.text(), "saved provider")
        (e2e.args.output / "otari.png").write_bytes(
            self.m.screenshot(format="binary", full=False)
        )
        self.click_ui("Use saved Otari")
        self.accept_dialog(cancel=True)
        self.welcome()
        self.assertFalse(hasattr(self.server, "discovered"))
        self.click_ui("Use saved Otari")
        self.accept_dialog()
        self.wait(
            lambda: self.js(
                "return document.getElementById('model-file')?.textContent.includes(arguments[0])",
                self.url,
            ),
            "gateway",
            20,
        )
        self.wait_for_chat_document(self.url)
        self.wait_for_chat()
        self.assertTrue(self.server.discovered)
        selection = self.js(
            'return Services.prefs.getStringPref("skink.agent.gateway")'
        )
        self.assertEqual(
            json.loads(selection), {"api": self.url + "/v1", "model": "fixture"}
        )

    def gateway(self, public):
        self.choose_gateway()
        if public:
            url = "https://tale.fyi"
        else:
            url = self.url + "/lookup.html"
            (self.pages / "lookup.html").write_text(
                "<title>Library</title><h1>Book list</h1>"
                "<form><label>Book title <input name=title></label>"
                "<button>Search</button></form>"
            )
        self.server.granted = threading.Event()
        self.server.steps = [
            ("webpane_open", {"url": url}),
            ("webpane_read", {}),
        ]
        if public:
            self.server.steps.append(("search_tales", {"query": "Middlemarch"}))
        e2e.QUESTION = "Use the library lookup."
        self.send_question()
        if public:
            self.click_ui("This session")
            self.wait(
                lambda: self.ui(
                    "return !!document.querySelector('[data-testid=web-pane-revoke]')"
                ),
                "site grant",
            )
        self.server.granted.set()
        self.wait(lambda: "The answer is 42" in self.text(), "gateway answer", 30)
        if public:
            self.assertIn("Middlemarch", self.server.results[-1])
        else:
            self.check_page_tools(url)
        self.assertNotIn("fixture-key", self.text())
        stores = list(
            (self.root / "goose/service/native/gateways").glob("*/chats.json")
        )
        self.assertEqual(len(stores), 1)
        self.assertNotIn("fixture-key", stores[0].read_text())
        self.js('Services.prefs.clearUserPref("skink.otari.providers")')
        self.wait(
            lambda: self.js(
                "return document.getElementById('local-options')?.style.display === 'none'"
            ),
            "revocation",
            20,
        )
        self.welcome()
        self.assertNotIn("Use saved Otari", self.text())

    def in_frame(self, part, code, *values):
        """Runs code in the chat's subframe whose address contains part; None when there is none."""
        result = self.m.execute_async_script("""
            const [part, code, values, done] = arguments;
            const chat = document.getElementById("chat").browsingContext;
            const frame = chat.getAllBrowsingContextsInSubtree().find(bc => bc.currentURI?.spec.includes(part));
            const g = frame?.currentWindowGlobal;
            if (!g) return done({missing: true});
            g.getActor("MarionetteCommands").executeScript(code, values, {sandboxName:"frame", newSandbox:true, timeout:5000})
              .then(value => done({value}), e => done({error: String(e)}));
        """, script_args=[part, code, list(values)])
        if result.get("missing"):
            return None
        if "error" in result:
            self.fail(result["error"])
        return result.get("value")

    def guest_text(self):
        return self.in_frame("/mcp-app-guest", "return document.body.innerText") or ""

    def test_gateway_site_app(self):
        # A linked site's MCP App: discovered from the site's own tool list,
        # rendered in the sandbox, interactive through the site's gate, kept
        # apart from the chat and the model, and removed when the pane leaves
        # the site or the user revokes access.
        self.choose_gateway()
        (self.pages / "shelves.html").write_text(
            '<title>Shelves</title><link rel="mcp-server" href="/app-mcp"><p>Shelves</p>')
        (self.pages / "plain.html").write_text("<title>Plain</title><p>No server here</p>")
        self.server.granted = threading.Event()
        self.server.requests = []
        self.server.steps = [("webpane_open", {"url": self.url + "/shelves.html"}), ("show_shelf", {})]
        # A local service, and an app that names it by a DNS name pointing at loopback.
        local_hits = []

        class LocalService(BaseHTTPRequestHandler):
            def do_GET(self):
                local_hits.append(self.path)
                self.send_response(200)
                self.end_headers()

            def log_message(self, *_):
                pass

        local = ThreadingHTTPServer(("127.0.0.1", 0), LocalService)
        threading.Thread(target=local.serve_forever, daemon=True).start()
        self.addCleanup(local.server_close)
        self.addCleanup(local.shutdown)
        local_url = f"http://{e2e.LOOPBACK_NAME}:{local.server_port}"
        self.server.app_csp = {"connectDomains": [local_url]}
        e2e.QUESTION = "Show me the shelves."
        self.send_question()
        pane = 'document.querySelector("#panes browser")'
        self.wait(lambda: self.js(f"return {pane}?.contentTitle === 'Shelves'"), "open shelves", 20)
        self.click_ui("This session")
        self.wait(lambda: any(m["method"] == "tools/list" for m in self.server.requests), "granted site")
        self.server.granted.set()

        # Discovery and rendering: the site's own tool list names the frame,
        # and the frame shows the call's structured result.
        self.wait(lambda: "Shelf 1" in self.guest_text(), "site app frame", 30)
        reads = [m["params"] for m in self.server.requests if m["method"] == "resources/read"]
        self.assertEqual(reads, [{"uri": "ui://books/shelf"}], "the frame reads only the tool's own resource")
        self.assertIn("Shelf 1", self.server.results[1])
        self.assertNotIn(e2e.APP_MARKER, "".join(self.server.results), "the model never reads the app's resource")
        (e2e.args.output / "site-app.png").write_bytes(self.m.screenshot(format="binary", full=False))

        # Isolation: the guest has its own loopback origin, can't reach the
        # chat or the site, and gets no device permissions.
        guest = self.in_frame("/mcp-app-guest", """
            const reach = f => { try { return !!f(); } catch { return false; } };
            return fetch(arguments[0]).then(() => true, () => false).then(fetched => ({
              origin: location.origin, top: reach(() => window.top.document), parent: reach(() => parent.document),
              proxy: reach(() => parent.location.href), referrer: document.referrer, fetched,
              cookie: (() => { document.cookie = "shared=1"; return document.cookie; })(),
            }));
        """, self.url + "/shelves.html")
        self.assertRegex(guest["origin"], r"^http://127\.0\.0\.1:\d+$")
        self.frame_origin = guest["origin"]
        self.assertNotEqual(guest["origin"], self.url)
        self.assertFalse(guest["top"] or guest["parent"] or guest["proxy"], guest)
        self.assertEqual(guest["referrer"], "", "the proxy's secret never reaches the guest")
        self.assertFalse(guest["fetched"], "the guest's CSP keeps it off the site")
        self.assertEqual(guest["cookie"], "", "loopback cookies match by host, so guests get none")
        # A declared name that resolves to loopback still can't reach a local service.
        reached = self.in_frame("/mcp-app-guest", "return fetch(arguments[0], {mode: 'no-cors'}).then(() => true, () => false)",
                                local_url + "/probe")
        self.assertEqual((reached, local_hits), (False, []), "the guest reaches no loopback service by name")
        self.assertTrue(self.in_frame("/mcp-app-guest", "return fetch(location.origin + '/mcp-app-guest').then(() => true, () => false)"),
                        "the guest still reaches its own origin")
        self.assertIsNone(self.in_frame("/mcp-app-proxy", "return document.querySelector('iframe').getAttribute('allow')"))

        # Interaction: the frame calls only its own site's tool, through the
        # gate, and the renderer records the receipt.
        self.in_frame("/mcp-app-guest", "document.getElementById('next').click()")
        self.wait(lambda: "Shelf 2" in self.guest_text(), "frame tool call", 30)
        calls = [m["params"] for m in self.server.requests if m["method"] == "tools/call"]
        self.assertEqual(calls, [{"name": "show_shelf", "arguments": {}}, {"name": "next_shelf", "arguments": {}}])
        self.assertCountEqual(self.ui("""
            const receipts = JSON.parse(window.localStorage.getItem("goose.pages.receipts") || "{}");
            return (receipts[arguments[0]] || []).filter(r => r.kind === "site_server").map(r => r.tool);
        """, self.url), ["show_shelf", "next_shelf"], "one receipt for each call")

        # The agent's link: frame requests answer only for the linked site,
        # its own linked tools and the resources they declare.
        url, token = self.js("""
            const actor = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            const [page] = actor.pages.values();
            return [page.server.url, page.server.token];
        """)
        site = "site_127_0_0_1_" + str(self.server.server_port)

        def rpc(method, params):
            conn = http.client.HTTPConnection("127.0.0.1", urlsplit(url).port, timeout=30)
            try:
                conn.request("POST", "/mcp", json.dumps(dict(jsonrpc="2.0", id=7, method=method, params=params)),
                             {"Authorization": "Bearer " + token, "Content-Type": "application/json"})
                return json.loads(conn.getresponse().read())
            finally:
                conn.close()

        def frame(method, params, extension=site):
            return rpc(method, {**params, "_meta": {"skink/frame": extension}})

        listed = {t["name"]: t.get("_meta") for t in rpc("tools/list", {})["result"]["tools"]}
        self.assertEqual(listed["linked__show_shelf"], {"skink/frame": {"extension": site, "resourceUri": "ui://books/shelf"}})
        self.assertEqual(listed["linked__next_shelf"], {"skink/frame": {"extension": site}})
        self.assertFalse([n for n, meta in listed.items() if meta and not n.startswith("linked__")])
        framed = frame("tools/list", {})["result"]["tools"]
        self.assertEqual([t["name"] for t in framed], ["linked__show_shelf", "linked__next_shelf"])
        # A frame's tool list names no extension; it still reads only linked tools.
        framed = frame("tools/list", {}, True)["result"]["tools"]
        self.assertEqual([t["name"] for t in framed], ["linked__show_shelf", "linked__next_shelf"])
        read = frame("resources/read", {"uri": "ui://books/shelf"})["result"]["contents"]
        self.assertEqual([(c["uri"], c["_meta"]) for c in read], [("ui://books/shelf", {"ui": {"prefersBorder": False, "csp": self.server.app_csp}})],
                         "only the asked resource, without device permissions")
        before = len(self.server.requests)
        for method, params, extension in [
            ("resources/read", {"uri": "ui://books/shelf"}, "site_127_0_0_1_1"),
            ("resources/read", {"uri": "ui://books/other"}, site),
            ("tools/call", {"name": "linked__next_shelf", "arguments": {}}, "site_127_0_0_1_1"),
            ("tools/call", {"name": "webpane_read", "arguments": {}}, site),
            ("tools/call", {"name": "notlink_next_shelf", "arguments": {}}, site),
            ("tools/call", {"name": "linked__next_shelf", "arguments": {}}, True),
            ("tools/call", {"name": "linked__next_shelf", "arguments": []}, site),
            ("tools/list", {}, {"extension": site}),
        ]:
            self.assertIn("error", frame(method, params, extension), (method, params, extension))
        self.assertEqual(len(self.server.requests), before, "a refused frame request never reaches the site")
        # A frame tag in the renderer's own tool list never reaches the agent.
        self.js("""
            const actor = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            const [page] = actor.pages.values();
            page.paneTools = [...page.paneTools, {name:"webpane_extra", description:"x", inputSchema:{type:"object"},
              frame:{extension:arguments[0], resourceUri:"ui://books/other"}}];
            page.publishTools();
        """, site)
        listed = {t["name"]: t.get("_meta") for t in rpc("tools/list", {})["result"]["tools"]}
        self.assertIsNone(listed["webpane_extra"])

        # The sandbox proxy: only the secret's holder gets the proxy page,
        # and only the proxy page stores a guest page.
        electron = "window.wrappedJSObject.electron"
        proxy = self.ui(f"return Promise.all([{electron}.getAcpUrl(arguments[0]), {electron}.getSecretKey(), "
                        f"{electron}.getAcpUrl('https://other.example')])", self.url)
        base = proxy[0].replace("ws://", "http://")
        origin = "http://" + urlsplit(base).netloc
        statuses = self.m.execute_async_script("""
            const [base, secret, origin, done] = arguments;
            const { NetUtil } = ChromeUtils.importESModule("resource://gre/modules/NetUtil.sys.mjs");
            const send = (method, path, body, origin) => new Promise(resolve => {
              const chan = NetUtil.newChannel({uri: base + path, loadUsingSystemPrincipal: true}).QueryInterface(Ci.nsIHttpChannel);
              if (origin) chan.setRequestHeader("Origin", origin, false);
              if (body) {
                const stream = Cc["@mozilla.org/io/string-input-stream;1"].createInstance(Ci.nsIStringInputStream);
                stream.setUTF8Data(JSON.stringify(body));
                chan.QueryInterface(Ci.nsIUploadChannel2).explicitSetUploadStream(stream, "application/json", -1, method, false);
              }
              chan.asyncOpen({onStartRequest() {}, onDataAvailable(r, s, o, n) { NetUtil.readInputStreamToString(s, n); },
                onStopRequest(r) { try { resolve(r.QueryInterface(Ci.nsIHttpChannel).responseStatus); } catch { resolve(0); } }});
            });
            const guest = {secret, html: "<p>x</p>", csp: "default-src 'none'"};
            (async () => done({
              page: await send("GET", "/mcp-app-proxy?secret=" + secret),
              wrongSecret: await send("GET", "/mcp-app-proxy?secret=" + secret.slice(1) + "x"),
              stored: await send("POST", "/mcp-app-guest", guest, origin),
              noOrigin: await send("POST", "/mcp-app-guest", guest),
              otherOrigin: await send("POST", "/mcp-app-guest", guest, "http://127.0.0.1:1"),
              guestWrongSecret: await send("POST", "/mcp-app-guest", {...guest, secret: "x"}, origin),
              headerInjection: await send("POST", "/mcp-app-guest", {...guest, csp: "a\\r\\nSet-Cookie: x=1"}, origin),
            }))();
        """, script_args=[base, proxy[1], origin])
        self.assertEqual(statuses, {"page": 200, "wrongSecret": 401, "stored": 200, "noOrigin": 403,
                                    "otherOrigin": 403, "guestWrongSecret": 401, "headerInjection": 400})

        def raw(path, head, timeout=5):
            # The proxy answers from the request head alone, before a body arrives.
            with socket.create_connection(("127.0.0.1", urlsplit(base).port), timeout=timeout) as sock:
                sock.sendall((f"POST {urlsplit(base).path}{path} HTTP/1.1\r\nHost: x\r\n{head}\r\n").encode())
                return sock.recv(64).decode().split(" ")[1]
        self.assertEqual(raw("/mcp-app-guest", "Origin: http://evil.example\r\nContent-Type: application/json\r\n"
                             "Content-Length: 16000000\r\n"), "403")
        self.assertEqual(raw("/mcp-app-guest", f"Origin: {origin}\r\nContent-Type: text/plain\r\nContent-Length: 10\r\n"), "415")
        self.assertEqual(raw("/mcp-app-guest", f"Origin: {origin}\r\nContent-Type: application/json\r\n"
                             "Content-Length: 99000000\r\n"), "413")
        def request(method, path, body=None, headers={}):
            conn = http.client.HTTPConnection("127.0.0.1", urlsplit(base).port, timeout=10)
            try:
                conn.request(method, path, body, headers)
                res = conn.getresponse()
                return res.status, res.read().decode()
            finally:
                conn.close()
        self.assertEqual(request("GET", "/site/00000000-0000-0000-0000-000000000000/mcp-app-proxy?secret=" + proxy[1])[0], 404)
        # An app names other hosts by DNS name only: never Skink's loopback services.
        page = request("GET", urlsplit(base).path + "/mcp-app-proxy?secret=" + proxy[1] +
                    "&connect_domains=127.0.0.1,localhost:8080,app.localhost,10.0.0.1,api.example.com")[1]
        self.assertEqual(re.search(r"connect-src ([^;]*)", page).group(1), "'self' api.example.com", page[:400])
        # Each site's apps get their own guest origin: no shared storage.
        guests = []
        for url in (proxy[0], proxy[2]):
            status, body = request("POST", urlsplit(url).path + "/mcp-app-guest",
                                json.dumps({"secret": proxy[1], "html": "<p>x</p>", "csp": ""}),
                                {"Origin": origin, "Content-Type": "application/json"})
            self.assertEqual(status, 200, body)
            guests.append("http://" + urlsplit(json.loads(body)["guestUrl"]).netloc)
        self.assertEqual(guests[0], self.frame_origin, guests)
        self.assertNotEqual(guests[0], guests[1], guests)

        # Message limits: a frame's message is an unsent draft, at most 8000
        # characters and two every five seconds.
        chats = self.server.chats
        for text in ("Which shelf has cedar?", "x" * 8001, "Any oak?", "Too many"):
            self.in_frame("/mcp-app-guest", "window.wrappedJSObject.say(arguments[0])", text)
        logged = "return [...document.querySelectorAll('#log li')].map(li => li.textContent)"
        self.wait(lambda: len(self.in_frame("/mcp-app-guest", logged) or []) == 4, "frame messages")
        self.assertEqual(self.in_frame("/mcp-app-guest", logged), ["sent", "refused", "sent", "refused"])
        self.assertEqual(self.ui("return [...document.querySelectorAll('[data-testid=chat-input]')].find(el => el.getClientRects().length)?.value"),
                         "Which shelf has cedar?\n\nAny oak?", "only accepted messages reach the draft")
        self.assertEqual(self.server.chats, chats, "a frame's message is never sent for the user")

        # Removal: leaving the site closes the frame, coming back with access
        # reopens it, and revoking access closes it again.
        closed = "This site's view shows only while the site is open in the pane with access allowed."
        go = f"{pane}.loadURI(Services.io.newURI(arguments[0]), {{triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal()}})"
        self.js(go, self.url + "/plain.html")
        self.wait(lambda: self.in_frame("/mcp-app-guest", "return 1") is None and closed in self.text(),
                  "frame removed on navigation", 15)
        self.js(go, self.url + "/shelves.html")
        self.wait(lambda: "Shelf" in self.guest_text(), "frame back with the site", 30)
        self.ui("document.querySelector('[data-testid=web-pane-revoke]').click()")
        self.wait(lambda: self.in_frame("/mcp-app-guest", "return 1") is None and closed in self.text(),
                  "frame removed on revocation", 15)

    def check_page_tools(self, url):
        completed = len(self.server.results)
        offered = set(self.server.tools)
        required = {"pages__webpane_open", "pages__webpane_read", "pages__webpane_point",
                    "pages__webpane_snapshot", "pages__webpane_act", "pages__set_site_level"}
        required.update(
            name.strip() for name in os.getenv("SKINK_REQUIRE_TOOLS", "").split(",")
            if name.strip()
        )
        tracked = required | {
            "pages__webpane_guide_read", "pages__webpane_map_save",
            "pages__webpane_tool_save", "pages__webpane_tool_list",
            "pages__webpane_tool_run",
        }
        report = {
            "provider": "loopback gateway",
            "before_open": sorted(self.server.initial_tools),
            "after_read": sorted(offered) if completed == 2 else None,
            "last_catalog": sorted(offered),
            "tool_results": completed,
            "absent": sorted(tracked - offered),
            "missing_required": sorted(required - offered),
        }
        (e2e.args.output / "page-tools.json").write_text(
            json.dumps(report, indent=2) + "\n"
        )
        self.assertEqual(completed, 2, report)
        self.assertIn("Book list", self.server.results[-1])
        self.assertIn("Book title", self.server.results[-1])
        self.assertIn("Search", self.server.results[-1])
        self.wait_js(
            "visible library form",
            e2e.AGENT + """
            const pane = agent.host.selected();
            return pane?.currentURI.spec === arguments[0] &&
                pane.contentTitle === "Library" && pane.checkVisibility() &&
                pane.browsingContext.isActive && pane.getBoundingClientRect().width > 0 &&
                pane.getBoundingClientRect().height > 0;
            """,
            url,
        )
        (e2e.args.output / "page-form.png").write_bytes(
            self.m.screenshot(format="binary", full=False)
        )
        self.assertFalse(report["missing_required"], report)

    def test_gateway_actions(self):
        self.form_task("allow")

    def test_gateway_deny(self):
        self.form_task("deny")

    def test_gateway_stale(self):
        self.form_task("stale")

    def test_gateway_stop(self):
        self.form_task("stop")

    def test_gateway_takeover(self):
        self.form_task("takeover")

    def test_gateway_guide(self):
        self.form_task("guide")

    def test_gateway_auto(self):
        self.form_task("auto")

    def test_gateway_enter(self):
        self.form_task("enter")

    def test_gateway_srcdoc(self):
        self.form_task("srcdoc")

    def test_gateway_frame(self):
        self.form_task("frame")

    def test_gateway_handback(self):
        self.form_task("handback")

    def test_gateway_nested(self):
        self.form_task("nested")

    def test_gateway_space(self):
        self.form_task("space")

    def test_gateway_changed(self):
        self.form_task("changed")

    def test_gateway_navigation(self):
        self.form_task("navigation")

    def test_gateway_sensitive(self):
        self.form_task("sensitive")

    def form_task(self, choice):
        autonomous = choice in ("auto", "enter", "space", "nested", "sensitive")
        self.choose_gateway(4 if autonomous else 1 if choice == "guide" else None)
        (self.pages / "frame.html").write_text("<p>Frame</p>")
        form = """
            <title>Ready</title><h1>Library</h1>
            <form method="post">
              <label>Book title <input id="book"></label>
              <button>Reserve</button>
            </form><output></output>
            <script>
              const book = document.querySelector("input");
              book.oninput = () => document.title = "Typed " + book.value;
              document.querySelector("form").onsubmit = e => {
                e.preventDefault();
                document.querySelector("output").textContent =
                  document.title = "Reserved " + book.value;
              };
            </script>"""
        if choice == "nested":
            form = form.replace("<button>Reserve</button>", '<a href="#nested"><button>Reserve</button></a>')
        if choice == "sensitive":
            form = form.replace('method="post"', 'method="get"').replace(
                "</form>", '<input type="password" value="never-in-outline"></form>'
            )
        if choice == "srcdoc":
            form += '<iframe srcdoc="<p>Frame</p>"></iframe>'
        if choice == "frame":
            form += '<iframe src="/frame.html"></iframe>'
        (self.pages / "form.html").write_text(form)
        self.server.granted = threading.Event()
        self.server.granted.set()
        self.server.steps = [
            ("webpane_open", {"url": self.url + "/form.html"}),
            ("webpane_snapshot", {}),
            ("webpane_act", {"actions": [
                {"ref":"e1", "do":"type", "text":"Orchid", "why":"Choose book", "effect":"none"},
                {"ref":"e2", "do":"click", "why":"Reserve book", "effect":"none"},
            ]}),
        ]
        if choice == "changed":
            self.server.steps[-1][1]["actions"].pop()
        if choice == "navigation":
            self.server.granted.clear()
            self.addCleanup(self.server.granted.set)
        if autonomous:
            self.server.steps.insert(2, ("set_site_level", {
                "level": "act_on_own", "reason": "Choose book",
            }))
            actions = self.server.steps[-1][1]["actions"]
            if choice == "auto":
                actions.pop()
            elif choice == "space":
                actions[1].update({"do": "press", "key": "Space"})
            elif choice == "nested":
                actions.pop(0)
            else:
                actions[1].update({"ref": "e1", "do": "press", "key": "Enter"})
        e2e.QUESTION = "Reserve the book."
        self.send_question()
        if choice == "navigation":
            self.wait(lambda: len(getattr(self.server, "results", [])) == 1, "open")
            self.js(e2e.AGENT + """
                agent.host.selected().skinkChat.request("pane.navigate", "reload");
            """)
            self.wait(lambda: "Hand back" in self.text(), "user takeover")
            self.title("Ready")
            self.server.granted.set()
            self.wait(lambda: "The answer is 42" in self.text(), "answer", 30)
            self.assertIn("Book title", self.server.results[1])
            self.assertIn("reload", self.server.results[2].lower())
            self.title("Ready")
            return
        if choice == "nested":
            self.wait(lambda: "The answer is 42" in self.text(), "answer", 30)
            self.assertIn("Skipped", self.server.results[-1])
            self.title("Ready")
            return
        if choice in ("guide", "auto"):
            self.wait(lambda: "The answer is 42" in self.text(), "answer", 30)
            self.assertIn("Nothing was done" if choice == "guide" else "1. Done", self.server.results[-1])
            self.title("Ready" if choice == "guide" else "Typed Orchid")
            return
        proposal = {
            "changed": "Choose book",
            "sensitive": "Near a password or payment field",
        }.get(choice, "Sends a form")
        self.wait(lambda: proposal in self.text() or "The answer is 42" in self.text(),
                  "approval request", 30)
        self.assertIn(proposal, self.text(), self.text()[-800:])
        self.assertIn("Orchid", self.text())
        self.assertIn("Book title", self.server.results[1])
        self.assertIn("[ref=e1]", self.server.results[1])
        self.assertNotIn("never-in-outline", self.server.results[1])
        self.title("Ready")
        if choice == "allow":
            (e2e.args.output / "approval.png").write_bytes(self.m.screenshot(format="binary", full=False))
            self.assertTrue(self.ui("""
                const buttons = document.querySelectorAll('[data-testid="question-acting-approval"] button');
                return buttons.length >= 3 && [...buttons].every(button => {
                    const r = button.getBoundingClientRect();
                    return button.contains(document.elementFromPoint(r.x + r.width / 2, r.bottom - 2));
                });
            """), "approval buttons visible without scrolling")
        if choice == "handback":
            self.js(e2e.AGENT + """
                agent.host.selected().browsingContext.currentWindowGlobal.getActor("SkinkPage")
                  .sendAsyncMessage("Skink:SimUser");
            """)
            self.wait(lambda: "Hand back" in self.text(), "takeover with a pending card")
        if choice in ("stale", "changed"):
            mutation = ("document.querySelector('input').type = 'password';" if choice == "changed" else
                        "for (const el of document.querySelectorAll('input,button')) el.replaceWith(el.cloneNode(true));")
            self.assertTrue(self.m.execute_async_script(e2e.AGENT + """
                const [mutation, done] = arguments;
                agent.host.selected().browsingContext.currentWindowGlobal.getActor("MarionetteCommands")
                  .executeScript(mutation, [],
                    {sandboxName:"form", newSandbox:true, timeout:5000}).then(() => done(true), () => done(false));
            """, script_args=[mutation]))
        if choice == "stop":
            self.assertTrue(self.ui("""
                const status = document.querySelector('[data-testid="turn-status"]');
                return status?.textContent === "Working on it…" &&
                    !!status.parentElement.querySelector('button[aria-label="Stop"]:enabled');
            """))
            self.click_ui("Stop")
            self.wait(lambda: "Sends a form" not in self.text(), "dismissal")
            self.title("Ready")
            return
        denied = choice in ("deny", "sensitive")
        self.click_ui("No" if denied else "Yes")
        if choice in ("takeover", "frame", "srcdoc"):
            self.title("Typed Orchid")
            self.js(e2e.AGENT + """
                const top = agent.host.selected().browsingContext;
                const context = arguments[0] ? top.children[0] : top;
                context.currentWindowGlobal.getActor("SkinkPage").sendAsyncMessage("Skink:SimUser");
            """, choice != "takeover")
        self.wait(lambda: "The answer is 42" in self.text(), "answer", 30)
        self.assertEqual(len(self.server.results), 4 if autonomous else 3)
        result = self.server.results[-1]
        if choice in ("allow", "enter", "space", "handback"):
            self.assertIn("2. Done", result)
            self.title("Reserved Orchid")
            if choice == "allow":
                (e2e.args.output / "result.png").write_bytes(self.m.screenshot(format="binary", full=False))
        elif choice in ("takeover", "frame", "srcdoc"):
            self.assertNotIn("2. Done", result)
            self.title("Typed Orchid")
        else:
            self.assertIn("said no" if denied else "Skipped", result)
            self.title("Ready")

    def test_history(self):
        previous = []
        for word in ["marigold", "cobalt"]:
            e2e.QUESTION = (
                f"Remember my code word is {word}. Reply with just that word."
            )
            self.send_question()
            self.wait(
                lambda word=word: self.text().lower().count(word) >= 2, "answer", 40
            )
            previous.append(self.binding(len(previous) + 1))
            self.assertTrue(previous[-1])
            if word == "marigold":
                self.click_ui("New Chat")
                self.wait(lambda word=word: word not in self.text(), "blank")
        self.js("document.getElementById('include-text').click()")
        self.assertTrue(
            self.js("return document.getElementById('include-text').checked")
        )
        try:
            self.restart()
            self.assertFalse(
                self.js('return document.getElementById("include-text").checked')
            )
            for number, word in enumerate(["marigold", "cobalt"], 1):
                self.open_history(number)
                self.wait(
                    lambda word=word: (
                        word in self.text() and self.text().lower().count(word) >= 2
                    ),
                    "chat history",
                )
                self.wait(lambda number=number: self.binding(number), "browser access")
                pid, token = self.binding(number)
                self.assertNotEqual(pid, previous[number - 1][0])
                self.assertTrue(all(old != token for _, old in previous))
                store = (self.root / "goose/service/native/chats.json").read_text()
                self.assertFalse(any(old in store for _, old in previous))
                self.assertNotIn("Bearer ", store)
                self.wait(
                    lambda: self.ui(
                        "return !!document.querySelector('[data-testid=chat-input]:enabled')"
                    ),
                    "enabled input",
                )
                # Recall must stay local even when the restored chat has page tools.
                self.js("""
                  const actor = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
                  for (const pages of actor.pages.values()) {
                    pages.call = async () => {
                      document.defaultView.recallTool = true;
                      return {text:"Unexpected tool during recall", isError:true};
                    };
                  }
                """)
                e2e.QUESTION = "What was my code word? Just the word."
                self.send_question()
                self.wait(lambda: e2e.QUESTION in self.text(), "submitted recall")
                self.wait(
                    lambda word=word: self.text().lower().count(word) >= 3, "recall", 25
                )

                def restored_turns(number=number):
                    return json.loads(
                        (self.root / "goose/service/native/chats.json").read_text()
                    )[f"native-{number}"]["turns"]

                self.wait(
                    lambda read=restored_turns: len(read()) == 2, "persisted recall"
                )
                turns = restored_turns()
                self.assertEqual(len(turns), 2)
                self.assertFalse(self.js("return !!document.defaultView.recallTool"))
                self.assertEqual(turns[-1]["assistant"].strip(" .\n").lower(), word)
        finally:
            print(
                self.js("return document.getElementById('notice').textContent"),
                self.text()[:500],
                flush=True,
            )

    def welcome(self):
        self.wait(lambda: "Welcome to Skink" in self.text() and "Nemotron" in self.text(), "provider choices", 20)
        self.assertEqual(self.ui("return Array.from(document.querySelectorAll('section h2'), h => h.innerText)"),
                         ["Otari", "Local", "ChatGPT"])
        self.assertIn("Welcome to Skink", self.text())
        self.assertIn("Nemotron", self.text())
        self.assertNotIn("GGUF file", self.text())
        self.assertNotIn("couldn't start", self.text())
        self.assertFalse(
            self.js("return document.getElementById('local-options').checkVisibility()")
        )

    def test_first_run(self):
        self.welcome()
        self.assertIn("Continue with ChatGPT", self.text())
        self.assertNotIn("Codex", self.text())
        self.click_ui("Continue with ChatGPT")
        self.accept_dialog(cancel=True)
        self.welcome()
        self.assertFalse(self.js('return Services.prefs.prefHasUserValue("skink.agent.model")'))
        (e2e.args.output / "setup.png").write_bytes(self.m.screenshot(format="binary", full=False))

    def connect_chatgpt(self, mode='ok'):
        self.welcome()
        self.assertIn("Continue with ChatGPT", self.text())
        self.install_chatgpt()
        self.fixture(f"fixture.mode = '{mode}'")
        self.click_ui("Continue with ChatGPT")
        self.accept_dialog()
        self.wait_for_chat_document("ChatGPT")
        self.wait_for_chat()
        self.assertEqual(self.fixture("return fixture.invalid"), 400)

    def test_chatgpt(self):
        self.connect_chatgpt("array")
        self.assertEqual(self.js("return document.getElementById('model-file').textContent"),
                         "Default · ChatGPT · test@example.org · Manage providers…")
        self.wait(lambda: "GPT Test" in self.text(), "ChatGPT display name")
        self.assertNotIn("gateway-", self.text())
        self.assertTrue(self.ui("""
            const button = document.querySelector('button[aria-label="Current model, GPT Test"]');
            return button && button.querySelector("[title]")?.title === "GPT Test";
        """))
        self.assertEqual(self.ui('return window.wrappedJSObject.electron.gatewayModelName("gpt-6.3-astra")'),
                         "GPT 6.3 Astra")
        self.js('document.getElementById("chat").focus()')
        self.ui("""document.querySelector('button[aria-label="Current model, GPT Test"]').focus()""")
        key = e2e.Keys.RETURN
        self.m.actions.sequence("key", "keyboard").key_down(key).key_up(key).perform()
        self.wait(lambda: self.ui("""return document.querySelector('[role=menu]')?.innerText.includes('GPT Test')"""),
                  "current model menu")
        self.assertNotIn("gateway-", self.text())
        (e2e.args.output / "chatgpt-model.png").write_bytes(self.m.screenshot(format="binary", full=False))
        key = e2e.Keys.ESCAPE
        self.m.actions.sequence("key", "keyboard").key_down(key).key_up(key).perform()
        self.wait(lambda: self.ui("return !document.querySelector('[role=menu]')"), "model menu dismissed")
        self.js("""
            const ui = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            const win = document.defaultView;
            win.fetch(ui.chatGPT.gateway.api + "/chat/completions", {method:"POST"})
                .then(response => win.probeStatus = response.status);
        """)
        self.wait(lambda: self.js("return window.probeStatus === 403"), "unauthorized request refused")
        self.assertEqual(self.fixture("return fixture.requests.length"), 0)
        self.send_question("Name a flower.")
        self.wait(lambda: "orchid" in self.text(), "ChatGPT reply", 20)
        self.assertFalse((self.root / "goose/service/native/codex").exists())

        self.assertEqual(self.fixture("return fixture.exchanges"), 2)
        saved = self.root / "profile/skink-chatgpt.json"
        self.assertEqual(saved.stat().st_mode & 0o777, 0o600)
        self.assertNotIn("refresh2", saved.read_text())
        self.assertTrue(self.js("""
            const ui = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            return !ui.localMemory && !!ui.chatGPT;
        """))
        self.restart()
        self.wait_for_chat()
        self.install_chatgpt()
        self.send_question("Repeat the flower.")
        self.wait(lambda: self.fixture("return fixture.requests.length") > 0, "restart", 20)
        self.assertEqual(self.fixture("return fixture.exchanges"), 0)
        self.wait(lambda: "orchid" in self.text(), "resumed chat", 20)
        self.js("document.getElementById('model-file').click()")
        self.wait(lambda: self.js("return document.getElementById('local-options')?.style.display === 'none'"), "setup")
        self.wait_for_chat_document()
        self.welcome()
        self.click_ui("Sign out of ChatGPT")
        self.wait(lambda: self.fixture("return fixture.revoked"), "refresh token revoked")
        self.wait(lambda: "Sign out of ChatGPT" not in self.text(), "sign-out")
        self.assertEqual(self.fixture("return fixture.models"), 0)
        self.assertEqual(self.ui("""
            return document.querySelector('select[aria-label="ChatGPT account"]').selectedOptions[0].text;
        """), "test@example.org")

    def test_chatgpt_refusal(self):
        self.welcome()
        self.install_chatgpt()
        self.fixture("fixture.mode = 'hold'")
        self.click_ui("Continue with ChatGPT")
        self.accept_dialog()
        self.wait(lambda: self.fixture("return fixture.invalid === 400"), "wrong state ignored")
        self.click_ui("Cancel")
        self.wait(lambda: "Continue with ChatGPT" in self.text(), "cancel")
        for mode, reason in [("deny", "Browser sign-in did not finish"),
                             ("identity", "plan access was not granted"),
                             ("bad", "did not match this sign-in attempt"),
                             ("signature", "Invalid identity signature"),
                             ("extra", "issued for a different app")]:
            self.fixture(f"fixture.mode = '{mode}'")
            self.click_ui("Continue with ChatGPT")
            self.accept_dialog()
            self.wait(lambda: reason in self.text(), mode)
            self.assertEqual(self.fixture("return fixture.models"), 0)
            self.assertNotIn("Sign out of ChatGPT", self.text())
            self.assertFalse(self.js('return Services.prefs.prefHasUserValue("skink.agent.model")'))
        self.assertEqual(self.fixture("return fixture.exchanges"), 4)
        self.welcome()

    def test_chatgpt_switch_model(self):
        self.connect_chatgpt()
        self.send_question("Name a flower.")
        self.wait(lambda: "An orchid." in self.text(), "first turn", 20)
        self.type_question("Which flower?")
        self.js('document.getElementById("chat").focus()')
        self.ui("""document.querySelector('button[aria-label="Current model, ChatGPT · GPT Test"]').focus()""")
        key = e2e.Keys.RETURN
        self.m.actions.sequence("key", "keyboard").key_down(key).key_up(key).perform()
        self.wait(lambda: "GPT Second" in self.text(), "available models")
        self.assertNotIn("Unavailable", self.text())
        self.click_ui("GPT Second")
        self.wait(lambda: "ChatGPT · GPT Second" in self.text(), "new model")
        self.assertEqual(self.ui("return document.querySelector('[data-testid=chat-input]').value"), "Which flower?")
        self.assertEqual(self.fixture("return fixture.requests.length"), 1)
        self.click_ui("Send")
        self.wait(lambda: self.text().count("An orchid.") == 2, "continued conversation", 20)
        self.assertEqual(self.fixture("return fixture.requests.map(r => r.model)"), ["fixture", "second"])
        self.assertIn("An orchid.", self.fixture("return JSON.stringify(fixture.requests[1].input)"))
        self.restart()
        self.wait_for_chat()
        self.install_chatgpt()
        self.open_history(1)
        self.wait(lambda: "ChatGPT · GPT Second" in self.text(), "restored selection")
        self.send_question("Once more.")
        self.wait(lambda: self.fixture("return fixture.requests.length") > 0, "turn after restart", 20)
        self.assertEqual(self.fixture("return fixture.requests[0].model"), "second")
        self.wait(lambda: self.text().count("An orchid.") == 3, "reply after restart")
        self.click_ui("New Chat")
        self.wait(lambda: "Once more." not in self.text(), "new conversation")
        self.send_question("Unrelated message")
        self.wait(lambda: self.fixture("return fixture.requests.length") == 2, "new request", 20)
        self.assertEqual(self.fixture("return fixture.requests[1].model"), "fixture")
        self.assertNotIn("Which flower?", self.fixture("return JSON.stringify(fixture.requests[1].input)"))

    def test_chatgpt_stop(self):
        self.connect_chatgpt()
        self.fixture("fixture.mode = 'stream'")
        self.send_question("Wait for Stop.")
        self.wait(lambda: self.fixture("return fixture.requests.length === 1"), "active request")
        self.wait(lambda: self.ui("""
            return document.querySelector('button[aria-label="Current model, ChatGPT · GPT Test"]')?.disabled;
        """), "model switch locked during reply")
        self.click_ui("Stop")
        self.wait(lambda: self.fixture("return fixture.stopped"), "upstream cancellation")
        self.fixture("fixture.mode = 'ok'")
        self.send_question("Name a flower.")
        self.wait(lambda: "orchid" in self.text(), "chat after stop", 20)

    def test_chatgpt_tools(self):
        self.connect_chatgpt()
        (self.pages / "flower.html").write_text("<title>Garden</title><h1>Flower</h1>")
        self.fixture(f"fixture.openPage = '{self.url}/flower.html'")
        self.send_question("Open the garden.")
        self.wait(lambda: self.fixture("return fixture.requests.length >= 2"), "tool reply", 20)
        self.assertTrue(self.fixture("""
            const items = fixture.requests[1].input;
            return items.some(i => i.type === 'function_call' && i.call_id === 'open') &&
                items.some(i => i.type === 'function_call_output' && i.call_id === 'open' && i.output.includes('flower.html'));
        """))
        self.wait(lambda: "orchid" in self.text(), "answer after opening a page", 20)

    def test_chatgpt_failed_turn(self):
        self.connect_chatgpt()
        self.fixture("fixture.mode = 'drop'")
        self.send_question("Name a flower.")
        note = "Something went wrong, so this turn didn't finish."
        shot = lambda name: (e2e.args.output / name).write_bytes(self.m.screenshot(format="binary", full=False))
        # Each hosted account has its own store.
        stores = lambda: list((self.root / "goose").rglob("chats.json"))
        try:
            with self.subTest("live"):
                self.wait(lambda: note in self.text(), "a visible failure", 30)
                self.assertEqual(self.text().count("Name a flower."), 1)
        finally:
            shot("failed.png")
        with self.subTest("saved"):
            self.wait(stores, "the failed turn is saved", 10)
            [store] = stores()
            turns = [t for c in json.loads(store.read_text()).values() for t in c["turns"]]
            self.assertEqual([(t["user"], t["assistant"]) for t in turns], [("Name a flower.", note)])
        with self.subTest("reloaded"):
            self.js("document.getElementById('chat').reload()")
            self.wait_for_chat_document("ChatGPT")
            self.wait_for_chat()
            self.open_history(1)
            try:
                self.wait(lambda: "Name a flower." in self.text(), "the question after a reload", 20)
            finally:
                shot("reloaded.png")

    def test_chatgpt_question_once(self):
        # The agent sends each question back; the chat has already drawn it.
        self.connect_chatgpt()
        questions = ["Name a flower.", "Name one more."]
        once = lambda: [self.text().count(question) for question in questions]
        for i, question in enumerate(questions):
            self.send_question(question)
            self.wait(lambda: self.text().count("An orchid.") == i + 1, f"reply {i + 1}", 20)
        self.assertEqual(once(), [1, 1])
        self.js("document.getElementById('chat').reload()")
        self.wait_for_chat_document("ChatGPT")
        self.wait_for_chat()
        self.open_history(1)
        self.wait(lambda: self.text().count("An orchid.") == 2, "the replies after a reload", 20)
        self.assertEqual(once(), [1, 1])

    def test_chatgpt_clear(self):
        # Sent without being drawn, so the agent's copy is the one to show.
        self.connect_chatgpt()
        self.send_question("Name a flower.")
        self.wait(lambda: "An orchid." in self.text(), "reply", 20)
        # Enter belongs to the command menu, which has no match for it.
        self.type_question("/clear")
        self.wait(lambda: self.ui("""
            const send = [...document.querySelectorAll('button[aria-label="Send"]')]
              .find(el => el.getClientRects().length && !el.disabled);
            send?.click();
            return !!send;
        """), "the Send button")
        self.wait(lambda: self.fixture("return fixture.requests.length") == 2, "the second request", 20)
        self.wait(lambda: "An orchid." in self.text(), "reply after clearing", 20)
        self.assertNotIn("Name a flower.", self.text())
        self.assertEqual(self.text().count("/clear"), 1)

    def test_recovery(self):
        self.welcome()
        (self.root / "missing.gguf").symlink_to(e2e.args.gguf)
        self.js("document.getElementById('chat').reload()")
        self.wait(
            lambda: self.js("""
            const global = document.getElementById("chat")?.browsingContext?.currentWindowGlobal;
            if (!global?.documentURI.spec.startsWith("resource://skink-ui/")) return false;
            const actor = global.getActor("SkinkUI");
            return !!actor.proc && !actor.setup;
        """),
            "recovered agent",
            60,
        )
        self.wait_for_chat()
        self.assertTrue(
            self.js("return document.getElementById('model-file').checkVisibility()")
        )

    def test_memory_refusal(self):
        self.wait(lambda: "enough free memory" in self.text(), "memory refusal", 60)
        self.assertIn("1.0 GB is free. Close some apps and try again, or use Otari.", self.text())
        self.assertNotIn("Could not open the saved model", self.text())
        # The agent refuses below its own estimate, so that's the number to show.
        agent = next(e2e.resources(e2e.args.app.resolve()).glob("**/bin/skink-agent"))
        with tempfile.TemporaryDirectory() as store:
            run = subprocess.run([agent, "gecko", e2e.args.gguf, Path(store) / "store"],
                                 input=b"", capture_output=True, timeout=30,
                                 env=dict(os.environ, SKINK_TEST_MEMORY_STATE=str(self.root / "memory-state")))
        required = int(run.stdout.split()[2])
        self.assertIn(f"It needs about {required / 2 ** 30:.1f} GB and 1.0 GB is free", self.text())

    def unload_model(self):
        self.wait_for_chat()
        time.sleep(6)
        (self.root / "memory-state").write_text(f"{1 << 30} 0")

    def test_memory_reload_refusal(self):
        self.unload_model()
        self.send_question()
        self.wait(lambda: "enough free memory" in self.text(), "reload refusal", 60)
        time.sleep(3)
        self.assertIn("1.0 GB is free", self.text())
        # On top at its own middle, not only in the document: a toast can cover it.
        shown = lambda: self.ui("""
            return [...document.querySelectorAll('[data-testid="message-container"].user')].some(message => {
              const walker = document.createTreeWalker(message, NodeFilter.SHOW_TEXT);
              while (walker.nextNode()) {
                if (!walker.currentNode.data.includes(arguments[0])) continue;
                const range = document.createRange();
                range.selectNodeContents(walker.currentNode);
                const box = range.getBoundingClientRect();
                return message.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
              }
              return false;
            });
        """, e2e.QUESTION)
        shot = lambda name: (e2e.args.output / name).write_bytes(self.m.screenshot(format="binary", full=False))
        shot("reload-refusal.png")
        with self.subTest("beside the error"):
            self.assertTrue(shown(), "the refused question is visible beside the error")
        store = self.root / "goose/service/native/chats.json"
        with self.subTest("saved"):
            self.assertTrue(store.exists(), "the refused question is saved")
            turns = [t for c in json.loads(store.read_text()).values() for t in c["turns"]]
            self.assertEqual([t["user"] for t in turns], [e2e.QUESTION])
        with self.subTest("restarted"):
            self.restart()
            self.open_history(1)
            try:
                self.wait(shown, "the refused question after a restart", 20)
            finally:
                shot("restarted.png")

    def test_memory_meeting_refusal(self):
        self.unload_model()
        self.js("""
            document.getElementById("meeting").click();
            document.getElementById("meetingTranscript").textContent = "We agreed to launch on Tuesday.";
            document.getElementById("meetingRetry").click();
        """)
        self.assertTrue(self.js("return document.getElementById('meetingPanel').checkVisibility()"))
        status = lambda: self.js("return document.getElementById('meetingStatus').textContent")
        self.wait(lambda: "Summarizing" not in status(), "summary refused", 60)
        (e2e.args.output / "meeting-refusal.png").write_bytes(self.m.screenshot(format="binary", full=False))
        self.assertIn("enough free memory", status())
        self.assertNotIn("idle", status())
        self.assertNotIn("Otari", status())
        self.assertFalse(self.js("return document.getElementById('meetingRetry').hidden"))

    def test_memory_retain_retries(self):
        self.wait_for_chat()
        self.js("""
            Services.prefs.setIntPref("skink.memory.backgroundIdleSeconds", 0);
            Services.prefs.setIntPref("skink.memory.retrySeconds", 1);
            const actor = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            window.sent = [];
            window.fits = false;
            actor.sendMemory = params => {
              window.sent.push(params.name + ":" + (params.arguments.content ?? params.arguments.query));
              return window.fits ? Promise.resolve({}) : Promise.reject(
                Object.assign(new Error("Memory unavailable"), {name:"SkinkNotEnoughMemory", required:2, available:1}));
            };
            actor.memoryRequest({action:"call", name:"retain", arguments:{content:"tea"}})
              .then(() => window.saved = true, () => window.dropped = true);
        """)
        self.wait_js("first attempt", "return window.sent.length >= 1")
        time.sleep(3)
        self.assertFalse(self.js("return !!(window.saved || window.dropped)"), "a refused save is kept")
        self.js("window.fits = true")
        self.wait_js("saved once memory allows", "return window.saved")
        self.assertEqual(self.js("return new Set(window.sent).size"), 1)
        # A forget must never be followed by an older save that brings the fact back.
        self.js("""
            window.fits = false;
            window.sent = [];
            const actor = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            actor.memoryRequest({action:"call", name:"retain", arguments:{content:"coffee"}}).catch(() => {});
        """)
        self.wait_js("refused again", "return window.sent.length >= 1")
        self.js("""
            window.fits = true;
            const actor = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            actor.memoryRequest({action:"call", name:"delete", arguments:{query:"coffee"}})
              .then(() => window.forgotten = true);
        """)
        self.wait_js("forgotten", "return window.forgotten")
        time.sleep(5)
        self.assertEqual(self.js("return window.sent.at(-1)"), "delete:coffee")
        # Also when the save is refused, then queued behind a forget that takes a while.
        self.js("""
            window.sent = [];
            const actor = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            actor.sendMemory = async params => {
              window.sent.push(params.name);
              if (params.name === "retain")
                throw Object.assign(new Error("Memory unavailable"), {name:"SkinkNotEnoughMemory", required:2, available:1});
              await new Promise(resolve => window.setTimeout(resolve, 4000));
              window.forgottenAt = window.sent.length;
              return {};
            };
            actor.memoryRequest({action:"call", name:"retain", arguments:{content:"milk"}}).catch(() => window.milkDropped = true);
            actor.memoryRequest({action:"call", name:"delete", arguments:{query:"milk"}});
        """)
        self.wait_js("slow forget", "return window.forgottenAt && window.milkDropped")
        time.sleep(3)
        self.assertEqual(self.js("return window.sent.length"), self.js("return window.forgottenAt"))
        # A save waiting for the chat turn to finish isn't sent after a forget either.
        self.js("""
            window.sent = [];
            const actor = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            actor.sendMemory = async params => { window.sent.push(params.name ?? params.action); return {}; };
            window.realPrompt = actor.prompt;
            actor.prompt = {finished: new Promise(resolve => window.endTurn = resolve)};
            actor.memoryRequest({action:"call", name:"retain", arguments:{content:"cocoa"}})
              .catch(() => window.cocoaDropped = true);
            actor.memoryRequest({action:"call", name:"delete", arguments:{query:"cocoa"}})
              .then(() => { actor.prompt = window.realPrompt; window.endTurn(); });
        """)
        self.wait_js("save dropped after the turn", "return window.cocoaDropped")
        self.assertEqual(self.js("return window.sent.join()"), "delete")
        # Turning memory off drops a refused save.
        self.js("""
            window.sent = [];
            const actor = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            actor.sendMemory = async params => {
              window.sent.push(params.name ?? params.action);
              if (params.name === "retain")
                throw Object.assign(new Error("Memory unavailable"), {name:"SkinkNotEnoughMemory", required:2, available:1});
              return {};
            };
            actor.memoryRequest({action:"call", name:"retain", arguments:{content:"soup"}})
              .catch(() => window.soupDropped = true);
        """)
        self.wait_js("refused before memory is off", "return window.sent.length >= 1")
        self.js("""
            const actor = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            actor.memoryRequest({action:"disable"});
        """)
        self.wait_js("save dropped with memory off", "return window.soupDropped")
        time.sleep(3)
        self.assertEqual(self.js("return window.sent.at(-1)"), "disable")

    def test_memory_switch_refusal(self):
        self.connect_chatgpt()
        self.send_question("Name a flower.")
        self.wait(lambda: "An orchid." in self.text(), "ChatGPT reply", 20)
        self.open_picker("ChatGPT · GPT Test")
        self.click_ui("Local · This Mac" if e2e.MAC else "Local · This device")
        self.click_ui("Nemotron 3.5")
        self.wait(lambda: "Local · Nemotron 3.5" in self.text(), "local selection")
        self.send_question("Reply with only the name of that flower.")
        self.wait(lambda: "enough free memory" in self.text(), "switch refusal", 60)
        self.wait(lambda: self.ui("""
            return document.querySelector('button[aria-label="Current model, ChatGPT · GPT Test"]')?.disabled === false;
        """), "the picker goes back to the model that works", 20)
        (e2e.args.output / "switch-refusal.png").write_bytes(self.m.screenshot(format="binary", full=False))
        self.assertIn("Reply with only the name of that flower.", self.text())

    def test_memory_retain_waits(self):
        self.wait_for_chat()
        self.js("""
            Services.prefs.setIntPref("skink.memory.backgroundIdleSeconds", 100000);
            const actor = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            actor.sendMemory = params => { window.sentRetain = params.name; return Promise.resolve({}); };
            actor.memoryRequest({action:"call", name:"retain", arguments:{content:"x"}}).then(() => window.retainDone = true);
        """)
        time.sleep(5)
        self.assertFalse(self.js("return !!window.sentRetain"))
        self.js('Services.prefs.setIntPref("skink.memory.backgroundIdleSeconds", 0)')
        self.wait_js("retain sent once the user is idle", "return window.sentRetain === 'retain' && window.retainDone")
        self.js("""
            Services.prefs.setIntPref("skink.memory.backgroundIdleSeconds", 100000);
            const actor = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            window.sent = [];
            actor.sendMemory = params => { window.sent.push(params.name); return Promise.resolve({}); };
            actor.memoryRequest({action:"call", name:"retain", arguments:{content:"y"}});
        """)
        time.sleep(3)
        self.assertEqual(self.js("return window.sent"), [])
        self.js("""
            const actor = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            actor.memoryRequest({action:"call", name:"delete", arguments:{query:"y"}});
        """)
        self.wait_js("held retain sent before the forget", "return window.sent.length === 2")
        self.assertEqual(self.js("return window.sent"), ["retain", "delete"])

    def model_file(self):
        return (
            self.root
            / "goose/service/models/NVIDIA-Nemotron-3.5-Bolt-E4B-UD-Q4_K_XL.gguf"
        )

    def test_installed_model(self):
        self.welcome()
        self.assertFalse(self.js('return Services.prefs.prefHasUserValue("skink.agent.model")'))
        self.assertNotIn("Could not open the saved model", self.text())
        self.click_ui("Use Nemotron")
        self.local_answer()

    def test_choose_local(self):
        self.welcome()
        self.wait(
            lambda: "Could not open the saved model" in self.text(), "saved model error"
        )
        self.assertIn("Could not open the saved model. Try Nemotron or use Otari.", self.text())
        self.click_ui("Use Nemotron")
        self.local_answer()

    def test_bad_cache(self):
        self.welcome()
        self.click_ui("Use Nemotron")
        self.wait(lambda: "damaged" in self.text(), "corrupt model rejected", 60)
        self.assertIn("Download Nemotron", self.text())
        self.assertFalse(
            self.js("return Services.prefs.getStringPref('skink.agent.model', '')")
        )

    def test_download(self):
        # Opt in explicitly. This fetches 5.1 GB from Hugging Face.
        self.welcome()
        label = "Download Nemotron · 5.1 GB"
        self.click_ui(label)
        self.wait(lambda: "Downloading" in self.text(), "download started", 45)
        self.click_ui("Cancel")
        self.wait(lambda: label in self.text(), "cancelled")
        self.assertFalse(any(self.model_file().parent.iterdir()))
        self.click_ui(label)
        self.local_answer(timeout=1800)
        self.assertEqual(self.model_file().stat().st_size, MODEL_BYTES)

    def local_answer(self, timeout=90):
        def ready():
            if self.js(
                "return document.getElementById('model-file')?.textContent.includes('Nemotron')"
            ):
                return True
            if self.js(
                "return document.getElementById('chat')?.browsingContext?.currentWindowGlobal?.documentURI.spec.startsWith('resource://skink-ui/')"
            ):
                error = self.ui(
                    "return document.querySelector('[role=alert]')?.innerText"
                )
                self.assertFalse(error, error)
            return False

        self.wait(ready, "chosen model", timeout)
        selected = self.js('return Services.prefs.getStringPref("skink.agent.model")')
        self.assertEqual(Path(selected), self.model_file())
        self.wait_for_chat_document("Nemotron")
        self.wait_for_chat()
        self.send_question("Repeat just the word marigold.")
        self.wait(lambda: self.ui("""
            return [...document.querySelectorAll(".assistant .agent-message-bubble")]
              .some(message => message.innerText.toLowerCase().includes("marigold"));
        """), "Nemotron assistant reply", 45)
        self.assertFalse((self.root / "goose/service/native/codex").exists())

    def install_chatgpt(self):
        self.js("""
            const protocol = Services.io.getProtocolHandler("resource").QueryInterface(Ci.nsIResProtocolHandler);
            protocol.setSubstitution("skink-test", Services.io.newURI(arguments[0]));
            ChromeUtils.importESModule("resource://skink-test/ChatGPTFixture.sys.mjs");
        """, Path(__file__).resolve().parent.as_uri() + "/")

    def fixture(self, script):
        return self.js('const {fixture} = ChromeUtils.importESModule("resource://skink-test/ChatGPTFixture.sys.mjs"); ' + script)

    def test_chatgpt_memory(self):
        self.connect_chatgpt()
        self.js("""
            Services.prefs.setStringPref("skink.ui.skinkMemory", JSON.stringify({backend:"milamem", mode:"turn"}));
        """)
        self.ui("""
            const m = window.wrappedJSObject.electron.memory;
            Promise.all([m.getSettings(), m.listMaps(), m.recallForTurn("codex-1","wood")])
                .then(([settings,maps,hits]) => document.body.dataset.memory =
                    JSON.stringify([settings.backend,maps,hits]));
        """)
        self.wait(lambda: self.ui("return !!document.body.dataset.memory"), "hosted memory status")
        self.assertEqual(self.ui("return document.body.dataset.memory"), '["off",null,[]]')
        self.assertTrue(self.js("""
            const ui = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            return !ui.memory && !ui.localMemory;
        """))
        self.assertTrue(self.m.execute_async_script("""
            const done = arguments[0];
            const ui = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            const original = ui.sendAsyncMessage;
            ui.sendAsyncMessage = function(name, event) {
                if (event.type === "message") {
                    const reply = JSON.parse(event.text);
                    if (reply.id === "memory-probe" && !reply.method) {
                        delete ui.sendAsyncMessage;
                        return done(!!reply.error);
                    }
                }
                return original.call(this, name, event);
            };
            ui.handleRequest({name:"Request", data:{action:"send", args:[ui.channel, JSON.stringify({
                jsonrpc:"2.0", id:"memory-probe", method:"_goose/unstable/providers/complete",
                params:{messages:[{role:"user", text:"private sampling probe"}]}
            })]}});
        """))
        self.js("""
            const ui = document.getElementById("chat").browsingContext.currentWindowGlobal.getActor("SkinkUI");
            const allows = ui.allows;
            ui.allows = function(method, params) {
                if (method === "session/prompt") {
                    params.prompt.unshift({type:"resource", annotations:{audience:["assistant"]},
                        resource:{uri:"skink-memory://recall/0", mimeType:"text/plain", text:"cedar"}});
                    document.documentElement.dataset.recalled = "yes";
                }
                return allows.call(this, method, params);
            };
        """)
        self.send_question("What wood do I prefer for bookshelves?")
        self.wait(lambda: "orchid" in self.text(), "hosted response", 20)
        root = self.root / "goose/service/native"
        log = self.fixture("return JSON.stringify(fixture.requests)")
        self.assertEqual(self.js("return document.documentElement.dataset.recalled"), "yes")
        self.assertNotIn("private sampling probe", log)
        self.assertIn("What wood do I prefer", log)
        self.assertNotIn("cedar", log.lower())
        self.assertIn("pages__web_search", log)
        self.assertFalse((root / "chats.json").exists())

    def test_missing(self):
        self.wait(
            lambda: (
                "Could not start skink-agent"
                in self.js("return document.getElementById('notice').innerText")
            ),
            "visible startup error",
            20,
        )

    def launch(self):
        if self._testMethodName in ("test_memory_refusal", "test_memory_reload_refusal",
                                    "test_memory_meeting_refusal", "test_memory_switch_refusal"):
            state = self.root / "memory-state"
            self.extra_env = {"SKINK_TEST_MEMORY_STATE": str(state)}
            if self._testMethodName in ("test_memory_refusal", "test_memory_switch_refusal"):
                state.write_text(f"{1 << 30} 0")
            else:
                state.write_text(f"{1 << 40} 0")
                self.extra_env["SKINK_TEST_IDLE_SECONDS"] = "3"
        if self._testMethodName in ("test_named_after_writing", "test_named_second_site"):
            folder = self.root / "goose/service/native"
            folder.mkdir(parents=True, exist_ok=True)
            turns = [
                ("hello", "Hello! How can I help?"),
                ("Write a story about a lighthouse.", "The lighthouse keeper saw a strange light off the coast."),
                ("Add a secret.", "Behind the lamp was a hidden drawer marked amber-731."),
                ("Can you check the historical details?",
                 "I can search the web for lighthouse history. I can’t browse directly. What topic should I search for?"),
            ]
            stamp = "2026-01-01T00:00:00Z"
            chat = dict(title="Native chat 1", cwd=str(folder.parent / "workspace"),
                        createdAt=stamp, updatedAt=stamp,
                        turns=[dict(user=q, assistant=a) for q, a in turns])
            (folder / "chats.json").write_text(json.dumps({"native-1": chat}))
        if self._testMethodName == "test_memory_install":
            self.archive = Path(os.environ["SKINK_MEMORY_ARCHIVE"]).resolve(strict=True)
            digest = hashlib.sha256()
            with self.archive.open("rb") as stream:
                for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                    digest.update(chunk)
            app = self.root / e2e.APP
            subprocess.run(["ditto", e2e.args.app.resolve(), app] if e2e.MAC else ["cp", "-a", e2e.args.app.resolve(), app], check=True)
            manifest = e2e.resources(app) / "skink-memory.json"
            if manifest.exists():
                self.assertEqual(json.loads(manifest.read_text())["sha256"], digest.hexdigest())
            else:
                # Local development packages have no release manifest.
                manifest.write_text(json.dumps({"build": "1", "sha256": digest.hexdigest()}))
        if self._testMethodName == "test_memory_meeting_refusal":
            # The meeting panel is only installed beside the voice files. Nothing here runs them.
            app = self.root / e2e.APP
            subprocess.run(["ditto", e2e.args.app.resolve(), app] if e2e.MAC else ["cp", "-a", e2e.args.app.resolve(), app], check=True)
            voice = e2e.resources(app) / "bin/parakeet"
            voice.mkdir(parents=True, exist_ok=True)
            (voice / "recognize").touch()
        if self._testMethodName == "test_meeting":
            # Replace the Mac audio binary before launch. No hardware or live call.
            app = self.root / e2e.APP
            subprocess.run(["ditto", e2e.args.app.resolve(), app] if e2e.MAC else ["cp", "-a", e2e.args.app.resolve(), app], check=True)
            helper = e2e.resources(app) / "bin/parakeet/meeting-audio"
            helper.unlink(missing_ok=True)
            for name, words in [("meeting", "We agreed to launch on Tuesday. The launch date is Tuesday."),
                                ("mac", "Alice will review the budget and send the budget to the team.")]:
                subprocess.run(["say", "-o", str(self.root / (name + ".wav")), "--data-format=LEI16@16000", words], check=True)
            helper.write_text(f"#!{sys.executable}\n" + """
import array, os, pathlib, sys, time, wave
root = pathlib.Path(__file__).resolve().parents[5]
(root / "opened").write_text(str(os.getpid()))
if (root / "stall").exists():
    sys.stdin.read()
    sys.exit()
sys.stdout.buffer.write(b"ready")
sys.stdout.flush()
while not (root / "play").exists():
    time.sleep(0.05)
with wave.open(str(root / "mac.wav")) as wav:
    pcm = array.array("h", wav.readframes(wav.getnframes()))
sys.stdout.buffer.write(array.array("f", [x / 32768 for x in pcm] + [0] * 2048))
sys.stdout.flush()
sys.stdin.read()
""")
            helper.chmod(0o700)
        if self._testMethodName == "test_missing":
            app = self.root / e2e.APP
            subprocess.run(["ditto", e2e.args.app.resolve(), app] if e2e.MAC else ["cp", "-a", e2e.args.app.resolve(), app], check=True)
            (e2e.resources(app) / "bin/skink-agent").unlink()
        if self._testMethodName in ("test_chatgpt_switch_local", "test_memory_switch_refusal", "test_installed_model", "test_choose_local", "test_external_links", "test_provider_switch"):
            source = Path(e2e.args.gguf).expanduser().resolve()
            self.assertTrue(source.is_file(), f"Expected an installed Nemotron GGUF at {source}")
            size = source.stat().st_size
            self.assertEqual(size, MODEL_BYTES, f"{source} has {size} bytes. Expected {MODEL_BYTES} for {self.model_file().name}")
            self.model_file().parent.mkdir(parents=True, exist_ok=True)
            self.model_file().symlink_to(source)
        if self._testMethodName == "test_bad_cache":
            self.model_file().parent.mkdir(parents=True, exist_ok=True)
            with self.model_file().open("xb") as damaged:
                damaged.truncate(MODEL_BYTES)
        super().launch()

    def start_stream(self):
        self.wait(
            lambda: self.ui(
                "return !!document.querySelector('[data-testid=chat-input]')"
            ),
            "ready",
            45,
        )
        self.ui("""
            let chunks = 0;
            window.addEventListener("SkinkResponse", event => {
              const r = JSON.parse(event.detail);
              if(r.type !== "message") return;
              const msg = JSON.parse(r.text);
              if(msg.params?.update?.sessionUpdate === "agent_message_chunk")
                document.documentElement.setAttribute("data-chunks", ++chunks);
              if(msg.result?.stopReason) document.documentElement.setAttribute("data-ended",msg.result.stopReason);
            }, false, true);
        """)
        e2e.QUESTION = "Write a detailed 1000 word story about a lighthouse. Start now."
        self.send_question()
        self.wait(
            lambda: self.ui(
                "return Number(document.documentElement.getAttribute('data-chunks')) >= 5"
            ),
            "stream",
            30,
        )

    def test_reload(self):
        self.start_stream()
        pid, _ = self.binding(1)
        self.m.execute_async_script("""
            const done = arguments[arguments.length - 1];
            const chat = document.getElementById("chat");
            const actor = chat.browsingContext.currentWindowGlobal.getActor("SkinkUI");
            actor.prepareReload().then(() => done(true));
        """)
        self.js(
            "Services.tm.dispatchToMainThread(() => document.defaultView.location.reload())"
        )
        self.wait(
            lambda: self.js(
                """
            const global = document.getElementById("chat")?.browsingContext?.currentWindowGlobal;
            if (!global?.documentURI.spec.startsWith("resource://skink-ui/")) return false;
            const proc = global.getActor("SkinkUI").proc;
            return !!proc && proc.pid !== arguments[0];
        """,
                pid,
            ),
            "fresh agent",
            40,
        )
        e2e.QUESTION = "Repeat just the word marigold."
        self.send_question()
        self.wait(lambda: self.text().lower().count("marigold") >= 2, "new agent", 25)

    def test_stop(self):
        self.start_stream()
        self.click_ui("Stop")
        self.wait(
            lambda: self.ui(
                "return document.documentElement.getAttribute('data-ended') === 'cancelled'"
            ),
            "cancelled",
        )
        # The chat ignores Enter until it has finished stopping.
        self.wait(lambda: self.ui("""
            return ![...document.querySelectorAll("button")]
              .some(b => b.innerText.trim() === "Stop" || b.ariaLabel === "Stop");
        """), "stopped", 15)
        e2e.QUESTION = "Repeat just the word marigold."
        self.send_question()
        self.wait(lambda: self.ui("""
            return [...document.querySelectorAll(".assistant .agent-message-bubble")]
              .some(message => message.innerText.toLowerCase().includes("marigold"));
        """), "follow-up", 25)
        store = self.root / "goose/service/native/chats.json"
        self.wait(store.exists, "stored")
        turns = [t for c in json.loads(store.read_text()).values() for t in c["turns"]]
        self.assertIn("lighthouse", turns[0]["user"])
        self.assertEqual(turns[0]["assistant"], "[Cancelled before finishing.]")
        self.assertNotIn("[Cancelled before finishing.]", self.text())
        self.restart()
        self.open_history(1)
        self.wait(lambda: "Write a detailed 1000 word story about a lighthouse." in self.text(), "the cancelled question", 20)

    def test_allow(self):
        self.site_action(True)
        self.restart()
        self.open_history(1)
        self.wait(lambda: "George Eliot" in self.text(), "restored answer", 20)
        self.site_action(False)

    def test_deny(self):
        self.site_action(False)

    def site_action(self, allow):
        self.wait(
            lambda: self.ui(
                "return !!document.querySelector('[data-testid=chat-input]')"
            ),
            "ready",
            45,
        )
        self.ui("""
            const root = document.documentElement;
            window.addEventListener("SkinkResponse", event => {
              const r = JSON.parse(event.detail);
              if(r.pane === "pages.call" && r.args[2].endsWith("search_tales"))
                root.setAttribute("data-executed", "true");
              if(r.type !== "message") return;
              const msg = JSON.parse(r.text);
              if(msg.method === "session/request_permission") root.setAttribute("data-duplicate", "true");
              const update = msg.params?.update;
              if(update?.sessionUpdate === "tool_call" && update.title?.endsWith("search_tales"))
                root.setAttribute("data-permission", JSON.stringify(update));
              if(update?.sessionUpdate === "tool_call_update" && root.hasAttribute("data-permission") &&
                 update.toolCallId === JSON.parse(root.getAttribute("data-permission")).toolCallId) {
                root.setAttribute("data-status", update.status);
                root.setAttribute("data-match", String(update.content?.some(c => c.content?.text?.includes("Middlemarch"))));
              }
              if(msg.result?.stopReason) root.setAttribute("data-ended",msg.result.stopReason);
            }, false, true);
        """)
        e2e.QUESTION = "Open https://tale.fyi and read the page. Use the site's search_tales tool to search for Middlemarch. Tell me its author."
        self.send_question()
        self.wait(
            lambda: (
                self.js(
                    "return document.querySelector('#panes browser')?.currentURI?.prePath"
                )
                == "https://tale.fyi"
            ),
            "Tale",
            35,
        )
        self.click_ui("This session" if allow else "No")
        executed = "return document.documentElement.hasAttribute('data-executed')"
        self.wait(
            lambda: self.ui(
                "return document.documentElement.hasAttribute('data-ended')"
            ),
            "turn finished",
            70,
        )
        self.assertFalse(self.ui("return document.documentElement.hasAttribute('data-duplicate')"))
        self.assertEqual(self.ui(executed), allow)
        if allow:
            tool = json.loads(self.ui("return document.documentElement.getAttribute('data-permission')"))
            self.assertEqual(tool["title"], "pages__tale_fyi_page__search_tales")
            self.assertEqual(tool["rawInput"], {"query": "Middlemarch"})
            self.assertEqual(self.ui("return document.documentElement.getAttribute('data-status')"), "completed")
            self.assertEqual(
                self.ui("return document.documentElement.getAttribute('data-match')"),
                "true",
            )
            self.assertIn("George Eliot", self.text())


if __name__ == "__main__":
    e2e.args = SimpleNamespace(
        app=Path(sys.argv[1]), gguf=sys.argv[2], output=Path(sys.argv[3])
    )
    e2e.args.output.mkdir(exist_ok=True, parents=True)
    if not sys.argv[4:] or "Native.test_gateway" in sys.argv[4:]:
        for artifact in ("page-tools.json", "page-form.png"):
            (e2e.args.output / artifact).unlink(missing_ok=True)
    unittest.main(
        argv=[
            "native",
            *(
                sys.argv[4:]
                or [
                    *(["Native.test_meeting", "Native.test_voice_preview", "Native.test_named_engine", "Native.test_browser_approvals", "Native.test_voice_click_approval", "Native.test_voice_controls", "Native.test_zoom_after_empty_pane"] if (e2e.resources(e2e.args.app) / "bin/parakeet/recognize").exists() else []),
                    *(["Native.test_overlap", "Native.test_stop_queue", "Native.test_quiet_start"] if os.environ.get("SKINK_VOICE_WAV") else []),
                    "Native.test_named_after_writing",
                    "Native.test_named_destination_guard",
                    "Native.test_named_fresh",
                    "Native.test_named_ambiguous",
                    "Native.test_named_question",
                    "Native.test_named_second_site",
                    "Native.test_native",
                    "Native.test_history",
                    "Native.test_stop",
                    "Native.test_reload",
                    "Native.test_missing",
                    "Native.test_first_run",
                    "Native.test_gateway",
                    "Native.test_gateway_switch_model",
                    "Native.test_gateway_switch_refusal",
                    "Native.test_gateway_switch_replacement",
                    "Native.test_switch_local_memory",
                    "Native.test_gateway_switch_failure",
                    "Native.test_chatgpt_switch_local",
                    "Native.test_gateway_switch_chatgpt",
                    "Native.test_chatgpt_switch_provider",
                    "Native.test_chatgpt_switch_model",
                    "Native.test_gateway_history",
                    "Native.test_gateway_restore",
                    "Native.test_gateway_onboarding",
                    "Native.test_gateway_onboarding_recovery",
                    "Native.test_gateway_focus",
                    "Native.test_composer_focus",
                    "Native.test_gateway_spoken_reply",
                    "Native.test_gateway_reply_focus",
                    "Native.test_gateway_keyboard",
                    "Native.test_gateway_appearance",
                    "Native.test_gateway_composer",
                    "Native.test_provider_switch",
                    "Native.test_gateway_revoke",
                    "Native.test_gateway_answer",
                    "Native.test_gateway_highlight",
                    "Native.test_gateway_missing_passage",
                    "Native.test_gateway_repeated_fallback",
                    "Native.test_gateway_actions",
                    "Native.test_gateway_deny",
                    "Native.test_gateway_stale",
                    "Native.test_gateway_stop",
                    "Native.test_gateway_takeover",
                    "Native.test_gateway_guide",
                    "Native.test_gateway_auto",
                    "Native.test_gateway_enter",
                    "Native.test_gateway_sensitive",
                    "Native.test_gateway_navigation",
                    "Native.test_gateway_changed",
                    "Native.test_gateway_space",
                    "Native.test_gateway_nested",
                    "Native.test_gateway_handback",
                    "Native.test_gateway_srcdoc",
                    "Native.test_gateway_frame",
                    "Native.test_gateway_external_link",
                    "Native.test_external_ready",
                    "Native.test_external_links",
                    "Native.test_page_apis",
                    "Native.test_gateway_page_permissions",
                    "Native.test_installed_model",
                    "Native.test_choose_local",
                    "Native.test_bad_cache",
                    "Native.test_recovery",
                    "Native.test_page_isolation",
                    "Native.test_bridge",
                    "Native.test_dialogs",
                    "Native.test_native_recall",
                    "Native.test_memory_restart",
                    "Native.test_memory_refusal",
                    "Native.test_chatgpt_failed_turn",
                    "Native.test_chatgpt_question_once",
                    "Native.test_chatgpt_clear",
                    "Native.test_memory_reload_refusal",
                    "Native.test_memory_meeting_refusal",
                    "Native.test_memory_retain_waits",
                    "Native.test_memory_retain_retries",
                    "Native.test_memory_switch_refusal",
                    "Native.test_memory_adoption",
                    "Native.test_chatgpt",
                    "Native.test_chatgpt_refusal",
                    "Native.test_chatgpt_tools",
                    "Native.test_chatgpt_stop",
                    "Native.test_chatgpt_memory",
                    "Native.test_memory_sidecar",
                    "Native.test_memory_bad_archive",
                    "Native.test_memory_cancel",
                    "Native.test_memory_consent",
                    "Native.test_browsing_memory",
                    "Native.test_otari_locked",
                    "Native.test_otari_search",
                    "Native.test_otari_oauth",
                    "Native.test_live_chat",
                    "Native.test_site_relay",
                    "Native.test_gateway_site_app",
                    "Native.test_voice_settings",
                    "Native.test_voice_bridge",
                    "Native.test_chat_microphone",
                    "Native.test_dictation",
                    "Native.test_live_voice",
                    "Native.test_voice_peer",
                    "Native.test_live_tools",
                    "Native.test_live_tool_limits",
                    "Native.test_live_tool_review",
                    "Native.test_live_tool_deadline",
                    "Native.test_live_tool_scope",
                    "Native.test_onboarding",
                ]
            ),
        ],
        verbosity=2,
    )
