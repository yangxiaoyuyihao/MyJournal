'use strict';

const form = $('#editForm'), composer = $('#composer'), library = $('#library');
const fields = ['title','date','category','place','text'];
const mediaKinds = ['images','videos'];
const imageFormats = ['.jpg','.jpeg','.png','.webp','.gif','.avif'];
const videoFormats = ['.mp4','.m4v','.webm','.mov'];
let draft, dirty=false, busy=false, flashTimer, needsRefresh=false;
const updates = location.protocol==='http:' && 'BroadcastChannel' in window
  ? new BroadcastChannel('journal') : null;

function message(text) {
  const box = $('#notice');
  box.textContent = text;
  box.hidden = false;
  clearTimeout(flashTimer);
  flashTimer = setTimeout(()=>box.hidden=true,3500);
}
function today() {
  const d = new Date();
  return [d.getFullYear(),num(d.getMonth()+1),num(d.getDate())].join('-');
}
function editNote(note) {
  if (busy || composer.open) return;
  pauseAll();
  draft = note ? structuredClone(note) : {
    title:'',date:today(),category:'生活',
    images:[],videos:[],people:[],place:'',text:''
  };
  for (const id of fields) $('#'+id).value = draft[id]||'';
  choiceNames=uniqueNames([...draft.people,...directoryChoices()]);
  updatePeopleValue();
  $('#formTitle').textContent = note ? '编辑手记' : '写手记';
  $('#trashNote').hidden = !note;
  $('#fileError').textContent = '';
  $('#saveState').textContent = '';
  $('#title').setCustomValidity('');
  dirty=false;
  renderAttachments();
  composer.showModal();
  $('.sheet').scrollTop=0;
}
function closeForm() {
  showPeople(false);
  for (const k of mediaKinds) for (const m of draft[k]) if (m.file) URL.revokeObjectURL(m.url);
  $('#attachList').replaceChildren();
  draft=null;
  dirty=false;
  composer.close();
}
function cancelEdit() {
  if (busy || (dirty && !confirm('放弃这次未保存的修改？'))) return;
  closeForm();
}
$('#newNote').onclick=()=>editNote();
$('#discard').onclick=cancelEdit;
$('#cancelEdit').onclick=cancelEdit;
composer.oncancel=e=>{
  e.preventDefault();
  if (peopleChoices.hidden) return cancelEdit();
  showPeople(false);
  peopleButton.focus({preventScroll:true});
};
form.oninput=e=>{
  if (peopleChoices.contains(e.target)) return;
  dirty=true;
  $('#title').setCustomValidity('');
};

