'use strict';

// 每条关系只存一次。无论从哪一端打开人物，都能看见并修改它。
const personForm = $('#personForm'), newPerson = $('#newPerson');
const personInput = $('#newPersonName'), relationList = $('#relationList'), addRelation = $('#addRelation');
const releaseAlias = $('#releaseAlias');
const deletePerson = $('#deletePerson'), confirmDeletePerson = $('#confirmDeletePerson');
const parentRoles = ['父亲','母亲','父母'];
const siblingRoles = ['哥哥','姐姐','弟弟','妹妹'];
const familyRoles = [...parentRoles,'子女','夫妻',...siblingRoles,'其他亲人'];
const addRelativeLabel = name=>'为'+name+'添加亲人';
let family = {rev:0,edges:[]}, personDraft = null, showFamily = true;

function personLinks(id) {
  const links=[];
  for (const {person,of,role} of family.edges) {
    if (person===id) links.push({of,role});
    else if (of===id) links.push({of:person,role,reverse:true});
  }
  return links;
}
function relationDescription(name,link) {
  let other=directoryNames.get(link.of);
  if (!other || !link.role) return '';
  if (link.role==='夫妻') return name+'和'+other+'是夫妻';
  if (link.reverse) [name,other]=[other,name];
  if (link.role==='父母') return name+'是'+other+'的家长';
  if (link.role==='子女') return name+'是'+other+'的孩子';
  return name+'是'+other+'的'+link.role;
}
function rowLink(row) {
  const of=row.querySelector('.relationOf').value;
  const role=row.querySelector('.relationRole').value;
  // 从孩子这端看是「子女」，原来记录的父亲或母亲称谓要保留。
  if (role==='子女' && of===row.dataset.originalOf && row.dataset.parentRole) {
    return {of,role:row.dataset.parentRole,reverse:true};
  }
  if (role.startsWith('reverse:')) return {of,role:role.slice(8),reverse:true};
  return {of,role};
}
function refreshRelations() {
  const rows=[...relationList.children];
  const links=rows.map(rowLink);
  const selected=new Set(links.map(link=>link.of));
  const name=personInput.value.trim() || '新人物';
  rows.forEach((row,i)=>{
    const link=links[i], who=directoryNames.get(link.of);
    const roleInput=row.querySelector('.relationRole');
    const standalone=!personDraft.id && !personDraft.anchor && rows.length===1 && who==='我';
    roleInput.required=!standalone;
    roleInput.options[0].textContent=standalone?'暂不关联':'选择关系';
    for (const option of row.querySelector('.relationOf').options) {
      option.disabled=!!option.value && option.value!==link.of && selected.has(option.value);
    }
    row.querySelector('.relationPreview').textContent=relationDescription(name,link);
    row.querySelector('.removeRelation').setAttribute('aria-label',who?'移除与'+who+'的关联':'移除这条关联');
  });
  $('#relationHead').hidden=!rows.length;
  $('#noRelations').hidden=!!rows.length;
  addRelation.disabled=rows.length>=directoryNames.size-(personDraft.id?1:0);
}
function appendRelation(link={}) {
  const row=$('#relationTemplate').content.firstElementChild.cloneNode(true);
  const of=row.querySelector('.relationOf'), role=row.querySelector('.relationRole');
  for (const name of ['我',...familyNames()]) {
    const id=directoryIds.get(name);
    if (id!==personDraft.id) of.add(new Option(name,id));
  }
  of.value=link.of || '';
  for (const kind of familyRoles) role.add(new Option(kind==='父母'?'家长':kind,kind));
  if (link.reverse && parentRoles.includes(link.role)) {
    row.dataset.originalOf=link.of;
    row.dataset.parentRole=link.role;
    role.value='子女';
  } else if (link.reverse && siblingRoles.includes(link.role)) {
    // 兄姐的性别不能用于推断弟妹的性别。
    role.add(new Option('对方是'+link.role,'reverse:'+link.role,true,true));
  } else role.value=link.role || '';
  row.querySelector('.removeRelation').onclick=()=>{
    row.remove();
    refreshRelations();
    $('#newPersonStatus').textContent='';
    addRelation.focus({preventScroll:true});
  };
  relationList.append(row);
  return of;
}
function fillRelationFields(id,anchor) {
  relationList.replaceChildren();
  if (id) personLinks(id).forEach(appendRelation);
  else appendRelation({of:anchor || directoryIds.get('我')});
  refreshRelations();
}
addRelation.onclick=()=>{
  const input=appendRelation();
  refreshRelations();
  input.focus();
};
relationList.onchange=refreshRelations;

