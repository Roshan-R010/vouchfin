const app=document.querySelector('#app');
const state={me:null,parties:[],page:''};
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=v=>{const n=BigInt(v||0);return '₹'+(n/100n).toLocaleString('en-IN')+'.'+String(n%100n).padStart(2,'0')};
const fmtCompact=v=>{const n=BigInt(v||0);const neg=n<0n;const absN=neg?-n:n;const r=Number(absN)/100;const p=neg?'-₹':'₹';if(r<=10000)return p+Math.round(r).toLocaleString('en-IN');if(r>=10000000)return p+parseFloat((r/10000000).toFixed(2))+'Cr';return p+parseFloat((r/100000).toFixed(2))+'L';};
const rawMoney=v=>{const n=BigInt(v||0);return String(n/100n)+'.'+String(n%100n).padStart(2,'0')};
const humanSize=bytes=>bytes<1e6?Math.round(bytes/1024)+' KB':(bytes/1e6).toFixed(1)+' MB';
const rupees=v=>{const s=String(v||'').trim();return /^\d+(\.\d{1,2})?$/.test(s)?BigInt(s.split('.')[0])*100n+BigInt((s.split('.')[1]||'').padEnd(2,'0')):0n};
function parseCustomRows(rows,face){const groups=[];let total=0n,count=0,invalid=-1;rows.forEach((row,index)=>{const raw=String(row.amount||'').trim(),qty=String(row.count??'').trim();if(!raw&&(!qty||qty==='1'))return;const amountText=raw.replace(/,/g,''),amount=/^\d+(?:\.\d{1,2})?$/.test(amountText)?rupees(amountText):0n,n=qty===''?1:Number(qty);if(amount<=0n||!Number.isSafeInteger(n)||n<1||count+n>10000){if(invalid<0)invalid=index;return;}count+=n;total+=amount*BigInt(n);groups.push({amount:rawMoney(amount),count:n});});const diff=face-total;return {groups,total,invalid,error:invalid>=0?'Invalid amount or count':groups.length&&diff!==0n?`${diff>0n?'Short':'Over'} by ${fmt(diff>0n?diff:-diff)}`:''};}
const localDate=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const addDays=(s,n)=>{const d=new Date(s+'T00:00:00Z');d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10)};
const labelType=a=>a.type==='SOLO_SELF_MANAGED'?'Ayyappan Loan':a.type==='JOINT_SELF_MANAGED'?'Joint Loan':'External Investment';
const statusPill=a=>{const isPaidOff=a.face_paise>0&&a.collected_paise>=a.face_paise;const s=(a.status==='ACTIVE'&&isPaidOff)?'COMPLETED':a.status;if(s==='COMPLETED')return pill('Completed','green');if(s==='DEFAULTED'||s==='STOPPED_PAYING')return pill('Defaulted (Stopped paying)','red');return pill('Active','green');};
const pill=(text,tone='')=>`<span class="pill ${tone}">${esc(text)}</span>`;
const empty=(text)=>`<div class="empty">${esc(text)}</div>`;
const field=(name,label,type='text',value='',extra='')=>`<div class="field"><label for="${name}">${label}</label><input id="${name}" name="${name}" type="${type}" value="${esc(value)}" ${extra}></div>`;
const apiCache=new Map();
function prefetch(path){
  if(!state.me||!path)return;
  if(apiCache.has(path)){const entry=apiCache.get(path);if(Date.now()-entry.time<30000)return;}
  fetch('/api'+path,{credentials:'same-origin'}).then(r=>r.ok?r.json():null).then(data=>{if(data)apiCache.set(path,{data,time:Date.now()});}).catch(()=>{});
}
async function api(path,options={}){
  const isGet=!options.method||options.method==='GET';
  if(isGet&&apiCache.has(path)){
    const entry=apiCache.get(path);
    if(Date.now()-entry.time<30000)return entry.data;
  }
  const prog=document.querySelector('#routeProgress');
  let timer=null;
  if(prog&&typeof setTimeout!=='undefined')timer=setTimeout(()=>prog.classList.add('active'),60);
  try{
    const response=await fetch('/api'+path,{credentials:'same-origin',...options,headers:{...(options.body?{'content-type':'application/json'}:{}),...(state.me?.csrf&&options.method&&options.method!=='GET'?{'x-csrf-token':state.me.csrf,'idempotency-key':crypto.randomUUID()}:{}),...options.headers}});
    const data=await response.json();
    if(!response.ok)throw Error(data.error||'Request failed.');
    if(isGet)apiCache.set(path,{data,time:Date.now()});
    else apiCache.clear();
    return data;
  }finally{
    if(timer&&typeof clearTimeout!=='undefined')clearTimeout(timer);
    if(prog)prog.classList.remove('active');
  }
}
async function post(path,data){return api(path,{method:'POST',body:JSON.stringify(data)});}
function error(form,err){const box=form.querySelector('.form-error');if(box)box.textContent=err.message||String(err);else alert(err.message||String(err));}
const ICONS = {"dashboard":"<svg width=\"18\" height=\"18\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><rect width=\"7\" height=\"9\" x=\"3\" y=\"3\" rx=\"1\"/><rect width=\"7\" height=\"5\" x=\"14\" y=\"3\" rx=\"1\"/><rect width=\"7\" height=\"9\" x=\"14\" y=\"12\" rx=\"1\"/><rect width=\"7\" height=\"5\" x=\"3\" y=\"16\" rx=\"1\"/></svg>","today":"<svg width=\"18\" height=\"18\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M8 2v4\"/><path d=\"M16 2v4\"/><rect width=\"18\" height=\"18\" x=\"3\" y=\"4\" rx=\"2\"/><path d=\"M3 10h18\"/><path d=\"m9 16 2 2 4-4\"/></svg>","yesterday":"<svg width=\"18\" height=\"18\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8\"/><path d=\"M3 3v5h5\"/><path d=\"M12 7v5l4 2\"/></svg>","loans":"<svg width=\"18\" height=\"18\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><rect width=\"20\" height=\"12\" x=\"2\" y=\"6\" rx=\"2\"/><circle cx=\"12\" cy=\"12\" r=\"2\"/><path d=\"M6 12h.01M18 12h.01\"/></svg>","parties":"<svg width=\"18\" height=\"18\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2\"/><circle cx=\"9\" cy=\"7\" r=\"4\"/><path d=\"M22 21v-2a4 4 0 0 0-3-3.87\"/><path d=\"M16 3.13a4 4 0 0 1 0 7.75\"/></svg>","menu":"<svg width=\"20\" height=\"20\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><line x1=\"4\" x2=\"20\" y1=\"12\" y2=\"12\"/><line x1=\"4\" x2=\"20\" y1=\"6\" y2=\"6\"/><line x1=\"4\" x2=\"20\" y1=\"18\" y2=\"18\"/></svg>","collapseOpen":"<svg width=\"18\" height=\"18\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><rect width=\"18\" height=\"18\" x=\"3\" y=\"3\" rx=\"2\"/><path d=\"M9 3v18\"/><path d=\"m16 15-3-3 3-3\"/></svg>","collapseClosed":"<svg width=\"18\" height=\"18\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><rect width=\"18\" height=\"18\" x=\"3\" y=\"3\" rx=\"2\"/><path d=\"M9 3v18\"/><path d=\"m14 9 3 3-3 3\"/></svg>","logout":"<svg width=\"18\" height=\"18\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4\"/><polyline points=\"16 17 21 12 16 7\"/><line x1=\"21\" x2=\"9\" y1=\"12\" y2=\"12\"/></svg>",
"docUpload":"<svg width=\"20\" height=\"20\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4\"/><polyline points=\"17 8 12 3 7 8\"/><line x1=\"12\" x2=\"12\" y1=\"3\" y2=\"15\"/></svg>",
"docTrash":"<svg width=\"16\" height=\"16\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M3 6h18\"/><path d=\"M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2\"/><line x1=\"10\" x2=\"10\" y1=\"11\" y2=\"17\"/><line x1=\"14\" x2=\"14\" y1=\"11\" y2=\"17\"/></svg>",
"docCheck":"<svg width=\"18\" height=\"18\" viewBox=\"0 0 24 24\" fill=\"#286c55\"><circle cx=\"12\" cy=\"12\" r=\"10\"/><path d=\"m8.5 12.5 2.5 2.5 5-5\" stroke=\"#fff\" stroke-width=\"2\" fill=\"none\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/></svg>",
"docRetry":"<svg width=\"14\" height=\"14\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8\"/><path d=\"M21 3v5h-5\"/><path d=\"M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16\"/><path d=\"M3 21v-5h5\"/></svg>"};

