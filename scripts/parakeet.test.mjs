import assert from "node:assert/strict";
import { test } from "node:test";
import { openParakeet } from "../src/browser/base/content/skink/next/parakeet.sys.mjs";

function fake(replies) {
  const writes = [];
  let kills = 0;
  const proc = {
    stdin: { async write(buffer) { writes.push(buffer); } },
    stdout: { async readString() { return replies.shift() ?? ""; } },
    async kill() { kills++; },
  };
  return { proc, writes, kills: () => kills };
}

test("Parakeet warms once and sends count plus float PCM through the existing pipe", async () => {
  const f = fake(["rea", "dy\n", "\n", "test phrase\n"]);
  const abort = new AbortController();
  const recognize = await openParakeet(abort.signal, async () => f.proc);
  assert.equal(new DataView(f.writes[0]).getUint32(0, true), 16000);
  assert.equal(f.writes.length, 1);
  assert.equal(await recognize(new Float32Array([0.25, -0.5])), "test phrase");
  assert.equal(f.writes.length, 2);
  assert.equal(new DataView(f.writes[1]).getUint32(0, true), 2);
  assert.deepEqual([...new Float32Array(f.writes[1], 4)], [0.25, -0.5]);
  await assert.rejects(recognize(new Float32Array(320001)), /audio length/i);
  assert.equal(f.writes.length, 2);
  abort.abort();
  assert.equal(f.kills(), 1);
  await assert.rejects(recognize(new Float32Array(1)), { name: "AbortError" });
});

test("a broken recognizer is stopped before the mic can open", async () => {
  const f = fake(["not ready\n"]);
  await assert.rejects(openParakeet(new AbortController().signal, async () => f.proc), /load model/i);
  assert.equal(f.kills(), 1);
  assert.deepEqual(f.writes, []);
});

test("cancelling startup also kills a subprocess that arrives late", async () => {
  const f = fake([]);
  const abort = new AbortController();
  const started = openParakeet(abort.signal, async () => {
    abort.abort();
    return f.proc;
  });
  await assert.rejects(started, { name: "AbortError" });
  assert.equal(f.kills(), 1);
  assert.deepEqual(f.writes, []);
});

test("an abort during decode withholds even a successful late line", async () => {
  const f = fake(["ready\n", "\n"]);
  const abort = new AbortController();
  const recognize = await openParakeet(abort.signal, async () => f.proc);
  f.proc.stdout.readString = async () => {
    abort.abort();
    return "submit\n";
  };
  await assert.rejects(recognize(new Float32Array(2)), { name: "AbortError" });
  assert.equal(f.kills(), 1);
});