function setFamilyState(value) {
  family = value || {rev:0,edges:[]};
  newPerson.disabled=!family.edges || !!personDraft?.id;
  if (!family.edges) familyCanvasStatus.textContent='人物关联正在升级，请稍后刷新页面。';
  if (personDraft && personDraft.rev!==family.rev) {
    $('#newPersonStatus').textContent='人物已在其他页面更新，请取消后重新打开。';
    $('#savePerson').disabled=deletePerson.disabled=confirmDeletePerson.disabled=true;
  }
}
const peopleYear = $('#peopleYear'), directoryPersonPicker = $('#directoryPersonPicker');
const directoryPersonOptions = $('#directoryPersonOptions'), clearDirectoryPeople = $('#clearDirectoryPeople');
let directoryNames = new Map(), directoryIds = new Map(), selectedPeople = [];
function familyNames() {
  return [...directoryIds.keys()].filter(name=>name!=='我');
}
function directoryChoices() {
  return uniqueNames([...countPeople(notes).map(([name])=>name),...familyNames()]);
}
function setDirectoryState(state) {
  directoryNames = new Map(Object.entries(state.persons || {}));
  directoryIds = new Map([...directoryNames].map(([id,name])=>[name,id]));
  // 升级前打开的服务仍可用原来的姓名读取。新版手记的关联始终使用独立编号。
  for (const name of ['我', ...notes.flatMap(n=>n.people)]) {
    if (!directoryIds.has(name)) {
      directoryNames.set(name,name);
      directoryIds.set(name,name);
    }
  }
  for (const n of notes) n.personIds ??= n.people.map(name=>directoryIds.get(name));
  for (const id of familyCanvasPositions.keys()) {
    if (!directoryNames.has(id)) familyCanvasPositions.delete(id);
  }
  for (const [id,position] of Object.entries(family.positions || {})) {
    if (directoryNames.has(id) && !familyCanvasPositions.has(id)) familyCanvasPositions.set(id,[position[0],position[1]+familyOffsetY]);
  }
  if (personDraft) showAliasConflict();
  selectedPeople = selectedPeople.filter(id=>directoryNames.has(id));
  fillYears(peopleYear, notes.filter(n=>n.personIds.length));
}
function peopleScope() {
  return notes.filter(n=>n.personIds.length && matchesYear(n,peopleYear));
}
function peopleNotes() {
  return peopleScope().filter(n=>selectedPeople.every(id=>n.personIds.includes(id)));
}
function directoryEmpty() {
  const single = selectedPeople.length===1 && !notes.some(n=>n.personIds.includes(selectedPeople[0]));
  const message = single ? '还没有关联手记。写手记时，在「涉及人物」中勾选这个人即可。'
    : !notes.some(n=>n.personIds.length)
    ? '在手记中添加「涉及人物」，就能在这里回看相关手记。'
    : selectedPeople.length>1 ? '没有找到这些人共同出现的手记。' : '当前筛选条件下没有人物手记。';
  return '<div class="empty">'+message+
    (selectedPeople.length || peopleYear.value ? '<button id="resetDirectory">清除筛选</button>' : '')+'</div>';
}
function renderDirectory(list) {
  const scope=peopleScope(), counts=new Map(countPeople(scope));
  const selected=selectedPeople.map(id=>directoryNames.get(id));
  renderNetwork(scope,counts,selected);
  const title=selected.length===1 ? selected[0]+'的手记' : (selected.length ? '共同手记' : '人物手记');
  $('#peopleHeading').textContent=title;
  const photos=list.reduce((n,item)=>n+item.images.length,0);
  const videos=list.reduce((n,item)=>n+item.videos.length,0);
  $('#peopleTotals').textContent=list.length+' 篇手记 · '+photos+' 张照片 · '+videos+' 段视频';
  const names=uniqueNames([...directoryChoices(),...selected]);
  $('#directoryPersonSelection').textContent=selected.length>1 ? '已选 '+selected.length+' 人' : (selected[0] || '全部人物');
  clearDirectoryPeople.setAttribute('aria-pressed',!selected.length);
  directoryPersonOptions.innerHTML=names.map(name=>'<label><input type="checkbox" data-filter-name="'+esc(name)+'"'+
    (selected.includes(name)?' checked':'')+'><span>'+esc(name)+'</span></label>').join('');
  directoryPersonPicker.parentElement.hidden=!names.length;
  $('#directoryPersonTip').hidden=names.length<2;
}
function selectDirectory(names) {
  selectedPeople=uniqueNames(names).map(name=>directoryIds.get(name)).filter(Boolean);
  resetTimeline();
}
function chooseInDirectory(btn) {
  const {person,center,partner}=btn.dataset;
  if (partner) selectDirectory(btn.getAttribute('aria-pressed')==='true' ? [center] : [center,partner]);
  else selectDirectory([person]);
}
directoryPersonOptions.onchange=e=>{
  const {filterName:name}=e.target.dataset;
  if (!name) return;
  const scroll=directoryPersonOptions.scrollTop;
  const selected=selectedPeople.map(id=>directoryNames.get(id));
  selectDirectory(e.target.checked ? [...selected,name] : selected.filter(n=>n!==name));
  directoryPersonOptions.scrollTop=scroll;
  [...directoryPersonOptions.querySelectorAll('[data-filter-name]')].find(input=>input.dataset.filterName===name)?.focus({preventScroll:true});
};
function closePeoplePicker() {
  directoryPersonPicker.open=false;
  directoryPersonPicker.querySelector('summary').focus({preventScroll:true});
}
clearDirectoryPeople.onclick=()=>{
  selectDirectory([]);
  closePeoplePicker();
};
directoryPersonPicker.addEventListener('keydown',e=>{
  if (e.key!=='Escape' || !directoryPersonPicker.open) return;
  e.preventDefault();
  e.stopPropagation();
  closePeoplePicker();
});
document.addEventListener('click',e=>{
  if (directoryPersonPicker.open && !directoryPersonPicker.contains(e.target)) directoryPersonPicker.open=false;
});
peopleYear.onchange=resetTimeline;
$('#peopleStream').addEventListener('click',e=>{
  if (e.target.id==='resetDirectory') {peopleYear.value='';selectDirectory([])}
});