let docUploadsLoanId=null,docUploadSeq=0;
const docUploads=new Map();
function docUploadItemHtml(item){
  const state=item.state,pct=item.state==='failed'?100:(item.percent||0);
  const topRight=state==='success'?`<span class="doc-upload-badge" aria-hidden="true">${ICONS.docCheck}</span>`:`<button type="button" class="doc-upload-remove" data-upload-id="${item.id}" aria-label="Remove ${esc(item.file.name)}">${ICONS.docTrash}</button>`;
  const bottomRight=state==='failed'?`<button type="button" class="doc-upload-retry" data-upload-id="${item.id}">Try again ${ICONS.docRetry}</button>`:`<span class="doc-upload-percent">${pct}%</span>`;
  const status=state==='progress'?humanSize(item.file.size):state==='success'?'Upload successful!':'Upload failed! Please try again.';
  return `<div class="doc-upload-item doc-upload-${state}" data-upload-id="${item.id}"><div class="doc-upload-icon">${ICONS.docUpload}</div><div class="doc-upload-main"><div class="doc-upload-top"><span class="doc-upload-filename">${esc(item.file.name)}</span>${topRight}</div><div class="doc-upload-bar"><div class="doc-upload-bar-fill" style="width:${pct}%"></div></div><div class="doc-upload-bottom"><span class="doc-upload-status">${esc(status)}</span>${bottomRight}</div></div></div>`;
}
function renderDocUploadList(loanId){
  if(docUploadsLoanId!==loanId)return;
  const list=document.querySelector('#docUploadList');if(!list)return;
  list.innerHTML=[...docUploads.values()].reverse().map(docUploadItemHtml).join('');
  list.querySelectorAll('.doc-upload-remove').forEach(btn=>btn.onclick=()=>{const it=docUploads.get(btn.dataset.uploadId);if(it?.xhr)it.xhr.abort();docUploads.delete(btn.dataset.uploadId);renderDocUploadList(loanId);});
  list.querySelectorAll('.doc-upload-retry').forEach(btn=>btn.onclick=()=>startDocUpload(loanId,docUploads.get(btn.dataset.uploadId)));
}
function updateDocUploadBar(item){
  const row=document.querySelector(`[data-upload-id="${item.id}"]`);if(!row)return;
  const fill=row.querySelector('.doc-upload-bar-fill'),pctEl=row.querySelector('.doc-upload-percent');
  if(fill)fill.style.width=item.percent+'%';
  if(pctEl)pctEl.textContent=item.percent+'%';
}
function startDocUpload(loanId,item){
  return new Promise(resolve=>{
    item.state='progress';item.percent=0;
    renderDocUploadList(loanId);
    const fd=new FormData();fd.append('file',item.file);fd.append('category',document.querySelector('#documentCategory')?.value||'OTHER');
    const xhr=new XMLHttpRequest();item.xhr=xhr;
    xhr.open('POST','/api/accounts/'+loanId+'/documents');
    if(state.me?.csrf){xhr.setRequestHeader('x-csrf-token',state.me.csrf);xhr.setRequestHeader('idempotency-key',crypto.randomUUID());}
    xhr.upload.onprogress=ev=>{if(!ev.lengthComputable)return;item.percent=Math.round(ev.loaded/ev.total*100);updateDocUploadBar(item);};
    xhr.onload=()=>{
      item.xhr=null;
      if(xhr.status>=200&&xhr.status<300){
        item.state='success';item.percent=100;renderDocUploadList(loanId);apiCache.clear();
        setTimeout(()=>{docUploads.delete(item.id);renderDocUploadList(loanId);refreshDocumentsTable(loanId);},1100);
      }else{item.state='failed';renderDocUploadList(loanId);}
      resolve();
    };
    xhr.onerror=()=>{item.xhr=null;item.state='failed';renderDocUploadList(loanId);resolve();};
    xhr.onabort=()=>resolve();
    xhr.send(fd);
  });
}
async function queueDocUploads(loanId,files){
  const items=[...files].map(file=>{const uid=String(++docUploadSeq);const item={id:uid,file,state:'progress',percent:0,xhr:null};docUploads.set(uid,item);return item;});
  renderDocUploadList(loanId);
  for(const item of items)if(docUploads.has(item.id))await startDocUpload(loanId,item);
}
async function refreshDocumentsTable(loanId){
  try{
    apiCache.delete('/accounts/'+loanId+'/documents');
    const docs=await api('/accounts/'+loanId+'/documents');
    if(docUploadsLoanId!==loanId)return;
    const wrap=document.querySelector('.loan-detail-documents .table-wrap');
    if(wrap){wrap.innerHTML=documentsTable(docs);wireDocumentActionButtons(loanId);}
  }catch{}
}
function wireDocumentActionButtons(loanId){
  document.querySelectorAll('.doc-preview,.doc-download').forEach(btn=>btn.onclick=async()=>{const mode=btn.classList.contains('doc-download')?'download':'preview';try{const {url}=await api(`/accounts/${loanId}/documents/${btn.dataset.id}/url?mode=${mode}`);window.open(url,'_blank','noopener');}catch(err){alert(err.message);}});
  document.querySelectorAll('.doc-delete').forEach(btn=>btn.onclick=async()=>{if(!confirm('Delete this document? This cannot be undone.'))return;try{await api(`/accounts/${loanId}/documents/${btn.dataset.id}`,{method:'DELETE'});await refreshDocumentsTable(loanId);}catch(err){alert(err.message);}});
}
function shell(active, content, title = 'Workspace') {
  const canSeePage = page => state.me.role === 'ADMIN' || (state.me.allowedPages || []).includes(page);
  const links = [
    ['business', ICONS.dashboard, 'Dashboard', 'business_dashboard'],
    ['cheques/today', ICONS.today, 'Cheque Schedule', 'cheques'],
    ['cheques/yesterday', ICONS.yesterday, "Yesterday's Cheques", 'cheques'],
    ['loans', ICONS.loans, 'All Loans', 'loans'],
    ['new', '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="3" y="3" width="18" height="18" rx="3"/><path d="M12 7v10M7 12h10"/></svg>', 'Add Loan', 'loans'],
    ['parties', ICONS.parties, 'Borrowers & Partners', 'parties']
  ];
  const isLinkActive = key => {
    if (key === 'business') return active === 'business' || active === 'personal';
    if (key === 'loans') return active === 'loans';
    if (key === 'new') return active === 'new';
    return active === key;
  };
  const navLink=([key,icon,label])=>`<a href="#/${key}" title="${label}" class="${isLinkActive(key)?'active':''}"><span class="icon" aria-hidden="true">${icon}</span><span class="nav-label">${label}</span></a>`;
  const mainLinks=links.slice(0,5).filter(l=>canSeePage(l[3]));
  const managementItems=[canSeePage('parties')?navLink(links[5]):'',canSeePage('cash')?`<a href="#/personal?section=cash" title="Cash Activity" class="${active==='cash'?'active':''}"><span class="icon" aria-hidden="true"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="5" width="19" height="14" rx="2"/><path d="M17 12h4M5 9h8"/></svg></span><span class="nav-label">Cash Activity</span></a>`:'',state.me.role==='ADMIN'?`<a href="#/admin/employees" title="Employees" class="${active==='admin-employees'?'active':''}"><span class="icon" aria-hidden="true">${ICONS.parties}</span><span class="nav-label">Employees</span></a>`:''].filter(Boolean).join('');
  const navHtml=`<div class="nav-title">Main</div>${mainLinks.map(navLink).join('')}${managementItems?`<div class="nav-title management-title">Management</div>${managementItems}`:''}`;

  app.innerHTML = `<div class="shell ${localStorage.getItem('sidebarCollapsed') === '1' ? 'sidebar-collapsed' : ''}"><div class="sidebar-scrim" id="sidebarScrim" tabindex="-1"></div><aside class="sidebar" id="sidebar" aria-label="Main Navigation"><a href="#/business" class="brand" title="Ayyappan Finance"><div class="brand-mark">AF</div><div class="brand-copy"><strong>Ayyappan Finance</strong><small>PRIVATE WORKSPACE</small></div></a><div class="side-navigation"><nav class="nav" aria-label="Primary navigation">${navHtml}</nav></div><div class="side-bottom"><div class="side-account" title="${esc(state.me.username)}"><span class="avatar">${esc(state.me.username.slice(0,1).toUpperCase())}</span><span class="account-name">${esc(state.me.username)}</span></div><button id="collapseSidebar" class="collapse-sidebar-btn" type="button" aria-label="Collapse sidebar" aria-expanded="true" title="Collapse sidebar (Ctrl+B)"><span class="collapse-icon-wrap" aria-hidden="true"><span class="icon collapse-icon-open">${ICONS.collapseOpen}</span><span class="icon collapse-icon-closed">${ICONS.collapseClosed}</span></span><span class="collapse-label">Collapse</span><kbd class="collapse-kbd" aria-hidden="true">Ctrl+B</kbd></button><button id="logout" type="button" title="Sign out" aria-label="Sign out"><span class="icon" aria-hidden="true">${ICONS.logout}</span><span class="logout-label">Sign out</span></button></div></aside><div class="main"><header class="topbar"><div class="route-progress" id="routeProgress" aria-hidden="true"></div><button id="menuToggle" type="button" aria-label="Open navigation" aria-expanded="false">${ICONS.menu}</button><span class="location">${esc(title)}</span><div class="top-actions"><button id="notifBell" class="notif-bell" aria-label="Notifications" type="button"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg><span class="notif-badge hide" id="notifBadge" aria-live="polite">0</span></button><span class="mini muted">${esc(state.me.username)}</span><span class="avatar">${esc(state.me.username.slice(0,1).toUpperCase())}</span></div></header><main class="content content-animating">${content}<div class="footer-note">All amounts in INR · Dates use Asia/Kolkata · Expected profit is not received profit</div></main></div></div>`;

  const root = document.querySelector('.shell'), menu = document.querySelector('#menuToggle'), scrim = document.querySelector('#sidebarScrim');
  const closeSidebar = () => { if (root) root.classList.remove('sidebar-open'); if (menu) menu.setAttribute('aria-expanded', 'false'); };
  if (menu) { menu.onclick = () => { const open = root.classList.toggle('sidebar-open'); menu.setAttribute('aria-expanded', String(open)); }; }
  if (scrim) scrim.onclick = closeSidebar;
  document.querySelectorAll('.nav a').forEach(a => {
    a.onclick = closeSidebar;
    const h = a.getAttribute ? a.getAttribute('href') : a.href;
    const trigger = () => {
      if (h === '#/business') prefetch('/dashboard/business');
      else if (h === '#/cheques/today') prefetch('/cheques?view=today&date='+addDays(localDate(),1));
      else if (h === '#/cheques/yesterday') { prefetch('/cheques?view=yesterday'); prefetch('/cheques?view=older'); }
      else if (h === '#/loans') prefetch('/accounts');
      else if (h === '#/personal?section=cash') prefetch('/cash');
      else if (h === '#/parties') prefetch('/parties');
    };
    if (a.addEventListener) a.addEventListener('mouseenter', trigger);
    else a.onmouseenter = trigger;
  });
  const collapse = document.querySelector('#collapseSidebar');
  const updateCollapseAttrs = () => {
    if (!collapse || !root) return;
    const isCol = root.classList.contains('sidebar-collapsed');
    collapse.setAttribute('aria-expanded', String(!isCol));
    collapse.setAttribute('title', isCol ? 'Expand sidebar (Ctrl+B)' : 'Collapse sidebar (Ctrl+B)');
    collapse.setAttribute('aria-label', isCol ? 'Expand sidebar' : 'Collapse sidebar');
  };
  if (collapse) {
    collapse.onclick = () => {
      root.classList.toggle('sidebar-collapsed');
      const isCol = root.classList.contains('sidebar-collapsed');
      localStorage.setItem('sidebarCollapsed', isCol ? '1' : '0');
      updateCollapseAttrs();
    };
    updateCollapseAttrs();
  }
  if (typeof window !== 'undefined' && window.addEventListener && !window._sidebarShortcutAttached) {
    window._sidebarShortcutAttached = true;
    window.addEventListener('keydown', (ev) => {
      const tag = (ev.target && ev.target.tagName) ? ev.target.tagName.toLowerCase() : '';
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || (ev.target && ev.target.isContentEditable)) return;
      if ((ev.ctrlKey || ev.metaKey) && (ev.key.toLowerCase() === 'b' || ev.key === '\\')) {
        ev.preventDefault();
        const btn = document.querySelector('#collapseSidebar');
        if (btn) btn.click();
      }
    });
  }
  const logout = document.querySelector('#logout');
  if (logout) { logout.onclick = async () => { await post('/logout', {}); state.me = null; location.hash = ''; await init(); }; }
  loadNotifCount().catch(()=>{}); // a user without the notifications page gets a 403 here; the bell just stays at 0 instead of an unhandled rejection
}
async function loadNotifCount(){const data=await api('/notifications');const badge=document.querySelector('#notifBadge');const bell=document.querySelector('#notifBell');if(!badge)return;const count=data.unread_count||0;badge.textContent=String(count);if(count>0){badge.classList.remove('hide');}else{badge.classList.add('hide');}state.notifications=data.items||[];if(bell&&!bell._notifWired){bell._notifWired=true;bell.onclick=()=>openReminderModal(true);}}
async function openReminderModal(fromBell=false){const existing=document.querySelector('#reminderModalOverlay');if(existing)existing.remove();const data=await api('/bounce-reminders');const overlay=document.createElement('div');overlay.id='reminderModalOverlay';overlay.className='reminder-overlay';const itemsHtml=data.pending.length===0?`<div class="reminder-empty">No pending bounce reminders.</div>`:data.pending.map(r=>`<div class="reminder-item" data-id="${esc(r.id)}"><strong>${esc(r.borrower_name)}</strong><div class="reminder-meta"><span>Cheque: ${fmt(Number(r.amount_paise))}</span><span>Bounced: ${shortDate(r.bounce_date)}</span></div><div class="reminder-msg">Collect bounce fine from borrower.</div><button class="reminder-collect-btn" type="button">Fine Collected</button></div>`).join('');overlay.innerHTML=`<div class="reminder-modal"><div class="reminder-modal-head"><h2>Bounce Reminders</h2><button class="reminder-close" type="button" aria-label="Close">×</button></div>${itemsHtml}</div>`;document.body.appendChild(overlay);overlay.querySelector('.reminder-close').onclick=()=>overlay.remove();overlay.onclick=e=>{if(e.target===overlay)overlay.remove();};overlay.querySelectorAll('.reminder-collect-btn').forEach(btn=>{btn.onclick=async()=>{const item=btn.closest('.reminder-item');const id=item&&item.getAttribute('data-id');if(!id)return;btn.disabled=true;try{await api('/bounce-reminders/'+id+'/collect',{method:'PATCH'});item.remove();await loadNotifCount();}catch(e){btn.disabled=false;alert(e.message||String(e));}}; });}
function heading(eyebrow,title,sub,action=''){return `<div class="heading"><div><div class="eyebrow">${eyebrow}</div><h1>${title}</h1><p>${sub}</p></div>${action}</div>`;}
function dashboardToggle(active){return `<div class="dashboard-switch" role="group" aria-label="Dashboard view"><a href="#/business" class="${active==='business'?'selected':''}" aria-current="${active==='business'?'page':'false'}">Business</a><a href="#/personal" class="${active==='personal'?'selected':''}" aria-current="${active==='personal'?'page':'false'}">Personal Finance</a></div>`;}
function metric(label,value,note='',highlight=false,raw=''){return `<div class="metric-card ${highlight?'highlight':''}"><div class="label">${label}</div><div class="value money" ${raw?`title="${esc(raw)}"`:''}>${value}</div><div class="note">${note}</div></div>`;}
const GOOGLE_CLIENT_ID=document.querySelector('meta[name="google-client-id"]')?.getAttribute('content')||'';
function loginPage(setup){
  const formArea=setup?`<form class="login-card" id="auth-form"><div class="eyebrow">FIRST-TIME SETUP</div><h2>Create your private login</h2><p class="sub">Choose an administrator username and a password of at least 12 characters.</p>${field('username','Username','text','', 'autocomplete="username" required')}${field('password','Password','password','','autocomplete="new-password" required minlength="12"')}<button class="button" type="submit">Create workspace →</button><p class="form-error" role="alert"></p></form>`:`<div class="login-card" id="google-auth-card"><div class="eyebrow">WELCOME BACK</div><h2>Sign in to your workspace</h2><p class="sub">Your loan records and personal investment details are protected.</p><div id="googleSignInButton"></div><p class="form-error" role="alert"></p><button type="button" id="togglePasswordLogin" style="margin-top:14px;background:none;border:none;color:inherit;opacity:0.65;text-decoration:underline;cursor:pointer;font-size:13px;padding:0">Sign in with password instead</button><form class="login-card-password hide" id="password-auth-form" style="margin-top:14px">${field('loginUsername','Username')}${field('loginPassword','Password','password')}<button class="button" type="submit">Sign in →</button><p class="form-error" role="alert"></p></form></div>`;
  app.innerHTML=`<div class="login-shell"><div class="login-hero"><div class="brand-mark">AF</div><div><div class="eyebrow" style="color:#b8dbbf">PRIVATE FINANCE WORKSPACE</div><h1>Clarity for every loan, collection, and investment.</h1><p>Track the full managed account and your own capital in one careful ledger.</p></div><div class="mini" style="color:#a9c8b3">Ayyappan Finance · Local edition</div></div><div class="login-form-area">${formArea}</div></div>`;
  if(setup){
    document.querySelector('#auth-form').onsubmit=async ev=>{ev.preventDefault();const f=ev.currentTarget;try{await post('/setup',{username:f.username.value,password:f.password.value});await post('/login',{username:f.username.value,password:f.password.value});await init();}catch(err){error(f,err);}};
  }else{
    const box=document.querySelector('#google-auth-card .form-error');
    const tryGoogle=(attempt=0)=>{
      const buttonEl=document.querySelector('#googleSignInButton');
      if(!buttonEl)return; // the login page is already gone - e.g. the password fallback signed the user in before Google's script finished loading - nothing left to render into
      if(window.google?.accounts?.id&&GOOGLE_CLIENT_ID){
        window.google.accounts.id.initialize({client_id:GOOGLE_CLIENT_ID,callback:async response=>{try{await post('/auth/google',{idToken:response.credential});await init();}catch(err){if(box)box.textContent=err.message||String(err);}}});
        window.google.accounts.id.renderButton(buttonEl,{theme:'outline',size:'large',width:320});
      }else if(attempt<20){
        // shortcut: poll every 250ms (~5s) for Google's async GSI script, which usually hasn't loaded yet on a cold cache right after the /api/me round trip; upgrade to a script 'load' listener if 5s proves too short in practice
        setTimeout(()=>tryGoogle(attempt+1),250);
      }else if(box)box.textContent='Google sign-in is unavailable right now.';
    };
    tryGoogle();
    const toggleBtn=document.querySelector('#togglePasswordLogin'),passwordForm=document.querySelector('#password-auth-form');
    if(toggleBtn&&passwordForm)toggleBtn.onclick=()=>passwordForm.classList.toggle('hide');
    if(passwordForm)passwordForm.onsubmit=async ev=>{ev.preventDefault();const f=ev.currentTarget;try{await post('/login',{username:f.loginUsername.value,password:f.loginPassword.value});await init();}catch(err){error(f,err);}};
  }
}
async function loadParties(){state.parties=await api('/parties');}
function options(parties,selected='',placeholder='Select a person or company'){return `<option value="">${placeholder}</option>`+parties.map(p=>`<option value="${p.id}" ${p.id===selected?'selected':''}>${esc(p.name)}</option>`).join('');}
function isBorrower(p){return /BORROWER/i.test(p.roles||'')||(p.kind==='ORGANIZATION'&&!/INVESTOR|MANAGER|OWNER/i.test(p.roles||''));}
function borrowerSelectOptions(parties,selectedId=''){
  return options(parties.filter(p=>isBorrower(p)&&(p.active||p.id===selectedId)),selectedId,'Select borrower');
}
function borrowerName(item){return item.borrower_name||item.organization_name||item.borrower_person_name||'';}
function collectContactRows(rows){const trimmed=rows.map(r=>({label:(r.label||'').trim(),phoneNumber:(r.phoneNumber||'').trim(),isPrimary:!!r.isPrimary}));return trimmed.filter(r=>{if(!r.label&&!r.phoneNumber)return false;if(!r.label||!r.phoneNumber)throw new Error('Each phone number needs both a label and a number.');return true;});}
function loanTone(a){return a.status==='COMPLETED'||a.status==='ACTIVE'&&a.face_paise>0&&a.collected_paise>=a.face_paise?'closed':Number(a.missed_count)>0||a.status==='DEFAULTED'?'missed':'active';}
function shortDate(v){const [y,m,d]=(v||'').split('-');return d&&m&&y?Number(d)+' '+['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'][Number(m)-1]+' '+y.slice(-2):v;}
function partyDisplay(item){
  const name=borrowerName(item);
  return name?`<div class="party-primary"><strong>${esc(name)}</strong></div>`:item.type==='EXTERNAL'?`<div class="party-primary"><strong>Through ${esc(item.manager_name||'external manager')}</strong></div>`:'Borrower not set';
}
function chequeCard(title,group,href,note,highlight=false){return `<a class="metric-card cheque-metric ${highlight?'highlight':''}" href="${href}"><div class="label">${esc(title)}</div><div class="value">${group.count}</div><div class="cheque-amount" title="${fmt(group.amount)}">${fmtCompact(group.amount)}</div><div class="note">${esc(note)}</div><span class="cheque-card-arrow" aria-hidden="true">↗</span></a>`;}
function cashActivity(cash){return `<section class="card cash-activity" id="cashActivity"><div class="card-head"><h2>Cash activity</h2><div class="inline"><select id="cashView" aria-label="Cash view"><option value="personal">Ayyappan’s cash</option><option value="managed">Managed cash</option></select><input id="cashSearch" type="search" placeholder="Search activity" aria-label="Search cash activity"></div></div><div class="table-wrap"><table class="table"><thead><tr><th>Date</th><th>Source</th><th>Type</th><th>Money in</th><th>Money out</th><th>Balance</th></tr></thead><tbody id="cashRows"></tbody></table></div></section>`;}
function bindCashActivity(cash){const view=document.querySelector('#cashView'),search=document.querySelector('#cashSearch'),body=document.querySelector('#cashRows');if(!view||!search||!body)return;const draw=()=>{const term=search.value.toLocaleLowerCase();body.innerHTML=cash.activity.filter(row=>!term||`${row.description} ${row.kind} ${row.effective_date}`.toLocaleLowerCase().includes(term)).map(row=>{const amount=view.value==='managed'?row.managed_in_paise-row.managed_out_paise:row.personal_delta;const balance=view.value==='managed'?row.managed_balance:row.personal_balance;return `<tr><td>${esc(shortDate(row.effective_date))}</td><td>${esc(row.description)}</td><td>${esc(row.kind.replaceAll('_',' ').toLowerCase())}</td><td class="money">${amount>0?fmt(amount):'—'}</td><td class="money">${amount<0?fmt(-amount):'—'}</td><td class="money">${fmt(balance)}</td></tr>`;}).join('')||'<tr><td colspan="6">No cash activity found.</td></tr>';};view.onchange=draw;search.oninput=draw;draw();}
function dashboardMonth(value){const [year,month]=value.split('-');return `${['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'][Number(month)-1]} ${year.slice(-2)}`;}
function dashboardPartnerColor(row){if(row.partyId===state.me.ownerPartyId)return '#286c55';if(/ganesh/i.test(row.name))return '#b3d751';if(/subbu/i.test(row.name))return '#b7a5c8';const colors=['#5175b3','#52aa9b','#d5a36b','#77928c'];let hash=0;for(const char of row.partyId)hash=(hash*31+char.charCodeAt(0))>>>0;return colors[hash%colors.length];}
function dashboardBarChart(rows,key,max,label){return `<div class="business-chart-plot" role="img" aria-label="${esc(label)}"><div class="business-chart-y" aria-hidden="true"><span>${max}</span><span>${Math.ceil(max/2)}</span><span>0</span></div>${rows.map(row=>`<div class="business-chart-column" data-tip-month="${esc(dashboardMonth(row.month))}" data-tip-v1="${row.count} ${row.count===1?'loan':'loans'}" data-tip-c1="#286c55" data-tip-v2="${esc(fmtCompact(row.net))} invested" data-tip-c2="#17a86a" data-tip-v3="${esc(fmtCompact(row.profit))} profit" data-tip-c3="#9bbf54"><div class="business-chart-track"><span class="business-chart-bar" style="height:${row[key]>0?Math.max(5,row[key]/max*100):0}%"></span></div><span class="business-chart-label">${esc(dashboardMonth(row.month))}</span></div>`).join('')}</div>`;}
function dashboardLineChart(rows,series,max,label){if(!rows.length)return '<div class="business-empty">No chart data.</div>';const width=720,left=36,right=696,top=18,bottom=156,x=index=>rows.length===1?(left+right)/2:left+(right-left)*index/(rows.length-1),y=value=>bottom-(bottom-top)*value/max;return `<div class="business-line-wrap"><svg viewBox="0 0 ${width} 178" role="img" aria-label="${esc(label)}" preserveAspectRatio="none"><path d="M${left} ${bottom}H${right}M${left} ${(top+bottom)/2}H${right}M${left} ${top}H${right}" class="business-line-grid"/><text x="3" y="${top+4}" class="business-line-y">${series[0].currency?fmtCompact(max):max}</text><text x="3" y="${bottom+4}" class="business-line-y">0</text>${series.map(item=>`<polyline fill="none" stroke="${item.color}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" points="${rows.map((row,index)=>`${x(index)},${y(row[item.key])}`).join(' ')}"/>${rows.map((row,index)=>`<circle cx="${x(index)}" cy="${y(row[item.key])}" r="4.5" fill="${item.color}" data-tip-month="${esc(dashboardMonth(row.month))}" data-tip-v1="${item.currency?esc(fmtCompact(row[item.key])):row[item.key]} ${esc(item.label)}" data-tip-c1="${item.color}"/>`).join('')}`).join('')}</svg><div class="business-line-labels">${rows.map(row=>`<span>${esc(dashboardMonth(row.month))}</span>`).join('')}</div></div>`;}
function dashboardChartSwitch(name){return `<div class="business-chart-switch" role="group" aria-label="${name} chart style"><button type="button" data-chart-mode="bar" aria-pressed="true">Bar</button><button type="button" data-chart-mode="line" aria-pressed="false">Line</button></div>`;}
async function renderBusiness(params=new URLSearchParams()){
  const period=params.get('period')||'current',start=params.get('start'),end=params.get('end');
  const query=new URLSearchParams({period});if(period==='custom'&&start&&end){query.set('start',start);query.set('end',end);}
  // business_dashboard also renders cash and bounce-reminder (notifications) widgets; an employee
  // granted only business_dashboard degrades to empty/not-started data here instead of crashing.
  const [ops,cash,d,fc]=await Promise.all([api('/dashboard/business'),api('/cash').catch(()=>({started:false,managed:0,personal:0,partnerHeld:0,activity:[]})),api('/dashboard/business/analytics?'+query.toString()),api('/dashboard/collections-forecast')]);
  const reminders=await api('/bounce-reminders').catch(()=>({pending:[],pending_count:0}));
  const maxLoans=Math.max(1,...d.monthly.map(row=>row.count)),maxForecast=Math.max(1,...d.forecast.map(row=>Math.max(row.scheduled,row.realized)));
  let offset=0;const segments=d.totals.net?d.partners.map(row=>{const from=offset;offset+=row.share;return `${dashboardPartnerColor(row)} ${from}% ${offset}%`;}).join(','):'';
  const today=localDate(),tomorrow=addDays(today,1);
  const maxColl=Math.max(1,...fc.days.map(day=>day.total));
  const collShortDate=v=>{const[,m,day]=(v||'').split('-');return day&&m?Number(day)+' '+['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'][Number(m)-1]:v;};
  const collectionsChart=`<section class="business-panel business-collections"><div class="business-panel-head"><div><h2>Upcoming Collections — Next 10 Days</h2><p>Scheduled pending installments · today through ${esc(shortDate(fc.days[9].date))}</p></div><span class="business-collections-total">Total expected <strong title="${fmt(fc.grandTotal)}">${fmtCompact(fc.grandTotal)}</strong></span></div><div class="business-chart-plot" role="img" aria-label="Expected collections next 10 days"><div class="business-chart-y" aria-hidden="true"><span>${fmtCompact(maxColl)}</span><span>${fmtCompact(Math.ceil(maxColl/2))}</span><span>0</span></div>${fc.days.map(day=>`<div class="business-chart-column business-coll-bar" data-date="${esc(day.date)}" data-tip-month="${esc(collShortDate(day.date))}" data-tip-v1="${esc(fmtCompact(day.total))} expected" data-tip-c1="#286c55"><div class="business-chart-track"><span class="business-chart-bar" style="height:${day.total>0?Math.max(5,day.total/maxColl*100):0}%"></span></div><span class="business-chart-label">${esc(collShortDate(day.date))}</span></div>`).join('')}</div><div id="collectionsDetail" class="business-collections-detail" hidden></div></section>`;
  const operations=[
    ['Today’s scheduled cheques',ops.metrics.today,'#/cheques/today?date='+encodeURIComponent(today),'Scheduled, deposit unconfirmed'],
    ['Yesterday’s results to verify',ops.metrics.yesterday,'#/cheques/yesterday','Bank result pending'],
    ['Bounced and unresolved',ops.metrics.followup,'#/cheques/followup',`${ops.metrics.bounced.count} bounced · ${ops.metrics.olderPending.count} older pending`],
    ['Upcoming · next 7 days',ops.metrics.upcoming,'#/cheques/upcoming','Tomorrow through '+shortDate(ops.weekEnd)]
  ];
  shell('business',`<div class="business-dashboard">
    <header class="business-header"><div><h1>Dashboard</h1>${dashboardToggle('business')}</div><div class="business-period"><label for="businessPeriod"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4M17 3v4M3 10h18"/></svg><span>Reporting period</span></label><select id="businessPeriod" aria-label="Reporting period"><option value="current" ${period==='current'?'selected':''}>Current Month</option><option value="previous" ${period==='previous'?'selected':''}>Previous Month</option><option value="last3" ${period==='last3'?'selected':''}>Last 3 Months</option><option value="last6" ${period==='last6'?'selected':''}>Last 6 Months</option><option value="year" ${period==='year'?'selected':''}>This Year</option><option value="custom" ${period==='custom'?'selected':''}>Custom Date Range</option></select><form id="businessCustomRange" class="${period==='custom'?'':'hide'}"><input type="date" name="start" aria-label="Start date" value="${esc(start||d.period.start)}" required><span>to</span><input type="date" name="end" aria-label="End date" value="${esc(end||d.period.end)}" required><button type="submit">Apply</button><span class="form-error" role="alert"></span></form></div></header>
    <p class="business-period-caption">${esc(shortDate(d.period.start))} – ${esc(shortDate(d.period.end))} · Loans agreed in this period</p>
    <section class="business-kpis" aria-label="Managed loan summary"><div class="business-kpi"><span>Loans Managed</span><strong>${d.totals.count}</strong><small>Ayyappan and joint loans</small></div><div class="business-kpi"><span>Amount Invested</span><strong title="${fmt(d.totals.net)}">${fmtCompact(d.totals.net)}</strong><small>Net cash advanced on funded loans</small></div><div class="business-kpi"><span>Expected Profit</span><strong title="${fmt(d.totals.profit)}">${fmtCompact(d.totals.profit)}</strong><small>Gross profit under loan terms</small></div></section>
    <div class="business-primary-grid"><section class="business-panel business-monthly" data-chart="monthly"><div class="business-panel-head"><div><h2>Loans by Month</h2><p>${period==='custom'?'Custom date range':'Trailing 12 months ending '+dashboardMonth(d.period.chartEnd)} · new managed loans</p></div>${dashboardChartSwitch('Loans by Month')}</div><div data-chart-view="bar">${dashboardBarChart(d.monthly,'count',maxLoans,'Managed loans agreed each month')}</div><div data-chart-view="line" class="hide">${dashboardLineChart(d.monthly,[{key:'count',color:'#286c55',label:'loans',currency:false}],maxLoans,'Managed loans agreed each month')}</div></section>
    <section class="business-panel business-cash"><div class="business-panel-head"><div><h2>Available Managed Cash</h2><p>Current balance · not filtered by reporting period</p></div><span class="business-cash-mark" aria-hidden="true">●</span></div><strong class="business-cash-value" title="${cash.started?fmt(cash.managed):''}">${cash.started?fmtCompact(cash.managed):'Not set'}</strong><div class="business-cash-split"><div><span>Ayyappan cash in pool</span><strong>${cash.started?fmtCompact(cash.managed-cash.partnerHeld):'—'}</strong></div><div><span>Partner cash held</span><strong>${cash.started?fmtCompact(cash.partnerHeld):'—'}</strong></div></div><a href="#/personal?section=cash">View cash activity <span aria-hidden="true">↗</span></a></section></div>
    <section class="business-panel business-forecast" data-chart="forecast"><div class="business-panel-head"><div><h2>Profit Forecast</h2><p>Selected loans · scheduled profit by due month, confirmed profit by receipt month</p></div>${dashboardChartSwitch('Profit Forecast')}</div><div class="business-legend"><span><i class="scheduled"></i> Scheduled</span><span><i class="confirmed"></i> Confirmed</span></div><div class="business-forecast-summary"><span>Confirmed recovery <strong>${fmtCompact(d.forecastTotals.realized)}</strong></span><span>Future scheduled <strong>${fmtCompact(d.forecastTotals.future)}</strong></span><span>Overdue, at risk <strong>${fmtCompact(d.forecastTotals.atRisk)}</strong></span></div>${d.forecast.length?`<div data-chart-view="bar" class="business-forecast-scroll"><div class="business-forecast-plot">${d.forecast.map(row=>`<div class="business-forecast-month" data-tip-month="${esc(dashboardMonth(row.month))}" data-tip-v1="${esc(fmtCompact(row.scheduled))} scheduled" data-tip-c1="#9bbf54" data-tip-v2="${esc(fmtCompact(row.realized))} confirmed" data-tip-c2="#286c55"${row.atRisk?' data-tip-v3="'+esc(fmtCompact(row.atRisk))+' overdue" data-tip-c3="#c0392b"':''}><div class="business-forecast-bars"><span class="scheduled" style="height:${row.scheduled?Math.max(4,row.scheduled/maxForecast*100):0}%"></span><span class="confirmed" style="height:${row.realized?Math.max(4,row.realized/maxForecast*100):0}%"></span></div><small>${esc(dashboardMonth(row.month))}</small></div>`).join('')}</div></div><div data-chart-view="line" class="hide">${dashboardLineChart(d.forecast,[{key:'scheduled',color:'#9bbf54',label:'scheduled profit',currency:true},{key:'realized',color:'#286c55',label:'confirmed profit',currency:true}],maxForecast,'Scheduled and confirmed profit by month')}</div>`:'<div class="business-empty">No repayment schedule for loans in this period.</div>'}<p class="business-forecast-note">Scheduled amounts are estimates. Only confirmed receipts count as recovered profit; overdue unpaid amounts remain at risk.</p></section>
    <div class="business-capital-grid"><section class="business-panel business-contribution"><div class="business-panel-head"><div><h2>Capital Contribution</h2><p>Actual net cash invested in selected managed loans</p></div></div><div class="business-donut-layout"><div class="business-donut" style="background:${segments?`conic-gradient(${segments})`:'#edf0ec'}"><div><small>Total invested</small><strong>${fmtCompact(d.totals.net)}</strong></div></div><div class="business-contributor-list">${d.partners.length?d.partners.map(row=>`<div><i style="background:${dashboardPartnerColor(row)}"></i><span>${esc(row.name)}</span><strong>${row.share.toFixed(1)}%</strong></div>`).join(''):'<p>No contributors in this period.</p>'}</div></div></section><section class="business-panel business-partners"><div class="business-panel-head"><div><h2>Partner Breakdown</h2><p>${esc(d.period.label)} · contribution and expected profit</p></div></div><div class="table-wrap"><table class="business-partner-table"><thead><tr><th>Partner</th><th>Loans</th><th>Invested</th><th>Expected profit</th><th>Share</th></tr></thead><tbody>${d.partners.length?d.partners.map(row=>`<tr><td><span class="business-partner-avatar" style="--partner:${dashboardPartnerColor(row)}">${esc(row.name.slice(0,1).toUpperCase())}</span>${esc(row.name)}</td><td>${row.loans}</td><td title="${fmt(row.net)}">${fmtCompact(row.net)}</td><td title="${fmt(row.profit)}">${fmtCompact(row.profit)}</td><td><div class="business-share"><span style="width:${row.share}%;background:${dashboardPartnerColor(row)}"></span></div><small>${row.share.toFixed(1)}%</small></td></tr>`).join(''):'<tr><td colspan="5">No managed loans in this period.</td></tr>'}</tbody></table></div></section></div>
    ${collectionsChart}
    <section class="business-panel business-operations"><div class="business-panel-head"><div><h2>Cheque Operations</h2><p>Live worklists · independent of the reporting period</p></div><a class="business-tomorrow" href="/api/cheques/today.pdf?date=${encodeURIComponent(tomorrow)}">Download tomorrow’s PDF ↗</a>${reminders.pending_count>0?`<button type="button" class="business-bounce-btn" id="bounceRemindersBtn">Bounce Reminders (${reminders.pending_count})</button>`:''}</div><div class="business-operation-grid">${operations.map(([title,group,href,note])=>`<a href="${href}" class="business-operation"><div><strong>${esc(title)}</strong><small>${esc(note)}</small></div><div><b>${group.count}</b><span title="${fmt(group.amount)}">${fmtCompact(group.amount)}</span></div><span class="business-operation-arrow" aria-hidden="true">↗</span></a>`).join('')}</div><div class="business-older"><span>${ops.metrics.olderPending.count} older cheques still awaiting bank results</span><a href="#/cheques/older">Review older pending ↗</a><a href="#/cheques/today?date=${encodeURIComponent(tomorrow)}">Tomorrow's schedule ↗</a></div></section>
  </div>`,'Dashboard');
  const bounceBtn=document.querySelector('#bounceRemindersBtn');if(bounceBtn)bounceBtn.onclick=()=>openReminderModal(false);
  const select=document.querySelector('#businessPeriod'),custom=document.querySelector('#businessCustomRange');
  document.querySelectorAll('.business-dashboard [data-chart]').forEach(panel=>panel.querySelectorAll('[data-chart-mode]').forEach(button=>button.onclick=()=>{const mode=button.dataset.chartMode;panel.querySelectorAll('[data-chart-view]').forEach(view=>view.classList.toggle('hide',view.dataset.chartView!==mode));panel.querySelectorAll('[data-chart-mode]').forEach(choice=>choice.setAttribute('aria-pressed',String(choice===button)));}));
  bindChartTip(document.querySelector('.business-dashboard'));;
  let collDetailOpen=null;
  document.querySelectorAll('.business-coll-bar').forEach(bar=>bar.onclick=async()=>{const d=bar.dataset.date,panel=document.querySelector('#collectionsDetail');if(!panel)return;if(collDetailOpen===d){panel.hidden=true;collDetailOpen=null;return;}collDetailOpen=d;panel.hidden=false;panel.innerHTML='<span class="muted">Loading…</span>';try{const detail=await api('/dashboard/collections-forecast/'+d);if(collDetailOpen!==d)return;panel.innerHTML=detail.rows.length?`<strong>${esc(shortDate(d))}</strong><div class="business-coll-rows">${detail.rows.map(r=>`<div><a href="#/loans/${esc(r.account_id)}" class="text-link">${esc(r.borrower_name||r.reference)}</a><small>${esc(r.reference)}</small></div><div class="money">${fmt(r.amount_paise)}</div>`).join('')}</div>`:`<span class="muted">${esc(shortDate(d))} — no scheduled installments.</span>`;bar.setAttribute('aria-pressed','true');}catch(e){panel.innerHTML=`<span class="muted">${esc(e.message)}</span>`;}});
  select.onchange=()=>{if(select.value==='custom'){custom.classList.remove('hide');custom.querySelector('input[name="start"]')?.focus();}else location.hash='#/business?period='+encodeURIComponent(select.value);};
  custom.onsubmit=event=>{event.preventDefault();const from=custom.elements.namedItem('start').value,to=custom.elements.namedItem('end').value;if(from>to){custom.querySelector('.form-error').textContent='Start date must be before end date.';return;}location.hash='#/business?period=custom&start='+encodeURIComponent(from)+'&end='+encodeURIComponent(to);};
}
async function renderCheques(view,selectedDate,rangeEnd){
  const targetDate=selectedDate||(view==='today'?addDays(localDate(),1):view==='yesterday'?addDays(localDate(),-1):localDate());
  const query=new URLSearchParams({view});if(selectedDate||view==='today')query.set('date',targetDate);if(view==='today'&&rangeEnd)query.set('to',rangeEnd);
  const [report,older]=await Promise.all([
    api('/cheques?'+query.toString()),
    view==='yesterday'?api('/cheques?'+new URLSearchParams({view:'older',date:targetDate}).toString()):Promise.resolve(null)
  ]);
  const titles={today:'Cheque Schedule',yesterday:"Yesterday's cheques",older:'Older Pending Results',followup:'Bounced / Unresolved Cheques',upcoming:'Upcoming Cheques — Next 7 Days'};
  const title=titles[view]||'Cheques',canResolve=['yesterday','older','followup'].includes(view);
  const action=view==='today'?`<a class="button" href="/api/cheques/today.pdf?date=${encodeURIComponent(report.date)}">Download PDF</a>`:'';
  const dateField=['today','yesterday'].includes(view)?`<div class="field cheque-date-field"><label for="chequeDate">Scheduled date</label><input id="chequeDate" type="date" value="${esc(report.date)}"></div>`:'';
  const rows=report.rows.map(c=>{
    const partyCell = `<div><strong>${esc(borrowerName(c)||'Borrower')}</strong></div>`;
    return `<tr><td>${partyCell}<div class="muted mini"><a class="text-link" href="#/loans/${c.account_id}">${esc(c.reference)}</a></div></td><td class="money">${fmt(c.amount_paise)}</td>${view==='today'?'':`${view==='yesterday'?'':`<td>${esc(shortDate(c.scheduled_date))}</td>`}<td>${pill(c.status==='PENDING'?'Awaiting result':c.status==='PASSED'?'Passed':'Bounced',c.status==='BOUNCED'?'red':c.status==='PENDING'?'amber':'')}</td><td>${c.status==='PENDING'&&canResolve?`<div class="result-actions"><button class="button small cheque-result" data-id="${esc(c.id)}" data-status="PASSED">Passed</button><button class="button small secondary cheque-result" data-id="${esc(c.id)}" data-status="BOUNCED">Bounced</button></div>`:'—'}</td>`}</tr>`;
  }).join('');
  const table=report.rows.length?`<div class="table-wrap"><table class="table cheque-table"><thead><tr><th>Borrower</th><th>Amount</th>${view==='today'?'':`${view==='yesterday'?'':'<th>Scheduled date</th>'}<th>Status</th><th>Result</th>`}</tr></thead><tbody>${rows}</tbody></table></div>`:empty(view==='today'?'No scheduled cheques for this date.':'No cheques in this view.');
  const yesterdayTable=report.rows.length?`<div class="yesterday-table-wrap"><table class="yesterday-table"><thead><tr><th>Borrower / Organisation</th><th>Cheque amount</th><th>Status</th><th>Actions</th></tr></thead><tbody>${report.rows.map(c=>`<tr class="yesterday-cheque-${c.status.toLowerCase()}"><td data-label="Borrower"><a class="yesterday-borrower-link" href="#/loans/${esc(c.account_id)}"><strong>${esc(borrowerName(c)||'Borrower')}</strong></a></td><td data-label="Amount" class="money">${fmt(c.amount_paise)}</td><td data-label="Status"><span class="yesterday-status yesterday-status-${c.status.toLowerCase()}">${c.status==='PENDING'?'Awaiting result':c.status==='PASSED'?'Passed':'Bounced'}</span></td><td data-label="Actions">${c.status==='PENDING'?`<div class="result-actions"><button class="cheque-result" data-id="${esc(c.id)}" data-status="PASSED">Passed</button><button class="cheque-result" data-id="${esc(c.id)}" data-status="BOUNCED">Bounced</button></div>`:`<span class="result-done">Result confirmed</span>`}</td></tr>`).join('')}</tbody></table></div>`:empty('No cheques for this date.');
  const subtitle=view==='today'?'Scheduled deposit worklist. Deposit status is not recorded here; bank results are confirmed separately.':view==='yesterday'?'Confirm Passed or Bounced only after the bank result is known.':view==='upcoming'?`Scheduled tomorrow through ${esc(report.weekEnd)}.`:'Pending and bounced items remain visible until resolved.';
  const chequeCompact=paise=>{const rupees=Number(paise)/100;if(rupees>=10000000)return '₹'+(rupees/10000000).toFixed(2)+'Cr';if(rupees>=100000)return '₹'+(rupees/100000).toFixed(2)+'L';return fmt(paise);};
const yesterdayContent=view==='yesterday'?`<div class="yesterday-page"><header class="yesterday-heading"><h1>Yesterday's Cheques</h1><p>Review and confirm cheque results.</p></header><section class="yesterday-overview" aria-label="Cheque results for selected date"><div class="yesterday-date"><span class="yesterday-label">Cheque date</span><strong>${esc(shortDate(report.date))}</strong><label for="chequeDate">Change date</label><input id="chequeDate" type="date" value="${esc(report.date)}"></div><div class="yesterday-stat"><span class="yesterday-label">Total cheques</span><strong>${report.count}</strong></div><div class="yesterday-stat"><span class="yesterday-label">Results confirmed</span><strong>${report.rows.filter(c=>c.status==='PASSED'||c.status==='BOUNCED').length}</strong></div><div class="yesterday-stat yesterday-amount"><span class="yesterday-label">Total amount</span><strong title="${fmt(report.amount)}">${chequeCompact(report.amount)}</strong></div></section><section class="yesterday-older"><div><strong>Older pending</strong><span>${older.count} ${older.count===1?'cheque':'cheques'} awaiting results</span><span>${fmt(older.amount)}</span></div><a href="#/cheques/older?date=${encodeURIComponent(report.date)}">Review older pending</a></section><section class="yesterday-results"><div class="yesterday-table-head"><h2>Cheque Results</h2><input id="chequeSearch" type="search" placeholder="Search borrower..." aria-label="Search borrower"></div>${yesterdayTable}<p id="yesterdayVisibleCount" class="yesterday-visible-count">Showing ${report.count} ${report.count===1?'cheque':'cheques'}</p></section></div>`:null;
const olderContent=view==='older'?`<div class="yesterday-page older-pending-page"><header class="yesterday-heading"><h1>Older Pending</h1><p>Confirm the bank result for earlier cheque dates.</p></header><section class="yesterday-overview" aria-label="Older pending cheque summary"><div class="yesterday-date"><span class="yesterday-label">Before date</span><strong>${esc(shortDate(report.date))}</strong><label for="chequeDate">Change cutoff date</label><input id="chequeDate" type="date" value="${esc(report.date)}"></div><div class="yesterday-stat"><span class="yesterday-label">Cheques awaiting result</span><strong>${report.count}</strong></div><div class="yesterday-stat yesterday-amount"><span class="yesterday-label">Total amount</span><strong title="${fmt(report.amount)}">${chequeCompact(report.amount)}</strong></div></section><section class="yesterday-results"><div class="yesterday-table-head"><h2>Pending results</h2><input id="chequeSearch" type="search" placeholder="Search borrower..." aria-label="Search borrower"></div>${yesterdayTable}<p id="yesterdayVisibleCount" class="yesterday-visible-count">Showing ${report.count} ${report.count===1?'cheque':'cheques'}</p></section></div>`:null;
  const todayCompact=chequeCompact;
  const scheduleDate=value=>{const [year,month,day]=value.split('-');return `${Number(day)} ${['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'][Number(month)-1]} ${year.slice(-2)}`;};
  const scheduleEnd=report.endDate||report.date;
  const today=localDate(),yesterday=addDays(today,-1),weekEnd=addDays(today,6);
  const tomorrow=addDays(today,1);
  const activeRange=report.date===today&&scheduleEnd===today?'today':report.date===yesterday&&scheduleEnd===yesterday?'yesterday':report.date===tomorrow&&scheduleEnd===tomorrow?'tomorrow':report.date===today&&scheduleEnd===weekEnd?'week':'custom';
  const rangeLink=(label,key,date,to=date)=>`<a class="today-range-option${activeRange===key?' is-active':''}" href="#/cheques/today?date=${encodeURIComponent(date)}${to!==date?'&to='+encodeURIComponent(to):''}"${activeRange===key?' aria-current="page"':''}>${label}</a>`;
  const calendarMarkup=(month,from,to)=>{const [year,monthNo]=month.split('-').map(Number),first=new Date(Date.UTC(year,monthNo-1,1)),length=new Date(Date.UTC(year,monthNo,0)).getUTCDate(),offset=(first.getUTCDay()+6)%7,title=new Intl.DateTimeFormat('en-IN',{month:'long',year:'numeric',timeZone:'UTC'}).format(first);let days='';for(let i=0;i<offset;i++)days+='<span class="today-calendar-blank"></span>';for(let day=1;day<=length;day++){const date=`${year}-${String(monthNo).padStart(2,'0')}-${String(day).padStart(2,'0')}`,selected=date===from||date===to,inRange=date>from&&date<to;days+=`<button type="button" class="today-calendar-day${selected?' is-selected':''}${inRange?' is-in-range':''}${date===today?' is-today':''}" data-date="${date}" aria-label="${esc(scheduleDate(date))}"${selected?' aria-pressed="true"':''}>${day}</button>`;}return `<div class="today-calendar-head"><button type="button" data-calendar-month="prev" aria-label="Previous month">‹</button><strong>${esc(title)}</strong><button type="button" data-calendar-month="next" aria-label="Next month">›</button></div><div class="today-calendar-grid">${['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].map(day=>`<span class="today-calendar-weekday">${day}</span>`).join('')}${days}</div><p>Choose a start or end date above, then select a day.</p>`;};
  const groupedCheques=new Map();
  for(const cheque of report.rows){const date=cheque.scheduled_date||report.date;if(!groupedCheques.has(date))groupedCheques.set(date,[]);groupedCheques.get(date).push(cheque);}
  const todayRows=[...groupedCheques.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([date,cheques])=>`<tbody class="today-date-group"><tr class="today-date-heading"><th colspan="3" scope="rowgroup">${esc(scheduleDate(date))}</th></tr>${cheques.map(c=>`<tr data-amount="${c.amount_paise}"><td><strong>${esc(borrowerName(c)||'Borrower')}</strong></td><td>${esc(c.borrower_phone||'—')}</td><td class="money">${fmt(c.amount_paise)}</td></tr>`).join('')}</tbody>`).join('');
  const todayContent=view==='today'?`<div class="today-page">
    <header class="today-header"><div><h1>Cheque schedule</h1><p>Pending cheques for the dates you choose.</p></div><a class="today-download" href="/api/cheques/today.pdf?date=${encodeURIComponent(report.date)}${scheduleEnd!==report.date?'&to='+encodeURIComponent(scheduleEnd):''}">Download PDF</a></header>
    <section class="today-range" aria-label="Choose cheque dates"><div class="today-range-options">${rangeLink('Today','today',today)}${rangeLink('Tomorrow','tomorrow',tomorrow)}${rangeLink('Yesterday','yesterday',yesterday)}${rangeLink('Next 7 days','week',today,weekEnd)}</div><form id="chequeRangeForm" class="today-range-form"><input id="chequeRangeStart" type="hidden" value="${esc(report.date)}"><input id="chequeRangeEnd" type="hidden" value="${esc(scheduleEnd)}"><div class="today-range-date"><span>From</span><button type="button" class="today-date-trigger" data-calendar-field="start" aria-haspopup="dialog" aria-expanded="false">${esc(scheduleDate(report.date))}</button></div><div class="today-range-date"><span>To</span><button type="button" class="today-date-trigger" data-calendar-field="end" aria-haspopup="dialog" aria-expanded="false">${esc(scheduleDate(scheduleEnd))}</button></div><button class="today-range-apply" type="submit">Show dates</button><div id="chequeCalendar" class="today-calendar" role="dialog" aria-label="Choose date" hidden>${calendarMarkup(report.date.slice(0,7),report.date,scheduleEnd)}</div></form></section>
    <section class="today-summary" aria-label="Scheduled cheque summary"><div class="today-summary-date"><span>Selected dates</span><strong>${esc(scheduleDate(report.date))}${scheduleEnd!==report.date?' – '+esc(scheduleDate(scheduleEnd)):''}</strong></div><div><span>Pending cheques</span><strong>${report.count}</strong></div><div><span>Total amount</span><strong>${todayCompact(report.amount)}</strong></div></section>
    <section class="today-list"><div class="today-list-head"><h2>Cheques</h2><div class="today-search"><input id="chequeSearch" type="search" placeholder="Search borrower or phone..." aria-label="Search borrower or phone"></div></div>${report.rows.length?`<div class="today-table-wrap"><table class="today-table"><thead><tr><th>Borrower / Organisation</th><th>Phone number</th><th>Amount</th></tr></thead>${todayRows}</table></div>`:empty('No pending cheques for these dates.')}<div class="today-list-foot"><span id="todayVisibleCount">Showing ${report.count} ${report.count===1?'cheque':'cheques'}</span><strong id="todayVisibleTotal">Total: ${fmt(report.amount)}</strong></div></section></div>`:null;
shell(view==='today'?'cheques/today':'cheques/yesterday',todayContent||yesterdayContent||olderContent||`${heading('CHEQUE OPERATIONS',title,subtitle,action)}
    <div class="cheque-toolbar">${dateField}<div class="cheque-total"><strong>${report.count}</strong><span>${view==='today'?'scheduled':'cheques'}</span></div><div class="cheque-total amount"><strong title="${fmt(report.amount)}">${fmtCompact(report.amount)}</strong><span>Total cheque amount</span></div></div>
    ${older?`<div class="banner"><strong>Older pending results: ${older.count}</strong> · <span title="${fmt(older.amount)}">${fmtCompact(older.amount)}</span> <a class="text-link" href="#/cheques/older?date=${encodeURIComponent(report.date)}">Review older records →</a></div>`:''}
    <section class="card"><div class="card-head"><h2>${view==='today'?'Scheduled cheques':'Cheque records'}</h2><div class="field cheque-search"><label for="chequeSearch">Search</label><input id="chequeSearch" placeholder="Borrower or loan reference"></div></div>${table}</section>`,title);
  const dateInput=document.querySelector('#chequeDate');if(dateInput)dateInput.onchange=ev=>{location.hash='#/cheques/'+view+'?date='+encodeURIComponent(ev.target.value);};
  const rangeForm=document.querySelector('#chequeRangeForm');if(rangeForm){const startInput=document.querySelector('#chequeRangeStart'),endInput=document.querySelector('#chequeRangeEnd'),panel=document.querySelector('#chequeCalendar');let selectedField='start',shownMonth=report.date.slice(0,7);const triggers=()=>document.querySelectorAll('.today-date-trigger');const renderMonth=()=>{panel.innerHTML=calendarMarkup(shownMonth,startInput.value,endInput.value);panel.querySelectorAll('[data-calendar-month]').forEach(button=>button.onclick=()=>{const [year,month]=shownMonth.split('-').map(Number),next=new Date(Date.UTC(year,month-1+(button.dataset.calendarMonth==='next'?1:-1),1));shownMonth=`${next.getUTCFullYear()}-${String(next.getUTCMonth()+1).padStart(2,'0')}`;renderMonth();});panel.querySelectorAll('[data-date]').forEach(button=>button.onclick=()=>{if(selectedField==='start'){startInput.value=button.dataset.date;if(endInput.value<startInput.value)endInput.value=startInput.value;}else{endInput.value=button.dataset.date;if(startInput.value>endInput.value)startInput.value=endInput.value;}triggers().forEach(trigger=>{trigger.textContent=scheduleDate(trigger.dataset.calendarField==='start'?startInput.value:endInput.value);});panel.hidden=true;triggers().forEach(trigger=>trigger.setAttribute('aria-expanded','false'));});};triggers().forEach(trigger=>trigger.onclick=()=>{selectedField=trigger.dataset.calendarField;shownMonth=(selectedField==='start'?startInput.value:endInput.value).slice(0,7);panel.hidden=false;triggers().forEach(other=>other.setAttribute('aria-expanded',String(other===trigger)));renderMonth();});panel.onkeydown=ev=>{if(ev.key==='Escape'){panel.hidden=true;triggers().forEach(trigger=>trigger.setAttribute('aria-expanded','false'));}};rangeForm.onsubmit=ev=>{ev.preventDefault();const from=startInput.value,to=endInput.value;location.hash='#/cheques/today?date='+encodeURIComponent(from)+(to!==from?'&to='+encodeURIComponent(to):'');};}
  const search=document.querySelector('#chequeSearch');if(search)search.oninput=ev=>{const term=ev.target.value.toLocaleLowerCase();const list=document.querySelectorAll(view==='today'?'.today-table tr[data-amount]':view==='yesterday'?'.yesterday-table tbody tr':'.cheque-table tbody tr');let visible=0,subtotal=0;list.forEach(row=>{const matched=!term||row.textContent.toLocaleLowerCase().includes(term);row.classList.toggle('hide',!matched);if(matched){visible++;if(view==='today')subtotal+=Number(row.dataset.amount);}});if(view==='today'){document.querySelectorAll('.today-date-group').forEach(group=>{group.hidden=![...group.querySelectorAll('tr[data-amount]')].some(row=>!row.classList.contains('hide'));});document.querySelector('#todayVisibleCount').textContent=`Showing ${visible} of ${report.count} ${report.count===1?'cheque':'cheques'}`;document.querySelector('#todayVisibleTotal').textContent=`${term?'Filtered subtotal':'Total'}: ${fmt(term?subtotal:report.amount)}`;}if(view==='yesterday')document.querySelector('#yesterdayVisibleCount').textContent=`Showing ${visible} of ${report.count} ${report.count===1?'cheque':'cheques'}`;};
  let resultBusy=false;
  document.querySelectorAll('.cheque-result').forEach(button=>button.onclick=async()=>{if(resultBusy)return;const status=button.dataset.status;if(!confirm(`Confirm this cheque as ${status==='PASSED'?'Passed':'Bounced'}? ${status==='PASSED'?'This records a confirmed receipt and reduces the loan balance.':'The loan balance will stay open.'}`))return;resultBusy=true;const buttons=button.closest('tr')?.querySelectorAll('.cheque-result')||[button],originalText=button.textContent;buttons.forEach(item=>item.disabled=true);button.textContent='Saving…';try{await post(`/cheques/${button.dataset.id}/result`,{status});await renderCheques(view,selectedDate);}catch(err){buttons.forEach(item=>item.disabled=false);button.textContent=originalText;alert(err.message);}finally{resultBusy=false;}});
}
function pfGroupedBarChart(monthly){
  const maxNet=Math.max(1,...monthly.map(m=>Math.max(m.solo_net,m.joint_net,m.external_net)));
  const h=155;
  const bars=monthly.map(m=>{
    return `<div class="pf-bar-col" data-tip-month="${esc(dashboardMonth(m.month+'-01'))}" data-tip-v1="${esc(fmtCompact(m.solo_net))} Solo" data-tip-c1="#17C964" data-tip-v2="${esc(fmtCompact(m.joint_net))} Joint" data-tip-c2="#4361C2" data-tip-v3="${esc(fmtCompact(m.external_net))} External" data-tip-c3="#F15B80"><div class="pf-bar-track"><span class="pf-bar-slot solo" style="height:${m.solo_net>0?Math.max(3,m.solo_net/maxNet*h):0}px"></span><span class="pf-bar-slot joint" style="height:${m.joint_net>0?Math.max(3,m.joint_net/maxNet*h):0}px"></span><span class="pf-bar-slot external" style="height:${m.external_net>0?Math.max(3,m.external_net/maxNet*h):0}px"></span></div><span class="pf-bar-label">${esc(dashboardMonth(m.month+'-01'))}</span></div>`;
  }).join('');
  return `<div class="pf-grouped-bar" role="img" aria-label="Monthly investments by type">${bars}</div><div class="pf-bar-legend"><span style="--c:#17C964">Solo</span><span style="--c:#4361C2">Joint</span><span style="--c:#F15B80">External</span></div>`;
}
function pfLineChart(monthly,id){
  if(!monthly.length)return '<div class="pf-cash-empty">No chart data.</div>';
  const series=[{key:'solo_count',color:'#17C964',label:'Solo'},{key:'joint_count',color:'#4361C2',label:'Joint'},{key:'external_count',color:'#F15B80',label:'External'}];
  const maxV=Math.max(1,...monthly.flatMap(m=>series.map(s=>m[s.key])));
  const W=720,L=36,R=696,T=12,B=156,x=i=>monthly.length===1?(L+R)/2:L+(R-L)*i/(monthly.length-1),y=v=>B-(B-T)*v/maxV;
  const gridH=[0,.25,.5,.75,1].map(f=>`<line x1="${L}" y1="${y(maxV*f)}" x2="${R}" y2="${y(maxV*f)}" class="pline-grid-h"/>`).join('');
  const lines=series.map(s=>{
    const pts=monthly.map((m,i)=>`${x(i)},${y(m[s.key])}`).join(' ');
    const area=`${x(0)},${B} `+monthly.map((m,i)=>`${x(i)},${y(m[s.key])}`).join(' ')+` ${x(monthly.length-1)},${B}`;
    return `<polygon points="${area}" fill="${s.color}" fill-opacity="0.08" class="pline-area pline-${s.key}"/><polyline points="${pts}" fill="none" stroke="${s.color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="pline-${s.key}"/>`;
  }).join('');
  const dots=series.map(s=>monthly.map((m,i)=>`<circle cx="${x(i)}" cy="${y(m[s.key])}" r="3.5" fill="${s.color}" class="pline-dot pline-${s.key}"/>`).join('')).join('');
  const hoverZones=monthly.map((m,i)=>`<rect x="${x(i)-18}" y="${T}" width="36" height="${B-T}" fill="transparent" class="pline-hz" data-idx="${i}"/>`).join('');
  const svg=`<svg id="${id}-svg" viewBox="0 0 ${W} 178" preserveAspectRatio="none" role="img" aria-label="Investment counts by month"><text x="3" y="${T+4}" class="pline-y">${maxV}</text><text x="3" y="${B+4}" class="pline-y">0</text>${gridH}${lines}${dots}${hoverZones}</svg>`;
  const labels=`<div class="pline-labels">${monthly.map(m=>`<span>${esc(dashboardMonth(m.month+'-01'))}</span>`).join('')}</div>`;
  const legend=`<div class="pline-legend">${series.map(s=>`<label class="pline-legend-item" style="--c:${s.color}"><input type="checkbox" checked data-series="${s.key}"><span>${esc(s.label)}</span></label>`).join('')}</div>`;
  const tooltip=`<div class="pline-tooltip" id="${id}-tip" hidden></div>`;
  return `<div class="pline-wrap" id="${id}">${tooltip}${svg}${labels}${legend}</div>`;
}
function bindPfLineChart(id,monthly){
  const wrap=document.querySelector('#'+id);if(!wrap)return;
  const tip=document.querySelector('#'+id+'-tip');
  const series=[{key:'solo_count',color:'#17C964',label:'Solo'},{key:'joint_count',color:'#4361C2',label:'Joint'},{key:'external_count',color:'#F15B80',label:'External'}];
  wrap.querySelectorAll?.('.pline-hz').forEach(zone=>zone.addEventListener?.('mouseenter',ev=>{
    if(!tip)return;const idx=Number(zone.dataset.idx);const m=monthly[idx];if(!m)return;
    tip.innerHTML=`<strong>${esc(dashboardMonth(m.month+'-01'))}</strong>${series.map(s=>`<div class="pline-tooltip-row"><span class="pline-tooltip-dot" style="--c:${s.color}"></span>${esc(s.label)}: ${m[s.key]}</div>`).join('')}`;
    const svgEl=wrap.querySelector?.('svg');const rect=svgEl?.getBoundingClientRect?.(),wrapRect=wrap.getBoundingClientRect?.();if(rect&&wrapRect){const pct=(idx/(Math.max(1,monthly.length-1)));const px=pct*(rect.width)+rect.left-wrapRect.left;tip.style.left=Math.min(Math.max(px,60),wrapRect.width-60)+'px';}
    tip.hidden=false;
  }));
  wrap.addEventListener?.('mouseleave',()=>{if(tip)tip.hidden=true;});
  wrap.querySelectorAll?.('.pline-legend-item input').forEach(cb=>cb.onchange=()=>{const k=cb.dataset.series;wrap.querySelectorAll?.('.pline-'+k).forEach(el=>el.style.opacity=cb.checked?'1':'0');});
}
function moveTip(tip,e){const r=tip.getBoundingClientRect();tip.style.left=Math.min(e.clientX+14,window.innerWidth-r.width-10)+'px';tip.style.top=Math.max(8,e.clientY-r.height-10)+'px';}
function bindChartTip(root){if(!root||!root.addEventListener)return;let tip=document.getElementById('chartTip');if(!tip){tip=document.createElement('div');tip.id='chartTip';tip.className='chart-tip';tip.hidden=true;document.body.appendChild(tip);}root.addEventListener('mouseover',e=>{const el=e.target.closest('[data-tip-month],[data-tip]');if(!el)return;if(el.dataset.tipMonth){let h='<strong>'+esc(el.dataset.tipMonth)+'</strong>';for(let i=1;el.dataset['tipV'+i];i++)h+='<div class="ct-row"><span class="ct-dot" style="--c:'+(el.dataset['tipC'+i]||'#286c55')+'"></span>'+esc(el.dataset['tipV'+i])+'</div>';tip.innerHTML=h;}else{tip.textContent=el.dataset.tip||'';}tip.hidden=false;moveTip(tip,e);});root.addEventListener('mousemove',e=>{if(!tip.hidden)moveTip(tip,e);});root.addEventListener('mouseout',e=>{const el=e.target.closest('[data-tip-month],[data-tip]');if(el&&!el.contains(e.relatedTarget))tip.hidden=true;});}
function pfDonut(accounts){
  const solo=accounts.filter(a=>a.type==='SOLO_SELF_MANAGED').reduce((s,a)=>s+a.own_net,0);
  const joint=accounts.filter(a=>a.type==='JOINT_SELF_MANAGED').reduce((s,a)=>s+a.own_net,0);
  const ext=accounts.filter(a=>a.type==='EXTERNAL').reduce((s,a)=>s+a.own_net,0);
  const total=solo+joint+ext||1;
  const sp=solo/total*100,jp=joint/total*100,ep=ext/total*100;
  const seg=`#17C964 0% ${sp}%,#4361C2 ${sp}% ${sp+jp}%,#F15B80 ${sp+jp}% 100%`;
  return `<div class="pf-donut-layout"><div class="pf-donut" style="background:conic-gradient(${seg})"><div><small>Total invested</small><strong>${fmtCompact(solo+joint+ext)}</strong></div></div><div class="pf-donut-list"><div class="pf-donut-row"><span class="pf-donut-swatch" style="background:#17C964"></span><span class="pf-donut-label">Solo</span><span class="pf-donut-pct">${sp.toFixed(1)}%</span></div><div class="pf-donut-row"><span class="pf-donut-swatch" style="background:#4361C2"></span><span class="pf-donut-label">Joint</span><span class="pf-donut-pct">${jp.toFixed(1)}%</span></div><div class="pf-donut-row"><span class="pf-donut-swatch" style="background:#F15B80"></span><span class="pf-donut-label">External</span><span class="pf-donut-pct">${ep.toFixed(1)}%</span></div></div></div>`;
}
function pfForecastChart(forecast){
  if(!forecast.length)return '<div class="pf-cash-empty">No scheduled returns.</div>';
  const maxV=Math.max(1,...forecast.map(r=>r.scheduled+r.confirmed));
  const h=139;
  const cols=forecast.map(r=>{
    return `<div class="pf-forecast-col" data-tip-month="${esc(dashboardMonth(r.month+'-01'))}" data-tip-v1="${esc(fmtCompact(r.scheduled))} Scheduled" data-tip-c1="#17C964" data-tip-v2="${esc(fmtCompact(r.confirmed))} Confirmed" data-tip-c2="#176B4D"><div class="pf-forecast-bars"><span class="pf-sched" style="height:${r.scheduled>0?Math.max(3,r.scheduled/maxV*h):0}px"></span><span class="pf-conf" style="height:${r.confirmed>0?Math.max(3,r.confirmed/maxV*h):0}px"></span></div><small>${esc(dashboardMonth(r.month+'-01'))}</small></div>`;
  }).join('');
  return `<div class="pf-forecast-plot" role="img" aria-label="Expected returns by month">${cols}</div><div class="pf-forecast-legend"><span><i class="pf-sched"></i> Scheduled</span><span><i class="pf-conf"></i> Confirmed</span></div>`;
}
async function renderPersonal(params=new URLSearchParams()){
  const period=params.get('period')||'current',pStart=params.get('start')||'',pEnd=params.get('end')||'';
  const query=new URLSearchParams({period});if(period==='custom'&&pStart&&pEnd){query.set('start',pStart);query.set('end',pEnd);}
  // personal_dashboard also renders the cash activity panel; an employee granted only
  // personal_dashboard degrades to "not started" cash data here instead of crashing.
  const [d,cash,an]=await Promise.all([api('/dashboard/personal'),api('/cash').catch(()=>({started:false,managed:0,personal:0,partnerHeld:0,activity:[]})),api('/dashboard/personal/analytics?'+query.toString())]);
  d.breakdown??=[];d.externalBreakdown??=[];d.totals.ownCollectedRecorded??=0;
  const moneyInvested=d.accounts.reduce((s,a)=>{if(a.own_remaining_recorded===null)return s+a.own_net;return s+(a.own_face>0?Math.round(a.own_net*a.own_remaining_recorded/a.own_face):0);},0);
  const periodOpts=['current','previous','last3','last6','year','custom'].map(v=>`<option value="${v}" ${period===v?'selected':''}>${{current:'Current Month',previous:'Previous Month',last3:'Last 3 Months',last6:'Last 6 Months',year:'This Year',custom:'Custom Date Range'}[v]}</option>`).join('');
  const addFundHtml=cash.started?`<div class="personal-panel pf-add-fund-panel" id="addFundPanel" style="display:none"><div class="personal-panel-head"><h2>Add Fund</h2><button class="button ghost small" id="closeAddFund" type="button">Close</button></div><form id="addFundForm" class="form-grid"><div class="field"><label for="fundAmount">Amount (₹)</label><input id="fundAmount" name="amount" inputmode="decimal" required></div><div class="field"><label for="fundSource">Source / Name</label><input id="fundSource" name="source" required></div><div class="field"><label for="fundDate">Date received</label><input id="fundDate" name="date" type="date" value="${localDate()}" required></div><div class="field full"><label for="fundNotes">Notes (optional)</label><textarea id="fundNotes" name="notes"></textarea></div><div class="form-actions"><button class="button" type="submit">Add Fund</button><span class="form-error" role="alert"></span></div></form></div>`:`<div class="personal-panel" id="cashOpeningPanel"><h2>Start cash tracking</h2><p>Enter today's available cash.</p><form id="cashOpeningForm" class="form-grid"><div class="field"><label for="openingDate">Start date</label><input id="openingDate" name="date" type="date" value="${localDate()}" required></div><div class="field"><label for="ownManaged">Cash in lending pool (₹)</label><input id="ownManaged" name="ownManaged" inputmode="decimal" value="0" required></div><div class="field"><label for="ownOutside">Other available cash (₹)</label><input id="ownOutside" name="ownOutside" inputmode="decimal" value="0" required></div><div class="field full"><label>Partner cash held</label><div id="openingPartnerRows"></div><button class="button secondary small" id="addOpeningPartner" type="button">Add partner</button></div><div class="form-actions"><button class="button" type="submit">Start tracking</button><span class="form-error" role="alert"></span></div></form></div>`;
  const cashStartBadge=cash.started?`<span class="pf-cash-balance" title="${fmt(cash.personal)}">${fmtCompact(cash.personal)}</span>`:'';
  const cashStmt=cash.started?`<details class="personal-cash-section" id="cashSection"><summary><h2>Cash Activity</h2>${cashStartBadge}<span class="pf-toggle-hint">Click to expand</span></summary><div class="pf-cash-inner"><div class="pf-cash-toolbar"><input type="date" id="cashStmtStart" aria-label="From date" value="${an.period.start}"><input type="date" id="cashStmtEnd" aria-label="To date" value="${an.period.end}"><input type="search" id="cashStmtSearch" placeholder="Search activity" aria-label="Search cash activity"><a class="pf-cash-dl" id="cashPdfLink" href="/api/personal/statement.pdf?start=${esc(an.period.start)}&end=${esc(an.period.end)}">Download PDF</a><button class="pf-cash-dl" id="cashCsvBtn" type="button">Download CSV</button></div><div class="pf-cash-table-wrap"><table class="pf-cash-table" id="cashStmtTable"><thead><tr><th>Date</th><th>Description</th><th>Type</th><th>In</th><th>Out</th><th>Balance</th></tr></thead><tbody id="cashStmtRows"></tbody></table></div></div></details>`:'';
  const investSearch=`<div class="pf-investments-toolbar"><h2>My Investments</h2><input type="search" id="pfSearch" placeholder="Search loans..." aria-label="Search investments"></div>`;
  const investRows=d.accounts.map(a=>`<tr class="pf-invest-row"><td><a class="text-link" href="#/loans/${a.id}">${esc(a.reference)}</a></td><td>${esc(a.borrower_name||a.manager_name||'External')}${a.type==='EXTERNAL'?`<div class="mini muted">Via ${esc(a.manager_name||'—')}</div>`:''}</td><td><span class="pf-type-pill ${a.type==='EXTERNAL'?'external':''}">${esc(a.type==='SOLO_SELF_MANAGED'?'Solo':a.type==='JOINT_SELF_MANAGED'?'Joint':'External')}</span></td><td class="money" title="${fmt(a.own_net)}">${fmtCompact(a.own_net)}</td><td class="money" title="${fmt(a.own_face)}">${fmtCompact(a.own_face)}</td><td class="money" title="${fmt(a.own_profit)}">${fmtCompact(a.own_profit)}</td><td class="money">${a.own_remaining_recorded===null?'Not tracked':fmtCompact(a.own_remaining_recorded)}</td></tr>`).join('');
  const extTable=d.externalBreakdown.length?`<table class="pf-through-table"><thead><tr><th>Through</th><th>Pool (face)</th><th>My Capital</th><th>My Profit</th></tr></thead><tbody>${d.externalBreakdown.map(r=>`<tr><td>${esc(r.managerName)}</td><td class="money">${fmt(r.poolFace)}</td><td class="money">${fmt(r.ownNet)}</td><td class="money">${fmt(r.ownProfit)}</td></tr>`).join('')}</tbody></table>`:'<div class="pf-cash-empty">No external investments.</div>';
  shell('personal',`<div class="personal-dashboard">
  <header class="personal-header"><div class="personal-header-left"><h1>Personal finance</h1>${dashboardToggle('personal')}</div><div class="personal-controls">${cash.started?'<button class="button small" id="showAddFund" type="button">+ Add Fund</button>':''}<div class="personal-period"><label for="pfPeriod"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4M17 3v4M3 10h18"/></svg> Period</label><select id="pfPeriod" aria-label="Reporting period">${periodOpts}</select><form id="pfCustomRange" class="personal-period-form${period==='custom'?'':' hide'}"><input type="date" name="start" aria-label="Start date" value="${esc(pStart||an.period.start)}" required><span>to</span><input type="date" name="end" aria-label="End date" value="${esc(pEnd||an.period.end)}" required><button type="submit">Apply</button><span class="form-error" role="alert"></span></form></div></div></header>
  <p class="personal-period-caption">${esc(shortDate(an.period.start))} – ${esc(shortDate(an.period.end))} · Investments agreed in this period</p>
  <section class="personal-kpis" aria-label="Personal finance summary">
    <div class="personal-kpi kpi-cash"><span class="pf-label">Cash in Hand</span><div class="pf-value">${cash.started?fmtCompact(cash.personal):'<span class="pf-not-started">Not tracked</span>'}</div><div class="pf-note">${cash.started?`Personal wealth · ${fmt(cash.personal)}`:'Set opening cash to start'}</div></div>
    <div class="personal-kpi kpi-invested"><span class="pf-label">Money Currently Invested</span><div class="pf-value" title="${fmt(moneyInvested)}">${fmtCompact(moneyInvested)}</div><div class="pf-note">Capital outstanding across active loans</div></div>
    <div class="personal-kpi kpi-profit"><span class="pf-label">Expected Profit</span><div class="pf-value" title="${fmt(d.totals.ownProfitExpected)}">${fmtCompact(d.totals.ownProfitExpected)}</div><div class="pf-note">If all active loans repay in full</div></div>
    <div class="personal-kpi kpi-period"><span class="pf-label">Invested This Period</span><div class="pf-value" title="${fmt(an.periodInvested.total)}">${fmtCompact(an.periodInvested.total)}</div><div class="pf-note">${an.periodInvested.soloCount+an.periodInvested.jointCount+an.periodInvested.externalCount} investments · ${esc(shortDate(an.period.start))}–${esc(shortDate(an.period.end))}</div></div>
  </section>
  ${addFundHtml}
  <section class="personal-panel" aria-label="Monthly investments"><div class="personal-panel-head"><div><h2>Monthly Investments</h2><p>Ayyappan’s net capital by month · <span class="pf-badge solo">Solo ${an.periodInvested.soloCount}</span> <span class="pf-badge joint">Joint ${an.periodInvested.jointCount}</span> <span class="pf-badge external">Ext ${an.periodInvested.externalCount}</span></p></div></div>${pfGroupedBarChart(an.monthly)}</section>
  <section class="personal-panel" aria-label="Investment breakdown by count"><div class="personal-panel-head"><div><h2>Investment Breakdown</h2><p>New investments by count per month</p></div></div>${pfLineChart(an.monthly,'pfLineChart')}</section>
  <div class="personal-secondary-grid">
    <section class="personal-panel" aria-label="Portfolio mix"><div class="personal-panel-head"><div><h2>Portfolio Mix</h2><p>Ayyappan’s capital by type</p></div></div>${pfDonut(d.accounts)}</section>
    <section class="personal-panel" aria-label="External investments by through"><div class="personal-panel-head"><div><h2>External by Through</h2><p>Ganesh vs True Finance vs others</p></div></div>${extTable}</section>
  </div>
  <section class="personal-panel" aria-label="Expected returns timeline"><div class="personal-panel-head"><div><h2>Expected Returns</h2><p>Solo & Joint loans · scheduled return by month</p></div></div>${pfForecastChart(an.forecast)}${an.externalUnscheduled?`<p class="pf-external-note">${an.externalUnscheduled} external investment${an.externalUnscheduled>1?'s':''} have no scheduled return date.</p>`:''}</section>
  <section class="personal-panel" aria-label="My investments">${investSearch}<div class="pf-table-wrap"><table class="pf-investments-table"><thead><tr><th>Account</th><th>Borrower / Through</th><th>Type</th><th>My Capital</th><th>Face Entitlement</th><th>Expected Profit</th><th>Remaining</th></tr></thead><tbody id="pfInvestRows">${investRows}</tbody></table></div></section>
  ${cashStmt}
  </div>`,'Dashboard');
  const pfPeriod=document.querySelector('#pfPeriod'),pfCustomRange=document.querySelector('#pfCustomRange');
  if(pfPeriod)pfPeriod.onchange=()=>{if(pfPeriod.value==='custom'){pfCustomRange?.classList.remove('hide');pfCustomRange?.querySelector('input[name="start"]')?.focus();}else location.hash='#/personal?period='+encodeURIComponent(pfPeriod.value);};
  if(pfCustomRange)pfCustomRange.onsubmit=ev=>{ev.preventDefault();const f=ev.currentTarget,from=f.elements.namedItem('start').value,to=f.elements.namedItem('end').value;if(from>to){f.querySelector('.form-error').textContent='Start date must be before end date.';return;}location.hash='#/personal?period=custom&start='+encodeURIComponent(from)+'&end='+encodeURIComponent(to);};
  bindPfLineChart('pfLineChart',an.monthly);
  bindChartTip(document.querySelector('.personal-dashboard'));
  const pfSearch=document.querySelector('#pfSearch');if(pfSearch)pfSearch.oninput=ev=>{const term=ev.target.value.toLocaleLowerCase();document.querySelectorAll('.pf-invest-row').forEach(tr=>tr.classList.toggle('hide',!!term&&!tr.textContent.toLocaleLowerCase().includes(term)));};
  if(cash.started){
    const toggle=document.querySelector('#showAddFund'),panel=document.querySelector('#addFundPanel');
    if(toggle&&panel){toggle.onclick=()=>panel.style.display=panel.style.display==='none'?'':'none';}
    const closeBtn=document.querySelector('#closeAddFund');if(closeBtn)closeBtn.onclick=()=>{if(panel)panel.style.display='none';};
    document.querySelector('#addFundForm')?.addEventListener?.('submit',async ev=>{ev.preventDefault();const form=ev.currentTarget,btn=form.querySelector('button[type="submit"]');btn.disabled=true;try{await post('/cash/funds',Object.fromEntries(new FormData(form)));await renderPersonal(params);}catch(err){error(form,err);btn.disabled=false;}});
    const pdfLink=document.querySelector('#cashPdfLink'),stmtStart=document.querySelector('#cashStmtStart'),stmtEnd=document.querySelector('#cashStmtEnd');
    const updatePdfLink=()=>{if(pdfLink&&stmtStart&&stmtEnd)pdfLink.href='/api/personal/statement.pdf?start='+encodeURIComponent(stmtStart.value)+'&end='+encodeURIComponent(stmtEnd.value);};
    if(stmtStart)stmtStart.onchange=updatePdfLink;if(stmtEnd)stmtEnd.onchange=updatePdfLink;
    document.querySelector('#cashCsvBtn')?.addEventListener?.('click',async()=>{
      const start=(document.querySelector('#cashStmtStart'))?.value||an.period.start,end=(document.querySelector('#cashStmtEnd'))?.value||an.period.end;
      let rows=[];try{rows=(await api('/cash')).activity||[];}catch{}
      const filtered=rows.filter(r=>r.effective_date>=start&&r.effective_date<=end);
      const csv=['Date,Description,Type,In (₹),Out (₹),Balance (₹)',...filtered.map(r=>{const delta=r.personal_delta;return [r.effective_date,`"${(r.description||'').replace(/"/g,'""')}"`,r.kind,delta>0?(delta/100).toFixed(2):'',delta<0?(-delta/100).toFixed(2):'',(r.personal_balance/100).toFixed(2)].join(',');})].join('\n');
      const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([csv],{type:'text/csv'}));a.download='personal-statement.csv';a.click();URL.revokeObjectURL(a.href);
    });
    const cashRows=document.querySelector('#cashStmtRows'),cashSearch=document.querySelector('#cashStmtSearch');
    const drawCash=()=>{
      if(!cashRows)return;const term=(cashSearch?.value||'').toLocaleLowerCase();const start=(stmtStart?.value||an.period.start),end=(stmtEnd?.value||an.period.end);
      const rows=(cash.activity||[]).filter(r=>r.effective_date>=start&&r.effective_date<=end&&(!term||`${r.description} ${r.kind} ${r.effective_date}`.toLocaleLowerCase().includes(term)));
      cashRows.innerHTML=rows.map(r=>{const d=r.personal_delta;return `<tr><td>${esc(shortDate(r.effective_date))}</td><td>${esc(r.description)}</td><td>${esc(r.kind.replaceAll('_',' ').toLowerCase())}</td><td class="money${d>0?' in':''}">${d>0?fmt(d):'—'}</td><td class="money${d<0?' out':''}">${d<0?fmt(-d):'—'}</td><td class="money">${fmt(r.personal_balance)}</td></tr>`;}).join('')||'<tr><td colspan="6">No activity in this range.</td></tr>';
    };
    stmtStart?.addEventListener?.('change',drawCash);stmtEnd?.addEventListener?.('change',drawCash);cashSearch?.addEventListener?.('input',drawCash);drawCash();
  } else {
    let partners=[];try{partners=(await api('/parties')).filter(p=>p.id!==state.me.ownerPartyId&&p.active&&/INVESTOR/i.test(p.roles||''));}catch{}
    const rows=document.querySelector('#openingPartnerRows');
    document.querySelector('#addOpeningPartner')?.addEventListener('click',()=>{const row=document.createElement('div');row.className='partner-row';row.innerHTML=`<select class="opening-partner-id" aria-label="Partner">${options(partners,'','Select partner')}</select><input class="opening-partner-amount" inputmode="decimal" placeholder="Cash held (₹)" aria-label="Cash held"><button class="button ghost small" type="button">Remove</button>`;row.querySelector('button').onclick=()=>row.remove();rows?.append(row);});
    document.querySelector('#cashOpeningForm')?.addEventListener('submit',async ev=>{ev.preventDefault();const form=ev.currentTarget,btn=form.querySelector('button[type="submit"]');btn.disabled=true;try{await post('/cash/opening',{date:form.date.value,ownManaged:form.ownManaged.value,ownOutside:form.ownOutside.value,partners:[...document.querySelectorAll('#openingPartnerRows .partner-row')].map(r=>({partyId:r.querySelector('.opening-partner-id').value,amount:r.querySelector('.opening-partner-amount').value}))});await renderPersonal(params);}catch(err){error(form,err);btn.disabled=false;}});
  }
}
async function renderLoans(){
  const rows=await api('/accounts');
  const borrowerOptions=[];
  const choices=(values)=>[...new Set(values.filter(Boolean))].sort().map(v=>`<option value="${esc(v)}">${esc(v)}</option>`).join('');
  shell('loans',`<div class="loans-page loan-list-view">${heading('PORTFOLIO','All Loans','See what was lent, what has come back, and what is still due.','<a class="button" href="#/new">＋ Add Loan</a>')}<div class="list-controls"><div class="field search"><label for="loanSearch">Search</label><input id="loanSearch" type="search" placeholder="Reference, borrower or manager"></div><div class="field type-filter-field"><label for="loanTypeBtn">Loan type</label><div class="multi-dropdown" id="loanTypeDropdown"><button type="button" id="loanTypeBtn" class="dropdown-btn" aria-haspopup="listbox" aria-expanded="false"><span id="loanTypeBtnText">All types</span><span class="dropdown-arrow" aria-hidden="true">▾</span></button><div class="dropdown-menu hide" id="loanTypeMenu" role="listbox"><label class="dropdown-item"><input type="checkbox" class="loan-type-cb" value="SOLO_SELF_MANAGED"> <span>Ayyappan</span></label><label class="dropdown-item"><input type="checkbox" class="loan-type-cb" value="JOINT_SELF_MANAGED"> <span>Ayyappan and others</span></label><label class="dropdown-item"><input type="checkbox" class="loan-type-cb" value="EXTERNAL"> <span>External</span></label></div></div></div><div class="field"><label for="loanStatus">Status</label><div class="loan-custom-select" data-select="loanStatus"><button class="loan-select-trigger" id="loanStatusTrigger" type="button" aria-haspopup="listbox" aria-expanded="false" aria-controls="loanStatusOptions"><span class="loan-select-value">All statuses</span><span class="loan-select-chevron" aria-hidden="true">⌄</span></button><div class="loan-select-menu" id="loanStatusOptions" role="listbox" aria-label="Status"><button type="button" role="option" class="loan-select-option" data-value="" aria-selected="true">All statuses</button><button type="button" role="option" class="loan-select-option" data-value="ACTIVE" aria-selected="false">Active</button><button type="button" role="option" class="loan-select-option" data-value="COMPLETED" aria-selected="false">Completed</button><button type="button" role="option" class="loan-select-option" data-value="DEFAULTED" aria-selected="false">Defaulted (Stopped paying)</button></div><select id="loanStatus" class="loan-native-select" tabindex="-1" aria-hidden="true"><option value="">All statuses</option><option value="ACTIVE">Active</option><option value="COMPLETED">Completed</option><option value="DEFAULTED">Defaulted (Stopped paying)</option></select></div></div><div class="field"><label for="loanSort">Sort</label><div class="loan-custom-select" data-select="loanSort"><button class="loan-select-trigger" id="loanSortTrigger" type="button" aria-haspopup="listbox" aria-expanded="false" aria-controls="loanSortOptions"><span class="loan-select-value">Newest first</span><span class="loan-select-chevron" aria-hidden="true">⌄</span></button><div class="loan-select-menu" id="loanSortOptions" role="listbox" aria-label="Sort"><button type="button" role="option" class="loan-select-option" data-value="new" aria-selected="true">Newest first</button><button type="button" role="option" class="loan-select-option" data-value="old" aria-selected="false">Oldest first</button><button type="button" role="option" class="loan-select-option" data-value="face" aria-selected="false">Highest amount</button><button type="button" role="option" class="loan-select-option" data-value="outstanding" aria-selected="false">Most left to collect</button><button type="button" role="option" class="loan-select-option" data-value="reference" aria-selected="false">Loan number A–Z</button></div><select id="loanSort" class="loan-native-select" tabindex="-1" aria-hidden="true"><option value="new">Newest first</option><option value="old">Oldest first</option><option value="face">Highest face value</option><option value="outstanding">Highest outstanding</option><option value="reference">Reference A–Z</option></select></div></div></div><section class="card"><div class="card-head"><h2>Loan accounts</h2><span id="loanCount" class="pill"></span><div class="loan-head-actions"><details class="loan-more" id="listLoanMore"><summary aria-label="Loan actions">⋯</summary><div><button id="editMode" type="button">Edit a loan</button><button id="deleteMode" type="button">Delete loans</button></div></details></div></div><div id="loanSelectionActions" class="loan-selection hide"><span id="selectionCount"></span><button class="button small" id="applySelection" type="button"></button><button class="button secondary small" id="cancelSelection" type="button">Cancel</button></div><div class="table-wrap"><table class="table"><thead><tr><th class="select-column hide">Select</th><th>Reference</th><th>Borrower</th><th>Loan type</th><th>Amount to collect</th><th>Still to collect</th><th>Status</th><th></th></tr></thead><tbody id="loanRows"></tbody></table></div><div class="pagination"><button class="button secondary small" id="prevLoans" type="button">Previous</button><span id="loanPage"></span><button class="button secondary small" id="nextLoans" type="button">Next</button></div></section></div>`, 'All Loans');
  for(const [type,label] of [['SOLO_SELF_MANAGED','Ayyappan Loan'],['JOINT_SELF_MANAGED','Joint Loan'],['EXTERNAL','External Investment']]){const text=document.querySelector(`.loan-type-cb[value="${type}"]`)?.closest?.('label')?.querySelector?.('span');if(text)text.textContent=label;}
  const throughs=[...new Map(rows.filter(row=>row.type==='EXTERNAL'&&row.manager_id).map(row=>[row.manager_id,row.manager_name||'Unknown manager'])).entries()];
  const throughField=document.createElement('div');throughField.className='field loan-through-filter';throughField.innerHTML=`<label for="loanThrough">Through</label><select id="loanThrough" aria-label="Filter external investments by Through"><option value="">All managers</option>${throughs.map(([id,name])=>`<option value="${esc(id)}">${esc(name)}</option>`).join('')}</select>`;document.querySelector('.list-controls').append(throughField);
  let page=1,mode="",selected=new Set();const perPage=20;
  function draw(){

    const val=id=>document.querySelector('#'+id)?.value||'';
    const term=val('loanSearch').toLocaleLowerCase();
    const checkedTypes=[...document.querySelectorAll('.loan-type-cb:checked')].map(cb=>cb.value);
    const through=val('loanThrough');
    const statusVal=val('loanStatus');
    let filtered=rows.filter(a=>{
      if(term&&![a.reference,a.borrower_name,a.borrower_person_name,a.organization_name,a.manager_name].some(x=>String(x||'').toLocaleLowerCase().includes(term)))return false;
      if(checkedTypes.length&&!checkedTypes.includes(a.type))return false;
      if(through&&(a.type!=='EXTERNAL'||a.manager_id!==through))return false;
      if(statusVal){
        const isPaidOff=a.face_paise>0&&a.collected_paise>=a.face_paise;
        const s=(a.status==='ACTIVE'&&isPaidOff)?'COMPLETED':a.status;
        if(statusVal==='ACTIVE'&&s!=='ACTIVE')return false;
        if(statusVal==='COMPLETED'&&s!=='COMPLETED')return false;
        if(statusVal==='DEFAULTED'&&(s!=='DEFAULTED'&&s!=='STOPPED_PAYING'))return false;
        if(!['ACTIVE','COMPLETED','DEFAULTED'].includes(statusVal)&&a.status!==statusVal)return false;
      }


      return true;
    });
    const sort=val('loanSort');
    filtered.sort((a,b)=>sort==='old'?a.agreement_date.localeCompare(b.agreement_date):sort==='face'?b.face_paise-a.face_paise:sort==='outstanding'?(b.face_paise-b.collected_paise)-(a.face_paise-a.collected_paise):sort==='reference'?a.reference.localeCompare(b.reference):b.agreement_date.localeCompare(a.agreement_date));
    const pages=Math.max(1,Math.ceil(filtered.length/perPage));
    page=Math.min(page,pages);
    document.querySelector('#loanCount').textContent=`${filtered.length} loans`;
    document.querySelector('#loanPage').textContent=`Page ${page} of ${pages}`;
    document.querySelector('#prevLoans').disabled=page===1;
    document.querySelector('#nextLoans').disabled=page===pages;
document.querySelector('#loanRows').innerHTML=filtered.slice((page-1)*perPage,page*perPage).map(a=>`<tr class="loan-${loanTone(a)}"><td class="select-column ${mode?'':'hide'}"><input class="loan-choice" type="${mode==='edit'?'radio':'checkbox'}" name="loanChoice" value="${a.id}" ${selected.has(a.id)?'checked':''} aria-label="Select ${esc(a.reference)}"></td><td><a class="text-link" href="#/loans/${a.id}">${esc(a.reference)}</a><div class="muted mini">${esc(shortDate(a.agreement_date))}</div></td><td>${partyDisplay(a)}</td><td>${pill(labelType(a),a.type==='EXTERNAL'?'amber':'')}</td><td class="money" title="${fmt(a.face_paise)}"><span class="card-amount">${fmtCompact(a.face_paise)}</span></td><td class="money" title="${fmt(a.face_paise-a.collected_paise)}"><strong class="card-amount" title="${a.type==='EXTERNAL'&&!a.receipt_count?'No collections recorded':fmt(a.face_paise-a.collected_paise)}">${a.type==='EXTERNAL'&&!a.receipt_count?'Not tracked':fmtCompact(a.face_paise-a.collected_paise)}</strong></td><td>${statusPill(a)}<span class="loan-list-terms"><span class="loan-amount">${fmt(a.face_paise)}</span><small>${esc(a.rate_text)}%</small></span></td><td><a class="text-link" href="#/loans/${a.id}">Open</a></td></tr>`).join('')||`<tr><td colspan="7">No matching loans.</td></tr>`;
    document.querySelectorAll('.select-column').forEach(x=>x.classList.toggle('hide',!mode));document.querySelector('#loanSelectionActions').classList.toggle('hide',!mode);document.querySelector('#selectionCount').textContent=selected.size+' selected';document.querySelector('#applySelection').textContent=mode==='edit'?'Edit selected':'Delete selected';document.querySelector('#applySelection').disabled=!selected.size;document.querySelectorAll('.loan-choice').forEach(x=>x.onchange=()=>{if(mode==='edit')selected.clear();if(x.checked)selected.add(x.value);else selected.delete(x.value);draw();});
    document.querySelectorAll('#loanRows tr').forEach((card,index)=>{
      const loan=filtered[(page-1)*perPage+index];
      if(!loan)return;
      card.tabIndex=0;
      card.setAttribute('aria-label',`${loan.reference}, ${borrowerName(loan)||loan.manager_name||'borrower'}, open loan`);
      const activate=()=>{
        if(mode){const choice=card.querySelector('.loan-choice');if(choice){choice.checked=!choice.checked;choice.dispatchEvent(new Event('change',{bubbles:true}));}return;}
        location.hash='#/loans/'+loan.id;
      };
      card.addEventListener('click',event=>{if(!event.target.closest('a,button,input,select,textarea'))activate();});
      card.addEventListener('keydown',event=>{if(event.target===card&&(event.key==='Enter'||event.key===' ')){event.preventDefault();activate();}});
    });
    document.querySelectorAll('.delete-loan-btn').forEach(btn=>{
      btn.onclick=async()=>{
        const ref=btn.dataset.ref;
        if(!confirm(`Are you sure you want to permanently delete loan "${ref}"? This action cannot be undone.`))return;
        btn.disabled=true;
        try{
          await api('/accounts/'+btn.dataset.id,{method:'DELETE'});
          await renderLoans();
        }catch(err){
          btn.disabled=false;
          alert(err.message);
        }
      };
    });
  }

  for(const [id,m] of [['editMode','edit'],['deleteMode','delete']])document.querySelector('#'+id).onclick=()=>{mode=m;selected.clear();document.querySelector('#listLoanMore').open=false;draw();};document.querySelector('#cancelSelection').onclick=()=>{mode='';selected.clear();draw();};document.querySelector('#applySelection').onclick=async()=>{if(mode==='edit'){location.hash='#/loans/'+[...selected][0]+'?edit=1';return;}const ids=[...selected];if(!ids.length||!confirm('Delete '+ids.length+' selected loans? This cannot be undone.'))return;let failed=0;for(const id of ids)try{await api('/accounts/'+id,{method:'DELETE'});}catch{failed++;}if(failed)alert(failed+' loans could not be deleted.');await renderLoans();};
  const typeBtn=document.querySelector('#loanTypeBtn'),typeMenu=document.querySelector('#loanTypeMenu'),typeDropdown=document.querySelector('#loanTypeDropdown'),typeBtnText=document.querySelector('#loanTypeBtnText');
  const updateTypeBtnText=()=>{
    const checked=[...document.querySelectorAll('.loan-type-cb:checked')];
    if(!checked.length||checked.length===3){if(typeBtnText)typeBtnText.textContent='All types';}
    else{const labels=checked.map(cb=>cb.closest?.('label')?.querySelector?.('span')?.textContent||cb.value);if(typeBtnText)typeBtnText.textContent=labels.join(', ');}
  };
  if(typeBtn&&typeMenu&&typeDropdown){
    typeBtn.onclick=e=>{if(e&&e.stopPropagation)e.stopPropagation();const open=typeMenu.classList.toggle('hide');typeDropdown.classList.toggle('open',!open);typeBtn.setAttribute('aria-expanded',String(!open));};
    if(typeof document!=='undefined'&&document.addEventListener){
      document.addEventListener('click',e=>{if(typeDropdown&&(!typeDropdown.contains||!typeDropdown.contains(e.target))){typeMenu.classList.add('hide');typeDropdown.classList.remove('open');typeBtn.setAttribute('aria-expanded','false');}});
    }
  }
  document.querySelectorAll('.list-controls input,.list-controls select').forEach(x=>x.oninput=()=>{page=1;draw();});
  document.querySelectorAll('.loan-type-cb').forEach(cb=>{cb.onchange=()=>{updateTypeBtnText();page=1;draw();};});
  for(const id of ['loanStatus','loanSort']){const select=document.querySelector('#'+id),wrap=document.querySelector('[data-select='+id+']'),trigger=document.querySelector('#'+id+'Trigger');if(!select||!wrap||!trigger)continue;const items=[...document.querySelectorAll('#'+id+'Options .loan-select-option')];const sync=()=>{const chosen=items.find(item=>item.dataset.value===select.value);document.querySelector('#'+id+'Trigger .loan-select-value').textContent=chosen?.textContent||select.value;items.forEach(item=>item.setAttribute('aria-selected',String(item.dataset.value===select.value)));};const close=()=>{wrap.classList.remove('open');trigger.setAttribute('aria-expanded','false');};trigger.onclick=()=>{const opening=!wrap.classList.contains('open');document.querySelectorAll('.loan-custom-select.open').forEach(other=>{other.classList.remove('open');other.querySelector('.loan-select-trigger')?.setAttribute('aria-expanded','false');});wrap.classList.toggle('open',opening);trigger.setAttribute('aria-expanded',String(opening));};trigger.onkeydown=event=>{if(event.key==='ArrowDown'){event.preventDefault();wrap.classList.add('open');trigger.setAttribute('aria-expanded','true');items[0]?.focus();}else if(event.key==='Escape')close();};items.forEach((item,index)=>{item.onclick=()=>{select.value=item.dataset.value;sync();close();page=1;draw();trigger.focus();};item.onkeydown=event=>{if(event.key==='Escape'){close();trigger.focus();}if(event.key==='ArrowDown'||event.key==='ArrowUp'){event.preventDefault();items[(index+(event.key==='ArrowDown'?1:items.length-1))%items.length]?.focus();}};});sync();}
  if(!window.loanMenuDismissBound){document.addEventListener?.('click',event=>{document.querySelectorAll('.loans-page .loan-more[open]').forEach(menu=>{if(!menu.contains(event.target))menu.open=false;});document.querySelectorAll('.loans-page .loan-custom-select.open').forEach(menu=>{if(!menu.contains(event.target)){menu.classList.remove('open');menu.querySelector('.loan-select-trigger')?.setAttribute('aria-expanded','false');}});});document.addEventListener?.('keydown',event=>{if(event.key==='Escape'){document.querySelectorAll('.loans-page .loan-more[open]').forEach(menu=>menu.open=false);document.querySelectorAll('.loans-page .loan-custom-select.open').forEach(menu=>{menu.classList.remove('open');menu.querySelector('.loan-select-trigger')?.setAttribute('aria-expanded','false');});}});window.loanMenuDismissBound=true;}
  document.querySelector('#prevLoans').onclick=()=>{page--;draw();};
  document.querySelector('#nextLoans').onclick=()=>{page++;draw();};
  draw();
}
const contactRowMarkup=(c)=>`<div class="contact-row"><div class="field"><label>Label</label><input class="contact-label" type="text" value="${esc(c.label)}" placeholder="Phone Number"></div><div class="field"><label>Phone</label><input class="contact-phone" type="tel" value="${esc(c.phoneNumber||'')}"></div><label class="inline contact-primary-label"><input class="contact-primary" type="radio" name="primaryContact" ${c.isPrimary?'checked':''}> Primary</label><button class="button ghost remove-row" type="button">Remove</button></div>`;
async function renderParties(params=new URLSearchParams()){
  await loadParties();const tab=['borrowers','partners'].includes(params.get('tab'))?params.get('tab'):'borrowers',id=params.get('id'),edit=params.get('edit'),add=params.has('add'),returnTo=params.get('return'),record=state.parties.find(p=>p.id===(id||edit));
  const editContacts=(edit&&tab==='borrowers')?((await api('/parties/'+edit)).contacts||[]):[];
  const initialContacts=editContacts.length?editContacts.map(c=>({label:c.label,phoneNumber:c.phone_number,isPrimary:c.is_primary})):[{label:'Phone Number',phoneNumber:'',isPrimary:false}];
  const contactsField=`<div class="field full contacts-field"><label>Phone Numbers</label><div id="contactRows">${initialContacts.map(contactRowMarkup).join('')}</div><button type="button" class="button secondary small" id="addContactRow">+ Add Phone Number</button></div>`;
  const belongs=p=>tab==='partners'?/INVESTOR|MANAGER|OWNER/i.test(p.roles||''):isBorrower(p);
  const list=state.parties.filter(belongs),tabs=['borrowers','partners'].map(t=>`<a class="${tab===t?'active':''}" href="#/parties?tab=${t}">${t[0].toUpperCase()+t.slice(1)}</a>`).join('');
  const form=(add||edit)?`<section class="card directory-profile"><h2>${edit?'Edit':'Add'} ${tab==='partners'?'partner':'borrower'}</h2><form id="party-form"><div class="form-grid">${field('name',tab==='borrowers'?'Borrower name (company or individual)':'Partner name','text',record?.name||params.get('name')||'','required')}${tab==='partners'?`<div class="field"><label for="kind">Classification</label><select id="kind" name="kind"><option value="PERSON" ${record?.kind==='PERSON'?'selected':''}>Individual</option><option value="ORGANIZATION" ${record?.kind==='ORGANIZATION'?'selected':''}>Company</option></select></div><div class="field"><label>Responsibilities</label><label class="inline"><input id="roleInvestor" type="checkbox" ${/INVESTOR/i.test(record?.roles||'')||(!record&&returnTo!=='manager')?'checked':''}> Capital contributor</label><label class="inline"><input id="roleManager" type="checkbox" ${/MANAGER/i.test(record?.roles||'')||(!record&&returnTo==='manager')?'checked':''}> External manager</label></div>`:''}${tab==='borrowers'?contactsField:field('phone','Phone','tel',record?.phone||'')}${field('address','Address','text',record?.address||'')}<div class="field full"><label for="notes">Notes</label><textarea id="notes" name="notes">${esc(record?.notes||'')}</textarea></div>${edit?`<label class="inline"><input type="checkbox" name="active" ${record?.active?'checked':''}> Active</label>`:''}</div><div class="form-actions"><button class="button" type="submit">${edit?'Save changes':'Save record'}</button><a class="button secondary" href="${returnTo?'#/new':'#/parties?tab='+tab}">Cancel</a>${edit?`<button class="button danger delete-party-btn" type="button" data-id="${record.id}" data-name="${esc(record.name)}" style="margin-left:auto">Delete</button>`:''}<span class="form-error" role="alert"></span></div></form></section>`:'';
  shell('parties',`${heading('DIRECTORY','Borrowers & Partners','Use the company name as the borrower. Individual borrowers can be added here too.',`<a class="button" href="#/parties?tab=${tab}&add=1${returnTo?'&return='+encodeURIComponent(returnTo):''}">＋ Add ${tab==='partners'?'partner':'borrower'}</a>`)}<div class="directory-tabs">${tabs}</div><div class="field" style="max-width:360px;margin-bottom:18px"><label for="directorySearch">Search ${tab}</label><input id="directorySearch" type="search" placeholder="Name or phone"></div><section class="card"><div class="card-head"><h2>${tab[0].toUpperCase()+tab.slice(1)}</h2>${pill(`${list.length} records`)}</div>${list.length?`<div class="table-wrap"><table class="table directory-table"><thead><tr><th>Name</th><th>Phone</th>${tab==='partners'?'<th>Type</th>':''}<th>Loans</th>${tab==='borrowers'?'<th>Bounced Cheques</th>':''}<th>Status</th><th></th></tr></thead><tbody>${list.map(p=>`<tr><td><a class="text-link" href="#/parties?tab=${tab}&id=${p.id}">${esc(p.name)}</a></td><td>${esc((tab==='borrowers'?p.primary_phone:p.phone)||'—')}</td>${tab==='partners'?`<td>${esc(p.kind==='PERSON'?'Individual':'Company')}</td>`:''}<td>${p.loan_count||0}</td>${tab==='borrowers'?`<td>${Number(p.bounced_cheque_count)>0?p.bounced_cheque_count:'—'}</td>`:''}<td>${pill(p.active?'Active':'Inactive',p.active?'':'gray')}</td><td><a class="text-link" href="#/parties?tab=${tab}&edit=${p.id}">Edit</a> · <button class="button-link danger delete-party-btn" data-id="${p.id}" data-name="${esc(p.name)}" type="button">Delete</button></td></tr>`).join('')}</tbody></table></div>`:empty(`No ${tab} found. Add the first record.`)}</section>${form}<div id="directoryProfile"></div>`, 'Directory');
  document.querySelector('#directorySearch').oninput=ev=>{const term=ev.target.value.toLocaleLowerCase();document.querySelectorAll('.directory-table tbody tr').forEach(row=>row.classList.toggle('hide',!row.textContent.toLocaleLowerCase().includes(term)));};
  if(add||edit)document.querySelector('#party-form')?.scrollIntoView({behavior:'smooth',block:'start'});
  const contactRow=(label='',phone='',primary=false)=>{const div=document.createElement('div');div.className='contact-row';div.innerHTML=contactRowMarkup({label,phoneNumber:phone,isPrimary:primary});div.querySelector('.remove-row').onclick=()=>div.remove();document.querySelector('#contactRows')?.append(div);};
  const addContactBtn=document.querySelector('#addContactRow');if(addContactBtn)addContactBtn.onclick=()=>contactRow(`Phone Number ${document.querySelectorAll('.contact-row').length+1}`);
  const wireDeleteParty=()=>{
    document.querySelectorAll('.delete-party-btn').forEach(btn=>{
      btn.onclick=async()=>{
        const pName=btn.dataset.name;
        if(!confirm(`Are you sure you want to permanently delete "${pName}"?`))return;
        btn.disabled=true;
        try{
          await api('/parties/'+btn.dataset.id,{method:'DELETE'});
          location.hash='#/parties?tab='+tab;
          await renderParties(params);
        }catch(err){
          btn.disabled=false;
          alert(err.message);
        }
      };
    });
  };
  wireDeleteParty();
  const f=document.querySelector('#party-form');if(f)f.onsubmit=async ev=>{ev.preventDefault();const data=Object.fromEntries(new FormData(f));data.kind=tab==='partners'?data.kind:(record?.kind||'ORGANIZATION');data.roles=tab==='partners'?[f.querySelector('#roleInvestor').checked?'INVESTOR':'',f.querySelector('#roleManager').checked?'MANAGER':''].filter(Boolean).join(','):(record?.roles||'BORROWER');if(tab==='partners'&&!data.roles){error(f,Error('Choose at least one responsibility.'));return;}data.active=edit?f.elements.namedItem('active').checked:true;if(tab==='borrowers'){try{data.contacts=collectContactRows([...f.querySelectorAll('.contact-row')].map(row=>({label:row.querySelector('.contact-label').value,phoneNumber:row.querySelector('.contact-phone').value,isPrimary:row.querySelector('.contact-primary').checked})));}catch(err){error(f,err);return;}}try{const saved=edit?await api('/parties/'+edit,{method:'PATCH',body:JSON.stringify(data)}):await post('/parties',data);if(returnTo){sessionStorage.setItem('newDirectorySelection',JSON.stringify({id:saved.id,role:returnTo}));location.hash='#/new';}else location.hash='#/parties?tab='+tab+'&id='+saved.id;}catch(err){error(f,err);}};
  if(id){const detail=await api('/parties/'+id);document.querySelector('#directoryProfile').innerHTML=`<section class="card directory-profile"><div class="card-head"><div><h2>${esc(detail.record.name)}</h2><p class="card-sub">${esc(detail.record.address||'')}${detail.record.notes?' · '+esc(detail.record.notes):''}</p></div><div><a class="button secondary" href="#/parties?tab=${tab}&edit=${id}">Edit</a><button class="button danger small delete-party-btn" data-id="${id}" data-name="${esc(detail.record.name)}" type="button" style="margin-left:8px">Delete</button></div></div><h2>Linked loans</h2>${detail.loans.length?`<div class="table-wrap"><table class="table"><thead><tr><th>Reference</th><th>Recorded face</th><th>Collected</th><th>Still to collect</th><th>Status</th></tr></thead><tbody>${detail.loans.map(a=>`<tr><td><a class="text-link" href="#/loans/${a.id}">${esc(a.reference)}</a></td><td class="money">${fmt(a.face_paise)}</td><td class="money">${fmt(a.collected_paise)}</td><td class="money">${fmt(a.face_paise-a.collected_paise)}</td><td>${pill(a.status)}</td></tr>`).join('')}</tbody></table></div>`:empty('No linked loans yet.')}</section>`;wireDeleteParty();}
}

