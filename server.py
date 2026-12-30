"""我的世界. Single-user loopback app. Python 3.10+, optional Pillow for previews."""
from __future__ import annotations

import argparse
import contextlib
import datetime as dt
from graphlib import CycleError, TopologicalSorter
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import socket
import sqlite3
import tempfile
import threading
import uuid
import webbrowser
import zipfile

try:
    from PIL import Image, ImageOps, features
    HAS_PREVIEWS = features.check('webp')
except ImportError:
    HAS_PREVIEWS = False

ROOT = Path(__file__).resolve().parent
DATA = ROOT / 'data'
MEDIA = DATA / 'media'
THUMBS = DATA / 'thumbs'
PREVIEW_SIZES = {'small': 224, 'large': 960}
PREVIEW_LOCK = threading.Lock()
DB = DATA / 'journal.sqlite3'
STATIC = {'index.html', 'journal.js', 'editor.js', 'family.js', 'style.css', 'editor.css', 'family.css', 'mark.svg', 'lake.svg'}
APP = STATIC | {'server.py', 'share_view.py', '打开我的世界.cmd', '使用说明.md'}
HOST = '127.0.0.1'
MAX_META = 4 * 1024 * 1024
TYPES = {'.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.png':'image/png', '.webp':'image/webp',
         '.gif':'image/gif', '.avif':'image/avif', '.mp4':'video/mp4', '.m4v':'video/mp4',
         '.mov':'video/quicktime', '.webm':'video/webm', '.js':'text/javascript', '.css':'text/css',
         '.html':'text/html', '.svg':'image/svg+xml'}
CATEGORIES = []
LEGACY_LIFE = ('足迹', '印记')
SIBLING_ROLES = ('哥哥', '姐姐', '弟弟', '妹妹')
PARENT_ROLES = ('父亲', '母亲', '父母')
RELATIVE_ROLES = (*PARENT_ROLES, '夫妻', '子女', *SIBLING_ROLES, '其他亲人')
ORIGINALS = set()


def local_settings():
    path = DATA / 'config.json'
    settings = json.loads(path.read_text(encoding='utf-8-sig')) if path.exists() else {}
    if not isinstance(settings, dict) or settings.keys() - {'private', 'port', 'view_port'}:
        raise ValueError('请检查 data/config.json 的配置项。')
    private = settings.get('private', False)
    port = settings.get('port', 18738)
    view_port = settings.get('view_port', 18739)
    if not isinstance(private, bool):
        raise ValueError('data/config.json 中的 private 必须为 true 或 false。')
    if port == view_port or any(type(p) is not int or not 1 <= p <= 65535 for p in (port, view_port)):
        raise ValueError('编辑和只读端口须为 1 到 65535 之间的不同整数。')
    if not private and (DATA / 'records.js').exists():
        raise ValueError('检测到旧版私人文件，请先在 data/config.json 中设置 private 为 true。')
    return private, port, view_port


PRIVATE, PORT, VIEW_PORT = local_settings()
SEED = (DATA if PRIVATE else ROOT) / 'records.js'