function renderSharedNetwork(scope, counts, selected) {
  const view = $('#networkView');
  if (!counts.size && !selected.length) {
    view.innerHTML = '<p class="noLinks">此范围内还没有人物。编辑手记时可以填写「涉及人物」。</p>';
    return;
  }
  const center = selected[0] || (counts.has('我') ? '我' : counts.keys().next().value);
  const shared = countPeople(scope.filter(n=>n.people.includes(center))).filter(([name])=>name!==center);
  const linked = new Set([center,...shared.map(([name])=>name)]);
  const other = [...counts].filter(([name])=>!linked.has(name));
  // 以当前人物为中心，按共同篇数依次分布在两侧。坐标与三列布局对应。
  const single = shared.length===1, rows = Math.ceil(shared.length/2);
  const positions = [];
  let lines = '', branches = '';
  for (const [i,[name,amount]] of shared.entries()) {
    const right = i%2, x = single ? .73 : (right ? 5/6 : 1/6);
    const y = (Math.floor(i/2)+0.5)/(right ? Math.floor(shared.length/2) : rows);
    lines += single ? '<path d="M27 50 H73"/>' :
      '<path d="M50 50 C'+(right?68:32)+' 50 '+(right?62:38)+' '+(y*100)+' '+(x*100)+' '+(y*100)+'"/>';
    positions.push([x,y]);
    branches += '<div class="networkNode">'+
      personButton(name)+'<button class="sharedCount" data-partner="'+esc(name)+'" data-center="'+esc(center)+
      '" aria-label="'+esc(center+'和'+name+'共同出现的手记，'+amount+' 篇')+'" aria-pressed="'+(selected.length===2 && selected[1]===name)+'">'+amount+' 篇</button></div>';
  }
  view.innerHTML = '<div class="networkTree'+(single?' single':'')+'">'+
    '<svg aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none">'+lines+'</svg>'+
    '<div class="networkCenter">'+personButton(center,counts.get(center)||0)+'</div>'+branches+'</div>'+
    (!shared.length ? '<p class="noLinks">当前筛选范围内没有共同手记。</p>' : '')+
    (other.length ? '<div class="otherPeople"><span>其他人物</span>'+other.map(([name,num])=>personButton(name,num)).join('')+'</div>' : '');
  view.querySelector('.networkTree').style.height=Math.max(96,rows*70)+'px';
  view.querySelectorAll('.networkNode').forEach((node,i)=>{
    node.style.left=positions[i][0]*100+'%';
    node.style.top=positions[i][1]*100+'%';
  });
}

const familyCanvasView = $('#networkView');
const familyCanvasStatus = $('#familyCanvasStatus');
const familyCardWidth = 166, familyCardHeight = 56;
const familyColumnGap = 192, familyRowGap = 105;
const familyCanvasPositions = new Map();
let familyCanvas = null, familyDrag = null, savingFamilyPosition = false;

function generationStep(role) {
  return parentRoles.includes(role) ? -1 : role==='子女' ? 1 : 0;
}
// 只为初次摆放选一个相邻参考点。画线和编辑始终使用全部关联。
function familyCanvasRows() {
  const rows=new Map(), levels=new Map(), anchors=new Map();
  const adjacent=new Map([...directoryNames.keys()].map(id=>[id,[]]));
  for (const {person,of,role} of family.edges) {
    const step=generationStep(role);
    adjacent.get(of)?.push({id:person,step,role});
    adjacent.get(person)?.push({id:of,step:-step});
  }
  for (const root of [directoryIds.get('我'),...directoryNames.keys()]) {
    if (levels.has(root)) continue;
    const queue=[root];
    levels.set(root,0);
    for (const of of queue) {
      for (const {id,step,role} of adjacent.get(of) || []) {
        if (levels.has(id)) continue;
        levels.set(id,levels.get(of)+step);
        anchors.set(id,{of,step,role});
        queue.push(id);
      }
    }
  }
  for (const [id,name] of directoryNames) {
    const depth=levels.get(id);
    if (!rows.has(depth)) rows.set(depth,[]);
    rows.get(depth).push(name);
  }
  return {rows:[...rows].sort(([a],[b])=>a-b).map(([,names])=>names),anchors};
}

function familyCanvasLinks() {
  return family.edges.map(({person,of,role})=>({
    a:of, b:person,
    kind:generationStep(role) ? 'parent' : role==='夫妻' ? 'couple' : 'relative',
    label:relationDescription(directoryNames.get(person),{of,role})
  }));
}

// 先摆关联人物，已有卡片不重排。新长辈可以放到原画布上方。
let familyOffsetY=0;
function placeFamilyCards(rows,anchors) {
  const columns=Math.max(5,...rows.map(row=>row.length));
  const inset=22, pending=new Map();
  rows.forEach((row,y)=>row.forEach((name,x)=>{
    pending.set(directoryIds.get(name),[(columns-row.length+2*x)*familyColumnGap/2+inset,y*familyRowGap+inset]);
  }));
  function place(id) {
    if (familyCanvasPositions.has(id) || !pending.has(id)) return;
    let [left,top]=pending.get(id);
    pending.delete(id);
    const link=anchors.get(id);
    if (link) {
      place(link.of);
      const target=familyCanvasPositions.get(link.of);
      if (target) {
        left=target[0];
        top=target[1]+link.step*familyRowGap;
      }
    }
    const first=['哥哥','姐姐'].includes(link?.role) ? -1 : 1;
    for (let slot=0;;slot++) {
      const x=left+first*Math.ceil(slot/2)*(slot%2 ? 1 : -1)*familyColumnGap;
      if (x<8 || [...familyCanvasPositions.values()].some(([otherX,otherY])=>
        Math.abs(x-otherX)<familyCardWidth+12 && Math.abs(top-otherY)<familyCardHeight+12)) continue;
      familyCanvasPositions.set(id,[x,top]);
      return;
    }
  }
  for (const id of pending.keys()) place(id);
  const minY=Math.min(...[...familyCanvasPositions.values()].map(([,y])=>y));
  const originalTop=minY-familyOffsetY;
  const shift=(originalTop<8 ? inset-originalTop : 0)-familyOffsetY;
  if (shift) {
    familyOffsetY+=shift;
    for (const [id,[x,y]] of familyCanvasPositions) familyCanvasPositions.set(id,[x,y+shift]);
  }
}