async function renderNew(){
  try{await loadParties();}catch{}const externalManagers=await api('/external-managers'),people=state.parties.filter(p=>p.id!==state.me.ownerPartyId),today=localDate();
  shell('new',`<div class="new-loan-page"><header class="new-loan-header"><div><h1>Add Loan</h1><p>Enter loan details and generate the repayment schedule.</p></div><a href="#/loans">Cancel</a></header>
  <form id="loan-form" class="new-loan-layout"><div class="new-loan-fields">
  <section class="new-loan-section"><div class="new-loan-section-head"><span>01</span><h2>Borrower &amp; Loan Type</h2></div><div class="new-loan-form-grid"><div class="field new-loan-wide"><label for="accountType">Loan type</label><select id="accountType" name="accountType"><option value="solo">Ayyappan Loan</option><option value="joint">Joint Loan</option><option value="external">External Investment</option></select></div><div class="field hide external-manager-field new-loan-wide" id="managerField"><label for="managerId">Through</label><input class="directory-filter" type="search" data-target="managerId" placeholder="Find external manager" aria-label="Find external manager"><select id="managerId" name="managerId" aria-label="Through external manager">${options(externalManagers,'','Select external manager')}</select></div><div class="field" id="borrowerField"><label for="borrowerInput" id="borrowerLbl">Borrower / Company Name</label><div class="ba-wrap"><input id="borrowerInput" type="text" autocomplete="off" class="ba-input" placeholder="Type to search or add..." aria-autocomplete="list" aria-expanded="false" aria-controls="borrowerDropdown"><div id="borrowerDropdown" class="ba-dropdown" role="listbox" hidden></div></div><select id="borrowerId" name="borrowerId" class="hide" aria-hidden="true">${borrowerSelectOptions(people)}</select></div>${field('contactName','Contact person (optional)','text','','maxlength="120" placeholder="Name, if known"')}</div></section>
  <section class="new-loan-section"><div class="new-loan-section-head"><span>02</span><h2>Loan Details</h2></div><div class="new-loan-form-grid new-loan-terms">${field('face','Loan Amount (₹)','text','1000000','inputmode="decimal" required')}${field('rate','Interest (%)','text','10','inputmode="decimal" required')}<div class="field hide" id="commissionField">${field('commissionPercent','Mediator Commission (%, optional)','text','','inputmode="decimal"').replace('<div class="field">','').replace('</div>','')}</div>${field('agreementDate','Loan date','date',today,'required')}<div class="field"><label for="ownerCashSource">Ayyappan paid from</label><select id="ownerCashSource" name="ownerCashSource"><option value="MANAGED">Cash held for lending</option><option value="OUTSIDE">Other personal cash</option></select></div><div class="field new-loan-wide"><label for="notes">Notes (optional)</label><textarea id="notes" name="notes" placeholder="Add a note"></textarea></div></div></section>
  <section class="new-loan-section hide" id="partnersSection"><div class="new-loan-section-head"><span>03</span><h2>Contributors</h2><button type="button" id="addPartner">Add investor</button></div><div class="field"><label for="basis">Enter each investor's</label><select id="basis" name="basis"><option value="FACE_SHARE">Share of total to collect</option><option value="NET_CASH">Amount invested</option></select></div><div id="partnerRows"></div><div class="new-loan-remainder" id="ownerRemainder">Ayyappan’s remainder: —</div></section>
  <section class="new-loan-section"><div class="new-loan-section-head"><span>04</span><h2>Installment Schedule</h2></div><label class="new-loan-toggle" id="scheduleToggleWrap"><input type="checkbox" id="hasSchedule" checked> Add installment dates</label><div id="scheduleFields"><div class="new-loan-form-grid new-loan-schedule"><div class="field"><label for="scheduleMode">Installment method</label><select id="scheduleMode"><option value="COUNT">Number of installments</option><option value="AMOUNT">Amount per installment</option><option value="MANUAL">Custom amounts</option></select></div><div class="field" id="countField">${field('count','Number of installments','number','10','min="1" max="1000"').replace('<div class="field">','').replace('</div>','')}</div><div class="field hide" id="amountField">${field('installmentAmount','Amount per installment (₹)','text','','inputmode="decimal"').replace('<div class="field">','').replace('</div>','')}</div>${field('firstDate','First Payment Date','date',addDays(today,7))}${field('intervalDays','Payment Every (Days)','number','7','min="1" max="3650"')}<div class="field"><label for="weekday">Payment Day (Optional)</label><select id="weekday"><option value="">Use first payment date</option>${['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'].map((name,i)=>`<option value="${i}">${name}</option>`).join('')}</select></div></div><div class="hide" id="groupsField"><div id="groupRows"></div><button type="button" id="addGroup">Add amount group</button></div><div class="new-loan-preview-action"><button type="button" id="previewSchedule">Generate Schedule</button><details><summary>Custom Installments</summary><div id="customSplitRows"><div class="custom-split-row"><input class="split-amount" inputmode="decimal" placeholder="Amount e.g. 50000" aria-label="Split amount"><span aria-hidden="true">×</span><input class="split-count" type="number" min="1" step="1" value="1" placeholder="Count" aria-label="Split count"><button class="split-remove" type="button" aria-label="Remove row" hidden>✕</button></div></div><button id="addSplitRow" type="button">+ Add row</button><small>Must add up to the loan amount.</small><div id="splitTotal" aria-live="polite"></div><span id="splitError" class="split-error" role="alert"></span></details></div><div id="schedulePreview" aria-live="polite"></div></div></section>
  </div><aside class="new-loan-review"><div class="new-loan-review-head"><h2>Loan Summary</h2><span>Calculated from loan details</span></div><div class="new-loan-review-body"><div class="new-loan-review-row"><span>Loan Amount</span><strong id="preview-loan">—</strong></div><div class="new-loan-review-main"><span id="preview-net-label">Amount Given</span><strong id="preview-net">—</strong></div><div class="new-loan-review-row"><span id="preview-interest-label">Interest Amount</span><strong id="preview-interest">—</strong></div><div class="new-loan-review-row hide" id="previewCommissionRow"><span>Mediator Commission</span><strong id="preview-commission">—</strong></div><div class="new-loan-review-row hide" id="previewDisbursementRow"><span>Borrower Disbursement</span><strong id="preview-disbursement">—</strong></div><div class="new-loan-review-row"><span>Total to Collect</span><strong id="preview-face">—</strong></div><span id="preview-profit" class="hide"></span></div><div class="new-loan-review-actions"><button type="submit">Save Loan</button><span class="form-error" role="alert"></span></div></aside></form></div>`, 'Add Loan');
  const f=document.querySelector('#loan-form');
  function partnerRow(){const rule=externalManagers.find(item=>item.id===f.managerId.value),eligible=people.filter(p=>p.active&&/INVESTOR/i.test(p.roles||'')&&(f.accountType.value!=='external'||rule?.allowedContributorIds.includes(p.id)));const div=document.createElement('div');div.className='partner-row';div.innerHTML=`<div class="field"><label>Contributor</label><input class="directory-filter" type="search" placeholder="Search partners"><select class="partner-id">${options(eligible,'','Select contributor')}</select>${f.accountType.value==='joint'?'<a class="text-link add-directory" data-role="partner" href="#/parties?tab=partners&add=1&return=partner">＋ Add New Partner</a>':''}</div><div class="field"><label>Amount (₹)</label><input class="partner-amount" inputmode="decimal" placeholder="e.g. 300000"></div><div class="field"><label>How partner paid</label><select class="partner-custody"><option value="NEW_HELD">Gave cash to Ayyappan for this loan</option><option value="ALREADY_HELD">Used cash Ayyappan already held</option><option value="DIRECT">Paid borrower or manager directly</option></select></div><button class="button ghost remove-row" type="button">Remove</button>`;div.querySelector('.remove-row').onclick=()=>{div.remove();preview();};div.querySelector('.partner-amount').oninput=preview;document.querySelector('#partnerRows').append(div);}
  function groupRow(){const div=document.createElement('div');div.className='group-row';div.innerHTML=`<div class="field"><label>Amount per installment (₹)</label><input class="group-amount" inputmode="decimal" placeholder="100000"></div><div class="field"><label>Count</label><input class="group-count" type="number" min="1" placeholder="9"></div><button class="button ghost remove-row" type="button">Remove</button>`;div.querySelector('.remove-row').onclick=()=>div.remove();document.querySelector('#groupRows').append(div);}
  function conditional(resetContributors=false){const type=f.accountType.value,ext=type==='external',rule=externalManagers.find(item=>item.id===f.managerId.value),showContributors=type==='joint'||(ext&&rule?.arrangement==='MANAGED_POOL');if(resetContributors)f.querySelector('#partnerRows').replaceChildren();f.querySelector('#commissionField').classList.toggle('hide',type!=='solo');f.querySelector('#managerField').classList.toggle('hide',!ext);f.querySelector('#partnersSection').classList.toggle('hide',!showContributors);f.querySelector('.new-loan-section:has(#scheduleFields)').classList.toggle('hide',ext);f.querySelector('#scheduleToggleWrap').classList.add('hide');f.querySelector('#hasSchedule').checked=!ext;f.querySelector('#scheduleFields').classList.toggle('hide',ext);f.querySelector('#borrowerLbl').textContent=ext?'Underlying borrower (optional)':'Borrower / Company Name';f.querySelector('label[for="face"]').textContent=ext&&rule?.arrangement==='MANAGED_POOL'?'Recorded Pool Amount (₹)':ext?'Investment Amount (₹)':'Loan Amount (₹)';preview();}
  function scheduleConditional(){const mode=f.querySelector('#scheduleMode').value;f.querySelector('#countField').classList.toggle('hide',mode!=='COUNT');f.querySelector('#amountField').classList.toggle('hide',mode!=='AMOUNT');f.querySelector('#groupsField').classList.toggle('hide',mode!=='MANUAL');}
  function preview(){try{const face=rupees(f.face.value),rate=f.rate.value.trim();if(!/^\d{1,2}(\.\d{1,4})?$/.test(rate)||face<=0n)throw Error();const [w,p='']=rate.split('.'),numerator=BigInt(w+p),denominator=10n**BigInt(p.length),rawInterest=(face*numerator*2n+100n*denominator)/(200n*denominator);
    const commissionRaw=f.accountType.value==='solo'?(f.commissionPercent?.value||'').trim():'';
    let commission=0n;
    if(commissionRaw&&/^\d{1,2}(\.\d{1,4})?$/.test(commissionRaw)){const [cw,cp='']=commissionRaw.split('.'),cNumerator=BigInt(cw+cp),cDenominator=10n**BigInt(cp.length);commission=(face*cNumerator*2n+100n*cDenominator)/(200n*cDenominator);}
    const interest=rawInterest-2n*commission,net=face-interest,disbursement=face-(rawInterest-commission),hasCommission=commission>0n;
    for(const [id,value] of [['preview-loan',face],['preview-face',face],['preview-interest',interest],['preview-net',net],['preview-profit',interest],['preview-commission',commission],['preview-disbursement',disbursement]])f.querySelector('#'+id).textContent=fmt(value);
    f.querySelector('#previewCommissionRow').classList.toggle('hide',!hasCommission);f.querySelector('#previewDisbursementRow').classList.toggle('hide',!hasCommission);
    f.querySelector('#preview-net-label').textContent=hasCommission?'Total Cash Out':'Amount Given';f.querySelector('#preview-interest-label').textContent=hasCommission?'Net Expected Profit':'Interest Amount';
    const rule=externalManagers.find(item=>item.id===f.managerId.value),hasPartners=f.accountType.value==='joint'||f.accountType.value==='external'&&rule?.arrangement==='MANAGED_POOL',basis=f.basis.value,used=hasPartners?[...f.querySelectorAll('.partner-amount')].reduce((n,x)=>n+rupees(x.value),0n):0n,total=basis==='NET_CASH'?net:face;f.querySelector('#ownerRemainder').textContent=`Ayyappan’s remaining ${basis==='NET_CASH'?'net cash':'face-value share'}: ${used>total?'Exceeds recorded scope':fmt(total-used)}`;}catch{for(const id of ['preview-loan','preview-face','preview-interest','preview-net','preview-profit','preview-commission','preview-disbursement'])f.querySelector('#'+id).textContent='—';f.querySelector('#preview-net-label').textContent='Amount Given';f.querySelector('#preview-interest-label').textContent='Interest Amount';f.querySelector('#previewCommissionRow').classList.add('hide');f.querySelector('#previewDisbursementRow').classList.add('hide');}}
  f.accountType.onchange=()=>conditional(true);f.querySelector('#scheduleMode').onchange=scheduleConditional;f.face.oninput=preview;f.rate.oninput=preview;f.commissionPercent.oninput=preview;f.basis.onchange=preview;f.querySelector('#addPartner').onclick=partnerRow;f.querySelector('#addGroup').onclick=groupRow;groupRow();conditional();scheduleConditional();
  const draftRaw=sessionStorage.getItem('loanDraft');if(draftRaw){try{const draft=JSON.parse(draftRaw);for(const [key,value] of Object.entries(draft.fields)){const input=f.querySelector('#'+key);if(input){if(input.type==='checkbox')input.checked=value;else input.value=value;}}f.querySelector('#groupRows').replaceChildren();(draft.groups.length?draft.groups:[{}]).forEach(g=>{groupRow();const row=f.querySelector('.group-row:last-child');row.querySelector('.group-amount').value=g.amount||'';row.querySelector('.group-count').value=g.count||'';});draft.partners.forEach(p=>{partnerRow();const row=f.querySelector('.partner-row:last-child');row.querySelector('.partner-id').value=p.id||'';row.querySelector('.partner-amount').value=p.amount||'';row.querySelector('.partner-custody').value=p.custody||'NEW_HELD';});conditional();scheduleConditional();preview();}catch{sessionStorage.removeItem('loanDraft');}}
  const selectedRaw=sessionStorage.getItem('newDirectorySelection');if(selectedRaw){try{const selected=JSON.parse(selectedRaw);if(selected.role==='borrower'){f.borrowerId.value=selected.id;const _p=people.find(x=>x.id===selected.id),_bi=f.querySelector('#borrowerInput');if(_p&&_bi)_bi.value=_p.name;}else if(selected.role==='manager')f.managerId.value=selected.id;else if(selected.role==='partner'){if(!f.querySelector('.partner-row'))partnerRow();f.querySelector('.partner-row:last-child .partner-id').value=selected.id;}sessionStorage.removeItem('newDirectorySelection');}catch{}}
  const managerSelect=document.querySelector('#managerId');
  managerSelect.onchange=()=>conditional(true);
  f.addEventListener('input',ev=>{if(!ev.target.classList.contains('directory-filter'))return;const select=ev.target.nextElementSibling,term=ev.target.value.toLocaleLowerCase();[...select.options].forEach(option=>{if(option.value)option.hidden=!option.textContent.toLocaleLowerCase().includes(term);});});
  f.addEventListener('click',ev=>{const link=ev.target.closest('.add-directory');if(!link)return;const fields={};f.querySelectorAll('input[id],select[id],textarea[id]').forEach(input=>{if(!input.closest('.partner-row,.group-row'))fields[input.id]=input.type==='checkbox'?input.checked:input.value;});sessionStorage.setItem('loanDraft',JSON.stringify({fields,partners:[...f.querySelectorAll('.partner-row')].map(row=>({id:row.querySelector('.partner-id').value,amount:row.querySelector('.partner-amount').value,custody:row.querySelector('.partner-custody').value})),groups:[...f.querySelectorAll('.group-row')].map(row=>({amount:row.querySelector('.group-amount').value,count:row.querySelector('.group-count').value}))}));});
  {const _in=f.querySelector('#borrowerInput'),_dr=f.querySelector('#borrowerDropdown'),_hid=f.querySelector('#borrowerId');if(_in&&_dr&&_hid){const _list=people.filter(p=>isBorrower(p)&&p.active);let _idx=-1;const _close=()=>{_dr.hidden=true;_idx=-1;_in.setAttribute('aria-expanded','false');};const _pick=p=>{_in.value=p.name;_hid.value=p.id;_close();};const _nav=d=>{const its=[..._dr.querySelectorAll('.ba-item')];if(!its.length)return;_idx=Math.max(0,Math.min(_idx+d,its.length-1));its.forEach((el,i)=>el.classList.toggle('ba-active',i===_idx));};const _draft=name=>{const flds={};f.querySelectorAll('input[id],select[id],textarea[id]').forEach(inp=>{if(!inp.closest('.partner-row,.group-row'))flds[inp.id]=inp.type==='checkbox'?inp.checked:inp.value;});sessionStorage.setItem('loanDraft',JSON.stringify({fields:flds,partners:[...f.querySelectorAll('.partner-row')].map(r=>({id:r.querySelector('.partner-id').value,amount:r.querySelector('.partner-amount').value,custody:r.querySelector('.partner-custody').value})),groups:[...f.querySelectorAll('.group-row')].map(r=>({amount:r.querySelector('.group-amount').value,count:r.querySelector('.group-count').value}))}));};const _show=term=>{const q=term.trim().toLocaleLowerCase();const matches=(!q?_list:_list.filter(p=>p.name.toLocaleLowerCase().includes(q)).sort((a,b)=>(b.name.toLocaleLowerCase().startsWith(q)|0)-(a.name.toLocaleLowerCase().startsWith(q)|0))).slice(0,12);_dr.innerHTML='';matches.forEach(p=>{const el=document.createElement('div');el.className='ba-item';el.setAttribute('role','option');el.dataset.bid=p.id;el.textContent=p.name;el.onmousedown=e=>{e.preventDefault();_pick(p);};_dr.append(el);});if(term.trim()){const el=document.createElement('div');el.className='ba-item ba-add';el.setAttribute('role','option');el.textContent=`+ Add new borrower: "${term.trim()}"`;el.onmousedown=e=>{e.preventDefault();_draft(term.trim());location.hash='#/parties?tab=borrowers&add=1&name='+encodeURIComponent(term.trim())+'&return=borrower';};_dr.append(el);}_dr.hidden=!_dr.children.length;_in.setAttribute('aria-expanded',String(!_dr.hidden));_idx=-1;};_in.oninput=()=>{_hid.value='';_show(_in.value);};_in.onfocus=()=>_show(_in.value);_in.onblur=()=>setTimeout(_close,150);_in.onkeydown=e=>{if(_dr.hidden)return;const its=[..._dr.querySelectorAll('.ba-item')];if(e.key==='ArrowDown'){e.preventDefault();_nav(1);}else if(e.key==='ArrowUp'){e.preventDefault();_nav(-1);}else if(e.key==='Enter'&&_idx>=0){e.preventDefault();const it=its[_idx];if(it.classList.contains('ba-add')){const name=_in.value.trim();_draft(name);location.hash='#/parties?tab=borrowers&add=1&name='+encodeURIComponent(name)+'&return=borrower';}else{const p=_list.find(x=>x.id===it.dataset.bid);if(p)_pick(p);}}else if(e.key==='Escape')_close();};}}
  const scheduleValues=()=>{const schedule={mode:f.querySelector('#scheduleMode').value,firstDate:f.firstDate.value,intervalDays:f.intervalDays.value,weekday:f.weekday.value,count:f.count.value,amount:f.installmentAmount.value,groups:[...f.querySelectorAll('.group-row')].map(row=>({amount:row.querySelector('.group-amount').value.trim(),count:row.querySelector('.group-count').value}))};const split=parseCustomRows([...f.querySelectorAll('.custom-split-row')].map(row=>({amount:row.querySelector('.split-amount').value,count:row.querySelector('.split-count').value})),rupees(f.face.value));if(split.error)throw Error(split.error);if(split.groups.length)return {...schedule,mode:'MANUAL',count:'',amount:'',groups:split.groups};return schedule;};
  let previewKey='',previewRows=[];
  const syncSchedule=()=>{
    let invalid=false,stale=false;
    if(!f.querySelector('#hasSchedule').checked){f.querySelector('#splitError').textContent='';f.querySelector('.new-loan-review button[type="submit"]').disabled=false;return;}
    const rows=[...f.querySelectorAll('.custom-split-row')];
    const face=rupees(f.face.value);
    const split=parseCustomRows(rows.map(row=>({amount:row.querySelector('.split-amount').value,count:row.querySelector('.split-count').value})),face);
    f.querySelector('#splitTotal').textContent=`Split total ${fmt(split.total)} of ${fmt(face)}`;
    rows.forEach((row,index)=>{for(const input of [row.querySelector('.split-amount'),row.querySelector('.split-count')]){const bad=index===split.invalid;input.classList.toggle('split-invalid',bad);input.setAttribute('aria-invalid',String(bad));}});
    try{
      const schedule=scheduleValues();
      f.querySelector('#splitError').textContent='';
      stale=f.querySelector('#hasSchedule').checked&&previewKey!==JSON.stringify({face:f.face.value.trim(),schedule});
      invalid=stale;
    }catch(err){f.querySelector('#splitError').textContent=err.message;invalid=true;}
    if(f.querySelector('#hasSchedule').checked&&previewRows.length){
      const edits=[...f.querySelectorAll('.preview-amount')];
      if(edits.length){
        const scheduled=edits.reduce((sum,input)=>sum+rupees(input.value),0n);
        const datesValid=[...f.querySelectorAll('.preview-date')].every(input=>Boolean(input.value));
        const amountsValid=edits.every(input=>rupees(input.value)>0n);
        const difference=face-scheduled;
        invalid=invalid||!datesValid||!amountsValid||difference!==0n;
        f.querySelector('#scheduleTotal').textContent=`Scheduled Total: ${fmt(scheduled)}`;
        f.querySelector('#scheduleDifference').textContent=`Difference: ${difference<0n?'−':''}${fmt(difference<0n?-difference:difference)}`;
        const match=f.querySelector('#scheduleMatch');
        match.textContent=stale?'Regenerate to apply changed terms':!datesValid||!amountsValid?'Check the dates and amounts':difference===0n?'Schedule matches loan amount':'Schedule differs from loan amount';
        match.className=!stale&&datesValid&&amountsValid&&difference===0n?'schedule-match':'schedule-mismatch';
      }
    }
    const save=f.querySelector('.new-loan-review button[type="submit"]');
    if(save)save.disabled=invalid;
  };
  const splitRows=f.querySelector('#customSplitRows');const updateSplitRemove=()=>{const rows=[...splitRows.querySelectorAll('.custom-split-row')];rows.forEach(row=>row.querySelector('.split-remove').hidden=rows.length===1);};
  f.querySelector('#addSplitRow').onclick=()=>{const row=document.createElement('div');row.className='custom-split-row';row.innerHTML='<input class="split-amount" inputmode="decimal" placeholder="Amount e.g. 50000" aria-label="Split amount"><span aria-hidden="true">×</span><input class="split-count" type="number" min="1" step="1" value="1" placeholder="Count" aria-label="Split count"><button class="split-remove" type="button" aria-label="Remove row">✕</button>';splitRows.append(row);updateSplitRemove();syncSchedule();row.querySelector('.split-amount').focus();};
  splitRows.onclick=ev=>{const button=ev.target.closest('.split-remove');if(!button)return;button.closest('.custom-split-row').remove();updateSplitRemove();syncSchedule();};
  f.addEventListener('input',syncSchedule);f.addEventListener('change',syncSchedule);syncSchedule();
  f.addEventListener('click',ev=>{if(ev.target.closest('#addGroup, .group-row .remove-row'))syncSchedule();});
  f.querySelector('#previewSchedule').onclick=async()=>{
    const edited=previewRows.some((row,index)=>{
      const date=f.querySelector(`.preview-date[data-index="${index}"]`),amount=f.querySelector(`.preview-amount[data-index="${index}"]`);
      return date&&amount&&(date.value!==row.date||rupees(amount.value)!==BigInt(row.amount));
    });
    if(edited&&!confirm('Generate a new schedule? Your edited dates and amounts will be replaced.'))return;
    const button=f.querySelector('#previewSchedule');
    try{
      const schedule=scheduleValues(),key=JSON.stringify({face:f.face.value.trim(),schedule});
      button.disabled=true;button.textContent='Generating…';
      previewKey='';syncSchedule();
      const rows=await post('/schedule/preview',{face:f.face.value.trim(),schedule});
      previewKey=key;previewRows=rows;
      f.querySelector('#schedulePreview').innerHTML=`<div class="section-title">Review ${rows.length} installments</div><div class="table-wrap"><table class="table"><thead><tr><th>No.</th><th>Due Date</th><th>Installment Amount</th></tr></thead><tbody>${rows.map((r,i)=>`<tr><td>${String(i+1).padStart(2,'0')}</td><td><input class="preview-date" type="date" data-index="${i}" value="${esc(r.date)}" aria-label="Installment ${i+1} due date"></td><td><input class="preview-amount" inputmode="decimal" data-index="${i}" value="${rawMoney(r.amount)}" aria-label="Installment ${i+1} amount"></td></tr>`).join('')}</tbody></table></div><div class="new-loan-schedule-footer"><span>${rows.length} installments</span><strong id="scheduleTotal">Scheduled Total: ${fmt(rows.reduce((n,r)=>n+BigInt(r.amount),0n))}</strong><span id="scheduleDifference">Difference: ₹0.00</span><span id="scheduleMatch" class="schedule-match">Schedule matches loan amount</span></div><p class="new-loan-schedule-hint">Edit dates or amounts directly in the table.</p>`;
      f.querySelector('.new-loan-review .form-error').textContent='';
      syncSchedule();
    }catch(err){previewKey='';error(f,err);syncSchedule();}
    finally{button.disabled=false;button.textContent='Generate Schedule';}
  };
  f.onsubmit=async ev=>{
    ev.preventDefault();
    const type=f.accountType.value,external=type==='external';
    const rule=externalManagers.find(item=>item.id===f.managerId.value);
    if(external&&!rule){error(f,Error('Choose Ganesh or True Finance in Through.'));return;}
    if(!external&&!f.borrowerId.value){error(f,Error('Choose a borrower before saving.'));return;}
    const typeValue=type==='solo'?'SOLO_SELF_MANAGED':type==='joint'?'JOINT_SELF_MANAGED':'EXTERNAL';
    const arrangement=external?rule.arrangement:'NONE';
    const partners=(type==='joint'||external&&arrangement==='MANAGED_POOL')?[...f.querySelectorAll('.partner-row')].map(row=>({partyId:row.querySelector('.partner-id').value,amount:row.querySelector('.partner-amount').value.trim()})):[];
    if(type==='joint'&&!partners.length){error(f,Error('Add another contributor for a Joint Loan.'));return;}
    let schedule=null;
    if(!external){
      try{schedule=scheduleValues();}catch(err){f.querySelector('#splitError').textContent=err.message;syncSchedule();return;}
      if(previewKey!==JSON.stringify({face:f.face.value.trim(),schedule})){error(f,Error('Generate the current schedule before saving.'));return;}
      schedule.overrides=previewRows.map((row,index)=>{const date=f.querySelector(`.preview-date[data-index="${index}"]`).value,amount=f.querySelector(`.preview-amount[data-index="${index}"]`).value.trim();return date!==row.date||rupees(amount)!==BigInt(row.amount)?{index,date,amount}:null;}).filter(Boolean);
    }
    const save=f.querySelector('.new-loan-review button[type="submit"]');
    try{
      save.disabled=true;save.textContent='Saving…';
      const result=await post('/accounts',{type:typeValue,arrangement,borrowerId:f.borrowerId.value||null,managerId:external?f.managerId.value:null,face:f.face.value.trim(),rate:f.rate.value.trim(),commissionPercent:type==='solo'?f.commissionPercent.value.trim():'',agreementDate:f.agreementDate.value,notes:f.notes.value,contactName:f.elements.namedItem('contactName').value,basis:f.basis.value,partners,ownerCashSource:f.ownerCashSource.value,partnerCustody:[...f.querySelectorAll('.partner-row')].map(row=>({partyId:row.querySelector('.partner-id').value,custody:row.querySelector('.partner-custody').value})),schedule});
      sessionStorage.removeItem('loanDraft');location.hash='#/loans/'+result.id;
    }catch(err){error(f,err);}finally{save.textContent='Save Loan';syncSchedule();}
  };
}

