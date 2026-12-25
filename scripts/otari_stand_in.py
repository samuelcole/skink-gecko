"""Otari's own three addresses, answered on this computer.

The app reaches them through a local proxy with a certificate made for the
test, so a check can use the real names and nothing leaves the computer:
any other host is refused. skink-agent ignores proxies, so a check that uses
this must not send a chat message.
"""

import base64
import json
import shutil
import socketserver
import ssl
import subprocess
import tempfile
import threading
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from urllib.parse import parse_qs, urlencode, urlsplit

OLD, NOW, EU = "otari.ai", "api.otari.ai", "eu.api.otari.ai"
SAVED = f"https://{OLD}/api/v1"  # what a sign-in from before the move is kept under


class Otari(BaseHTTPRequestHandler):
    """As the real servers answered on 2026-12-23."""

    def log_message(self, *args):
        pass

    def reply(self, status, body=None, **headers):
        body = json.dumps(body or {}).encode()
        self.send_response(status)
        for name, value in headers.items():
            self.send_header(name, value)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def answer(self, form=None):
        log, host = self.server.log, self.server.host
        url = urlsplit(self.path)
        key = (self.headers.get("Authorization") or "").removeprefix("Bearer ") or None
        log.append((host, url.path, form.get("token", [key])[0] if form else key))
        if host == OLD or not url.path.startswith("/api/v1/"):
            return self.reply(404, {"error": {"code": "wrong_host"}})
        what = url.path.removeprefix("/api/v1/")
        if what == "oauth/apps/authorize":
            asked = {name: value[0] for name, value in parse_qs(url.query).items()}
            if asked["client_id"] == "skink":
                return self.reply(400, {"detail": "Unknown app"})
            # In place of the consent page: a yes, at once.
            return self.reply(302, Location=asked["redirect_uri"] + "?" + urlencode(
                {"code": "yes", "state": asked["state"], "iss": f"https://{host}"}))
        if what == "oauth/apps/token":
            return self.reply(200, {"access_token": f"new-key-{host}"})
        if what == "oauth/apps/revoke":
            key = form["token"][0]
        if key and key.startswith("eu-") and host != EU:
            return self.reply(421, {"detail": f"This API key belongs to {EU}. Send the request there instead."})
        if what == "oauth/apps/revoke":
            return self.reply(200)
        if not key or key.startswith("refused-"):
            return self.reply(401)
        if what == "models":
            return self.reply(200, {"data": [{"id": "mistralai/mistral-large-4", "type": "chat"}]})
        if what == "catalog/models/mistralai/mistral-large-4":
            return self.reply(200, {"id": "mistralai/mistral-large-4", "offerings": [
                {"selector": "mistral:mistral-large-4", "provider": "mistral", "zero_data_retention": True, "provider_filtered": False}]})
        if what == "search":
            return self.reply(200, {"results": [{"title": "Books", "url": "https://example.org/", "snippet": "Cedar"}]})
        self.reply(404)

    def do_GET(self):
        self.answer()

    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        form = "urlencoded" in (self.headers.get("Content-Type") or "")
        self.answer(parse_qs(body.decode()) if form else None)


class Tunnel(socketserver.StreamRequestHandler):
    def handle(self):
        asked = self.rfile.readline().decode("latin-1").split(" ")
        if len(asked) < 2:
            return  # A connection opened ahead of need, then closed.
        host = asked[1].rsplit(":", 1)[0]
        while self.rfile.readline().strip():
            pass
        if host not in (OLD, NOW, EU) or self.server.offline:
            self.wfile.write(b"HTTP/1.1 502 Refused\r\nContent-Length: 0\r\n\r\n")
            return
        self.wfile.write(b"HTTP/1.1 200 OK\r\n\r\n")
        try:
            with self.server.tls.wrap_socket(self.connection, server_side=True) as inner:
                Otari(inner, self.client_address, type("Host", (), {"host": host, "log": self.server.log}))
        except OSError:
            pass  # The app closed a connection it had no more use for.


class StandIn(socketserver.ThreadingTCPServer):
    daemon_threads = True

    def __init__(self):
        super().__init__(("127.0.0.1", 0), Tunnel)
        self.log = []  # (host, path, key) of every request
        self.offline = False
        self.folder = tempfile.TemporaryDirectory()
        cert, key = Path(self.folder.name, "otari.pem"), Path(self.folder.name, "otari.key")
        subprocess.run([shutil.which("openssl"), "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2",
                        "-subj", f"/CN={NOW}", "-keyout", key, "-out", cert], check=True, capture_output=True)
        self.tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        self.tls.load_cert_chain(cert, key)
        self.cert = base64.b64encode(ssl.PEM_cert_to_DER_cert(cert.read_text())).decode()
        threading.Thread(target=self.serve_forever, daemon=True).start()

    def server_close(self):
        super().server_close()
        self.folder.cleanup()

    def attach(self, js):
        """Send the running app here for good, restarts included."""
        js("""
            const [port, cert, hosts] = arguments;
            const x509 = Cc["@mozilla.org/security/x509certdb;1"].getService(Ci.nsIX509CertDB).constructX509FromBase64(cert);
            const overrides = Cc["@mozilla.org/security/certoverride;1"].getService(Ci.nsICertOverrideService);
            for (const host of hosts) overrides.rememberValidityOverride(host, 443, {}, x509, false);
            Services.prefs.setStringPref("network.proxy.ssl", "127.0.0.1");
            Services.prefs.setIntPref("network.proxy.ssl_port", port);
            Services.prefs.setIntPref("network.proxy.type", 1);
        """, self.server_address[1], self.cert, [OLD, NOW, EU])

    def sign_in(self, js, key, provider="Otari"):
        """Save a sign-in as release 3 did, for the old address."""
        js("""
            const [api, key, provider] = arguments;
            const cipher = Cc["@mozilla.org/security/sdr;1"].getService(Ci.nsISecretDecoderRing);
            const secret = cipher.encryptString(JSON.stringify({api, key, manageUrl: null}));
            Services.prefs.setStringPref("skink.otari.providers", JSON.stringify([[api, {provider, secret}]]));
        """, SAVED, key, provider)

    def hosts(self, path):
        return [host for host, asked, _ in self.log if asked == "/api/v1/" + path]