function familyCanvasCard(name,counts,selected) {
  const id = esc(directoryIds.get(name));
  const descriptions=personLinks(directoryIds.get(name)).map(link=>relationDescription(name,link));
  const label=esc(descriptions.join('，') || name);
  const edit = '<button type="button" class="personEdit" data-edit-person="'+id+
    '" aria-controls="personForm" aria-label="编辑'+esc(name)+'" title="编辑人物">'+icon('pencil')+'</button>';
  const add = '<button type="button" class="personEdit" data-add-relative="'+id+
    '" aria-controls="personForm" aria-label="'+esc(addRelativeLabel(name))+'" title="'+esc(addRelativeLabel(name))+'">'+icon('plus')+'</button>';
  return '<div class="familyCanvasCard" data-canvas-person="'+id+'">'+
    '<button type="button" class="familyDragHandle" data-move-person="'+id+'" title="拖动或用方向键移动" aria-label="移动'+esc(name)+'">'+
    '<span aria-hidden="true"></span></button>'+
    '<button type="button" class="familyCanvasName" data-person="'+esc(name)+'" aria-pressed="'+selected.includes(name)+
    '" title="'+label+'"><span>'+esc(name)+'</span><small>'+(counts.get(name)||0)+' 篇</small></button>'+add+edit+'</div>';
}

// 跨行从上下边中点接出，避免长斜线穿过相邻卡片。同排时从左右边相连。
function familyLinkPath([left,top],[right,bottom],kind) {
  const x1=left+familyCardWidth/2, x2=right+familyCardWidth/2;
  const y1=top+familyCardHeight/2, y2=bottom+familyCardHeight/2;
  if (Math.abs(y2-y1)>familyCardHeight) {
    const dy=Math.sign(y2-y1)*familyCardHeight/2, mid=(y1+y2)/2;
    return 'M'+x1+' '+(y1+dy)+' C'+x1+' '+mid+' '+x2+' '+mid+' '+x2+' '+(y2-dy);
  }
  // 跨过同一排的其他人物时绕行，以免虚线或夫妻线看起来连错人。
  const blocked=[...familyCanvasPositions.values()].some(([x,y])=>
    x>Math.min(left,right) && x<Math.max(left,right) &&
    Math.abs(y-(top+bottom)/2)<familyCardHeight);
  if (blocked) {
    const below=kind==='couple' || Math.min(top,bottom)<24;
    const from=below ? top+familyCardHeight : top, to=below ? bottom+familyCardHeight : bottom;
    const lane=below ? Math.max(from,to)+16 : Math.min(from,to)-16;
    return 'M'+x1+' '+from+' V'+lane+' H'+x2+' V'+to;
  }
  return 'M'+x1+' '+y1+' L'+x2+' '+y2;
}

function drawFamilyCanvas(changed,resize=false) {
  if (!familyCanvas) return;
  const {scene,cards,lines} = familyCanvas;
  if (resize) {
    const positions = [...cards.keys()].map(id=>familyCanvasPositions.get(id));
    scene.style.width = Math.max(0,...positions.map(([x])=>x))+familyCardWidth+54+'px';
    scene.style.height = Math.max(0,...positions.map(([,y])=>y))+familyCardHeight+68+'px';
  }
  for (const [id,card] of cards) {
    if (changed && id!==changed) continue;
    const [x,y] = familyCanvasPositions.get(id);
    card.style.transform = 'translate('+x+'px,'+y+'px)';
  }
  for (const {a,b,kind,element} of lines) {
    element.setAttribute('d',familyLinkPath(familyCanvasPositions.get(a),familyCanvasPositions.get(b),kind));
  }
}

function renderNetwork(scope,counts,selected) {
  cancelFamilyDrag();
  $('#familyCanvasInfo').hidden = !showFamily;
  if (!showFamily) {
    familyCanvas = null;
    return renderSharedNetwork(scope,counts,selected);
  }
  if (!family.edges) {
    familyCanvas=null;
    familyCanvasView.replaceChildren();
    return;
  }
  const scrollLeft = familyCanvas?.viewport.scrollLeft || 0;
  const scrollTop = familyCanvas?.viewport.scrollTop || 0;
  const {rows,anchors} = familyCanvasRows(), names = rows.flat();
  const links = familyCanvasLinks();
  placeFamilyCards(rows,anchors);
  familyCanvasView.innerHTML = '<div class="familyCanvasViewport" tabindex="0" aria-label="亲人关系画布">'+
    '<div class="familyCanvasScene">'+
    '<svg class="familyCanvasLines" role="group" aria-label="亲属连线">'+
    links.map(({kind,label})=>'<path class="familyLink '+kind+'"><title>'+esc(label)+'</title></path>').join('')+
    '<path class="familyGuides" aria-hidden="true"/></svg>'+names.map(name=>familyCanvasCard(name,counts,selected)).join('')+'</div></div>';
  const viewport = familyCanvasView.firstElementChild;
  const scene = viewport.firstElementChild;
  scene.style.setProperty('--card-width',familyCardWidth+'px');
  scene.style.setProperty('--card-height',familyCardHeight+'px');
  const cards = new Map([...scene.querySelectorAll('[data-canvas-person]')].map(card=>[card.dataset.canvasPerson,card]));
  const lines = [...scene.querySelectorAll('.familyLink')].map((element,i)=>({...links[i],element}));
  familyCanvas = {viewport,scene,cards,lines,guides:scene.querySelector('.familyGuides')};
  viewport.addEventListener('scroll',updateDragCoordinates);
  drawFamilyCanvas(null,true);
  viewport.scrollLeft = scrollLeft;
  viewport.scrollTop = scrollTop;
  syncEditButtons();
}