const documentCategoryLabel=c=>({AGREEMENT:'Agreement',CHEQUE:'Cheque',BORROWER_DOCUMENT:'Borrower Document',OTHER:'Other'}[c]||c);
function documentsTable(docs){
  if(!docs.length)return empty('No documents uploaded for this loan yet.');
  return `<table class="table loan-detail-documents-table"><thead><tr><th>File</th><th>Category</th><th>Date</th><th>Size</th><th></th></tr></thead><tbody>${docs.map(d=>`<tr><td>${esc(d.original_filename)}</td><td>${pill(documentCategoryLabel(d.category))}</td><td>${esc(shortDate(d.created_at.slice(0,10)))}</td><td class="mini muted">Original: ${humanSize(d.original_size_bytes)} → Stored: ${humanSize(d.stored_size_bytes)}</td><td><div class="loan-detail-document-actions"><button type="button" class="button secondary small doc-preview" data-id="${esc(d.id)}">Preview</button><button type="button" class="button secondary small doc-download" data-id="${esc(d.id)}">Download</button><button type="button" class="button danger small doc-delete" data-id="${esc(d.id)}">Delete</button></div></td></tr>`).join('')}</tbody></table>`;
}

async function renderDetail(id,openEdit=false){
  if(!state.parties||!state.parties.length){try{await loadParties();}catch{}}
  const [d,docsResult]=await Promise.all([api('/accounts/'+id),api('/accounts/'+id+'/documents').catch(()=>null)]);
  const a=d.account,external=a.type==='EXTERNAL',configuredManagers=external?await api('/external-managers'):[],partnerRows=d.contributions.filter(c=>c.party_id!==state.me.ownerPartyId),open=d.installments.filter(i=>i.paid_paise<i.amount_paise),isDefaulted=a.status==='DEFAULTED'||a.status==='STOPPED_PAYING';
  const docs=docsResult||[],documentsUnavailable=docsResult===null;
  const installmentOptions='<option value="">Select installment</option>'+open.map(i=>`<option value="${i.id}">#${i.sequence_no} · ${esc(i.due_date)} · ${fmt(i.amount_paise-i.paid_paise)} remaining</option>`).join('');

  const detailDate=value=>shortDate(value).replace(/^(\d) /,'0$1 ');
  const headerName = `<h1>${esc(borrowerName(a)||(external?`Investment through ${a.manager_name||'external manager'}`:'Borrower not set'))}</h1>`;
  const investorColors=d.contributions.map((_,i)=>`var(--ld-investor-${i%6+1})`);
  const totalCapital=d.contributions.reduce((sum,c)=>sum+c.net_paise,0);
  let capitalOffset=0;
  const capitalSlices=d.contributions.map((c,i)=>{const start=capitalOffset;capitalOffset+=totalCapital?c.net_paise/totalCapital*100:0;return `${investorColors[i]} ${start}% ${capitalOffset}%`;}).join(',');
  const maxProfit=Math.max(1,...d.contributions.map(c=>c.profit_paise));
  const canConfirm=i=>!external&&a.status==='ACTIVE'&&i.cheque_id&&i.cheque_status==='PENDING'&&i.due_date<localDate()&&i.paid_paise<i.amount_paise;
  const canEditContributors=a.type==='JOINT_SELF_MANAGED'||external&&a.arrangement==='MANAGED_POOL';
  const throughRule=configuredManagers.find(manager=>manager.id===a.manager_id);
  const contributorChoices=state.parties.filter(person=>person.id!==state.me.ownerPartyId&&(person.active||partnerRows.some(row=>row.party_id===person.id))&&/INVESTOR/i.test(person.roles||'')&&(!external||throughRule?.allowedContributorIds.includes(person.id)));
  const editContributorRow=(row=null)=>`<div class="partner-row edit-partner-row"><div class="field"><label>Contributor</label><select class="partner-id">${options(contributorChoices,row?.party_id||'','Select contributor')}</select></div><div class="field"><label>Amount (₹)</label><input class="partner-amount" inputmode="decimal" value="${row?rawMoney(row.entered_paise):''}" placeholder="e.g. 300000"></div><div class="field"><label>How partner paid</label><select class="partner-custody">${[['NEW_HELD','Gave cash to Ayyappan for this loan'],['ALREADY_HELD','Used cash Ayyappan already held'],['DIRECT','Paid borrower or manager directly']].map(([value,label])=>`<option value="${value}" ${value===(d.cashChoices?.partnerCustody?.find(item=>item.partyId===row?.party_id)?.custody||'NEW_HELD')?'selected':''}>${label}</option>`).join('')}</select></div><button class="button ghost remove-row" type="button">Remove</button></div>`;
  const externalReceiptsUnknown=external&&d.receipts.length===0;

  shell('loans',`<div class="loan-detail-page"><header class="loan-detail-hero"><div class="loan-detail-identity">${headerName}<div class="loan-detail-meta"><span>${esc(a.reference)}</span><span>${esc(external?'Externally managed':a.type==='JOINT_SELF_MANAGED'?'Jointly funded':'Solo')}</span><span>${statusPill(a)}</span></div></div><div class="loan-detail-terms"><div><span>Agreement date</span><strong>${esc(detailDate(a.agreement_date))}</strong></div><div><span>Loan amount</span><strong class="loan-detail-face">${fmt(a.face_paise)}</strong></div><div><span>Interest %</span><strong>${esc(a.rate_text)}%</strong></div><div><span>${a.commission_percent?'Net expected profit':'Interest amount'}</span><strong>${fmt(a.interest_paise)}</strong></div></div><div class="loan-detail-actions"><div class="status-action-wrap"><label for="accountStatusSelect" class="mini muted">Loan status</label><select id="accountStatusSelect" class="status-select" aria-label="Change loan status"><option value="ACTIVE" ${a.status==='ACTIVE'?'selected':''}>Active</option><option value="COMPLETED" ${a.status==='COMPLETED'?'selected':''}>Completed</option><option value="DEFAULTED" ${isDefaulted?'selected':''}>Defaulted (Stopped paying)</option></select></div><details class="loan-more"><summary aria-label="Loan actions">⋯</summary><div><button class="button secondary" id="editLoanBtn" type="button">Edit loan</button><button class="button danger" id="deleteLoanDetailBtn" type="button">Delete loan</button></div></details><a class="button secondary" href="#/loans">All loans</a></div></header>
  ${a.commission_percent?`<div class="loan-detail-commission"><div><span>Entered Interest</span><strong>${esc(a.rate_text)}%</strong></div><div><span>Mediator Commission</span><strong>${esc(a.commission_percent)}% · ${fmt(a.commission_paise)}</strong></div><div><span>Effective Borrower Interest</span><strong>${((a.face_paise-a.net_paise+a.commission_paise)/a.face_paise*100).toFixed(1)}% · ${fmt(a.face_paise-a.net_paise+a.commission_paise)}</strong></div><div><span>Borrower Disbursement</span><strong>${fmt(a.net_paise-a.commission_paise)}</strong></div><div><span>Net Expected Profit</span><strong>${(a.interest_paise/a.face_paise*100).toFixed(1)}% · ${fmt(a.interest_paise)}</strong></div></div>`:''}
  ${isDefaulted?`<div class="banner" style="background:#fae3de;border-color:#e8aca3;color:#852c21;margin-top:22px"><strong>Defaulted / Stopped Paying</strong> — Borrower has completely stopped paying the debt back. Cheque collections for this loan are suspended from daily operational worklists.</div>`:a.status==='COMPLETED'?`<div class="banner green" style="margin-top:22px"><strong>Completed</strong> — This loan has been completed and fully settled.</div>`:''}

  <section id="editLoanSection" class="card hide edit-loan-section">
    <div class="card-head">
      <div>
        <h2>Edit Loan Agreement · ${esc(a.reference)}</h2>
        <p class="card-sub">Update company/borrower, agreement terms, rate, status, or notes.</p>
      </div>
      <button class="button ghost small" type="button" id="closeEditLoanBtn">✕ Close</button>
    </div>
    <form id="edit-loan-form">
      <div class="form-grid">
        <div class="field">
          <label for="editBorrowerId">Borrower</label>
          <select id="editBorrowerId" name="borrowerId">
            ${borrowerSelectOptions(state.parties, a.borrower_id)}
          </select>
        </div>
        ${external ? `
        <div class="field">
          <label for="editManagerId">Through</label>
          <select id="editManagerId" name="managerId">
            ${options(configuredManagers, a.manager_id)}
          </select>
        </div>` : ''}
        ${canEditContributors?`<div class="field full"><label for="editBasis">Enter each contributor's</label><select id="editBasis"><option value="FACE_SHARE" ${d.contributions[0]?.input_basis==='FACE_SHARE'?'selected':''}>Share of total to collect</option><option value="NET_CASH" ${d.contributions[0]?.input_basis==='NET_CASH'?'selected':''}>Amount invested</option></select><div id="editPartnerRows">${partnerRows.map(editContributorRow).join('')}</div><button class="button secondary small" id="editAddPartner" type="button">Add contributor</button><div class="mini muted">Ayyappan receives the remaining share.</div></div>`:''}
        ${field('contactName','Contact person (optional)','text',a.contact_name||'','maxlength="120"')}
        ${field('agreementDate','Agreement date','date',a.agreement_date,'required')}
        ${field('rate','Discount rate (%)','text',a.rate_text,'inputmode="decimal" required')}
        ${a.type==='SOLO_SELF_MANAGED'?field('commissionPercent','Mediator Commission (%, optional)','text',a.commission_percent||'','inputmode="decimal"'):''}
        <div class="field"><label for="editOwnerCashSource">Ayyappan paid from</label><select id="editOwnerCashSource" name="ownerCashSource"><option value="MANAGED" ${d.cashChoices?.ownerCashSource!=='OUTSIDE'?'selected':''}>Cash held for lending</option><option value="OUTSIDE" ${d.cashChoices?.ownerCashSource==='OUTSIDE'?'selected':''}>Other personal cash</option></select></div>
        ${d.receipts.length===0 ? field('face','Recorded face value (₹)','text',(a.face_paise/100).toFixed(0),'inputmode="decimal" required') : ''}
        <div class="field">
          <label for="editStatus">Status</label>
          <select id="editStatus" name="status">
            <option value="ACTIVE" ${a.status==='ACTIVE'?'selected':''}>Active</option>
            <option value="COMPLETED" ${a.status==='COMPLETED'?'selected':''}>Completed</option>
            <option value="DEFAULTED" ${isDefaulted?'selected':''}>Defaulted (Stopped paying)</option>
          </select>
        </div>
        <div class="field full">
          <label for="editNotes">Notes</label>
          <textarea id="editNotes" name="notes">${esc(a.notes||'')}</textarea>
        </div>
      </div>
      ${d.receipts.length>0 ? `<div class="banner">Payments have already been recorded on this loan (${fmt(d.collected_paise)} collected). Borrower, date, rate, status, and notes can be edited. To change face value, reverse receipts first.</div>` : ''}
      <div class="form-actions" style="margin-top:16px">
        <button class="button" type="submit">Save changes</button>
        <button class="button secondary" type="button" id="cancelEditLoanBtn">Cancel</button>
        <button class="button danger" type="button" id="deleteLoanInEditBtn" style="margin-left:auto">Delete this loan</button>
        <span class="form-error" role="alert"></span>
      </div>
    </form>
  </section>

  <section class="loan-detail-overview" aria-label="Financial overview"><div><span>${a.commission_percent?'Total Cash Out':'Amount Given'}</span><strong>${fmt(a.net_paise)}</strong></div><div><span>${external?'Recorded collections':'Amount Collected'}</span><strong>${externalReceiptsUnknown?'Not tracked':fmt(d.collected_paise)}</strong></div><div><span>${external?'Remaining from recorded collections':'Yet to Collect'}</span><strong>${externalReceiptsUnknown?'Not tracked':fmt(Math.max(0,a.face_paise-d.collected_paise))}</strong></div></section>
  <section class="loan-detail-section"><div class="loan-detail-section-head"><div><h2>Installment Details</h2><span>${d.installments.length} installments</span></div><div class="loan-detail-section-actions">${!external?'<a class="button secondary small" href="/api/accounts/'+id+'/schedule.pdf">Download Repayment Schedule PDF</a>':''}<button id="toggle-installments" type="button" aria-expanded="true" aria-controls="installmentBody" aria-label="Collapse installment details">⌄</button></div></div><div id="installmentBody">${d.installments.length?`<div class="table-wrap"><table class="table loan-detail-installments"><thead><tr><th>Date</th><th>Installment Amount</th><th>Remaining on Installment</th><th>Status / Actions</th></tr></thead><tbody>${d.installments.map(i=>`<tr><td>${esc(detailDate(i.due_date))}</td><td class="money">${fmt(i.amount_paise)}</td><td class="money">${fmt(Math.max(0,i.amount_paise-i.paid_paise))}</td><td><div class="loan-detail-result">${i.cheque_status==='PASSED'?pill('Passed'):i.cheque_status==='BOUNCED'?pill('Bounced','red'):i.paid_paise>=i.amount_paise?pill('Paid'):i.due_date<localDate()?pill('Pending','amber'):pill('Scheduled','gray')}${canConfirm(i)?`<div class="loan-detail-result-actions"><button type="button" class="cheque-result-detail passed" data-id="${esc(i.cheque_id)}" data-status="PASSED">✓ Paid / Passed</button><button type="button" class="cheque-result-detail bounced" data-id="${esc(i.cheque_id)}" data-status="BOUNCED">Bounce</button></div>`:''}</div></td></tr>`).join('')}</tbody></table></div>`:empty('No dated installment plan is recorded for this externally managed investment.')}</div></section>
  <section class="loan-detail-section"><div class="loan-detail-section-head"><h2>Investor Analytics</h2><button class="button secondary small" id="toggle-allocation" type="button" aria-expanded="false" aria-controls="allocation">Show Investor Analytics</button></div><div id="allocation" class="hide">${d.contributions.length===1?`<div class="loan-detail-solo"><div><span>Net capital</span><strong>${fmt(d.contributions[0].net_paise)}</strong></div><div><span>Expected interest</span><strong>${fmt(d.contributions[0].profit_paise)}</strong></div></div>`:`<div class="loan-detail-charts"><div class="loan-detail-chart"><h3>Capital Contribution Split</h3><div class="loan-detail-donut" style="background:conic-gradient(${capitalSlices})"><div><span>Total net capital</span><strong>${fmt(totalCapital)}</strong></div></div><div class="loan-detail-legend">${d.contributions.map((c,i)=>`<div><i style="background:${investorColors[i]}"></i><span>${esc(c.party_name)}</span><strong>${fmt(c.net_paise)}</strong><small>${totalCapital?(c.net_paise/totalCapital*100).toFixed(1):'0'}%</small></div>`).join('')}</div></div><div class="loan-detail-chart"><h3>Expected Interest by Contributor</h3><div class="loan-detail-bars">${d.contributions.map((c,i)=>`<div class="loan-detail-bar-item"><strong title="${fmt(c.profit_paise)}">${fmt(c.profit_paise)}</strong><div class="loan-detail-bar-track"><div style="height:${Math.max(6,c.profit_paise/maxProfit*100)}%;background:${investorColors[i]}"></div></div><span>${esc(c.party_name)}</span></div>`).join('')}</div><p>Expected amounts, based on the loan agreement.</p></div></div>`}</div></section>
  ${external?`<section class="loan-detail-section external-return"><div class="loan-detail-section-head"><h2>Record Return</h2><span>Only money actually received from ${esc(a.manager_name||'the manager')}</span></div><form id="receipt-form" class="form-grid"><div class="field"><label for="returnAmount">Amount received (₹)</label><input id="returnAmount" name="amount" inputmode="decimal" required></div><div class="field"><label for="returnDate">Date received</label><input id="returnDate" name="receivedDate" type="date" value="${localDate()}" required></div><div class="field"><label for="returnMethod">Method</label><select id="returnMethod" name="method"><option value="BANK_TRANSFER">Bank transfer</option><option value="CASH">Cash</option><option value="CHEQUE">Cheque cleared</option></select></div><div class="field"><label for="returnReference">Reference (optional)</label><input id="returnReference" name="reference"></div><div class="form-actions"><button class="button" type="submit">Record Return</button><span class="form-error" role="alert"></span></div></form>${d.receipts.length?`<div class="table-wrap"><table class="table"><thead><tr><th>Date</th><th>Amount</th><th>Method</th><th></th></tr></thead><tbody>${d.receipts.filter(r=>!r.reversal_of).map(r=>`<tr><td>${esc(shortDate(r.received_date))}</td><td class="money">${fmt(r.amount_paise)}</td><td>${esc(r.method.replaceAll('_',' ').toLowerCase())}</td><td>${r.reversed?'Reversed':`<button type="button" class="button secondary small reverse-receipt" data-id="${esc(r.id)}">Reverse</button>`}</td></tr>`).join('')}</tbody></table></div>`:''}</section>`:''}
  <section class="loan-detail-section loan-detail-information"><div class="loan-detail-section-head"><h2>Account Information</h2><button type="button" id="toggle-account-info" aria-expanded="false" aria-controls="accountInfoBody">Show details</button></div><div id="accountInfoBody" class="hide"><table class="table"><tbody>${borrowerName(a)?`<tr><td>Borrower</td><td><strong>${esc(borrowerName(a))}</strong></td></tr>`:''}${a.contact_name?`<tr><td>Contact person</td><td>${esc(a.contact_name)}</td></tr>`:''}<tr><td>Agreement date</td><td>${esc(detailDate(a.agreement_date))}</td></tr><tr><td>Loan type</td><td>${esc(labelType(a))}</td></tr>${external?`<tr><td>Through</td><td>${esc(a.manager_name||'—')}</td></tr>`:''}${a.notes?`<tr><td>Notes</td><td>${esc(a.notes)}</td></tr>`:''}</tbody></table></div></section>
  <section class="loan-detail-section loan-detail-documents"><div class="loan-detail-section-head"><h2>Documents</h2><button type="button" id="toggle-documents" aria-expanded="true" aria-controls="documentsBody">Hide</button></div><div id="documentsBody">${documentsUnavailable?'<p class="mini muted">Documents are unavailable right now. Try reloading this page.</p>':`<div class="doc-uploader"><div class="doc-uploader-head"><label for="documentCategory">Category</label><select id="documentCategory" class="doc-category-select" aria-label="Document category"><option value="AGREEMENT">Agreement</option><option value="CHEQUE">Cheque</option><option value="BORROWER_DOCUMENT">Borrower Document</option><option value="OTHER" selected>Other</option></select></div><div class="doc-dropzone" id="docDropzone" tabindex="0" role="button" aria-label="Upload a document: click or drag and drop"><input id="documentFile" type="file" accept=".pdf,.jpg,.jpeg,.png,.webp" multiple class="doc-file-input"><div class="doc-dropzone-icon">${ICONS.docUpload}</div><p class="doc-dropzone-text"><strong>Click here</strong> to upload your file or drag and drop.</p><p class="doc-dropzone-hint">Supported format: PDF, JPG, PNG, WebP (10MB each)</p></div><div class="doc-upload-list" id="docUploadList">${(docUploadsLoanId===id?[...docUploads.values()]:[]).reverse().map(docUploadItemHtml).join('')}</div></div><div class="table-wrap">${documentsTable(docs)}</div>`}</div></section>
  </div>`, 'Loan details');

  if(external)document.querySelector('#returnMethod')?.closest?.('.field')?.insertAdjacentHTML?.('afterend','<div class="field"><label for="returnDestination">Money received into</label><select id="returnDestination" name="cashDestination"><option value="MANAGED">Cash held for lending</option><option value="OUTSIDE">Other personal cash</option></select></div>');
  const typeTag=document.querySelector('.loan-detail-meta span:nth-child(2)');if(typeTag)typeTag.textContent=external?`External Investment · Through ${a.manager_name||'—'}`:labelType(a);
  if(external){const faceLabel=document.querySelector('.loan-detail-terms div:nth-child(2) span'),capitalLabel=document.querySelector('.loan-detail-overview div:first-child span');if(faceLabel)faceLabel.textContent=a.arrangement==='MANAGED_POOL'?'Recorded pool amount':'Investment amount';if(capitalLabel)capitalLabel.textContent=a.arrangement==='MANAGED_POOL'?'Recorded pool net capital':'Own net capital';}

  const statusSel=document.querySelector('#accountStatusSelect');
  if(statusSel){
    statusSel.onchange=async()=>{
      const newStatus=statusSel.value;
      const label=newStatus==='COMPLETED'?'Completed':newStatus==='DEFAULTED'?'Defaulted (Stopped paying)':'Active';
      if(!confirm(`Update loan status to "${label}"?`)){statusSel.value=a.status;return;}
      statusSel.disabled=true;
      try{await post(`/accounts/${id}/status`,{status:newStatus});await renderDetail(id);}
      catch(err){statusSel.disabled=false;statusSel.value=a.status;alert(err.message);}
    };
  }

  const editBtn=document.querySelector('#editLoanBtn');
  const editSection=document.querySelector('#editLoanSection');
  const closeEdit=()=>editSection?.classList.add('hide');
  if(openEdit&&editSection)editSection.classList.remove('hide');
  if(editBtn&&editSection){
    editBtn.onclick=()=>{
      editSection.classList.toggle('hide');
      if(!editSection.classList.contains('hide'))editSection.scrollIntoView({behavior:'smooth'});
    };
    const closeBtn=document.querySelector('#closeEditLoanBtn');if(closeBtn)closeBtn.onclick=closeEdit;
    const cancelBtn=document.querySelector('#cancelEditLoanBtn');if(cancelBtn)cancelBtn.onclick=closeEdit;
    const ef=document.querySelector('#edit-loan-form');
    if(ef){
      if(canEditContributors){
        const rows=ef.querySelector('#editPartnerRows');
        ef.querySelector('#editAddPartner').onclick=()=>rows.insertAdjacentHTML('beforeend',editContributorRow());
        rows.onclick=event=>{const remove=event.target.closest('.remove-row');if(remove)remove.closest('.edit-partner-row').remove();};
      }
      ef.onsubmit=async ev=>{
        ev.preventDefault();
        const data=Object.fromEntries(new FormData(ef));
        if(canEditContributors){data.basis=ef.querySelector('#editBasis').value;data.partners=[...ef.querySelectorAll('.edit-partner-row')].map(row=>({partyId:row.querySelector('.partner-id').value,amount:row.querySelector('.partner-amount').value.trim()}));data.partnerCustody=[...ef.querySelectorAll('.edit-partner-row')].map(row=>({partyId:row.querySelector('.partner-id').value,custody:row.querySelector('.partner-custody').value}));}
        try{
          await api('/accounts/'+id,{method:'PATCH',body:JSON.stringify(data)});
          await renderDetail(id);
        }catch(err){
          error(ef,err);
        }
      };
    }
  }

  const doDeleteLoan=async()=>{
    if(!confirm(`Are you sure you want to permanently delete loan "${a.reference}"? This action cannot be undone.`))return;
    try{
      await api('/accounts/'+id,{method:'DELETE'});
      location.hash='#/loans';
    }catch(err){
      alert(err.message);
    }
  };
  const delBtn1=document.querySelector('#deleteLoanDetailBtn');if(delBtn1)delBtn1.onclick=doDeleteLoan;
  const delBtn2=document.querySelector('#deleteLoanInEditBtn');if(delBtn2)delBtn2.onclick=doDeleteLoan;

  document.querySelector('#toggle-allocation').onclick=ev=>{const box=document.querySelector('#allocation');box.classList.toggle('hide');const expanded=!box.classList.contains('hide');ev.currentTarget.textContent=expanded?'Hide Investor Analytics':'Show Investor Analytics';ev.currentTarget.setAttribute('aria-expanded',String(expanded));};
  const installmentToggle=document.querySelector('#toggle-installments');if(installmentToggle){const body=document.querySelector('#installmentBody'),key='loanInstallmentsCollapsed:'+id;const collapsed=localStorage.getItem(key)==='1';body.classList.toggle('hide',collapsed);installmentToggle.setAttribute('aria-expanded',String(!collapsed));installmentToggle.onclick=()=>{const next=!body.classList.contains('hide');body.classList.toggle('hide',next);installmentToggle.setAttribute('aria-expanded',String(!next));localStorage.setItem(key,next?'1':'0');};}
  const infoToggle=document.querySelector('#toggle-account-info');if(infoToggle)infoToggle.onclick=()=>{const body=document.querySelector('#accountInfoBody');body.classList.toggle('hide');const expanded=!body.classList.contains('hide');infoToggle.textContent=expanded?'Hide details':'Show details';infoToggle.setAttribute('aria-expanded',String(expanded));};
  const docsToggle=document.querySelector('#toggle-documents');if(docsToggle)docsToggle.onclick=()=>{const body=document.querySelector('#documentsBody');body.classList.toggle('hide');const expanded=!body.classList.contains('hide');docsToggle.textContent=expanded?'Hide':'Show';docsToggle.setAttribute('aria-expanded',String(expanded));};
  if(docUploadsLoanId!==id){docUploads.clear();docUploadsLoanId=id;}
  const dropzone=document.querySelector('#docDropzone'),docFileInput=document.querySelector('#documentFile');
  if(dropzone&&docFileInput){
    const openPicker=()=>docFileInput.click();
    dropzone.onclick=openPicker;
    dropzone.onkeydown=ev=>{if(ev.key==='Enter'||ev.key===' '){ev.preventDefault();openPicker();}};
    docFileInput.onchange=()=>{if(docFileInput.files.length){queueDocUploads(id,docFileInput.files);docFileInput.value='';}};
    dropzone.ondragover=ev=>{ev.preventDefault();dropzone.classList.add('is-dragover');};
    dropzone.ondragleave=()=>dropzone.classList.remove('is-dragover');
    dropzone.ondrop=ev=>{ev.preventDefault();dropzone.classList.remove('is-dragover');if(ev.dataTransfer.files.length)queueDocUploads(id,ev.dataTransfer.files);};
  }
  renderDocUploadList(id);
  wireDocumentActionButtons(id);
  document.querySelectorAll('.cheque-result-detail').forEach(button=>button.onclick=async()=>{const status=button.dataset.status;if(!confirm(`Confirm this installment as ${status==='PASSED'?'Paid / Passed':'Bounced'}? ${status==='PASSED'?'This records a cleared payment and reduces the amount left to collect.':'The amount will remain to be collected.'}`))return;button.disabled=true;try{await post(`/cheques/${button.dataset.id}/result`,{status});await renderDetail(id);}catch(err){button.disabled=false;alert(err.message);}});
  const fundForm=document.querySelector('#fund-form');if(fundForm)fundForm.onsubmit=async ev=>{ev.preventDefault();try{await post(`/accounts/${id}/fund`,{fundedDate:fundForm.fundedDate.value});await renderDetail(id);}catch(err){error(fundForm,err);}};
  const receiptForm=document.querySelector('#receipt-form');if(receiptForm)receiptForm.onsubmit=async ev=>{ev.preventDefault();try{await post(`/accounts/${id}/receipts`,{amount:receiptForm.elements.namedItem('amount').value.trim(),method:receiptForm.elements.namedItem('method').value,cashDestination:receiptForm.elements.namedItem('cashDestination')?.value||'MANAGED',installmentId:receiptForm.elements.namedItem('installmentId')?.value||null,receivedDate:receiptForm.elements.namedItem('receivedDate').value,reference:receiptForm.elements.namedItem('reference').value});await renderDetail(id);}catch(err){error(receiptForm,err);}};
  const distributionForm=document.querySelector('#distribution-form');if(distributionForm)distributionForm.onsubmit=async ev=>{ev.preventDefault();try{await post(`/accounts/${id}/distributions`,{contributionId:distributionForm.contributionId.value,amount:distributionForm.amount.value.trim(),paidDate:distributionForm.paidDate.value,reference:distributionForm.reference.value});await renderDetail(id);}catch(err){error(distributionForm,err);}};
  document.querySelectorAll('.reverse-receipt').forEach(b=>b.onclick=async()=>{const reason=prompt('Reason for reversing this receipt:');if(!reason)return;try{await post(`/receipts/${b.dataset.id}/reverse`,{reason,receivedDate:localDate()});await renderDetail(id);}catch(err){alert(err.message);}});
}

async function renderAudit(){const rows=await api('/audit');shell('audit',`${heading('RECORD HISTORY','Activity','Recent financial and account actions. Corrections are added as events.')}
  <section class="card"><h2>Recent events</h2><div class="timeline">${rows.length?rows.map(x=>`<div class="timeline-item"><strong>${esc(x.action)} · ${esc(x.entity)}</strong><span class="mini">${esc(x.detail||x.entity_id)}</span><br><small>${esc(x.created_at)} · ${esc(x.username)}</small></div>`).join(''):empty('No activity yet.')}</div></section>`, 'Activity');}
const PAGE_KEYS=['business_dashboard','personal_dashboard','loans','receipts','cheques','distributions','parties','documents','cash','notifications','audit'];
const ACTION_KEYS=['delete_account','delete_party','reverse_receipt','confirm_cheque_result','record_distribution','delete_document'];
const pageLabel=key=>key.replace(/_/g,' ').replace(/\b\w/g,c=>c.toUpperCase());
async function renderAdminEmployees(){
  const employees=await api('/admin/employees');
  const pageCheckboxes=(selected)=>PAGE_KEYS.map(key=>`<label style="display:inline-flex;align-items:center;gap:4px;margin:4px 12px 4px 0"><input type="checkbox" name="allowedPages" value="${key}" ${selected.includes(key)?'checked':''}> ${esc(pageLabel(key))}</label>`).join('');
  const actionCheckboxes=(selected)=>ACTION_KEYS.map(key=>`<label style="display:inline-flex;align-items:center;gap:4px;margin:4px 12px 4px 0"><input type="checkbox" name="allowedActions" value="${key}" ${selected.includes(key)?'checked':''}> ${esc(pageLabel(key))}</label>`).join('');
  const rows=employees.map(emp=>{
    const isAdmin=emp.role==='ADMIN';
    // ADMIN bypasses page/action checks entirely (isAuthorized short-circuits on role==='ADMIN'), so
    // editing an ADMIN row's permissions is meaningless, and revoking the only admin is a permanent lockout (Finding 4).
    const permCell=isAdmin?'<span class="mini muted">Full access · not page/action gated</span>':`<form class="employee-permissions-form" id="employeePermForm-${esc(emp.id)}">${pageCheckboxes(emp.allowedPages||[])}<div class="employee-action-grid">${actionCheckboxes(emp.allowedActions||[])}</div><button class="button small" type="submit">Save</button></form>`;
    const actionCell=(isAdmin||emp.revokedAt)?'—':`<button class="button small secondary employee-revoke" data-id="${esc(emp.id)}" type="button">Revoke</button>`;
    return `<tr><td><strong>${esc(emp.username)}</strong><div class="muted mini">${esc(emp.email)}</div></td><td>${pill(emp.role)}</td><td>${emp.revokedAt?pill('Revoked','red'):pill('Active','green')}</td><td>${permCell}</td><td>${actionCell}</td></tr>`;
  }).join('');
  shell('admin-employees',`${heading('ADMINISTRATION','Employees','Invite employees and manage what they can see and do.')}
  <section class="card"><h2>Invite employee</h2><form id="inviteEmployeeForm">${field('email','Work email','email','','required')}<div class="employee-page-grid">${pageCheckboxes([])}</div><div class="employee-action-grid">${actionCheckboxes([])}</div><button class="button" type="submit">Send invite</button><p class="form-error" role="alert"></p></form></section>
  <section class="card"><h2>Employees</h2>${employees.length?`<div class="table-wrap"><table class="table"><thead><tr><th>Employee</th><th>Role</th><th>Status</th><th>Allowed pages &amp; actions</th><th>Actions</th></tr></thead><tbody>${rows}</tbody></table></div>`:empty('No employees yet.')}</section>`,'Employees');
  document.querySelector('#inviteEmployeeForm').onsubmit=async ev=>{ev.preventDefault();const form=ev.currentTarget;const allowedPages=[...form.querySelectorAll('input[name="allowedPages"]:checked')].map(i=>i.value);const allowedActions=[...form.querySelectorAll('input[name="allowedActions"]:checked')].map(i=>i.value);try{await post('/admin/employees',{email:form.email.value,allowedPages,allowedActions});await renderAdminEmployees();}catch(err){error(form,err);}};
  employees.forEach(emp=>{
    const permForm=document.querySelector('#employeePermForm-'+emp.id);
    if(permForm)permForm.onsubmit=async ev=>{ev.preventDefault();const allowedPages=[...ev.currentTarget.querySelectorAll('input[name="allowedPages"]:checked')].map(i=>i.value);const allowedActions=[...ev.currentTarget.querySelectorAll('input[name="allowedActions"]:checked')].map(i=>i.value);try{await api('/admin/employees/'+emp.id,{method:'PATCH',body:JSON.stringify({allowedPages,allowedActions})});await renderAdminEmployees();}catch(err){alert(err.message);}};
  });
  document.querySelectorAll('.employee-revoke').forEach(btn=>btn.onclick=async()=>{if(!confirm("Revoke this employee's access? This cannot be undone."))return;try{await api('/admin/employees/'+btn.dataset.id,{method:'PATCH',body:JSON.stringify({revoke:true})});await renderAdminEmployees();}catch(err){alert(err.message);}});
}
function defaultLandingPage(){
  if(!state.me||state.me.role==='ADMIN')return 'business';
  const routeForPage={business_dashboard:'business',personal_dashboard:'personal',loans:'loans',cheques:'cheques/today',parties:'parties',audit:'audit'};
  for(const key of state.me.allowedPages||[])if(routeForPage[key])return routeForPage[key];
  return 'business'; // shortcut: no allowedPages key maps to a standalone route for this employee; falls back to business and relies on renderBusiness's own per-widget fallbacks rather than crashing
}
async function route(){if(!state.me)return;const [path,query='']=(location.hash.replace(/^#\/?/,'')||defaultLandingPage()).split('?'),parts=path.split('/'),params=new URLSearchParams(query);try{if(parts[0]==='business')await renderBusiness(params);else if(parts[0]==='personal')await renderPersonal(params);else if(parts[0]==='cheques'&&['today','yesterday','older','followup','upcoming'].includes(parts[1]))await renderCheques(parts[1],params.get('date')||undefined,params.get('to')||undefined);else if(parts[0]==='loans'&&parts[1])await renderDetail(parts[1],params.get('edit')==='1');else if(parts[0]==='loans')await renderLoans();else if(parts[0]==='new')await renderNew();else if(parts[0]==='parties')await renderParties(params);else if(parts[0]==='audit')await renderAudit();else if(parts[0]==='admin'&&parts[1]==='employees'){if(state.me.role!=='ADMIN'){location.hash='#/business';return;}await renderAdminEmployees();}else location.hash='#/'+defaultLandingPage();}catch(err){app.innerHTML=`<div class="loading"><div><h2>Unable to load this page</h2><p>${esc(err.message)}</p><a class="button" href="#/business">Dashboard</a></div></div>`;}}
async function init(){try{const me=await api('/me');if(me.setup||me.login){state.me=null;loginPage(!!me.setup);}else{state.me=me;await route();if(typeof setTimeout!=='undefined'){setTimeout(()=>{prefetch('/dashboard/business');prefetch('/cheques?view=today');prefetch('/cheques?view=yesterday');prefetch('/accounts');prefetch('/parties');},80);}}}catch(err){app.innerHTML=`<div class="loading">${esc(err.message)}</div>`;}}
window.addEventListener('hashchange',route);init();
