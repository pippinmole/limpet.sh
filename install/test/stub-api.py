#!/usr/bin/env python3
"""Stub of the limpet.sh agent API for install/test/agent.sh.

usage: stub-api.py PORT OUTDIR

Appends each enrollment to OUTDIR/enroll.jsonl and keeps the last snapshot
in OUTDIR/snapshot.json. Rotation changes the expected bearer secret.
Unknown routes return 404, which the agent treats as a
server without remote targets.
"""

import os
import sys
from http.server import BaseHTTPRequestHandler, HTTPServer

port, outdir = int(sys.argv[1]), sys.argv[2]


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/healthz":
            self.reply(200, b"")
            return
        self.send_error(404)

    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        if self.path == "/v1/enroll":
            with open(os.path.join(outdir, "enroll.jsonl"), "ab") as f:
                f.write(body + b"\n")
            if b"rejected_token" in body:
                self.send_error(401)
                return
            self.server.secret = "s"
            self.reply(200, b'{"agent_id":"a","agent_secret":"s"}')
        elif self.headers.get("Authorization") != "Bearer " + self.server.secret:
            self.send_error(401)
        elif self.path == "/v1/agent/logout":
            self.server.secret = "revoked"
            self.reply(204, b"")
        elif self.path == "/v1/agent/rotate":
            self.server.secret = "rotated"
            self.reply(200, b'{"agent_id":"a","agent_secret":"rotated"}')
        elif self.path == "/v1/snapshots":
            fail = os.path.join(outdir, "fail-next-report")
            if os.path.exists(fail):
                os.remove(fail)
                self.send_error(503)
                return
            # Renamed into place, so the test never reads half a file.
            tmp = os.path.join(outdir, "snapshot.tmp")
            with open(tmp, "wb") as f:
                f.write(body)
            os.replace(tmp, os.path.join(outdir, "snapshot.json"))
            self.reply(202, b"{}")
        else:
            self.send_error(404)

    def reply(self, status, body):
        self.send_response(status)
        if self.path == "/v1/snapshots" and self.server.secret == "s" and os.path.exists(os.path.join(outdir, "rotate")):
            self.send_header("X-Limpet-Rotate-Credentials", "1")
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


HTTPServer(("127.0.0.1", port), Handler).serve_forever()