// 用全部卡片的画布坐标和现有连线路径绘图，滚动范围、编辑按钮和拖动辅助线不参与导出。
function familyImage({viewport,scene,cards,lines}) {
  const points=[...cards.keys()].map(id=>familyCanvasPositions.get(id));
  const xs=points.map(([x])=>x), ys=points.map(([,y])=>y);
  const padding=36, left=Math.min(...xs)-padding, top=Math.min(...ys)-padding;
  const width=Math.max(...xs)+familyCardWidth+padding-left;
  const height=Math.max(...ys)+familyCardHeight+padding-top;
  // 常规画布按三倍分辨率输出，超大画布等比缩小以限制内存。
  const scale=Math.min(3,8192/Math.max(width,height),Math.sqrt(16000000/(width*height)));
  const canvas=document.createElement('canvas');
  canvas.width=Math.ceil(width*scale);
  canvas.height=Math.ceil(height*scale);
  const ctx=canvas.getContext('2d');
  const style=getComputedStyle(scene);
  ctx.fillStyle=getComputedStyle(viewport).backgroundColor;
  ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.scale(scale,scale);
  if (scale>=1) {
    ctx.fillStyle=style.getPropertyValue('--grid-dot');
    ctx.beginPath();
    for (let y=9;y<height;y+=18) for (let x=9;x<width;x+=18) {
      ctx.moveTo(x+1,y);
      ctx.arc(x,y,1,0,2*Math.PI);
    }
    ctx.fill();
  }
  ctx.translate(-left,-top);
  ctx.save();
  for (const {element} of lines) {
    const line=getComputedStyle(element);
    ctx.strokeStyle=line.stroke;
    ctx.lineWidth=parseFloat(line.strokeWidth);
    ctx.setLineDash(line.strokeDasharray==='none' ? [] : line.strokeDasharray.split(',').map(parseFloat));
    ctx.stroke(new Path2D(element.getAttribute('d')));
  }
  ctx.restore();
  ctx.textAlign='center';
  ctx.textBaseline='middle';
  for (const [id,card] of cards) {
    const [x,y]=familyCanvasPositions.get(id);
    const middle=x+familyCardWidth/2;
    ctx.beginPath();
    ctx.roundRect(x+.5,y+.5,familyCardWidth-1,familyCardHeight-1,10);
    ctx.fillStyle=style.getPropertyValue('--card-fill');
    ctx.fill();
    ctx.strokeStyle=style.getPropertyValue('--card-border');
    ctx.stroke();
    ctx.fillStyle=style.getPropertyValue('--ink');
    ctx.font='bold 16px '+style.getPropertyValue('--serif');
    ctx.fillText(directoryNames.get(id),middle,y+19,familyCardWidth-16);
    ctx.fillStyle=style.getPropertyValue('--muted');
    ctx.font='12px '+style.getPropertyValue('--sans');
    ctx.fillText(card.querySelector('small').textContent,middle,y+39,familyCardWidth-16);
  }
  return canvas;
}

const exportFamily=$('#exportFamily');
exportFamily.onclick=async ()=>{
  if (!familyCanvas?.cards.size) return message('暂无可导出的亲人关系图');
  if (familyDrag) return message('请先松开拖动手柄');
  exportFamily.disabled=true;
  try {
    const year=peopleYear.selectedOptions[0].textContent.replaceAll(' ','');
    const canvas=familyImage(familyCanvas);
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
    if (!blob) throw new Error('PNG 编码失败');
    const link=document.createElement('a');
    link.download='亲人关系图-'+year+'.png';
    link.href=URL.createObjectURL(blob);
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),30000);
    message('已生成 '+canvas.width+' × '+canvas.height+' 的 PNG 图片');
  } catch (error) {
    console.error(error);
    message('图片导出失败，请重试');
  } finally {
    exportFamily.disabled=false;
  }
};

// 横纵分别吸附。先找已有行列，再尝试与相邻卡片保持默认间距。
function alignFamilyCard(id,x,y) {
  const {scene,guides} = familyCanvas;
  const tolerance = 10;
  const others = [...familyCanvasPositions].filter(([key])=>key!==id).map(([,point])=>point);
  function nearest(value,axis,gap,max) {
    for (const offsets of [[0],[-gap,gap]]) {
      let best, distance=tolerance;
      for (const point of others) for (const offset of offsets) {
        const candidate=point[axis]+offset, delta=Math.abs(candidate-value);
        if (candidate>=8 && candidate<=max-8 && delta<=distance) {best=candidate;distance=delta}
      }
      if (best!==undefined) return best;
    }
  }
  const left = nearest(x,0,familyColumnGap,scene.clientWidth-familyCardWidth);
  const top = nearest(y,1,familyRowGap,scene.clientHeight-familyCardHeight);
  // 不让吸附把两个人物吸到完全相同的位置。
  if (others.some(([px,py])=>px===left && py===top)) {
    guides.removeAttribute('d');
    return [x,y];
  }
  let path = '';
  if (left!==undefined) path+='M'+(left+familyCardWidth/2)+' 0V'+scene.clientHeight;
  if (top!==undefined) path+='M0 '+(top+familyCardHeight/2)+'H'+scene.clientWidth;
  guides.setAttribute('d',path);
  return [left??x,top??y];
}

function moveFamilyCard(id,x,y,snap=false) {
  const {scene,guides} = familyCanvas;
  if (snap) [x,y]=alignFamilyCard(id,x,y);
  else guides.removeAttribute('d');
  const clamp = (value,max) => Math.round(Math.max(8,Math.min(value,max-8)));
  familyCanvasPositions.set(id,[clamp(x,scene.clientWidth-familyCardWidth),clamp(y,scene.clientHeight-familyCardHeight)]);
  drawFamilyCanvas(id);
}

async function saveFamilyPosition(id,previous) {
  const [x,y] = familyCanvasPositions.get(id);
  if (x===previous[0] && y===previous[1]) return;
  savingFamilyPosition = true;
  familyCanvasStatus.textContent = '正在保存位置…';
  try {
    const positions=Object.fromEntries([...familyCanvasPositions].map(([key,[x,y]])=>[key,[x,y-familyOffsetY]]));
    await send('family/positions',{moved:id,positions});
    familyCanvasStatus.textContent = '位置已保存';
  } catch (error) {
    familyCanvasPositions.set(id,previous);
    drawFamilyCanvas(id,true);
    familyCanvasStatus.textContent = '位置保存失败。'+error.message;
  } finally {
    savingFamilyPosition = false;
  }
}

