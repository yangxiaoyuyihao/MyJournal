'use strict';

const $ = s => document.querySelector(s);
let notes=[], pictures=[], movies=[], covers=[], trash=[];
const zoom = $('#zoom'), finder = $('#finder');
const expandedNotes = new Set();
const photosByNote = new Map();
let cover = 0, category = '全部', currentPhoto = 0, zoomGroup = [];
const timelinePhotoLimit = 4;
const notesPerBatch = 10, photosPerBatch = 24;
let noteLimit = notesPerBatch, photoLimit = photosPerBatch, albumPhotos = [];
const noteYear = $('#noteYear'), albumYear = $('#albumYear'), videoYear = $('#videoYear');
const yearOf = n => n.date?.slice(0,4) || 'undated';
const matchesYear = (n,select) => !select.value || yearOf(n) === select.value;
const previewSrc = (img, small=false) => '/thumb/' + (small ? 'small/' : 'large/') + img.src;
// Native lazy loading can fetch an entire long note several screens ahead.
const detailLoader = 'IntersectionObserver' in window ? new IntersectionObserver(entries=>{
  for (const {isIntersecting,target} of entries) {
    if (!isIntersecting || !target.isConnected || !target.dataset.preview) continue;
    detailLoader.unobserve(target);
    target.src = target.dataset.preview;
    delete target.dataset.preview;
  }
},{rootMargin:'360px 0px'}) : null;
const esc = str => String(str ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;')
  .replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
const icon = name => '<svg aria-hidden="true"><use href="#' + name + '"/></svg>';
const num = n => String(n).padStart(2,'0');
const dateLabel = n => n.date ? n.date.replaceAll('-','.') : '未注明日期';
const weekday = n => n.date ? '星期' + '日一二三四五六'[new Date(n.date+'T12:00:00').getDay()] : '';
const tag = n => '<span class="category">' + esc(n.category) + '</span>';
function player(v, note, preload='metadata') {
  // 同一篇里的同名图片可作封面，浏览列表时无需预先下载视频。
  const stem = src => src.replace(/\.[^./]+$/, '');
  const cover = note.images.find(img => stem(img.src) === stem(v.src));
  const poster = cover ? ' poster="'+esc(previewSrc(cover))+'"' : '';
  return '<video playsinline controls preload="'+preload+'"'+poster+' src="'+esc(v.src)+'"></video>' +
    '<p class="failure" hidden>浏览器无法播放这段视频，请检查文件路径或换用兼容的 MP4 文件。</p>';
}
const noteVideos = n => n.videos || [];
const getNote = id => notes.find(n => n.id === id);
const noteBtn = n => '<button class="textlink" data-entry="'+esc(n.id)+'">查看手记 '+icon('right')+'</button>';

function photoButton(img, cls='inlinePreview', extra=0) {
  const label = '放大查看'+(img.caption || '照片')+(extra ? '，另有'+extra+'张' : '');
  const sourceAttr = cls==='inlinePreview' && detailLoader ? 'data-preview' : 'src';
  return '<button class="'+cls+'" data-photo="'+img.index+'" aria-label="'+esc(label)+'">'+
    '<img loading="lazy" '+sourceAttr+'="'+esc(previewSrc(img, cls==='thumb'))+'" alt="'+esc(img.alt || img.caption)+'">'+
    (extra ? '<span class="moreShots">+'+extra+'</span>' : '')+'</button>';
}
function renderCover() {
  if (!covers.length) { $('.cover').hidden=true; return; }
  $('.cover').hidden = false;
  const n = covers[cover];
  $('#feature').innerHTML =
    '<div class="eyebrow">'+tag(n)+'<i></i>'+dateLabel(n)+'<span>'+weekday(n)+'</span></div>'+
    '<h1><button data-entry="'+esc(n.id)+'">'+esc(n.title)+'</button></h1>'+
    '<p>'+esc(n.text)+'</p>';
  const imgs = photosByNote.get(n).slice(0,2);
  $('#prints').className = imgs.length === 1 ? 'single' : 'pair';
  $('#prints').innerHTML = imgs.map(img => photoButton(img,'print')).join('');
  $('#count').innerHTML = '<b>'+num(cover+1)+'</b><i></i>'+num(covers.length);
  $('.controls').hidden = covers.length < 2;
}
function moveCover(offset) {
  cover = (cover + offset + covers.length) % covers.length;
  renderCover();
}
$('#back').onclick = () => moveCover(-1);
$('#forward').onclick = () => moveCover(1);

function row(n) {
  const shots = photosByNote.get(n).slice(0,timelinePhotoLimit);
  const thumbs = shots.map((p,i)=>photoButton(p,'thumb',
    i===timelinePhotoLimit-1 ? n.images.length-timelinePhotoLimit : 0)).join('');
  const date = n.date ? '<time datetime="'+esc(n.date)+'"><span>'+n.date.slice(0,4)+
    '</span><strong>'+n.date.slice(5).replace('-','.')+'</strong></time>' : '<time>未注明日期</time>';
  const detailsId = 'note-'+esc(n.id);
  return '<div class="timelineItem"><div class="noteHead"><button class="row" data-entry="'+esc(n.id)+
    '" aria-expanded="false" aria-controls="'+detailsId+'">'+date+
    '<span class="dot"></span><span class="rowtext"><span class="rowtitle">'+tag(n)+
    '<strong>'+esc(n.title)+'</strong>'+(noteVideos(n).length ? icon('movie') : '')+
    '</span><span class="excerpt">'+esc(n.text.replace(/\n+/g,' '))+'</span>'+
    '<span class="foldLabel" title="展开全文"><span>展开全文</span>'+icon('next')+'</span></span></button>'+
    (thumbs ? '<div class="thumbs">'+thumbs+'</div>' : '')+
    '<button class="quickEdit" data-edit="'+esc(n.id)+'" title="编辑手记" aria-label="编辑《'+esc(n.title)+'》">'+icon('pencil')+'</button></div>'+
    '<div class="noteDetail" id="'+detailsId+'" hidden></div></div>';
}
function fillYears(select, entries) {
  const previous = select.value;
  const years = [...new Set(entries.map(yearOf))];
  select.replaceChildren(new Option('全部年份',''),
    ...years.map(y=>new Option(y==='undated' ? '未注明日期' : y+' 年',y)));
  select.value = years.includes(previous) ? previous : '';
  select.closest('.yearFilter').hidden = !years.length;
}

// Append only the new batch. Existing expanded notes, playback and scroll position stay intact.
function renderBatch(container, more, list, limit, template, empty, append) {
  if (!append) container.replaceChildren();
  const start = container.childElementCount;
  const end = Math.min(list.length,limit);
  container.insertAdjacentHTML('beforeend', list.length ? list.slice(start,end).map(template).join('') : empty);
  more.hidden = end >= list.length;
  more.querySelector('span').textContent = end+' / '+list.length;
  if (append && document.activeElement === more) {
    container.children[start]?.querySelector('button')?.focus({preventScroll:true});
  }
  return start;
}
// 手记页保留单人快捷筛选。人物页的多选和年份独立维护。
const personFilter = $('#personFilter');
let person = '';
const inDirectory = () => !$('#people').hidden;
let personAliases = new Map();
let personProfiles = new Map();
const personName = name => personAliases.get(name) || name;
const uniqueNames = names => [...new Set(names.map(s=>s.trim()).filter(Boolean))];
const parsePeople = text => uniqueNames(text.split(/[、,，;；\n]/).map(name=>personName(name.trim())));
function countPeople(list) {
  const counts = new Map();
  for (const n of list) for (const name of n.people) counts.set(name,(counts.get(name)||0)+1);
  return [...counts].sort((a,b)=>b[1]-a[1] || a[0].localeCompare(b[0],'zh-CN'));
}
function inScope(n) {
  return matchesYear(n,noteYear) && (category==='全部' || n.category===category);
}
function timelineNotes() {
  if (inDirectory()) return peopleNotes();
  return notes.filter(n => inScope(n) && (!person || n.people.includes(person)));
}
function personButton(name, count) {
  return '<button class="personName" data-person="'+esc(name)+'" title="'+esc(name)+'">'+esc(name)+
    (count==null ? '' : ' <small>'+count+' 篇</small>')+'</button>';
}
function renderPeople(list) {
  const scope = notes.filter(inScope);
  const counts = new Map(countPeople(scope));
  if (!noteYear.value && category==='全部') {
    for (const name of familyNames()) if (!counts.has(name)) counts.set(name,0);
  }
  if (person && !counts.has(person)) counts.set(person,0);
  personFilter.replaceChildren(new Option('全部人物',''),
    ...[...counts].map(([name,count])=>new Option(name+' · '+count,name)));
  personFilter.value = person;
  personFilter.disabled = !counts.size;
  const box = $('#personSummary');
  box.hidden = !person;
  box.innerHTML = !person ? '' : '<strong>'+esc(person)+'</strong><span>共 '+list.length+' 篇</span>'+
    '<button data-person="">清除人物'+icon('close')+'</button>';
}
function choosePerson(name) {
  person=name;
  resetTimeline();
}
personFilter.onchange = ()=>choosePerson(personFilter.value);
function loadMoreNotes() {
  noteLimit += notesPerBatch;
  renderTimeline(true);
}
const timelineLoader = 'IntersectionObserver' in window ? new IntersectionObserver(entries => {
  const last = entries[entries.length-1];
  // Ignore callbacks queued before a filter change or page switch.
  if (last.isIntersecting && (inDirectory() || !$('#notes').hidden) && last.target === $('#timeline').lastElementChild) {
    loadMoreNotes();
  }
}, {rootMargin:'0px 0px 160px'}) : null;
function renderTimeline(append=false) {
  if (!append) detailLoader?.disconnect();
  const list = timelineNotes();
  if (!append) {
    if (inDirectory()) renderDirectory(list);
    else renderPeople(list);
  }
  const empty = inDirectory() ? directoryEmpty() : notes.length
    ? '<div class="empty">当前筛选条件下没有手记。</div>'
    : '<div class="empty">'+icon('book')+'<h3>这里还没有手记</h3><p>点“写手记”，记下今天的故事。</p></div>';
  const timeline = $('#timeline'), more = $('#moreNotes');
  const start = renderBatch(timeline,more,list,noteLimit,row,empty,append);
  if (timelineLoader) {
    more.hidden = true;
    timelineLoader.disconnect();
    if (noteLimit < list.length) timelineLoader.observe(timeline.lastElementChild);
  }
  for (const n of list.slice(start,noteLimit)) {
    if (expandedNotes.has(n.id)) setExpanded(document.getElementById('note-'+n.id).closest('.timelineItem').querySelector('.row'),true);
  }
  for (const b of $('#filters').children) b.setAttribute('aria-pressed', b.textContent === category);
}
function resetTimeline() {
  noteLimit = notesPerBatch;
  renderTimeline();
}
noteYear.onchange = resetTimeline;
$('#moreNotes').onclick = loadMoreNotes;
function createFilters(categories) {
  $('#filters').replaceChildren();
  $('#category').replaceChildren(...categories.map(label=>new Option(label,label)));
  for (const label of ['全部', ...categories]) {
    const btn = document.createElement('button');
    btn.textContent = label;
    btn.onclick = () => {category = label; resetTimeline()};
    $('#filters').append(btn);
  }
}
function albumCard(p) {
  return '<figure>'+photoButton(p,'albumPic')+'<figcaption><div><h3>'+esc(p.caption)+'</h3>'+
    '<p>'+dateLabel(p.note)+'　'+esc(p.note.place || p.note.title)+'</p></div>'+
    noteBtn(p.note)+'</figcaption></figure>';
}
function renderAlbum(append=false) {
  if (!append) albumPhotos = pictures.filter(p=>matchesYear(p.note,albumYear));
  $('#photoCount').textContent = '共 '+albumPhotos.length+' 张照片';
  renderBatch($('#photos'),$('#morePhotos'),albumPhotos,photoLimit,albumCard,
    '<p class="empty">手记里的照片会收在这里。</p>',append);
}
albumYear.onchange = () => { photoLimit = photosPerBatch; renderAlbum() };
$('#morePhotos').onclick = () => { photoLimit += photosPerBatch; renderAlbum(true) };

function renderVideos() {
  const list = movies.filter(v=>matchesYear(v.note,videoYear));
  $('#videoCount').textContent = '共 '+list.length+' 段视频';
  $('#reels').innerHTML = list.length ? list.map(v =>
    '<section class="reel">'+player(v,v.note,'none')+'<h3>'+esc(v.caption || v.note.title)+'</h3><p>'+dateLabel(v.note)+
    '　'+esc(v.note.title)+'</p>'+noteBtn(v.note)+'</section>').join('') :
    '<div class="empty">'+icon('movie')+'<h3>还没有视频</h3><p>手记里的视频会收在这里。</p></div>';
}
videoYear.onchange = renderVideos;
document.addEventListener('error', e => {
  if (e.target.tagName === 'VIDEO' && e.target.nextElementSibling?.matches('.failure')) e.target.nextElementSibling.hidden = false;
},true);
function pauseAll() { document.querySelectorAll('video').forEach(v => v.pause()) }
function setExpanded(btn,open) {
  const id = btn.dataset.entry;
  const item = btn.closest('.timelineItem');
  const detail = item.querySelector('.noteDetail');
  btn.setAttribute('aria-expanded',String(open));
  const label = btn.querySelector('.foldLabel');
  label.title = label.querySelector('span').textContent = open ? '收起' : '展开全文';
  item.classList.toggle('expanded',open);
  detail.hidden = !open;
  if (!open) {
    expandedNotes.delete(id);
    detail.querySelectorAll('[data-preview]').forEach(img=>detailLoader.unobserve(img));
    detail.querySelectorAll('video').forEach(v=>v.pause());
    detail.replaceChildren();
    return;
  }
  expandedNotes.add(id);
  const n = getNote(id);
  const imgs = photosByNote.get(n);
  detail.innerHTML =
    '<div class="noteMeta">'+
    (n.place ? '<span class="location">'+icon('pin')+esc(n.place)+'</span>' : '')+
    (n.people.length ? '<span class="notePeople">涉及人物'+
      n.people.map(name=>personButton(name)).join('')+'</span>' : '')+'</div>'+
    (n.text ? '<p class="bodytext">'+esc(n.text)+'</p>' : '')+
    (imgs.length ? '<div class="inlinePhotos">'+imgs.map(p=>'<figure>'+photoButton(p)+'<figcaption>'+esc(p.caption)+'</figcaption></figure>').join('')+'</div>' : '')+
    noteVideos(n).map(v=>'<figure>'+player(v,n)+'<figcaption>'+esc(v.caption)+'</figcaption></figure>').join('')+
    (imgs.length || noteVideos(n).length || n.text.length>90 || n.text.includes('\n')
      ? '<button class="foldBack">收起'+icon('next')+'</button>' : '');
  detail.querySelectorAll('[data-preview]').forEach(img=>detailLoader.observe(img));
}
function toggleNote(btn) {
  const opening = btn.getAttribute('aria-expanded') !== 'true';
  const item = btn.closest('.timelineItem');
  const top = item.getBoundingClientRect().top;
  setExpanded(btn,opening);
  btn.focus({preventScroll:true});
  if (top < 0 || (opening && top > innerHeight - 180)) {
    item.scrollIntoView({block:'start'});
  }
}
// Links outside the timeline reveal the same entry, even under a different filter.
function openNote(n) {
  if (!n) return;
  pauseAll();
  if (zoom.open) zoom.close();
  if (finder.open) finder.close();
  if ($('#notes').hidden && !(inDirectory() && timelineNotes().includes(n))) {
    history.pushState(null,'','#notes');
    navigate();
  }
  // Search, the cover and album can point beyond the loaded rows or outside the filters.
  if (!document.getElementById('note-'+n.id)) {
    const outsideCategory = !inDirectory() && category!=='全部' && category!==n.category;
    const outsideYear = !inDirectory() && !matchesYear(n,noteYear);
    const outsidePeople = !inDirectory() && person && !n.people.includes(person);
    if (outsideCategory) category='全部';
    if (outsideYear) noteYear.value='';
    if (outsidePeople) person='';
    const pageEnd = Math.ceil((timelineNotes().indexOf(n)+1)/notesPerBatch)*notesPerBatch;
    const changed = outsideCategory || outsideYear || outsidePeople;
    noteLimit = Math.max(changed ? notesPerBatch : noteLimit, pageEnd);
    renderTimeline(!changed);
  }
  const item = document.getElementById('note-'+n.id).closest('.timelineItem');
  const btn = item.querySelector('.row');
  if (!expandedNotes.has(n.id)) setExpanded(btn,true);
  btn.focus({preventScroll:true});
  item.scrollIntoView({block:'start'});
}
function viewPhoto(i) {
  pauseAll();
  currentPhoto = (i + zoomGroup.length) % zoomGroup.length;
  const p = zoomGroup[currentPhoto];
  $('#zoom .prev').hidden = $('#zoom .next').hidden = zoomGroup.length < 2;
  const counter = zoomGroup.length > 1 ? (currentPhoto+1)+' / '+zoomGroup.length+'　' : '';
  $('#full').innerHTML = '<img alt="'+esc(p.alt || p.caption)+'" src="'+esc(p.src)+'"><figcaption><span>'+
    counter+esc(p.caption)+'　'+dateLabel(p.note)+'</span>'+noteBtn(p.note)+'</figcaption>';
  if (!zoom.open) zoom.showModal();
}
$('#zoom .prev').onclick = () => viewPhoto(currentPhoto - 1);
$('#zoom .next').onclick = () => viewPhoto(currentPhoto + 1);
function search() {
  const terms = $('#keyword').value.trim().toLowerCase().split(/\s+/);
  const list = notes.filter(n => {
    const haystack = [n.date,dateLabel(n),n.title,n.category,n.originalCategory,n.place,n.text,...n.people,
      ...n.personIds.map(id=>personProfiles.get(id)?.realName),
      ...(n.images||[]).map(p=>p.caption),...noteVideos(n).map(v=>v.caption)].join(' ').toLowerCase();
    return terms.every(t=>haystack.includes(t));
  });
  $('#results').innerHTML = list.map(n=>'<button data-entry="'+esc(n.id)+'">'+
    '<span>'+tag(n)+esc(n.title)+'</span><small>'+dateLabel(n)+'</small></button>').join('') ||
    '<p class="empty">没有找到相关手记，试试别的关键词。</p>';
}
$('#find').onclick = () => {
  $('#keyword').value = '';
  search();
  finder.showModal();
};
$('#keyword').oninput = search;
document.addEventListener('keydown',e=>{
  if (e.isComposing || $('main').hidden) return;
  if (finder.open && e.key==='Escape') {
    e.preventDefault();
    finder.close();
  } else if (zoom.open) {
    if (e.key === 'ArrowLeft') viewPhoto(currentPhoto - 1);
    if (e.key === 'ArrowRight') viewPhoto(currentPhoto + 1);
  } else if (e.key==='/' && !document.querySelector('dialog[open]') && !e.target.closest('input,textarea,select') && !e.ctrlKey && !e.altKey && !e.metaKey) {
    e.preventDefault();
    $('#find').click();
  }
});
document.addEventListener('click',e=>{
  const btn = e.target.closest('button');
  if (!btn) return;
  if (btn.hasAttribute('data-person') || btn.hasAttribute('data-partner')) {
    if (inDirectory()) chooseInDirectory(btn);
    else choosePerson(btn.dataset.person);
    if (btn.closest('.noteDetail')) $(inDirectory()?'.peopleNotes':'#notes .sectionhead').scrollIntoView({block:'start'});
    return;
  }
  if (btn.matches('.row, .foldBack')) toggleNote(btn.closest('.timelineItem').querySelector('.row'));
  else if (btn.dataset.entry) openNote(getNote(btn.dataset.entry));
  if (btn.dataset.edit) editNote(getNote(btn.dataset.edit));
  if (btn.hasAttribute('data-photo')) {
    const selected = pictures[Number(btn.dataset.photo)];
    zoomGroup = btn.closest('.timelineItem') ? photosByNote.get(selected.note)
      : btn.closest('#photos') ? albumPhotos : pictures;
    viewPhoto(zoomGroup.indexOf(selected));
  }
  if (btn.classList.contains('close')) btn.closest('dialog').close();
});
for (const modal of document.querySelectorAll('dialog:not(#composer)')) {
  modal.addEventListener('click', e=>{
    if (e.target !== modal) return;
    const r=modal.getBoundingClientRect();
    if (modal===zoom || e.clientX<r.left || e.clientX>r.right || e.clientY<r.top || e.clientY>r.bottom) modal.close();
  });
}
function navigate() {
  pauseAll();
  for (const modal of document.querySelectorAll('dialog[open]')) modal.close();
  const wasPeople = inDirectory();
  const page = ['#album','#videos','#people'].includes(location.hash) ? location.hash : '#notes';
  for (const a of document.querySelectorAll('nav a')) {
    const on = a.hash === page;
    $(a.hash).hidden = !on;
    if (on) a.setAttribute('aria-current','page');
    else a.removeAttribute('aria-current');
  }
  // 复用同一条时光轴，避免重复的手记 ID、缩略图和视频播放器。
  if (wasPeople !== inDirectory()) {
    $(inDirectory()?'#peopleStream':'#notesStream').append($('#timeline'),$('#moreNotes'));
    resetTimeline();
  }
  window.scrollTo(0,0);
}
$('footer a').onclick = e=>{e.preventDefault(); window.scrollTo({top:0,behavior:'smooth'})};
for (const a of document.querySelectorAll('.mast a')) {
  a.onclick = e => {
    e.preventDefault();
    if (a.classList.contains('brand')) {category = '全部'; noteYear.value=''; person=''; if (!inDirectory()) resetTimeline(); cover=0; renderCover()}
    if (location.hash !== a.hash) history.pushState(null,'',a.hash);
    navigate();
  };
}
window.addEventListener('popstate',()=>{if (!$('#composer').open) navigate()});

function updateJournal(state) {
  const last = covers[cover]?.id;
  personAliases = new Map(Object.entries(state.personAliases || {}));
  personProfiles = new Map(Object.entries(state.personProfiles || {}));
  person = personName(person);
  setFamilyState(state.family);
  notes = state.entries.sort((a,b)=>(b.date||'').localeCompare(a.date||''));
  // 旧手记可能没有 people。人物筛选、详情、编辑和关系网都只使用已保存的标注。
  for (const n of notes) n.people = uniqueNames(n.people || []);
  // 仅在手记更新后清理已消失的人物。调整筛选条件时，零结果也保留选择。
  setDirectoryState(state);
  if (!directoryIds.has(person)) person='';
  for (const id of expandedNotes) if (!getNote(id)) expandedNotes.delete(id);
  trash = state.trash;
  photosByNote.clear();
  pictures = [];
  for (const note of notes) {
    const group = note.images.map((img,i)=>({...img,note,index:pictures.length+i}));
    photosByNote.set(note,group);
    pictures.push(...group);
  }
  movies = notes.flatMap(note=>note.videos.map(video=>({...video,note})));
  covers = notes.filter(n=>n.images.length);
  cover = Math.max(0,covers.findIndex(n=>n.id===(state.changed || last)));
  if (!$('#filters').children.length) createFilters(state.categories);
  fillYears(noteYear,notes);
  fillYears(albumYear,covers);
  fillYears(videoYear,notes.filter(n=>n.videos.length));
  renderCover();
  renderTimeline();
  renderAlbum();
  renderVideos();
  renderLibrary();
}
