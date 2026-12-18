'use strict';
// Shared by Settings and the signed-in pages. No Google account or API token.
window.FrostyFolders = (() => {
  const all = ['stock','expenses','settings','accounts'];
  const defaultSchedule = () => ({frequency:'off', time:'02:00', days:0, next:null});
  const defaults = () => ({schedule:defaultSchedule(), owned:[]});
  const api = () => window.APP_CONFIG.API;
  const marker = owner => 'frosty-folder:' + api() + ':' + owner;
  const key = cfg => marker(cfg.owner) + ':' + cfg.site;
  const supported = !!(window.isSecureContext && window.showDirectoryPicker && window.indexedDB && window.crypto?.subtle);
  const canSchedule = supported && !!navigator.locks;
  const options = {mode:'readwrite'};
  const selectedUser = () => {
    try { return JSON.parse(localStorage.getItem('user')); } catch { return null; }
  };
  const blocked = 'Allow folder access in Settings to resume saving backups.';
  const changed = 'Backup location changed. Refresh and try again.';
  function requireOwner(cfg) {
    const user = selectedUser();
    if (String(user?._id) !== cfg.owner || user?.role !== 'admin') throw new Error('Sign in again as the current administrator.');
  }
  async function request(route, method='GET', data, binary=false) {
    if (!navigator.onLine) throw new Error('An internet connection is required to reach MongoDB.');
    const headers = {'X-Frosty-Backup':'1'};
    if (data) headers['Content-Type'] = 'application/json';
    const response = await fetch(api()+'/backups'+route, { method, headers, body:data ? JSON.stringify(data) : undefined,
      credentials:'include',cache:'no-store' });
    if (!response.ok) {
      const err = await response.json().catch(() => ({}));
      throw new Error(err.message || 'Backup request failed ('+response.status+').');
    }
    return binary ? response.blob() : response.json();
  }
  function remember(cfg, value) {
    return new Promise((resolve,reject) => {
      const open = indexedDB.open('FrostyOpsBackupLocations',1);
      open.onupgradeneeded = () => open.result.createObjectStore('locations');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        try {
          const txn = db.transaction('locations',value===undefined ? 'readonly' : 'readwrite');
          const store = txn.objectStore('locations');
          const op = value===undefined ? store.get(key(cfg)) : value===null ? store.delete(key(cfg)) : store.put(value,key(cfg));
          txn.onabort = () => reject(txn.error || new Error('This browser could not remember the folder.'));
          txn.oncomplete = () => resolve(value===undefined ? (op.result || defaults()) : value);
        } catch (err) { reject(err); }
        finally { db.close(); }
      };
    });
  }
  const read = cfg => supported ? remember(cfg) : Promise.resolve(defaults());
  const lock = (cfg, fn) => navigator.locks ? navigator.locks.request(key(cfg), fn) : fn();
  async function allowed(handle) {
    if (!handle) return false;
    try { return await handle.queryPermission(options) === 'granted'; } catch { return false; }
  }
  async function choose(cfg) {
    // A real click must open the picker before any network request.
    const handle = await window.showDirectoryPicker({id:'frosty-backups',mode:'readwrite'});
    if (await handle.requestPermission(options) !== 'granted') throw new Error(blocked);
    return lock(cfg,async () => {
      const prev = await read(cfg);
      if (prev.handle && await handle.isSameEntry(prev.handle)) return;
      await remember(cfg,{ ...defaults(), handle, folderId:crypto.randomUUID() });
      localStorage.removeItem(marker(cfg.owner));
    });
  }
  async function permit(record) {
    if (!record.handle || await record.handle.requestPermission(options) !== 'granted') throw new Error(blocked);
  }
  async function forget(cfg) {
    return lock(cfg,async () => {
      await remember(cfg,null);
      localStorage.removeItem(marker(cfg.owner));
    });
  }
  // Use the same Pakistan time rules as the existing backend schedule.
  function nextRun(s, after=Date.now()) {
    if (s.frequency === 'off') return null;
    const [h,m]=s.time.split(':').map(Number);
    const offset=5*3600000, local=new Date(+after+offset);
    const day = s.frequency==='monthly' ? 1 : local.getUTCDate();
    const at = new Date(Date.UTC(local.getUTCFullYear(),local.getUTCMonth(),day,h,m));
    if (s.frequency==='weekly') at.setUTCDate(day-(at.getUTCDay()+6)%7);
    if (s.frequency==='monthly') {
      if (at<=local) at.setUTCMonth(at.getUTCMonth()+1);
    } else {
      const step=({hourly:1,six:6,daily:24,weekly:168})[s.frequency]*3600000;
      at.setTime(+at+(Math.floor((local-at)/step)+1)*step);
    }
    return +at-offset;
  }
  async function schedule(cfg,record,s) {
    if (!canSchedule) throw new Error('Use current desktop Chrome or Edge for automatic folder backups.');
    return lock(cfg,async () => {
      const saved=await read(cfg);
      if (!saved.handle || saved.folderId!==record.folderId) throw new Error(changed);
      if (s.frequency!=='off' && !(await allowed(saved.handle))) throw new Error(blocked);
      const next=nextRun(s);
      if (next!==null && !Number.isFinite(next)) throw new Error('Select a valid schedule.');
      saved.schedule={...s,next};
      saved.lastError='';
      saved.retryAfter=0;
      await remember(cfg,saved);
      if (next) localStorage.setItem(marker(cfg.owner),cfg.site);
      else localStorage.removeItem(marker(cfg.owner));
    });
  }
  const stamp = d => new Date(d).toISOString().replace(/[:.]/g,'-');
  function filename(cfg,entry) {
    const mask=all.reduce((m,g,i) => entry.groups.includes(g) ? m | (1<<i) : m,0);
    const random=crypto.randomUUID().replaceAll('-','').slice(0,20);
    return 'FrostyOps-'+cfg.site+'-'+stamp(entry.created)+'-'+entry.kind+'-'+mask+'-'+random+'.frosty';
  }
  function parseName(cfg,name) {
    const start='FrostyOps-'+cfg.site+'-';
    if (!name.startsWith(start)) return;
    const match=/^(\d{4}-\d\d-\d\dT\d\d)-(\d\d)-(\d\d)-(\d{3})Z-(manual|scheduled|safety)-(\d{1,2})-[0-9a-f]{20}\.frosty$/.exec(name.slice(start.length));
    if (!match || +match[6]<1 || +match[6]>15) return;
    const stored=Date.parse(match[1]+':'+match[2]+':'+match[3]+'.'+match[4]+'Z');
    if (Number.isFinite(stored)) return {id:name,stored,kind:match[5],groups:all.filter((g,i)=>match[6] & (1<<i))};
  }
  async function list(cfg,record,page) {
    const granted=await allowed(record.handle);
    const rows=[];
    if (granted) {
      for await (const [name,handle] of record.handle.entries()) {
        if (handle.kind!=='file') continue;
        const result=parseName(cfg,name);
        if (result) rows.push({...result,handle});
      }
    }
    rows.sort((a,b)=>b.stored-a.stored);
    const shown=rows.slice(page*10,page*10+10);
    // An interrupted write can leave an empty file. Do not count it as the
    // latest backup. Read only metadata here and authenticate on preview.
    async function inspect(entry) {
      if ('size' in entry) return;
      try { entry.size=(await entry.handle.getFile()).size; } catch { entry.size=null; }
      entry.unavailable=entry.size===null || entry.size<=36 || entry.size>cfg.max;
    }
    await Promise.all(shown.map(inspect));
    let last;
    for (const entry of rows) {
      if (entry.kind==='safety') continue;
      await inspect(entry);
      if (!entry.unavailable) { last=entry; break; }
    }
    return { granted,rows:shown,total:rows.length,last,schedule:record.schedule };
  }
  async function checksum(file) {
    const bytes=await crypto.subtle.digest('SHA-256',await file.arrayBuffer());
    return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
  }
  function download(file,name) {
    const a=document.createElement('a');
    a.href=URL.createObjectURL(file);
    a.download=name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(()=>URL.revokeObjectURL(a.href),60000);
  }
  async function write(handle,name,blob,hash) {
    const destination=await handle.getFileHandle(name,{create:true});
    const stream=await destination.createWritable();
    try { await stream.write(blob); await stream.close(); }
    catch (e) { await stream.abort().catch(()=>{}); throw e; }
    const file=await destination.getFile();
    if (file.size!==blob.size || await checksum(file)!==hash) throw new Error('Folder verification failed. Make another backup.');
  }
  async function prune(cfg,record) {
    const active=record.owned;
    const days=record.schedule.days;
    if (!days || active.length<=2) return;
    const expired=Date.now()-days*86400000;
    // Never delete a manually saved, imported, foreign or modified file.
    const kept=active.slice(0,2);
    for (const item of active.slice(2)) {
      if (item.created>=expired || parseName(cfg,item.name)?.kind!=='scheduled') { kept.push(item); continue; }
      try {
        const file=await (await record.handle.getFileHandle(item.name)).getFile();
        if (file.size===item.size && await checksum(file)===item.hash) await record.handle.removeEntry(item.name);
      } catch (err) {
        if (err.name!=='NotFoundError') {
          kept.push(item);
          record.lastError='Backup saved. Some expired copies could not be removed.';
        }
      }
    }
    record.owned=kept;
  }
  const release = id => request('/device/'+id,'DELETE').catch(()=>{});
  async function transfer(cfg, record, args, notify=()=>{}) {
    const direct = !!record?.handle;
    if (direct && !(await allowed(record.handle))) throw new Error(blocked);
    const info=await request('/device','POST',{...args,owner:cfg.owner,site:cfg.site});
    let keep=false;
    try {
      const pieces=[];
      for (let i=0; i*info.chunk<info.size; i++) {
        notify('Receiving encrypted backup · '+(i+1)+' of '+Math.ceil(info.size/info.chunk));
        pieces.push(await request('/'+info.id+'/part/'+i,'GET',null,true));
      }
      const file=new Blob(pieces,{type:'application/octet-stream'});
      const hash=await checksum(file);
      if (file.size!==info.size || (info.hash && info.hash!==hash)) throw new Error('Incomplete download. Try again.');
      const name=filename(cfg,info);
      if (direct) {
        notify('Saving and verifying the file…');
        await write(record.handle,name,file,hash);
      } else download(file,name);
      keep=args.kind==='safety';
      return {id:info.id,name,hash,created:+new Date(info.created),size:info.size,direct};
    } finally { if (!keep) await release(info.id); }
  }
  async function save(cfg,record,args,notify) {
    return lock(cfg,async () => {
      if (record?.handle && (await read(cfg)).folderId!==record.folderId) throw new Error(changed);
      return transfer(cfg,record,args,notify);
    });
  }
  async function tick(force=false) {
    const user=selectedUser();
    if (!canSchedule || user?.role!=='admin' || !user._id || !navigator.onLine || document.hidden) return;
    const owner=String(user._id), site=localStorage.getItem(marker(owner));
    if (!site) return;
    const cfg={owner,site};
    return lock(cfg,async () => {
      const record=await read(cfg);
      if (!record.handle || !record.schedule.next || record.schedule.next>Date.now() ||
          (!force && record.retryAfter>Date.now())) return;
      try {
        requireOwner(cfg);
        const result=await transfer(cfg,record,{kind:'scheduled'});
        record.schedule.next=nextRun(record.schedule);
        record.lastError='';
        record.retryAfter=0;
        record.owned.unshift({name:result.name,hash:result.hash,size:result.size,created:result.created});
        await prune(cfg,record);
      } catch (err) {
        record.lastError='Automatic backup is overdue. '+err.message;
        record.retryAfter=Date.now()+5*60000;
      }
      await remember(cfg,record);
      window.dispatchEvent(new Event('frosty-folder-updated'));
    });
  }
  const checkDue=()=>tick().catch(e=>console.warn('Folder backup check failed:',e.name));
  function start() {
    if (!canSchedule || selectedUser()?.role!=='admin') return;
    window.addEventListener('online',checkDue);
    window.addEventListener('pageshow',checkDue);
    document.addEventListener('visibilitychange',checkDue);
    window.setInterval(checkDue,60000);
    checkDue();
  }
  if (document.readyState==='loading') document.addEventListener('DOMContentLoaded',start,{once:true});
  else start();
  return { supported,canSchedule,read,choose,permit,forget,allowed,schedule,nextRun,list,save,checksum,release,tick };
})();