// 数字取吸附后的卡片左上角。滚动画布只影响提示的位置，不改变读数。
function updateDragCoordinates() {
  if (!familyDrag) return;
  const {id,coords} = familyDrag;
  const {viewport} = familyCanvas;
  const [x,y] = familyCanvasPositions.get(id);
  coords.textContent = 'X '+Math.round(x)+'　Y '+Math.round(y);
  const width=coords.offsetWidth, height=coords.offsetHeight;
  const {scrollLeft,scrollTop,clientWidth,clientHeight}=viewport;
  const left=x+(familyCardWidth-width)/2;
  const top=y-scrollTop>=height+10 ? y-height-6 : y+familyCardHeight+6;
  coords.style.left=Math.max(scrollLeft+4,Math.min(left,scrollLeft+clientWidth-width-4))+'px';
  coords.style.top=Math.max(scrollTop+4,Math.min(top,scrollTop+clientHeight-height-4))+'px';
}

function cancelFamilyDrag() {
  if (!familyDrag) return;
  const {id,previous,handle,pointer} = familyDrag;
  familyDrag.coords.remove();
  familyDrag = null;
  familyCanvasPositions.set(id,previous);
  familyCanvas?.cards.get(id)?.classList.remove('dragging');
  familyCanvas?.guides.removeAttribute('d');
  drawFamilyCanvas(id);
  if (handle.hasPointerCapture(pointer)) handle.releasePointerCapture(pointer);
}

