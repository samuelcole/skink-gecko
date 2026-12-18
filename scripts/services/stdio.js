/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const { Subprocess } = ChromeUtils.importESModule("resource://gre/modules/Subprocess.sys.mjs");

export class StdioClientTransport {
  constructor({command, args, env}) {
    const root = PathUtils.parent(PathUtils.parent(PathUtils.parent(command)));
    this.options = {
      command,
      arguments: ["-I", "-B", "-c", "from skink_memory.cli import main; main()", ...args],
      environment: {...env, HF_HOME: PathUtils.join(root, "hf-cache"), HF_HUB_OFFLINE: "1"},
      stderr: "pipe",
    };
  }

  async start() {
    this.process = await Subprocess.call(this.options);
    this.drain(this.process.stderr).catch(() => {});
    this.read().catch(error => this.onerror?.(error)).finally(() => this.onclose?.());
  }

  async drain(pipe) {
    // Server diagnostics may include user data.
    while ((await pipe.read()).byteLength) {}
  }

  async read() {
    let pending = "";
    for (;;) {
      const chunk = await this.process.stdout.readString();
      if (!chunk) return;
      const lines = (pending + chunk).split("\n");
      pending = lines.pop();
      for (const line of lines) {
        if (line.trim()) this.onmessage?.(JSON.parse(line));
      }
    }
  }

  async send(message) {
    await this.process.stdin.write(JSON.stringify(message) + "\n");
  }

  async close() {
    if (!this.process) return;
    await this.process.stdin.close().catch(() => {});
    await this.process.kill();
  }
}
