#!/usr/bin/env python3
"""Two tiny HTTP servers bound to 127.0.0.1 only.

Port 8415 ("origin A") serves index.html + same-origin-frame.html.
Port 8416 ("origin B") serves cross-origin-frame.html (and the same pages dir,
so the two ports are genuinely different origins per the URL spec: same host,
different port).

Run: python3 serve.py
Stop: Ctrl-C, or kill the two child processes it prints the PIDs of.
"""
import http.server
import os
import socketserver
import sys
import threading

PAGES_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "pages")


class LoopbackOnlyTCPServer(socketserver.TCPServer):
    allow_reuse_address = True


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=PAGES_DIR, **kwargs)

    def log_message(self, fmt, *args):
        sys.stderr.write("[serve:%s] %s\n" % (self.server.server_address[1], fmt % args))


def run(port):
    with LoopbackOnlyTCPServer(("127.0.0.1", port), QuietHandler) as httpd:
        print(f"serving {PAGES_DIR} on http://127.0.0.1:{port}", flush=True)
        httpd.serve_forever()


if __name__ == "__main__":
    t1 = threading.Thread(target=run, args=(8415,), daemon=True)
    t2 = threading.Thread(target=run, args=(8416,), daemon=True)
    t1.start()
    t2.start()
    print("PIDs: single process, two threads; kill this process to stop both.", flush=True)
    print(f"this process pid = {os.getpid()}", flush=True)
    try:
        t1.join()
    except KeyboardInterrupt:
        pass