const peoplePicker=$('#peoplePicker'), peopleButton=$('#notePeopleTrigger'), peopleChoices=$('#peopleChoices');
const peopleQuery=$('#peopleQuery'), peopleOptions=$('#peopleOptions'), peopleHint=$('#peopleHint');
let choiceNames=[];
function updatePeopleValue() {
  const text=draft.people.join('、');
  $('#peopleValue').textContent=text || '选择人物（可多选）';
  peopleButton.title=text;
  peopleButton.classList.toggle('placeholder',!text);
  $('#peopleCount').textContent='已选 '+draft.people.length+' 人';
  $('#clearPeople').disabled=!text;
}
function renderPeopleChoices() {
  const query=personName(peopleQuery.value.trim()).toLowerCase();
  const matches=choiceNames.filter(name=>name.toLowerCase().includes(query));
  peopleOptions.innerHTML=matches.map(name=>
    '<label><input type="checkbox" value="'+esc(name)+'"'+(draft.people.includes(name)?' checked':'')+'><span>'+esc(name)+'</span></label>'
  ).join('');
  peopleOptions.scrollTop=0;
  $('#addPerson').disabled=!parsePeople(peopleQuery.value).some(name=>!draft.people.includes(name));
  peopleHint.textContent=matches.length ? '' : query ? '点「添加」或按回车加入新人物' : '输入姓名或称呼，添加第一位人物';
}
function showPeople(open) {
  peopleChoices.hidden=!open;
  peopleButton.setAttribute('aria-expanded',String(open));
  peopleQuery.value='';
  if (!open) return;
  renderPeopleChoices();
  const sheet=peoplePicker.closest('.sheet');
  const extra=peopleChoices.getBoundingClientRect().bottom-sheet.getBoundingClientRect().bottom+8;
  if (extra>0) sheet.scrollTop+=extra;
}
function selectPeople(names) {
  if (names.join('、').length>500 && names.length>draft.people.length) {
    peopleHint.textContent='涉及人物合计最多 500 个字';
    return false;
  }
  draft.people=names;
  dirty=true;
  updatePeopleValue();
  return true;
}
peopleButton.onclick=()=>showPeople(peopleChoices.hidden);
peopleButton.onkeydown=e=>{
  if (e.key!=='ArrowDown') return;
  e.preventDefault();
  if (peopleChoices.hidden) showPeople(true);
  peopleQuery.focus();
};
peopleOptions.onchange=e=>{
  const {value,checked}=e.target;
  const names=checked ? [...draft.people,value] : draft.people.filter(name=>name!==value);
  if (!selectPeople(names)) {e.target.checked=!checked;return}
  peopleHint.textContent='';
  $('#addPerson').disabled=!parsePeople(peopleQuery.value).some(name=>!draft.people.includes(name));
};
peopleQuery.oninput=renderPeopleChoices;
peopleQuery.onkeydown=e=>{
  if (e.key!=='Enter' || e.isComposing) return;
  e.preventDefault();
  $('#addPerson').click();
};
$('#addPerson').onclick=()=>{
  const added=parsePeople(peopleQuery.value);
  if (!selectPeople(uniqueNames([...draft.people,...added]))) return;
  choiceNames=uniqueNames([...added,...choiceNames]);
  peopleQuery.value='';
  renderPeopleChoices();
  peopleQuery.focus();
};
$('#clearPeople').onclick=()=>{selectPeople([]);peopleQuery.value='';renderPeopleChoices()};
for (const event of ['pointerdown','focusin']) document.addEventListener(event,e=>{
  if (!peopleChoices.hidden && !peoplePicker.contains(e.target)) showPeople(false);
});
window.addEventListener('beforeunload',e=>{
  if (dirty || busy) {e.preventDefault();e.returnValue=''}
});

function renderAttachments() {
  const list = $('#attachList');
  list.replaceChildren();
  for (const k of mediaKinds) {
    const files = draft[k];
    files.forEach((m,i)=>{
      const item=document.createElement('div');
      item.className='attachment';
      const src=esc(m.url || (k==='images' ? previewSrc(m,true) : m.src));
      const caption=esc(m.caption);
      const media = k==='images'
        ? '<img loading="lazy" decoding="async" src="'+src+'" alt="'+caption+'">'
        : '<video src="'+src+'" controls preload="metadata" playsinline></video>';
      const label = (k==='images' ? '照片' : '视频') + (i+1);
      item.innerHTML = '<div class="mediaPreview">'+media+
        '<span class="failure" hidden>浏览器无法预览此文件</span></div>'+
        '<div class="attachInfo"><input type="text" aria-label="'+label+'说明" maxlength="240" placeholder="写一句说明" value="'+caption+'">'+
        '<div class="attachButtons"><span>'+label+'</span><button type="button" data-move="-1" '+(i===0?'disabled':'')+'>前移</button>'+
        '<button type="button" data-move="1" '+(i===files.length-1?'disabled':'')+'>后移</button>'+
        '<button type="button" class="danger">移除</button></div></div>';
      item.querySelector('input').oninput=e=>{m.caption=e.target.value};
      const preview=item.querySelector('img,video');
      preview.onerror=()=>preview.nextElementSibling.hidden=false;
      item.querySelectorAll('[data-move]').forEach(b=>b.onclick=()=>{
        const j=i+Number(b.dataset.move);
        [files[i],files[j]]=[files[j],files[i]];
        dirty=true;renderAttachments();
      });
      item.querySelector('.danger').onclick=()=>{
        if (m.file) URL.revokeObjectURL(m.url);
        files.splice(i,1);
        dirty=true;renderAttachments();
      };
      list.append(item);
    });
  }
}

