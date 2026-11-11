from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from pathlib import Path
import json
from urllib.parse import urlsplit
root=Path(__file__).resolve().parents[1]
class Handler(SimpleHTTPRequestHandler):
 def __init__(self,*args,**kwargs): super().__init__(*args,directory=str(root/'frontend'),**kwargs)
 def do_GET(self):
  path=urlsplit(self.path).path
  if path.startswith('/api/'):
   if 'chemistry-graph' in path or path.endswith('/chemistry/graph') or path.endswith('/chemistry-network'):
    data=json.loads((root/'reports/bcb_network_audit_20261106/live-graph.json').read_text(encoding='utf-8'))
   elif path.endswith('/projects'):
    data={'projects':[{'project_id':'f8022072-48bf-43c8-83e6-d4daac8106b0','name':'BCB captured projection (read-only preview)'}]}
   elif path.endswith('/jobs'): data={'jobs':[]}
   else: data={}
   body=json.dumps(data).encode(); self.send_response(200); self.send_header('Content-Type','application/json'); self.end_headers(); self.wfile.write(body); return
  if path=='/': self.path='/ACP_Workbench_v2.html'
  super().do_GET()
ThreadingHTTPServer(('127.0.0.1',9876), Handler).serve_forever()

