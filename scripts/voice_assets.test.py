"""Small packaging fixtures. No compiler, app, microphone or signing credentials."""
from dataclasses import dataclass
import hashlib
import importlib.util
import io
from pathlib import Path
import shutil
import tarfile
import tempfile
import unittest
from unittest.mock import patch

from voice_assets import DYLIBS, HELPERS, VoiceError, unpack

spec = importlib.util.spec_from_file_location("check_macos", Path(__file__).with_name("check-macos.py"))
mac = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mac)


def sha(data):
    return hashlib.sha256(data).hexdigest()


class Archives(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.cache = Path(folder.name)
        self.pin = {
            "folder": "model", "url": "https://example.invalid/model.tar.bz2",
            "members": {"tokens.txt": ("p110/tokens.txt", 3, sha(b"abc"))},
        }
        self.dest = self.cache / "output"
        self.path = self.cache / "model/model.tar.bz2"
        self.path.parent.mkdir()

    def archive(self, extras=()):
        with tarfile.open(self.path, "w:bz2") as tar:
            token = tarfile.TarInfo("model/tokens.txt")
            token.size = 3
            tar.addfile(token, io.BytesIO(b"abc"))
            for name, kind, data in extras:
                member = tarfile.TarInfo(name)
                member.type = kind
                if kind == tarfile.REGTYPE:
                    member.size = len(data)
                    tar.addfile(member, io.BytesIO(data))
                else:
                    member.linkname = data
                    tar.addfile(member)
        self.pin.update(bytes=self.path.stat().st_size, sha256=sha(self.path.read_bytes()))

    def test_only_selected_members_are_copied(self):
        self.archive([("model/test.wav", tarfile.REGTYPE, b"not distributed")])
        unpack(self.cache, self.pin, self.dest)
        self.assertEqual([f.name for f in self.dest.rglob("*") if f.is_file()], ["tokens.txt"])
        self.assertEqual((self.dest / "p110/tokens.txt").read_bytes(), b"abc")

    def test_absent_wrong_outer_hash_and_wrong_payload_hash_fail(self):
        with self.assertRaisesRegex(VoiceError, "missing archive"):
            unpack(self.cache, self.pin, self.dest)
        self.archive()
        good = self.pin.copy()
        self.pin["sha256"] = "0" * 64
        with self.assertRaisesRegex(VoiceError, "SHA-256 mismatch"):
            unpack(self.cache, self.pin, self.dest)
        self.assertFalse(self.dest.exists())
        good["members"] = {"tokens.txt": ("p110/tokens.txt", 3, "0" * 64)}
        with self.assertRaisesRegex(VoiceError, "SHA-256 mismatch"):
            unpack(self.cache, good, self.dest)

    def test_unsafe_duplicate_and_link_members_fail_even_when_not_selected(self):
        for i, member in enumerate([
            ("model/../../outside", tarfile.REGTYPE, b"x"),
            ("/model/file", tarfile.REGTYPE, b"x"),
            ("model/unsafe", tarfile.SYMTYPE, "../outside"),
            ("model/hard", tarfile.LNKTYPE, "model/tokens.txt"),
            ("model/tokens.txt", tarfile.REGTYPE, b"abc"),
        ]):
            self.archive([member])
            with self.subTest(member=member), self.assertRaisesRegex(VoiceError, "unexpected member"):
                unpack(self.cache, self.pin, self.dest / str(i))
        self.assertFalse((self.cache / "outside").exists())


@dataclass
class Output:
    stdout: str = ""
    stderr: str = ""


class AppChecks(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.app = Path(folder.name) / "Skink Gecko.app"
        self.voice = self.app / "Contents/Resources/bin/parakeet"
        licenses = Path(folder.name) / "licenses"
        licenses.mkdir()
        (licenses / "Attribution.txt").write_bytes(b"notice")
        self.put("licenses/Attribution.txt", b"notice")
        files = {name: b"code" for name in DYLIBS} | {"p110/tokens.txt": b"token"}
        for name, data in files.items():
            self.put(name, data)
        for name in HELPERS:
            self.put(name, b"exe").chmod(0o755)
        self.info = {"CFBundleExecutable": "skink", "NSMicrophoneUsageDescription":
                     "Skink uses the microphone for dictation when you turn it on. Sites can use it only if you allow them."}
        self.signed = []
        for target, value in {
            "VOICE": licenses.parent,
            "payload": lambda arch: {name: (len(data), sha(data)) for name, data in files.items()},
            "tool": self.fake_tool,
        }.items():
            p = patch.object(mac, target, value)
            p.start()
            self.addCleanup(p.stop)

    def put(self, name, data):
        path = self.voice / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        return path

    def fake_tool(self, name, *args):
        if name == "lipo":
            return Output("arm64\n")
        if name == "codesign" and args[0] == "--verify":
            self.signed.append(args[-1].name)
            return Output()
        if name == "codesign" and "--entitlements" in args:
            if "--xml" not in args:
                return Output("[Dict]\n\t[Key] com.apple.security.device.audio-input\n\t[Value]\n\t\t[Bool] true\n")
            return Output('<plist version="1.0"><dict><key>com.apple.security.device.audio-input</key><true/></dict></plist>')
        if name == "codesign":
            return Output(stderr="TeamIdentifier=EXAMPLE\nCodeDirectory flags=0x10000(runtime)\nAuthority=Developer ID Application: Test\n")
        if name == "otool" and args[0] == "-l":
            return Output("path @executable_path (offset 12)\n" if args[-1].name == "recognize" else "")
        install_names = {
            "recognize": "@rpath/libsherpa-onnx-c-api.dylib\n",
            "libsherpa-onnx-c-api.dylib": "@rpath/libsherpa-onnx-c-api.dylib\n@rpath/libonnxruntime.dylib\n",
            "libonnxruntime.dylib": "@rpath/libonnxruntime.dylib\n",
        }
        return Output(f"{args[-1]}:\n" + install_names[args[-1].name])

    def test_good_and_wrong_model(self):
        mac.verify_voice(self.app, self.info, False)
        self.put("p110/tokens.txt", b"wrong")
        with self.assertRaisesRegex(VoiceError, "SHA-256 mismatch"):
            mac.verify_voice(self.app, self.info, False)

    def test_microphone_prompt_discloses_dictation(self):
        self.info["NSMicrophoneUsageDescription"] = "Only sites you allow can use the microphone."
        mac.verify_voice(self.app, self.info, False)
        with self.assertRaisesRegex(VoiceError, "dictation"):
            mac.verify_voice(self.app, self.info, True)

    def test_an_ordinary_build_has_no_speech_files(self):
        with self.assertRaisesRegex(VoiceError, "SKINK_VOICE=1"):
            mac.verify_no_voice(self.app)
        shutil.rmtree(self.voice)
        mac.verify_no_voice(self.app)
        with self.assertRaisesRegex(VoiceError, "missing bundled"):
            mac.verify_voice(self.app, self.info, False)

    def test_unexpected_or_missing_native_file(self):
        self.put("libonnxruntime.1.17.1.dylib", b"extra")
        with self.assertRaisesRegex(VoiceError, "unexpected: .*1.17.1"):
            mac.verify_voice(self.app, self.info, False)
        (self.voice / "libonnxruntime.1.17.1.dylib").unlink()
        (self.voice / "libonnxruntime.dylib").unlink()
        with self.assertRaisesRegex(VoiceError, "missing voice files: .*libonnxruntime"):
            mac.verify_voice(self.app, self.info, False)

    def test_signed_code_bytes_may_change_but_model_and_notices_are_still_pinned(self):
        self.put("libonnxruntime.dylib", b"signed code")
        mac.verify_voice(self.app, self.info, True)
        self.assertCountEqual(self.signed, (*DYLIBS, *HELPERS))
        self.put("licenses/Attribution.txt", b"wrong!")
        with self.assertRaisesRegex(VoiceError, "SHA-256 mismatch"):
            mac.verify_voice(self.app, self.info, True)


if __name__ == "__main__":
    unittest.main()