function addFiles(files) {
  if (busy || !draft) return;
  const bad=[];
  for (const f of files) {
    const ext = f.name.slice(f.name.lastIndexOf('.')).toLowerCase();
    const k=imageFormats.includes(ext)?'images':videoFormats.includes(ext)?'videos':null;
    if (!k || !f.size) {bad.push(f.name);continue}
    const item={file:f,ext,url:URL.createObjectURL(f),caption:f.name.slice(0,-ext.length).slice(0,240)};
    draft[k].push(item);
    dirty=true;
  }
  $('#fileError').textContent=bad.length ? '文件为空或格式不支持，未添加 '+bad.join('、')+'。请使用 JPG、PNG、GIF、WebP、AVIF、MP4、M4V、WebM 或 MOV。':'';
  renderAttachments();
  $('#attachments').scrollIntoView({block:'start'});
}
for (const [button,input] of [['#addPhotos','#images'],['#addVideos','#videosInput']]) {
  $(button).onclick=()=>$(input).click();
  $(input).onchange=e=>{addFiles(e.target.files);e.target.value=''};
}
form.ondragover=e=>{e.preventDefault();$('#attachments').classList.add('drag')};
form.ondragleave=e=>{if (!form.contains(e.relatedTarget)) $('#attachments').classList.remove('drag')};
form.ondrop=e=>{
  e.preventDefault();
  $('#attachments').classList.remove('drag');
  addFiles(e.dataTransfer.files);
};
for (const btn of document.querySelectorAll('[data-kind]')) btn.onclick=()=>{
  const images=btn.dataset.kind==='images';
  $('#attachTitle').textContent=images?'添加照片':'添加视频';
  $('#forEntry').replaceChildren(new Option('＋ 新建手记',''),
    ...notes.map(n=>new Option(dateLabel(n)+'　'+n.title,n.id)));
  $('#pick').onclick=()=>{
    const n=getNote($('#forEntry').value);
    $('#attachTo').close();
    editNote(n);
    $(images?'#images':'#videosInput').click();
  };
  $('#attachTo').showModal();
};

function payload() {
  const note={id:draft.id,rev:draft.rev}, files=[];
  for (const key of fields) note[key]=$('#'+key).value.trim();
  note.people=[...draft.people];
  note.knownPeople=Object.fromEntries(note.people.filter(name=>directoryIds.has(name) && directoryIds.get(name)!==name)
    .map(name=>[name,directoryIds.get(name)]));
  if (!note.date) note.date=null;
  for (const k of mediaKinds) note[k]=draft[k].map(m=>{
    if (!m.file) return {src:m.src,caption:m.caption,alt:m.alt};
    files.push(m.file);
    return {caption:m.caption,ext:m.ext,size:m.file.size};
  });
  return {note,files};
}

// A single streamed upload commits the entry and its new attachments together.
function send(action, note, files=[]) {
  const meta = new Blob([JSON.stringify(note)]);
  return new Promise((resolve,reject)=>{
    const xhr = new XMLHttpRequest();
    xhr.open('POST','/api/'+action);
    xhr.responseType='json';
    xhr.setRequestHeader('X-Journal','1');
    xhr.setRequestHeader('X-Meta-Bytes',String(meta.size));
    xhr.onload=()=>{
      if (xhr.status===409) needsRefresh=true;
      if (xhr.status===200 && (action==='family/positions' ? xhr.response?.positions : xhr.response?.entries)) resolve(xhr.response);
      else reject(new Error(xhr.response?.error || '保存失败，请检查本地服务。'));
    };
    xhr.onerror=xhr.onabort=()=>reject(new Error('连接中断。请重新启动“打开我的世界.cmd”，核对保存结果后再试。'));
    if (files.length) xhr.upload.onprogress=e=>{
      if (e.lengthComputable) $('#saveState').textContent=e.loaded===e.total ? '正在写入磁盘…' : '正在保存 '+Math.round(e.loaded/e.total*100)+'%';
    };
    xhr.send(new Blob([meta,...files],{type:'application/octet-stream'}));
  });
}
function setBusy(val) {
  busy=val;
  form.inert=val;
  form.setAttribute('aria-busy',val);
  $('#saveState').textContent=val?'正在保存…':'';
}
async function commit(action,note,files) {
  if (busy) return;
  setBusy(true);
  let data;
  try {
    data=await send(action,note,files);
  } catch(error) {
    setBusy(false);
    $('#saveState').textContent=error.message;
    return;
  }
  setBusy(false);
  closeForm();
  updateJournal(data);
  updates?.postMessage('saved');
  if (action==='save') {
    openNote(getNote(data.changed));
    message('已保存到本机');
  } else {
    message('已移入回收站，可在“备份与回收站”中恢复');
  }
}
form.onsubmit=e=>{
  e.preventDefault();
  const {note,files}=payload();
  if (!note.title) {
    $('#title').setCustomValidity('请填写标题');
    $('#title').reportValidity();
    return;
  }
  commit('save',note,files);
};
$('#trashNote').onclick=()=>{
  if (!confirm('将《'+draft.title+'》移入回收站？手记和附件可一起恢复。'+(dirty?'本次未保存的修改会丢失。':''))) return;
  commit('trash',{id:draft.id,rev:draft.rev});
};