class Problem(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def require(value, message='提交的内容有误，请检查后重试。', status=400):
    if not value:
        raise Problem(message, status)


def connect():
    conn = sqlite3.connect(DB, timeout=15)
    conn.row_factory = sqlite3.Row
    conn.execute('PRAGMA foreign_keys=ON')
    return conn


def dump(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'))


def read_seed():
    if PRIVATE and not SEED.exists():
        seed = {'categories': ['生活', '感悟', '财富', '阅读'], 'entries': []}
    else:
        seed_text = SEED.read_text(encoding='utf-8-sig')
        seed = json.loads(seed_text.split('window.journal = ', 1)[1].strip().removesuffix(';'))
    CATEGORIES[:] = seed['categories']
    ORIGINALS.clear()
    ORIGINALS.update(m['src'] for n in seed['entries'] for k in ('images','videos') for m in n.get(k,[]))
    return seed


def initialize(*, empty=False):
    # 旧版私人文件只提供栏目和历史附件路径，手记和人物以本机数据库为准。
    empty = empty or PRIVATE
    seed = read_seed()
    MEDIA.mkdir(parents=True, exist_ok=True)
    flag = DATA / 'initialized'
    existing = flag.exists() or (PRIVATE and SEED.exists())
    if existing and (not DB.exists() or not DB.stat().st_size):
        raise RuntimeError('找不到原有手记库，请先检查 data 文件夹或从备份恢复。')
    with contextlib.closing(connect()) as db, db:
        db.execute('BEGIN IMMEDIATE')
        exists = db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='notes'").fetchone()
        if not exists:
            if existing:
                raise RuntimeError('数据库缺少手记表，请从备份恢复。')
            db.execute('CREATE TABLE notes(id TEXT PRIMARY KEY, rev INTEGER NOT NULL, removed TEXT, body TEXT NOT NULL)')
            for n in ([] if empty else seed['entries']):
                db.execute('INSERT INTO notes VALUES (?,1,NULL,?)', (n['id'], dump(n)))
        # 亲属关系是独立设置，升级和修改关系均不改手记正文或人物标注。
        db.execute('CREATE TABLE IF NOT EXISTS family(id INTEGER PRIMARY KEY CHECK(id=1), rev INTEGER NOT NULL, roles TEXT NOT NULL)')
        db.execute("INSERT OR IGNORE INTO family(id,rev,roles) VALUES (1,0,'{}')")
        # 父母与我的关系和两人之间的夫妻关系分别保存，旧数据不默认配对。
        columns = {row['name'] for row in db.execute('PRAGMA table_info(family)')}
        for column in ('parent_pair', 'in_law_pair', 'couples'):
            if column not in columns:
                db.execute(f"ALTER TABLE family ADD COLUMN {column} TEXT NOT NULL DEFAULT '[]'")
        if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='persons'").fetchone():
            migrate_people(db)
        self_id = person_id(db, '我')
        if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='family_edges'").fetchone():
            migrate_family_edges(db, self_id)
        db.execute('''CREATE TABLE IF NOT EXISTS family_positions(
            person_id TEXT PRIMARY KEY REFERENCES persons(id) ON DELETE CASCADE,
            x INTEGER NOT NULL, y INTEGER NOT NULL)''')
        db.execute('''CREATE TABLE IF NOT EXISTS person_profiles(
            person_id TEXT PRIMARY KEY REFERENCES persons(id) ON DELETE CASCADE,
            real_name TEXT NOT NULL, birthday TEXT NOT NULL, calendar TEXT NOT NULL)''')
        if not exists and not empty:
            import_sample_family(db, seed)
    flag.touch(exist_ok=True)


def import_sample_family(db, seed):
    """首次创建示例库时把称呼映射成本库的人物编号，重启和恢复时不重置。"""
    ids = dict(db.execute('SELECT name,id FROM persons'))
    for name, details in seed.get('profiles', {}).items():
        save_person_profile(db, ids[name], details)
    for source, target, role in seed.get('relationships', []):
        if role not in RELATIVE_ROLES:
            raise ValueError('示例亲属关系无效')
        db.execute('INSERT INTO family_edges VALUES (?,?,?)',
                   family_edge(ids[source], ids[target], role))
    for name, (x,y) in seed.get('positions', {}).items():
        db.execute('INSERT INTO family_positions VALUES (?,?,?)', (ids[name], x, y))


def person_id(db, name):
    row = db.execute('SELECT id FROM persons WHERE name=?', (name,)).fetchone()
    if row:
        return row[0]
    pid = uuid.uuid4().hex
    db.execute('INSERT INTO persons(id,name) VALUES (?,?)', (pid,name))
    return pid


def link_people(db, note_id, names):
    db.execute('DELETE FROM note_people WHERE note_id=?', (note_id,))
    for position,name in enumerate(names):
        db.execute('INSERT INTO note_people VALUES (?,?,?)', (note_id,person_id(db,name),position))


def migrate_people(db):
    # 在首次升级的事务里建索引，保留原手记（含回收站）的正文、人物顺序和版本。
    db.execute('CREATE TABLE persons(id TEXT PRIMARY KEY, name TEXT UNIQUE NOT NULL)')
    db.execute('''CREATE TABLE note_people(
        note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
        person_id TEXT NOT NULL REFERENCES persons(id), position INTEGER NOT NULL,
        PRIMARY KEY(note_id,person_id), UNIQUE(note_id,position))''')
    db.execute('CREATE INDEX by_person ON note_people(person_id,note_id)')
    db.execute('CREATE TABLE IF NOT EXISTS person_aliases(alias TEXT PRIMARY KEY, name TEXT NOT NULL)')
    aliases = dict(db.execute('SELECT alias,name FROM person_aliases'))
    db.execute('ALTER TABLE person_aliases RENAME COLUMN name TO person_id')
    for alias,name in aliases.items():
        db.execute('UPDATE person_aliases SET person_id=? WHERE alias=?', (person_id(db,name),alias))
    for nid,body in db.execute('SELECT id,body FROM notes'):
        names = (name.strip() for name in json.loads(body).get('people',[]))
        link_people(db,nid,dict.fromkeys(aliases.get(n,n) for n in names if n))
    roles,pair = db.execute('SELECT roles,parent_pair FROM family WHERE id=1').fetchone()
    ids = {person_id(db,name):role for name,role in json.loads(roles).items()}
    parents = [person_id(db,name) for name in json.loads(pair)]
    db.execute('UPDATE family SET roles=?,parent_pair=? WHERE id=1', (dump(ids),dump(parents)))


def person_aliases(db):
    return dict(db.execute('SELECT a.alias,p.name FROM person_aliases a JOIN persons p ON p.id=a.person_id'))


def state(db):
    # 各表使用同一份读取快照，避免并发保存时姓名和手记对不上。
    with db:
        db.execute('BEGIN')
        return read_state(db)


def read_state(db):
    names = dict(db.execute('SELECT id,name FROM persons'))
    links = {}
    for nid,pid in db.execute('SELECT note_id,person_id FROM note_people ORDER BY note_id,position'):
        links.setdefault(nid,[]).append(pid)
    current, trash = [], []
    for row in db.execute('SELECT * FROM notes ORDER BY rowid'):
        note = json.loads(row['body'])
        note['personIds'] = links.get(row['id'],[])
        note['people'] = [names[pid] for pid in note['personIds']]
        # 接口和可读导出使用现行栏目，额外提供旧栏目供搜索，原始记录不变。
        if note['category'] in LEGACY_LIFE:
            note['originalCategory'] = note['category']
            note['category'] = '生活'
        note['rev'] = row['rev']
        if row['removed']:
            note['removed'] = row['removed']
            trash.append(note)
        else:
            current.append(note)
    trash.sort(key=lambda n: n['removed'], reverse=True)
    edges = [dict(person=p, of=q, role=r) for p, q, r in db.execute(
        'SELECT person_id, other_id, role FROM family_edges ORDER BY rowid')]
    rev = db.execute('SELECT rev FROM family WHERE id=1').fetchone()[0]
    profiles = {pid:dict(realName=real, birthday=birthday, calendar=calendar)
                for pid, real, birthday, calendar in db.execute(
                    'SELECT person_id,real_name,birthday,calendar FROM person_profiles')}
    return dict(categories=CATEGORIES, entries=current, trash=trash, personAliases=person_aliases(db),
                personProfiles=profiles,
                persons=names, family=dict(rev=rev, edges=edges, positions=family_positions(db)))


def family_edge(person, other, role):
    """每对人物只存一次。亲子关系由家长指向孩子，保留明确登记的父亲或母亲。"""
    if role == '子女':
        return other, person, '父母'
    if role in ('夫妻', '其他亲人') and person > other:
        return other, person, role
    return person, other, role


def migrate_family_edges(db, self_id):
    # 首次打开时在同一事务里展开旧画布的全部连线，之后只读写关系表。
    db.execute('''CREATE TABLE family_edges(
        person_id TEXT NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
        other_id TEXT NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
        role TEXT NOT NULL, CHECK(person_id<>other_id))''')
    db.execute('''CREATE UNIQUE INDEX family_edge_pair ON family_edges(
        min(person_id,other_id),max(person_id,other_id))''')
    saved = db.execute('SELECT * FROM family WHERE id=1').fetchone()
    roles = json.loads(saved['roles'])
    spouse = next((pid for pid, role in roles.items() if role == '夫妻'), None)
    edges = {}

    def add(person, other, role):
        edge = family_edge(person, other, role)
        pair = frozenset(edge[:2])
        # 共有家长和单独登记的父母有重复时，优先保留更具体的称谓。
        if pair not in edges or edges[pair][2] == '父母':
            edges[pair] = edge

    for pid, value in roles.items():
        if isinstance(value, dict):
            add(pid, value['of'], value['role'])
            for parent in value.get('parents', []):
                add(parent, pid, '父母')
        elif value in ('岳父', '岳母'):
            if spouse:
                add(pid, spouse, '父亲' if value == '岳父' else '母亲')
        else:
            add(pid, self_id, value)
            if value == '子女' and spouse:
                add(spouse, pid, '父母')
    for key in ('parent_pair', 'in_law_pair'):
        pair = json.loads(saved[key])
        if pair:
            add(*pair, '夫妻')
    for a, b in json.loads(saved['couples']):
        add(a, b, '夫妻')
    db.executemany('INSERT INTO family_edges VALUES (?,?,?)', edges.values())


def update_person_edges(db, pid, links):
    # 表单提交本人全部关联，反向编辑也落在同一条记录上。只变更有差异的行。
    requested = {}
    for link in links:
        require(isinstance(link, dict), '请核对关联人物。')
        other, role, reverse = link.get('of'), link.get('role'), link.get('reverse', False)
        require(isinstance(other, str) and role in RELATIVE_ROLES and type(reverse) is bool,
                '请为每条关联选择人物和关系。')
        require(other != pid, '不能关联自己。')
        require(other not in requested, '同一个人只能关联一次，请修改已有的关系。')
        require(db.execute('SELECT 1 FROM persons WHERE id=?', (other,)).fetchone(),
                '关联人物已变更，请刷新后重试。', 409)
        requested[other] = family_edge(other, pid, role) if reverse else family_edge(pid, other, role)

    existing = {tuple(row) for row in db.execute(
        'SELECT person_id,other_id,role FROM family_edges WHERE person_id=? OR other_id=?', (pid, pid))}
    desired = set(requested.values())
    if existing == desired:
        return False
    db.executemany('DELETE FROM family_edges WHERE person_id=? AND other_id=? AND role=?', existing - desired)
    db.executemany('INSERT INTO family_edges VALUES (?,?,?)',
                   (edge for edge in requested.values() if edge not in existing))

    # 夫妻和共同子女形成的三角形合法，仅禁止亲子链绕回本人。
    parents = TopologicalSorter()
    for parent, child, kind in db.execute('SELECT person_id,other_id,role FROM family_edges'):
        if kind in PARENT_ROLES:
            parents.add(child, parent)
    try:
        parents.prepare()
    except CycleError:
        raise Problem('这条关联会让一个人成为自己的长辈，请核对亲子关系。', 409)
    return True


def save_person_profile(db, pid, profile):
    # 出生日期按对应公历日保存，另记输入时的历法。周岁由页面按当天日期计算。
    require(isinstance(profile, dict), '请核对人物资料。')
    real, birthday, calendar = (profile.get(k) for k in ('realName', 'birthday', 'calendar'))
    require(isinstance(real, str) and len(real) <= 500 and not re.search(r'[\r\n\x00]', real),
            '请核对真实姓名。')
    require(isinstance(birthday, str) and calendar in ('solar', 'lunar'), '请核对生日和历法。')
    if birthday:
        try:
            birth = dt.date.fromisoformat(birthday)
        except ValueError:
            raise Problem('请填写有效的生日。')
        require(birth.isoformat() == birthday and birth <= dt.date.today(), '生日不能晚于今天。')
    real = real.strip()
    if not real and not birthday:
        return db.execute('DELETE FROM person_profiles WHERE person_id=?', (pid,)).rowcount
    return db.execute('''INSERT INTO person_profiles(person_id,real_name,birthday,calendar) VALUES (?,?,?,?)
        ON CONFLICT(person_id) DO UPDATE SET real_name=excluded.real_name,
        birthday=excluded.birthday,calendar=excluded.calendar
        WHERE (real_name,birthday,calendar) <> (excluded.real_name,excluded.birthday,excluded.calendar)''',
        (pid, real, birthday, calendar if birthday else 'solar')).rowcount


def save_person(db, meta, *, edit=False):
    name, links = meta.get('name'), meta.get('links')
    require(isinstance(name, str) and 0 < len(name.strip()) <= 500 and not re.search(r'[、,，;；\r\n\x00]', name),
            '请填写一个有效的称呼。')
    name = name.strip()
    require(isinstance(links, list), '人物关联已升级，请刷新页面后重新编辑。', 409)
    require(type(meta.get('rev')) is int, '请刷新人物页后重试。')
    pid = meta.get('id')
    if edit:
        require(isinstance(pid, str) and pid, '请检查人物编号。')
    else:
        require('id' not in meta, '添加人物时无需填写编号。')
    with db:
        db.execute('BEGIN IMMEDIATE')
        rev = db.execute('SELECT rev FROM family WHERE id=1').fetchone()[0]
        require(rev == meta['rev'], '人物已在其他页面更新，请取消后重新打开。', 409)
        old = None
        if edit:
            current = db.execute('SELECT name FROM persons WHERE id=?', (pid,)).fetchone()
            require(current, '找不到这个人物，请刷新后重试。', 409)
            old = current[0]
        require((old == '我') == (name == '我'), '「我」是关系图的固定称呼。')
        # 只解绑本次明确确认的别名。人物保存失败时，同一事务也会恢复别名。
        if 'releaseAliasOf' in meta:
            source = meta['releaseAliasOf']
            require(isinstance(source, str) and source and source != pid, '请核对原称呼所属的人物。')
            released = db.execute('DELETE FROM person_aliases WHERE alias=? AND person_id=?', (name, source))
            require(released.rowcount == 1, '旧称呼已变更，请刷新后重试。', 409)
        owner = db.execute('SELECT id FROM persons WHERE name=? UNION SELECT person_id FROM person_aliases WHERE alias=?',
                           (name, name)).fetchall()
        require(all(row[0] == pid for row in owner), '这个称呼已被其他人物使用，请换一个称呼。', 409)
        if not edit:
            pid = person_id(db, name)
        elif old != name:
            # 只改人物表。保留旧称呼，兼容尚未保存的手记，也允许改回自己的别名。
            db.execute('DELETE FROM person_aliases WHERE alias=? AND person_id=?', (name, pid))
            db.execute('UPDATE persons SET name=? WHERE id=?', (name, pid))
            db.execute('INSERT INTO person_aliases(alias,person_id) VALUES (?,?)', (old, pid))
        changed = update_person_edges(db, pid, links)
        profile_changed = 'profile' in meta and save_person_profile(db, pid, meta['profile'])
        if changed or profile_changed or old != name:
            db.execute('UPDATE family SET rev=rev+1 WHERE id=1')


def delete_person(db, meta):
    pid = meta.get('id')
    require(isinstance(pid, str) and pid and type(meta.get('rev')) is int
            and isinstance(meta.get('noteRevs'), dict), '请重新确认要删除的人物。')
    with db:
        db.execute('BEGIN IMMEDIATE')
        rev = db.execute('SELECT rev FROM family WHERE id=1').fetchone()[0]
        person = db.execute('SELECT name FROM persons WHERE id=?', (pid,)).fetchone()
        require(person and person[0] == meta.get('name') and rev == meta['rev'],
                '人物已在其他页面更新，请取消后重新打开。', 409)
        require(person[0] != '我', '「我」是关系图的固定人物，无法删除。')
        # 年份筛选和回收站都不能漏算。确认期间即使只换了一篇关联手记，也要重新确认。
        affected = db.execute('''SELECT n.id,n.rev,n.body FROM notes n
                                 JOIN note_people p ON p.note_id=n.id WHERE p.person_id=?''', (pid,)).fetchall()
        require(meta['noteRevs'] == {row['id']:row['rev'] for row in affected},
                '关联手记已变化，请重新确认删除范围。', 409)
        db.execute('DELETE FROM note_people WHERE person_id=?', (pid,))
        for nid, _, body in affected:
            # 同步旧格式的人物名单，防止旧稿保存时重新带回已删除的标注。
            note = json.loads(body)
            note['people'] = [row[0] for row in db.execute(
                '''SELECT p.name FROM note_people np JOIN persons p ON p.id=np.person_id
                   WHERE np.note_id=? ORDER BY np.position''', (nid,))]
            db.execute('UPDATE notes SET body=?,rev=rev+1 WHERE id=?', (dump(note), nid))
        # 外键只清理与本人相连的关系和位置。
        db.execute('UPDATE family SET rev=rev+1 WHERE id=1')
        db.execute('DELETE FROM person_aliases WHERE person_id=?', (pid,))
        db.execute('DELETE FROM persons WHERE id=?', (pid,))





def family_positions(db):
    return {pid: [x, y] for pid, x, y in db.execute('SELECT person_id,x,y FROM family_positions')}


def save_family_position(db, meta):
    moved, positions = meta.get('moved'), meta.get('positions')
    require(isinstance(moved, str) and isinstance(positions, dict) and moved in positions,
            '请检查画布位置。')
    for point in positions.values():
        require(isinstance(point, list) and len(point) == 2
                and all(type(value) is int and abs(value) <= 100_000 for value in point) and point[0] >= 0,
                '请检查画布位置。')
    with db:
        db.execute('BEGIN IMMEDIATE')
        require(db.execute('SELECT 1 FROM persons WHERE id=?', (moved,)).fetchone(),
                '人物已变更，请刷新后重试。', 409)
        # 首次整理时保存其他卡片的初始位置。已有位置只更新本次拖动的人。
        db.executemany('''INSERT INTO family_positions(person_id,x,y)
            SELECT id,?,? FROM persons WHERE id=? ON CONFLICT(person_id) DO NOTHING''',
            ((x, y, pid) for pid, (x, y) in positions.items() if pid != moved))
        db.execute('''INSERT INTO family_positions(person_id,x,y) VALUES (?,?,?)
            ON CONFLICT(person_id) DO UPDATE SET x=excluded.x,y=excluded.y''', (moved, *positions[moved]))
    return {'positions': family_positions(db)}


def field(obj, key, limit, required=False):
    s = obj.get(key, '')
    require(isinstance(s, str) and len(s) <= limit and (not required or s.strip()),
            '请检查标题、说明和文字长度。')
    return s.strip()


def normalize(meta):
    require(isinstance(meta, dict))
    title = field(meta, 'title', 120, True)
    day = meta.get('date')
    if day is not None:
        require(isinstance(day, str) and re.fullmatch(r'\d{4}-\d{2}-\d{2}', day), '日期无效。')
        try:
            dt.date.fromisoformat(day)
        except ValueError:
            raise Problem('日期无效。')
    category = meta.get('category')
    if category in LEGACY_LIFE:
        category = '生活'
    require(category in CATEGORIES, '请选择栏目。')
    people = meta.get('people', [])
    require(isinstance(people, list) and all(isinstance(p, str) and len(p)<=500 for p in people))
    return dict(id=meta.get('id') or uuid.uuid4().hex, title=title, date=day, category=category,
                text=field(meta,'text',100000), place=field(meta,'place',200), people=people)


def check_rev(db, meta, removed=False):
    require(isinstance(meta.get('id'), str))
    row = db.execute('SELECT * FROM notes WHERE id=?', (meta['id'],)).fetchone()
    require(row and row['rev'] == meta.get('rev') and bool(row['removed']) == removed,
            '这条手记已在其他页面变更。请保留自己的修改，刷新页面后再编辑。',409)
    return json.loads(row['body'])


def valid_header(data, ext):
    if ext in ('.jpg','.jpeg'):
        return data.startswith(b'\xff\xd8\xff')
    if ext == '.png':
        return data.startswith(b'\x89PNG\r\n\x1a\n')
    if ext == '.gif':
        return data.startswith((b'GIF87a', b'GIF89a'))
    if ext == '.webp':
        return data.startswith(b'RIFF') and data[8:12]==b'WEBP'
    if ext == '.avif':
        return data[4:8]==b'ftyp' and (b'avif' in data or b'avis' in data)
    if ext == '.webm':
        return data.startswith(b'\x1aE\xdf\xa3')
    return ext in ('.mov','.mp4','.m4v') and data[4:8] in (b'ftyp', b'moov', b'mdat', b'wide', b'free')


def copy_bytes(source, dest, count):
    while count:
        chunk = source.read(min(count, 1024*1024))
        if not chunk:
            raise Problem('文件传输中断，请重新保存。')
        dest.write(chunk)
        count -= len(chunk)


def media_path(src):
    if src in ORIGINALS:
        return ROOT / src
    require(re.fullmatch(r'data/media/[a-f0-9]{32}\.[a-z0-9]{3,4}',src) and
            Path(src).suffix in TYPES and TYPES[Path(src).suffix].startswith(('image/','video/')),
            '媒体路径无效。',404)
    return ROOT / src


def preview_path(source, size):
    """Cache derived images separately from the immutable media and backups."""
    require(size in PREVIEW_SIZES and TYPES.get(source.suffix.lower(), '').startswith('image/'),
            '缩略图参数无效。', 404)
    if not HAS_PREVIEWS:
        return source
    edge = PREVIEW_SIZES[size]
    target = THUMBS / f'{source.name}.{source.stat().st_mtime_ns}.{edge}.webp'
    if target.is_file():
        return target
    # A burst of requests must not decode a gallery of full-size photos in parallel.
    with PREVIEW_LOCK:
        if target.is_file():
            return target
        try:
            THUMBS.mkdir(exist_ok=True)
            with Image.open(source) as image:
                image.thumbnail((edge, edge), Image.Resampling.LANCZOS)
                preview = ImageOps.exif_transpose(image)
                with tempfile.NamedTemporaryFile(dir=THUMBS, delete=False) as tmp:
                    pending = Path(tmp.name)
                try:
                    preview.save(pending, format='WEBP', quality=82)
                    pending.replace(target)
                finally:
                    pending.unlink(missing_ok=True)
            return target
        except (OSError, ValueError, SyntaxError, Image.DecompressionBombError):
            # Keep the original viewable if a codec or cache directory is unavailable.
            return source


def save_note(db, meta, stream, remaining):
    note = normalize(meta)
    original = check_rev(db,meta) if meta.get('id') else {}
    # 旧栏目只在原手记中保留，改正文或附件时不丢失历史分组。
    if note['category'] == '生活' and original.get('category') in LEGACY_LIFE:
        note['category'] = original['category']
    created = []
    # Files follow the UTF-8 metadata in photo then video order. Never buffer an entire video.
    try:
        for kind, prefix in (('images','image/'),('videos','video/')):
            incoming = meta.get(kind, [])
            require(isinstance(incoming, list))
            old_paths = {p['src'] for p in original.get(kind, [])}
            note[kind] = []
            for item in incoming:
                require(isinstance(item,dict))
                part = dict(caption=field(item,'caption',240))
                if 'alt' in item:
                    part['alt'] = field(item,'alt',500)
                if 'size' in item:
                    size, ext = item['size'], item.get('ext')
                    require(isinstance(ext,str) and TYPES.get(ext,'').startswith(prefix),
                            '不支持这种格式，请使用常见的图片或视频格式。')
                    require(type(size) is int and 0 < size <= remaining, '附件长度有误。')
                    header = stream.read(min(size,64))
                    require(valid_header(header,ext), '附件内容与格式不符，请检查文件。')
                    path = MEDIA / (uuid.uuid4().hex + ext)
                    with path.open('xb') as dest:
                        created.append(path)
                        dest.write(header)
                        copy_bytes(stream,dest,size-len(header))
                        dest.flush()
                        os.fsync(dest.fileno())
                    part['src'] = path.relative_to(ROOT).as_posix()
                    remaining -= size
                else:
                    src = item.get('src')
                    require(isinstance(src,str) and src in old_paths, '原有附件已变化，请刷新后重试。')
                    part['src'] = src
                note[kind].append(part)
        require(remaining == 0, '附件数据不完整。')
        with db:
            db.execute('BEGIN IMMEDIATE')
            # 上传期间人物可能已改名，在写入事务内解析称呼，避免重新创建旧人物。
            aliases = person_aliases(db)
            # 其他页面已删除的人物不能被尚未保存的草稿重新创建或关联到同名新人。
            known = meta.get('knownPeople', {})
            require(isinstance(known, dict))
            if known:
                ids = dict(db.execute('SELECT name,id FROM persons'))
                for name, pid in known.items():
                    require(isinstance(pid, str) and ids.get(aliases.get(name,name)) == pid,
                            f'人物「{name}」已变更，请在「涉及人物」中取消勾选后再保存。', 409)
            names = (p.strip() for p in note['people'])
            note['people'] = list(dict.fromkeys(aliases.get(name,name) for name in names if name))
            if original:
                check_rev(db, meta)
                db.execute('UPDATE notes SET body=?, rev=rev+1 WHERE id=?',(dump(note),note['id']))
            else:
                db.execute('INSERT INTO notes VALUES (?,1,NULL,?)',(note['id'],dump(note)))
            link_people(db,note['id'],note['people'])
    except Exception:
        for path in created:
            path.unlink(missing_ok=True)
        raise
    return note['id']


def move_note(db, meta, restore):
    with db:
        db.execute('BEGIN IMMEDIATE')
        check_rev(db,meta,removed=restore)
        db.execute('UPDATE notes SET removed=?, rev=rev+1 WHERE id=?',
                   (None if restore else dt.datetime.now().isoformat(),meta['id']))


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def headers_for(self, code, content_type, size=None, **headers):
        self.send_response(code)
        self.send_header('Content-Type', content_type)
        self.send_header('Cache-Control','no-store')
        self.send_header('X-Content-Type-Options','nosniff')
        self.send_header('X-Frame-Options','DENY')
        self.send_header('Cross-Origin-Resource-Policy','same-origin')
        if size is not None:
            self.send_header('Content-Length',str(size))
        for k,v in headers.items():
            self.send_header(k.replace('_','-'),str(v))
        self.end_headers()

    def reply(self, obj, code=200):
        data = dump(obj).encode('utf-8')
        self.headers_for(code,'application/json; charset=utf-8',len(data))
        if self.command!='HEAD':
            self.wfile.write(data)

    def dispatch(self, post=False):
        self.connection.settimeout(120)
        try:
            require(self.headers.get('Host') == self.server.address, '仅支持本机访问。',403)
            path = self.path.partition('?')[0]
            home_link = (not post and path in ('/', '/index.html') and
                         self.headers.get('Sec-Fetch-Mode') == 'navigate' and
                         self.headers.get('Sec-Fetch-Dest') == 'document')
            require(home_link or self.headers.get('Sec-Fetch-Site','none') in ('same-origin','none'),
                    '请从本地主页打开。',403)
            if post:
                require(self.headers.get('Origin')=='http://'+self.server.address and
                        self.headers.get('X-Journal')=='1', '请求来源无效。',403)
                if path=='/api/stop':
                    self.reply({'stopping':True})
                    self.server.shutdown()
                    return
                return self.update(path)
            if path == '/api/journal':
                with contextlib.closing(connect()) as db:
                    return self.reply(state(db))
            if path == '/api/identity':
                return self.reply(dict(instance=self.server.instance))
            if path == '/api/backup.zip':
                return self.backup()
            name = 'index.html' if path=='/' else path.removeprefix('/')
            preview = re.fullmatch(r'thumb/(small|large)/(.+)', name)
            if preview:
                file = media_path(preview[2])
            else:
                file = ROOT/name if name in STATIC else media_path(name)
            require(file.is_file() and file.resolve().is_relative_to(ROOT),'未找到文件。',404)
            if preview:
                file = preview_path(file, preview[1])
            self.send_file(file)
        except Problem as exc:
            self.reply({'error':str(exc)},exc.status)
        except (ConnectionError,TimeoutError):
            pass
        except (OSError,sqlite3.Error) as exc:
            print('读写失败',exc,flush=True)
            self.reply({'error':'读写失败，请检查磁盘空间、文件和权限后重试。'},500)

    def do_POST(self):
        self.dispatch(post=True)

    def do_GET(self):
        self.dispatch()

    do_HEAD = do_GET

    def update(self,path):
        people_paths = ('/api/family','/api/person','/api/person/edit','/api/person/delete')
        require(path in ('/api/save','/api/trash','/api/restore') + people_paths + ('/api/family/positions',), '未知操作。',404)
        try:
            total = int(self.headers.get('Content-Length','0'))
            length = int(self.headers.get('X-Meta-Bytes','0'))
            require(0<length<=min(total,MAX_META), '文字或附件说明太长。')
            meta = json.loads(self.rfile.read(length).decode('utf-8'))
            require(isinstance(meta,dict))
        except (ValueError,RecursionError):
            raise Problem('无法读取表单。')
        with contextlib.closing(connect()) as db:
            if path=='/api/family/positions':
                require(total == length)
                return self.reply(save_family_position(db,meta))
            if path in people_paths:
                require(total == length)
                if path=='/api/family':
                    raise Problem('人物关联已升级，请刷新页面后从人物卡片编辑。', 409)
                elif path=='/api/person/delete':
                    delete_person(db,meta)
                else:
                    save_person(db,meta,edit=path=='/api/person/edit')
                return self.reply(state(db))
            elif path=='/api/save':
                changed = save_note(db,meta,self.rfile,total-length)
            else:
                move_note(db,meta,path=='/api/restore')
                changed = meta['id']
            self.reply(dict(changed=changed,**state(db)))

    def send_file(self,file):
        with file.open('rb') as f:
            size = os.fstat(f.fileno()).st_size
            start, end = 0, size-1
            headers = {}
            code = 200
            if file.name not in STATIC:
                headers['Accept_Ranges']='bytes'
                rng = self.headers.get('Range')
                if rng:
                    match = re.fullmatch(r'bytes=(\d{0,18})-(\d{0,18})', rng)
                    if match and any(match.groups()):
                        first,last = match.groups()
                        start = int(first) if first else max(0,size-int(last))
                        end = min(end,int(last)) if first and last else end
                    else:
                        start = size
                    if start>end:
                        return self.headers_for(416,'text/plain',0,Content_Range=f'bytes */{size}')
                    code = 206
                    headers['Content_Range']=f'bytes {start}-{end}/{size}'
            self.headers_for(code,TYPES.get(file.suffix.lower(),'application/octet-stream'),end-start+1,**headers)
            if self.command!='HEAD':
                f.seek(start)
                copy_bytes(f,self.wfile,end-start+1)

    def backup(self):
        # Media files are immutable. Only the small database needs a temporary snapshot.
        with tempfile.TemporaryDirectory(dir=DATA) as temp:
            target = Path(temp) / DB.name
            with contextlib.closing(connect()) as src, contextlib.closing(sqlite3.connect(target)) as dst:
                src.backup(dst)
                dst.row_factory=sqlite3.Row
                snapshot=state(dst)
            files = {name:ROOT/name for name in APP | ORIGINALS | {'data/initialized'}}
            if SEED.is_file():
                files[SEED.relative_to(ROOT).as_posix()] = SEED
            files['data/journal.sqlite3']=target
            for note in snapshot['entries']+snapshot['trash']:
                for item in note['images']+note['videos']:
                    files[item['src']] = media_path(item['src'])
            require(all(p.is_file() and p.resolve().is_relative_to(ROOT) for p in files.values()),
                    '备份缺少文件，请检查程序和附件目录。',409)
            stamp=dt.datetime.now().strftime('%Y%m%d-%H%M%S')
            self.headers_for(200, 'application/zip',
                             Content_Disposition=f'attachment; filename="journal-{stamp}.zip"')
            if self.command=='HEAD':
                return
            with zipfile.ZipFile(self.wfile,'w',allowZip64=True) as z:
                for name,file in sorted(files.items()):
                    z.write(file, name)
                if PRIVATE or (DATA / 'config.json').exists():
                    z.writestr('data/config.json', dump(dict(private=PRIVATE, port=PORT, view_port=VIEW_PORT)))
                z.writestr('手记导出.json',json.dumps(snapshot,ensure_ascii=False,indent=2))


class LocalJournal(ThreadingHTTPServer):
    allow_reuse_address = False
    daemon_threads = False
    request_queue_size = 64
    def server_bind(self):
        if hasattr(socket,'SO_EXCLUSIVEADDRUSE'):
            self.socket.setsockopt(socket.SOL_SOCKET,socket.SO_EXCLUSIVEADDRUSE,1)
        super().server_bind()


def main():
    args = argparse.ArgumentParser()
    args.add_argument('--no-browser',action='store_true')
    args.add_argument('--port',type=int,default=PORT)
    args.add_argument('--empty',action='store_true',help='仅首次建库时跳过示例数据，不清空已有内容')
    options = args.parse_args()
    instance = str(uuid.uuid5(uuid.NAMESPACE_URL, ROOT.as_uri()))
    address = f'{HOST}:{options.port}'
    url = f'http://{address}/'
    try:
        server = LocalJournal((HOST,options.port),Handler)
    except OSError as exc:
        conn = HTTPConnection(HOST,options.port,timeout=2)
        try:
            conn.request('GET','/api/identity')
            if json.loads(conn.getresponse().read(1024)).get('instance')==instance:
                if not options.no_browser:
                    webbrowser.open(url)
                print('手记已经打开',url)
                return
        except (OSError, ValueError, AttributeError):
            pass
        finally:
            conn.close()
        raise RuntimeError('端口已被占用。请关闭其他手记窗口再启动。') from exc
    with server:
        initialize(empty=options.empty)
        server.instance = instance
        server.address = address
        print('我的世界  ·  本机手记\n'+url+'\n\n使用时请保留此窗口。保存后可关闭本窗口，或按 Ctrl+C 停止服务。',flush=True)
        if not options.no_browser:
            threading.Timer(0.35,webbrowser.open,args=(url,)).start()
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__=='__main__':
    main()
