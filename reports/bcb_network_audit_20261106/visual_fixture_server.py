"""Loopback-only fixture viewer; never opens an ACP run-root or submits a job."""
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
HTML = """<!doctype html><html lang="zh"><meta charset="utf-8"><title>化学网络验收 · FIXTURE</title>
<link rel="stylesheet" href="/network.css"><style>
:root{--bg-canvas:#10161d;--bg-panel:#151d27;--bg-elevated:#1c2733;--text-primary:#e1eaf3;--text-secondary:#a4b7ca;--text-tertiary:#8196aa;--border-default:#34495c;--accent-rgb:82,166,255;--accent-soft:#1a3450;--radius-sm:6px}
body{background:#10161d;color:#e1eaf3;font:15px system-ui;margin:16px}h1{font-size:18px}#host{height:820px;border:1px solid #34495c}button,input,select{font:inherit;color:inherit;background:#1c2733}p{margin:6px}
</style><h1>隔离视觉验收 · FIXTURE 数据 · 非 BCB 科学结论</h1><div id="host"></div>
<script src="/cytoscape.js"></script><script src="/module.js"></script><script>
fetch('/fixture.json').then(r=>r.json()).then(async fixture=>{
const context={getSnapshot:()=>({projectId:'proj-a',projectName:'VISUAL FIXTURE'}),subscribe:()=>()=>{}};
const module=window.ACPNextModules['reaction-network'].factory({doc:document,context,cytoscape:window.cytoscape,
request:async()=>{throw new Error('Fixture has no task transport')},
graphSource:{fetchGraph:async()=>({schema:'acp3.chemistry.graph.v2',payload:fixture.graph}),
declareReaction:async body=>({revision:1,fixtureOnly:true})}});
await module.mount(document.getElementById('host'),{context});
});</script></html>"""
FILES = {
    "/network.css": (ROOT / "frontend/css/modules/reaction-network.css", "text/css"),
    "/module.js": (ROOT / "frontend/js/modules/reaction-network/module.js", "text/javascript"),
    "/cytoscape.js": (ROOT / "frontend/js/vendor/cytoscape-3.34.4.min.js", "text/javascript"),
    "/fixture.json": (ROOT / "tests/fixtures/acp3/network/unified-network.json", "application/json"),
}


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/":
            body, content = HTML.encode(), "text/html; charset=utf-8"
        elif self.path in FILES:
            path, content = FILES[self.path]
            body = path.read_bytes()
        else:
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header("Content-Type", content)
        self.end_headers()
        self.wfile.write(body)


if __name__ == "__main__":
    HTTPServer(("127.0.0.1", 8877), Handler).serve_forever()