function renderLibrary() {
  $('#summary').textContent='本机共保存 '+notes.length+' 篇手记、'+pictures.length+' 张照片和 '+movies.length+' 段视频。';
  $('#trashList').innerHTML=trash.length?trash.map(n=>'<div class="discarded"><div><strong>'+esc(n.title)+
    '</strong><p class="hint">'+esc(n.removed.slice(0,10))+' 移入回收站</p></div><button class="mediaAdd" data-restore="'+esc(n.id)+'">恢复</button></div>').join('')
    :'<p class="hint">回收站是空的。删除的手记和附件可以在这里恢复。</p>';
}
$('#manage').onclick=$('#storage').onclick=()=>library.showModal();
$('#stopServer').onclick=async()=>{
  if (busy || !confirm('停止后，所有手记页面都将断开连接。请先确认其他窗口已完成保存。继续吗？')) return;
  try {
    const r=await fetch('/api/stop',{method:'POST',headers:{'X-Journal':'1'}});
    if (!r.ok) throw new Error();
    library.close();
    pauseAll();
    $('main').hidden=true;
    $('#startup').hidden=false;
    $('#startup').textContent='本机服务已停止。下次请双击“打开我的世界.cmd”。';
  } catch {alert('未能连接到本机服务，请检查启动窗口。')}
};
$('#trashList').onclick=async e=>{
  const id=e.target.dataset.restore;
  const n=trash.find(t=>t.id===id);
  if (!n || busy) return;
  busy=true;
  try {
    const data=await send('restore',{id:n.id,rev:n.rev});
    updateJournal(data);
    updates?.postMessage('saved');
    library.close();
    openNote(getNote(id));
    message('已恢复手记和附件');
  } catch(error) {alert(error.message)}
  finally {busy=false}
};
async function refreshJournal() {
  const r=await fetch('/api/journal',{cache:'no-store'});
  if (!r.ok) throw new Error('无法读取手记，请检查服务窗口。');
  const data=await r.json();
  if (document.querySelector('dialog[open]') || busy) {needsRefresh=true;return}
  updateJournal(data);
  needsRefresh=false;
}
function syncWhenReady() {
  if (needsRefresh && !busy && !document.querySelector('dialog[open]'))
    refreshJournal().catch(e=>message(e.message));
}
if (updates) updates.onmessage=()=>{needsRefresh=true;syncWhenReady()};
document.addEventListener('close',syncWhenReady,true);
async function start() {
  const initial=$('#startup');
  if (location.protocol==='file:') {
    initial.innerHTML='<img src="mark.svg" width="76" alt=""><h2>打开本机手记</h2>'+
      '<p>请在同一文件夹中双击 <strong>打开我的世界.cmd</strong>，浏览器会自动打开手记。</p>'+
      '<a class="action" href="http://127.0.0.1:18738/" rel="noreferrer">服务已启动，进入手记</a>';
    return;
  }
  try {
    await refreshJournal();
    initial.hidden=true;
    $('main').hidden=false;
    navigate();
  } catch (e) {
    initial.textContent='打开手记失败。请检查“打开我的世界.cmd”窗口，然后刷新此页。';
    console.error(e);
  }
}
start();
