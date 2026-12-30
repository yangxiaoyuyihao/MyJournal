"""可选的本机只读预览。与主程序分开启动，访问密钥仅写入本机临时目录。"""
import contextlib
import functools
import hmac
from http.cookies import SimpleCookie, CookieError
from pathlib import Path
import re
import secrets
import sqlite3
import tempfile

import server


PORT = server.VIEW_PORT
COOKIE = '__Host-journal-view'
KEY_FILE = Path(tempfile.gettempdir()) / f'journal-view-{PORT}.txt'
ASSETS = {'journal.js', 'family.js', 'style.css', 'editor.css', 'family.css', 'lake.svg', 'mark.svg'}

GATE = """<!doctype html>
<html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>手记 · 私人查看</title><link rel="stylesheet" href="/view.css">
<main class="gate"><h1>私人手记</h1><p id="status">请使用完整的查看链接打开。</p></main>
<script src="/enter.js"></script></html>"""

ENTER = """
(async () => {
  const status=document.getElementById('status');
  if (!window.isSecureContext) {
    status.textContent='请使用 HTTPS 查看链接。';
    return;
  }
  if (!location.hash.startsWith('#view=')) return;
  const key=location.hash.slice(6);
  history.replaceState(null,'','/');
  status.textContent='正在打开手记…';
  try {
    const response=await fetch('/enter',{method:'POST',body:key,headers:{'X-View':'1'}});
    if (!response.ok) throw Error();
    location.replace('/index.html#notes');
  } catch {
    status.textContent='链接无效或已过期，请使用最新的查看链接。';
  }
})();
"""

STYLE = """
.gate {margin:18vh auto;padding:24px;max-width:28rem;text-align:center;
       color:#415b46;font:16px/1.7 system-ui}
body:has(.gate) {background:#fcfaf4}
#newNote,#manage,#storage,.mediaAdd,.quickEdit,#newPerson,#personForm,#familyCanvasInfo,
.personEdit,.familyDragHandle,#exportFamily {display:none!important}
.familyCanvasCard .familyCanvasName {align-items:center;text-align:center}
"""

START = """
'use strict';
const busy=true;
function renderLibrary() {}
async function startView() {
  if (location.hash.startsWith('#view=')) history.replaceState(null,'','/#notes');
  try {
    const r=await fetch('/api/journal');
    if (!r.ok) throw Error();
    updateJournal(await r.json());
    $('#startup').hidden=true;
    $('main').hidden=false;
    navigate();
  } catch (e) {
    $('#startup').textContent='无法读取手记，请重新打开查看链接。';
    console.error(e);
  }
}
startView();
"""


@functools.lru_cache(maxsize=1)
def snapshot(version):
    # 仅取当前手记及其附件。人物资料、别名、回收站不随只读页面下发。
    with contextlib.closing(sqlite3.connect(server.DB.as_uri() + '?mode=ro', uri=True)) as db:
        db.row_factory = sqlite3.Row
        state = server.state(db)
    visible = {k: state[k] for k in ('entries', 'categories', 'persons', 'family')}
    visible['trash'] = []
    media = {m['src'] for note in visible['entries'] for kind in ('images', 'videos')
             for m in note.get(kind, [])}
    return visible, media


def current():
    wal = server.DB.with_suffix('.sqlite3-wal')
    return snapshot((server.DB.stat().st_mtime_ns, wal.stat().st_mtime_ns if wal.exists() else None))


class View(server.Handler):
    def headers_for(self, code, content_type, size=None, **headers):
        super().headers_for(code, content_type, size, X_Robots_Tag='noindex, nofollow, noarchive',
            Referrer_Policy='no-referrer',
            Content_Security_Policy="default-src 'self'; img-src 'self' data: blob:; "
            "media-src 'self' blob:; object-src 'none'; base-uri 'none'; "
            "frame-ancestors 'none'; form-action 'none'", **headers)

    def text(self, text, mime='text/html'):
        body = text.encode('utf-8')
        self.headers_for(200, mime + '; charset=utf-8', len(body))
        if self.command != 'HEAD':
            self.wfile.write(body)

    def authorized(self):
        cookies = SimpleCookie()
        try:
            cookies.load(self.headers.get('Cookie', ''))
        except CookieError:
            return False
        cookie = cookies.get(COOKIE)
        return cookie and hmac.compare_digest(cookie.value.encode(), self.server.session.encode())

    def enter(self):
        if (self.headers.get('X-View') != '1' or self.headers.get('Transfer-Encoding')
                or self.headers.get('Content-Length') != str(len(self.server.key))
                or not hmac.compare_digest(self.rfile.read(len(self.server.key)), self.server.key)):
            return self.reply({}, 403)
        self.headers_for(204, 'text/plain', Set_Cookie=(
            f'{COOKIE}={self.server.session}; Path=/; HttpOnly; Secure; SameSite=Strict'))

    def dispatch(self, post=False):
        self.connection.settimeout(30)
        try:
            path = self.path.partition('?')[0]
            home = path in ('/', '/index.html') and not post
            if not home and self.headers.get('Sec-Fetch-Site', 'none') not in ('same-origin', 'none'):
                return self.reply({}, 403)
            if post:
                return self.enter() if path == '/enter' else self.reply({}, 405)
            if path == '/view.css':
                return self.text(STYLE, 'text/css')
            if path == '/enter.js':
                return self.text(ENTER, 'text/javascript')
            if not self.authorized():
                return self.text(GATE) if home else self.reply({}, 403)
            if home:
                page = (server.ROOT / 'index.html').read_text(encoding='utf-8')
                page = page.replace('src="editor.js', 'src="viewer.js')
                return self.text(page.replace('</head>', '<link rel="stylesheet" href="/view.css"></head>'))
            if path == '/viewer.js':
                return self.text(START, 'text/javascript')
            if path == '/api/journal':
                return self.reply(current()[0])
            name = path.removeprefix('/')
            if name in ASSETS:
                return self.send_file(server.ROOT / name)
            preview = re.fullmatch(r'thumb/(small|large)/(.+)', name)
            src = preview[2] if preview else name
            if src not in current()[1]:
                return self.reply({}, 404)
            file = server.media_path(src)
            if not file.is_file() or not file.resolve().is_relative_to(server.ROOT):
                return self.reply({}, 404)
            if preview:
                file = server.preview_path(file, preview[1])
            self.send_file(file)
        except (ConnectionError, TimeoutError):
            pass
        except (server.Problem, OSError, sqlite3.Error, ValueError):
            self.reply({}, 404)


def main():
    server.read_seed()
    current()
    with server.LocalJournal((server.HOST, PORT), View) as app:
        app.key = secrets.token_urlsafe(24).encode('ascii')
        app.session = secrets.token_urlsafe(32)
        KEY_FILE.write_bytes(app.key)
        print(f'只读预览 http://{server.HOST}:{PORT}/#view= 后接文件中的临时密钥：{KEY_FILE}', flush=True)
        try:
            app.serve_forever()
        finally:
            KEY_FILE.unlink(missing_ok=True)


if __name__ == '__main__':
    main()