familyCanvasView.addEventListener('pointerdown',event => {
  const handle = event.target.closest('[data-move-person]');
  if (!handle || event.button!==0 || familyDrag || savingFamilyPosition) return;
  const id = handle.dataset.movePerson, {viewport,cards} = familyCanvas;
  const coords=document.createElement('span');
  coords.className='familyDragCoords';
  familyCanvas.scene.append(coords);
  familyDrag = {id,handle,coords,pointer:event.pointerId,previous:familyCanvasPositions.get(id),
    x:event.clientX+viewport.scrollLeft,y:event.clientY+viewport.scrollTop};
  cards.get(id).classList.add('dragging');
  handle.setPointerCapture(event.pointerId);
  updateDragCoordinates();
});
familyCanvasView.addEventListener('pointermove',event => {
  const drag = familyDrag;
  if (drag?.pointer!==event.pointerId) return;
  const {viewport} = familyCanvas, [x,y] = drag.previous;
  moveFamilyCard(drag.id,x+event.clientX+viewport.scrollLeft-drag.x,y+event.clientY+viewport.scrollTop-drag.y,!event.altKey);
  updateDragCoordinates();
});
familyCanvasView.addEventListener('pointerup',event => {
  if (familyDrag?.pointer!==event.pointerId) return;
  const {id,previous} = familyDrag;
  familyDrag.coords.remove();
  familyDrag = null;
  familyCanvas.cards.get(id).classList.remove('dragging');
  familyCanvas.guides.removeAttribute('d');
  drawFamilyCanvas(id,true);
  saveFamilyPosition(id,previous);
});
for (const eventName of ['pointercancel','lostpointercapture']) {
  familyCanvasView.addEventListener(eventName,event => {
    if (familyDrag?.pointer===event.pointerId) cancelFamilyDrag();
  });
}
familyCanvasView.addEventListener('keydown',event => {
  const handle = event.target.closest('[data-move-person]');
  const step = {ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[event.key];
  if (!handle || !step || familyDrag || savingFamilyPosition) return;
  event.preventDefault();
  const id = handle.dataset.movePerson, previous = familyCanvasPositions.get(id);
  moveFamilyCard(id,previous[0]+step[0]*12,previous[1]+step[1]*12);
  drawFamilyCanvas(id,true);
  familyCanvas.cards.get(id).scrollIntoView({block:'nearest',inline:'nearest'});
  saveFamilyPosition(id,previous);
});

function switchNetwork(isFamily) {
  showFamily=isFamily;
  $('#familyMode').setAttribute('aria-pressed',String(isFamily));
  $('#sharedMode').setAttribute('aria-pressed',String(!isFamily));
  $('#sharedHint').hidden=isFamily;
  $('.familyTools').hidden=!isFamily;
  personForm.hidden=!isFamily || !personDraft;
  renderDirectory(peopleNotes());
}
$('#familyMode').onclick=()=>switchNetwork(true);
$('#sharedMode').onclick=()=>switchNetwork(false);

function syncEditButtons() {
  for (const btn of $('#networkView').querySelectorAll('[data-edit-person],[data-add-relative]')) {
    const active = !!personDraft && (btn.dataset.editPerson ? btn.dataset.editPerson===personDraft.id :
      btn.dataset.addRelative===personDraft.anchor);
    btn.disabled=!!personDraft;
    btn.setAttribute('aria-expanded',String(active));
  }
}
// 生日统一存对应的公历日期。只在表单里转换历法，避免时区改变生日。
const realNameInput=$('#personRealName'), birthCalendar=$('#birthdayCalendar');
const solarBirthday=$('#solarBirthday'), lunarBirthday=$('#lunarBirthday');
const lunarYear=$('#lunarYear'), lunarMonth=$('#lunarMonth'), lunarDay=$('#lunarDay');
const ageLabel=$('#personAge'), clearBirthday=$('#clearBirthday');
const birthDayMs=86400000;
let lunarFormat, birthMonths=[];

function lunarParts(time) {
  lunarFormat ??= new Intl.DateTimeFormat('zh-CN-u-ca-chinese',
    {timeZone:'UTC',year:'numeric',month:'long',day:'numeric'});
  const parts=Object.fromEntries(lunarFormat.formatToParts(time).map(p=>[p.type,p.value]));
  return {year:Number(parts.relatedYear),month:parts.month,day:Number(parts.day)};
}
function lunarMonthsOf(year) {
  // 每次从初一向后走 30 天，再退回当月初一。浏览器历法会自然列出闰月。
  const months=[];
  let time=Date.parse(String(year).padStart(4,'0')+'-01-01');
  for (let i=0;i<17;i++) {
    const {year:current,month,day}=lunarParts(time);
    const start=time-(day-1)*birthDayMs;
    if (months.length) months.at(-1).days=(start-months.at(-1).start)/birthDayMs;
    if (current>year) break;
    if (current===year) months.push({month,start});
    time=start+30*birthDayMs;
  }
  return months;
}
function fillLunarMonths() {
  const year=lunarYear.valueAsNumber;
  birthMonths=year>0 && lunarYear.validity.valid ? lunarMonthsOf(year) : [];
  lunarMonth.replaceChildren(new Option('月',''),...birthMonths.map(({month},i)=>new Option(month,i)));
  lunarMonth.disabled=!birthMonths.length;
  fillLunarDays();
}
function fillLunarDays() {
  const month=birthMonths[lunarMonth.value];
  lunarDay.replaceChildren(new Option('日',''));
  lunarDay.disabled=!month;
  for (let day=1;day<=month?.days;day++) {
    const label=day===10?'初十':day===20?'二十':day===30?'三十':
      ['初','十','廿'][Math.floor(day/10)]+'一二三四五六七八九'[day%10-1];
    lunarDay.add(new Option(label,day));
  }
}
function showBirthday(date) {
  const lunar=birthCalendar.value==='lunar';
  solarBirthday.hidden=solarBirthday.disabled=lunar;
  lunarBirthday.hidden=lunarYear.disabled=!lunar;
  solarBirthday.max=today();
  solarBirthday.value=date;
  lunarYear.max=today().slice(0,4);
  lunarYear.value=lunar && date ? lunarParts(Date.parse(date)).year : '';
  fillLunarMonths();
  if (lunar && date) {
    const time=Date.parse(date);
    const index=birthMonths.findIndex(m=>time>=m.start && time<m.start+m.days*birthDayMs);
    lunarMonth.value=String(index);
    fillLunarDays();
    lunarDay.value=String(lunarParts(time).day);
  }
  updateBirthday();
}
function updateBirthday() {
  const lunar=birthCalendar.value==='lunar';
  if (lunar) {
    const month=birthMonths[lunarMonth.value];
    solarBirthday.value=month && lunarDay.value ?
      new Date(month.start+(Number(lunarDay.value)-1)*birthDayMs).toISOString().slice(0,10) : '';
  }
  const date=solarBirthday.value, now=today();
  clearBirthday.hidden=!date && !lunarYear.value;
  ageLabel.textContent='';
  ageLabel.title='';
  if (!date || date>now) return;
  const age=Number(now.slice(0,4))-Number(date.slice(0,4))-(now.slice(5)<date.slice(5)?1:0);
  ageLabel.textContent=age+' 周岁';
  ageLabel.title='公历 '+date;
}
birthCalendar.onchange=()=>showBirthday(solarBirthday.value);
solarBirthday.oninput=updateBirthday;
lunarYear.oninput=()=>{fillLunarMonths();updateBirthday()};
lunarMonth.onchange=()=>{fillLunarDays();updateBirthday()};
lunarDay.onchange=updateBirthday;
clearBirthday.onclick=()=>showBirthday('');

function openPersonForm(id=null, anchor='') {
  if (busy || personDraft) return;
  const name=id ? directoryNames.get(id) : '';
  if (id && !name) return;
  personDraft={id,name,anchor,rev:family.rev};
  personForm.hidden=false;
  newPerson.setAttribute('aria-expanded',String(!id && !anchor));
  newPerson.disabled=!!id;
  $('#savePerson').textContent=id ? '保存修改' : '保存人物';
  setDeleteMode(false);
  personInput.readOnly=name==='我';
  $('#renameHint').hidden=true;
  $('#newPersonStatus').textContent='';
  personInput.value=name;
  const profile=personProfiles.get(id);
  realNameInput.value=profile?.realName || '';
  birthCalendar.value=profile?.calendar || 'solar';
  showBirthday(profile?.birthday || '');
  releaseAlias.checked=false;
  showAliasConflict();
  fillRelationFields(id,anchor);
  syncEditButtons();
  personForm.scrollIntoView({block:'nearest'});
  personInput.focus({preventScroll:true});
  if (id) personInput.select();
}
function setDeleteMode(confirming) {
  const {id,name,rev,anchor}=personDraft;
  const stale=rev!==family.rev;
  $('#personFormTitle').textContent=confirming ? '删除人物「'+name+'」？' : id ? '编辑人物 · '+name :
    anchor ? addRelativeLabel(directoryNames.get(anchor)) : '添加人物';
  $('#personDetails').hidden=$('#savePerson').hidden=confirming;
  $('#savePerson').disabled=confirming || stale;
  deletePerson.hidden=!id || name==='我' || confirming;
  deletePerson.disabled=confirmDeletePerson.disabled=stale;
  confirmDeletePerson.hidden=$('#deletePersonHint').hidden=!confirming;
  $('#cancelPerson').textContent=confirming ? '取消删除' : '取消';
  if (!stale) $('#newPersonStatus').textContent='';
  if (!confirming) {
    delete personDraft.noteRevs;
    return;
  }
  const linked=n=>n.personIds?.includes(id);
  const removed=trash.filter(linked);
  const affected=[...notes.filter(linked),...removed];
  personDraft.noteRevs=Object.fromEntries(affected.map(n=>[n.id,n.rev]));
  const included=removed.length ? '（含回收站 '+removed.length+' 篇）' : '';
  const changes=affected.length
    ? '将从 '+affected.length+' 篇手记'+included+'的「涉及人物」中移除此人。手记、照片和视频都会保留。'
    : '全部年份和回收站中均无关联手记。';
  const count=personLinks(id).length;
  const extra=count ? '将解除与其他人物的 '+count+' 条关联，其他人物会保留。' : '';
  $('#deletePersonHint').textContent=changes+extra+'人物资料和别名将一并删除，无法从回收站恢复。';
}
deletePerson.onclick=()=>{
  if (busy || !personDraft?.id || deletePerson.disabled) return;
  setDeleteMode(true);
  $('#cancelPerson').focus();
};
confirmDeletePerson.onclick=()=>{
  if (busy || !personDraft?.noteRevs || confirmDeletePerson.disabled) return;
  const {id,name,rev,noteRevs}=personDraft;
  return commitPerson('person/delete',{id,name,rev,noteRevs},'已删除');
};
function closePersonForm(savedState) {
  const {id,anchor}=personDraft;
  personDraft=null;
  personForm.hidden=true;
  newPerson.disabled=false;
  newPerson.setAttribute('aria-expanded','false');
  if (savedState) updateJournal(savedState);
  else syncEditButtons();
  const trigger=[...$('#networkView').querySelectorAll('[data-edit-person],[data-add-relative]')]
    .find(b=>(id && b.dataset.editPerson===id) || (anchor && b.dataset.addRelative===anchor));
  (trigger||newPerson).focus({preventScroll:true});
}
newPerson.onclick=()=>personDraft ? closePersonForm() : openPersonForm();
$('#cancelPerson').onclick=()=>{
  if (busy) return;
  if (!personDraft?.noteRevs) return closePersonForm();
  setDeleteMode(false);
  (deletePerson.disabled ? $('#cancelPerson') : deletePerson).focus();
};
// 旧称呼可以在明确确认后重新使用，现用称呼始终不能重复。
function showAliasConflict() {
  const name=personInput.value.trim();
  const previous=personAliases.get(name);
  const owner=directoryIds.get(previous);
  const conflict=owner && owner!==personDraft.id && !directoryIds.has(name);
  if (!conflict || releaseAlias.value!==name || releaseAlias.dataset.owner!==owner) releaseAlias.checked=false;
  $('#aliasConflict').hidden=!conflict;
  if (!conflict) return;
  releaseAlias.value=name;
  releaseAlias.dataset.owner=owner;
  $('#aliasNotice').textContent='「'+name+'」是「'+previous+'」的旧称呼。原有手记仍归「'+previous+'」。';
  $('#releaseLabel').textContent=personDraft.id ? '解除旧称呼，改给当前人物使用' : '解除旧称呼，另建人物';
}
personInput.oninput=()=>{
  $('#renameHint').hidden=!personDraft.id || personInput.value.trim()===personDraft.name;
  showAliasConflict();
  refreshRelations();
};
personForm.oninput=()=>{
  if (!$('#savePerson').disabled && !busy) $('#newPersonStatus').textContent='';
};
personForm.onkeydown=e=>{
  if (e.key==='Escape' && !e.isComposing && !busy) $('#cancelPerson').click();
};
personForm.onsubmit=async e=>{
  e.preventDefault();
  if (busy || !personDraft || $('#savePerson').disabled) return;
  const {id,rev}=personDraft;
  const name=personInput.value.trim();
  const status=$('#newPersonStatus');
  if (!name || /[、,，;；]/.test(name)) {
    status.textContent='请填写一个称呼，多个人物需分别添加。';
    personInput.focus();
    return;
  }
  const owner=directoryIds.get(name);
  if (owner && owner!==id) {
    status.textContent='「'+name+'」已经在人物名单中，请换一个称呼。';
    personInput.focus();
    return;
  }
  const birthday=solarBirthday.value;
  if (lunarYear.value && !birthday) {
    status.textContent='请补全农历生日，或清除生日。';
    (lunarMonth.value ? lunarDay : lunarMonth).focus();
    return;
  }
  if (birthday>today()) {
    status.textContent='生日不能晚于今天。';
    return;
  }
  const links=[...relationList.children].map(rowLink).filter(link=>link.role);
  const profile={realName:realNameInput.value.trim(),birthday,calendar:birthCalendar.value};
  const data={name,links,rev,profile};
  showAliasConflict();
  if (!$('#aliasConflict').hidden) {
    if (!releaseAlias.checked) {
      status.textContent='如为不同的人，请勾选上方选项，或换一个称呼。';
      releaseAlias.focus();
      return;
    }
    data.releaseAliasOf=releaseAlias.dataset.owner;
  }
  return id ? commitPerson('person/edit',{...data,id},'已更新') : commitPerson('person',data,'已添加');
};
async function commitPerson(action,data,success) {
  const status=$('#newPersonStatus');
  busy=true;
  personForm.inert=true;
  newPerson.disabled=true;
  status.textContent=action==='person/delete' ? '正在删除…' : '正在保存…';
  try {
    const state=await send(action,data);
    closePersonForm(state);
    if (action==='person') {
      familyCanvas?.cards.get(directoryIds.get(data.name))?.scrollIntoView({block:'nearest',inline:'nearest'});
    }
    updates?.postMessage('saved');
    message(success+'「'+data.name+'」');
  } catch (error) {
    if (personDraft?.noteRevs) setDeleteMode(false);
    status.textContent=error.message;
  } finally {
    personForm.inert=false;
    newPerson.disabled=!!personDraft?.id;
    busy=false;
    syncWhenReady();
  }
}

familyCanvasView.addEventListener('click',e=>{
  const addRelative=e.target.closest('[data-add-relative]');
  if (addRelative) return openPersonForm(null,addRelative.dataset.addRelative);
  const edit=e.target.closest('[data-edit-person]');
  if (edit) openPersonForm(edit.dataset.editPerson);
});
