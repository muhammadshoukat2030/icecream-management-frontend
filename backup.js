'use strict';
window.FrostyBackups = (() => {
    const el = id => document.getElementById('bk' + id);
    const labels = {
        stock: 'Stock, products, categories, suppliers, salesmen and all invoices',
        expenses: 'Expenses, profiles and payments',
        settings: 'Company details and bill templates',
        accounts: 'Accounts and permissions (emergency recovery only)'
    };
    const compact = { stock:'Stock & invoices', expenses:'Expenses', settings:'Company', accounts:'Accounts' };
    const types = { manual:'Manual', scheduled:'Automatic', safety:'Before restore', import:'Uploaded' };
    const names = { categories:'Categories', products:'Products', suppliers:'Suppliers', salesmen:'Salesmen',
        invoices:'Invoices', profiles:'Expense profiles', expenses:'Expense invoices', legacyPayments:'Legacy payments',
        company:'Company settings', users:'Accounts' };
    const date = stamp => new Date(stamp).toLocaleString('en-GB', {
        dateStyle:'medium', timeStyle:'short', timeZone:'Asia/Karachi'
    });
    const size = n => n == null ? 'Unavailable' : n < 1024 ? n + ' bytes' : n < 1048576 ? (n/1024).toFixed(1) + ' KB' : (n/1048576).toFixed(2) + ' MB';
    const set = (id, text) => { el(id).textContent = text; };
    const checked = id => [...el(id).querySelectorAll('input:checked')].map(box => box.value);
    const node = (tag, text) => {
        const item = document.createElement(tag);
        if (text !== undefined) item.textContent = text;
        return item;
    };
    const folders=window.FrostyFolders;
    let local, cfg, record, safety, user, busy = false, page = 0, state, preview, selectedId;
    const msg = (text, tone = '') => {
        if (el('Dialog').open) set('DialogMessage', text);
        else { set('Message', text); el('Message').dataset.tone = tone; }
    };
    async function run(fn) {
        if (busy) return;
        busy = true;
        const buttons = [...document.querySelectorAll('#backupCard button:not(:disabled)')];
        buttons.forEach(b => b.disabled = true);
        msg('Please wait…');
        try {
            const done = await fn();
            if (done !== undefined) msg(done, 'success');
        } catch (error) {
            const issue = { AbortError:'Selection canceled.', NotAllowedError:'Folder access was denied. Choose a folder you can write to.',
                NotFoundError:'The folder or file could not be found. Reconnect the drive and refresh.',
                QuotaExceededError:'There is not enough space to save this backup.' };
            msg(issue[error.name] || error.message || 'Unable to complete the request. Refresh status and try again.', 'error');
        } finally {
            buttons.forEach(b => b.disabled = false);
            busy = false;
        }
    }
    async function api(path = '', method = 'GET', body, binary = false) {
        if (!navigator.onLine) throw new Error('Connect to the internet to manage backups.');
        const headers = { 'X-Frosty-Backup':'1' };
        if (body !== undefined) {
            headers['Content-Type'] = body instanceof Blob ? 'application/octet-stream' : 'application/json';
            if (!(body instanceof Blob)) body = JSON.stringify(body);
        }
        const response = await fetch(window.APP_CONFIG.API+'/backups'+path, {
            method, credentials:'include', headers, body, cache:'no-store'
        });
        if (!response.ok) {
            const error = await response.json().catch(() => null);
            throw new Error(error?.message || 'Server request failed (' + response.status + '). Refresh the history before retrying.');
        }
        return binary ? response.blob() : response.json();
    }
    function options(id, groups) {
        el(id).replaceChildren();
        for (const key of groups) {
            const label = node('label'), box = node('input');
            box.type = 'checkbox';
            box.checked = true;
            box.value = key;
            label.append(box, document.createTextNode(labels[key]));
            el(id).append(label);
        }
    }
    async function pending() {
        const entries = await getAllFromOfflineDB(STORES.SYNC_QUEUE, { includeHeld:true });
        const count = entries.filter(op => op.status === 'pending').length;
        const held = entries.filter(op => op.status === 'restore_review');
        el('Review').hidden = !held.length;
        el('Held').replaceChildren(...held.map(op => {
            const item = node('li'), details = node('details');
            const title = [op.method, op.endpoint, op.createdAt && date(op.createdAt), 'queue #' + op.queueId];
            const redact = (key, value) => /password|secret|token|cookie|authorization/i.test(key) ? '[hidden]' : value;
            details.append(node('summary', title.filter(Boolean).join(' · ')),
                node('pre', JSON.stringify({ user:op.createdByUserId, change:op.body }, redact, 2)));
            item.append(details);
            return item;
        }));
        const mine = await getPendingSyncQueue();
        el('Sync').hidden = !mine.length;
        set('Pending', (count ? count + ' unsynced change(s) on this device. ' : '') +
            'Backups include records saved to MongoDB. Sync all devices first. Offline changes are excluded.');
        return count;
    }
    function historyButton(label, fn) {
        const b = node('button', label);
        b.type = 'button';
        b.className = 'edit-btn';
        b.addEventListener('click', () => run(fn));
        return b;
    }
    function history() {
        const root = el('History');
        root.replaceChildren();
        for (const entry of state.rows) {
            const row = node('div'), content = node('div'), buttons = node('div');
            row.className = 'bk-line bk-history';
            buttons.className = 'bk-row';
            content.append(node('strong', date(entry.stored) + ' · ' + types[entry.kind]),
                node('span', size(entry.size) + ' · ' + (entry.groups.length === 4 ? 'All data' :
                    entry.groups.map(g => compact[g]).join(', '))));
            if (local && entry.unavailable) {
                buttons.append(node('span','Unreadable or incomplete file'));
            } else if (local) {
                buttons.append(historyButton('Preview & restore', async () => upload(await entry.handle.getFile())));
            } else {
                buttons.append(historyButton('Download', () => download(entry)),
                    historyButton('Preview & restore', () => showPreview(entry.id)));
            }
            row.append(content, buttons);
            root.append(row);
        }
        if (!state.rows.length && (!local || state.granted)) root.append(node('p','No backups yet. Select Back up now to create the first copy.'));
        el('Pager').hidden = state.total <= 10;
        el('Prev').hidden = !page;
        el('More').hidden = (page+1)*10 >= state.total;
        set('Page', 'Page ' + (page+1) + ' of ' + Math.ceil(state.total/10));
    }
    function scheduleWarning(s) {
        return s.lastError || (s.frequency !== 'off' &&
            (!s.lastCheck || Date.now() - new Date(s.lastCheck) > 20*60000) ?
            'No recent scheduler check. Set up the server timer or verify that it is running.' : '');
    }
    function folderWarning(r, granted) {
        if (!granted && r.handle) return 'Folder access is paused. Choose Allow folder access or select the folder again.';
        if (r.lastError) return r.lastError;
        return r.schedule.next && r.schedule.next <= Date.now() ? 'A backup is due. Keep this tab open while it runs.' : '';
    }
    function renderFolder(r, granted) {
        const selected=!!r.handle;
        el('Choose').hidden=!folders.supported;
        el('Allow').hidden=!selected || granted;
        el('Forget').hidden=!selected;
        el('Auto').hidden=!selected || !folders.canSchedule;
        el('KeepAll').hidden=false;
        set('Choose',selected ? 'Change folder' : 'Choose backup folder');
        el('Choose').className=selected ? 'btn btn-cancel' : 'btn btn-save';
        set('FolderName',selected ? r.handle.name : 'Choose where to save backups');
        set('FolderHint', !folders.supported ?
            'This browser supports downloads. For a remembered folder, open the site in desktop Chrome or Edge over HTTPS or localhost.' :
            selected ? 'Saved on this computer. If the folder syncs to Google Drive or OneDrive, check the desktop app to confirm cloud sync.' :
            'Choose a dedicated folder on this computer, a USB drive, or inside Google Drive for desktop or OneDrive. Your browser will ask for permission.');
        set('Now', granted ? 'Back up now' : 'Download backup');
        set('Import','Restore from file');
        set('HistoryTitle','Folder history');
        set('HistoryHint',granted ?
            'Backups for this business in the selected folder, shown in Pakistan time. Use Restore from file for renamed or older archives.' :
            'Choose a folder to list saved copies, or select Restore from file to open a downloaded backup.');
        set('ScheduleHint','Scheduled copies include all groups. The first active admin tab on this device catches up after a missed run. Expiration also affects synced files.');
    }
    async function refresh() {
        const status=await api('/health');
        const version=status.restoreBuild==='R6' ? 'R6' : 'Older backend · Deploy R6 to '+window.APP_CONFIG.API;
        if (!status.configured) throw new Error('Set BACKUP_SITE and BACKUP_KEY in your backend settings first.');
        if (!status.device || !folders) throw new Error('Update both the backend and frontend with the folder patch, then reload.');
        cfg=status.device;
        if (String(user._id)!==cfg.owner) throw new Error('Your account changed. Sign in again.');
        if (local===undefined || !status.serverStorage) local=!status.serverStorage;
        el('Destinations').hidden=!status.serverStorage;
        el('Device').setAttribute('aria-pressed',String(local));
        el('Remote').setAttribute('aria-pressed',String(!local));
        el('Controls').hidden=true;
        el('Folder').hidden=!local;
        el('Retry').hidden=true;
        if (local) {
            try {
                record=await folders.read(cfg);
                state={...cfg,...await folders.list(cfg,record,page)};
            } catch (err) {
                // A disconnected disk or unavailable IndexedDB must not block
                // manual downloads or recovery from a different file.
                record=record || {schedule:{frequency:'off',time:'02:00',days:0}};
                record.lastError='Folder unavailable. Reconnect the drive or choose the folder again.';
                state={...cfg,rows:[],total:0,schedule:record.schedule,granted:false};
            }
            set('Location','This computer · Encrypted · '+version);
            renderFolder(record,state.granted);
        } else {
            state=await api('?page='+page);
            set('Location',state.storage + ' · Encrypted · '+version);
            el('Auto').hidden=false;
            el('KeepAll').hidden=true;
            set('Now','Back up now');
            set('Import','Upload backup');
            set('ScheduleHint','Scheduled copies include all groups. Requires a server scheduler.');
            set('HistoryTitle','Backup history');
            set('HistoryHint','Times are shown in Pakistan time. Preview uploaded copies to see their original date.');
        }
        set('Summary',state.last ? 'Last backup · '+date(state.last.stored)+' PKT · '+
            size(state.last.size)+(state.last.groups.length===4?' · All data':' · Selected data') :
            local ? 'Save an encrypted backup or recover a saved file.' : 'No manual or scheduled backup saved yet.');
        const s=state.schedule;
        el('Frequency').value=s.frequency;
        el('Time').value=s.time;
        el('Days').value=String(s.days);
        const warning=local ? folderWarning(record,state.granted) : scheduleWarning(s);
        const late=local && s.next && s.next<=Date.now();
        el('State').dataset.late=String(!!late);
        el('State').dataset.off=String(s.frequency==='off');
        set('State',s.frequency==='off'?'Off':late?'Overdue':s.until && +new Date(s.until)>Date.now()?'Running':'Scheduled');
        set('Next',local ? (s.next?'Next due '+date(s.next)+' PKT. ':'')+
            'Runs in this browser while an admin is signed in and the app is active. A closed browser cannot create backups.' :
            s.frequency==='off' ? 'Choose how often to back up all records.' :
            'Next due '+date(s.next)+' PKT. '+(s.lastCheck?'Scheduler last checked '+date(s.lastCheck)+' PKT.':''));
        if (late && state.granted) el('Retry').hidden=false;
        el('Warning').hidden=!warning;
        set('Warning',warning);
        history();
        el('Controls').hidden=false;
        await pending();
        return '';
    }
    async function download(entry) {
        const parts = [];
        for (let i=0; i*state.chunk<entry.size; i++) {
            msg('Downloading encrypted file · ' + (i+1) + ' of ' + Math.ceil(entry.size/state.chunk));
            parts.push(await api('/'+entry.id+'/part/'+i,'GET',undefined,true));
        }
        const file = new Blob(parts, {type:'application/octet-stream'});
        if (file.size !== entry.size) throw new Error('Incomplete download. Please try again.');
        const a = node('a');
        a.href = URL.createObjectURL(file);
        a.download = entry.id;
        document.body.append(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href),60000);
        return 'Download requested. Keep the encryption key separately from the file.';
    }
    async function upload(file) {
        if (!file.size || file.size > state.max) throw new Error('Select a .frosty archive up to ' + size(state.max) + '.');
        const token = Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2,'0')).join('');
        const total = Math.ceil(file.size/state.chunk);
        let entry;
        for (let i=0; i<total; i++) {
            msg('Verifying encrypted file · ' + (i+1) + ' of ' + total);
            entry = await api('/import/' + token + '/' + i + '/' + total + (local?'?device=1':''), 'POST',
                file.slice(i*state.chunk, (i+1)*state.chunk));
        }
        page = 0;
        if (!local) await refresh();
        await showPreview(entry.id);
    }
    function automaticRestore() {
        document.getElementById('bkRepairs')?.remove();
        const panel=node('div');
        panel.id='bkRepairs';
        el('RestoreGroups').after(panel);
        const settings=el('RestoreGroups').querySelector('[value=settings]');
        const stock=el('RestoreGroups').querySelector('[value=stock]');
        const different=preview.keepCompany && settings;
        function update() {
            const protect=different && el('Mode').value==='missing';
            if (settings) {
                settings.disabled=!!protect;
                if (protect) settings.checked=false;
            }
            panel.replaceChildren();
            if (stock?.checked && preview.pendingCnic?.length) panel.append(node('p',
                'CNIC review required for salesman IDs '+preview.pendingCnic.join(', ')+'. Conflicting entries will use PENDING-CNIC labels. Verify the correct numbers in Salesmen after recovery. Keep the original archive.'));
            if (stock?.checked && preview.autoEmails) panel.append(node('p',
                'Automatic email repair: '+preview.autoEmails+' temporary, non-deliverable address(es) will be assigned to resolve duplicate salesman contacts. Review these in Salesmen after recovery.'));
            if (different) panel.append(node('p',protect ?
                'Keeping your current company settings because they differ. To restore them, choose Replace selected groups and check Company details.' :
                settings.checked ? 'Company settings will be replaced.' : 'Current company settings will be kept. Check Company details to replace them.'));
        }
        el('RestoreGroups').onchange=update;
        el('Mode').onchange=()=>{risk();update();};
        update();
    }
    function risk() {
        const replace = el('Mode').value === 'replace';
        el('Risk').dataset.replace = String(replace);
        set('Risk', replace ?
            'This replaces every record in the selected groups. Changes made after the backup will be removed, even if the backup group is empty.' :
            'Only missing records will be added. Recovery stops if a current record is new or has changed.');
    }
    async function showPreview(id) {
        msg('Verifying the archive…');
        preview = await api('/' + id + '/preview');
        selectedId = id;
        set('Date','Backed up ' + date(preview.created) + ' PKT · Verified' +
            (preview.conflicts?.length ? ' — Possible unique index conflict. Review before restoring. '+preview.conflicts.join(' | ') : ''));
        el('Counts').replaceChildren();
        for (const [key, n] of Object.entries(preview.counts)) {
            const tr = node('tr');
            tr.append(node('td', names[key]), node('td', preview.current[key]), node('td', n));
            el('Counts').append(tr);
        }
        const groups = preview.groups.filter(g => g !== 'accounts');
        el('Restore').reset();
        el('Editable').hidden = !groups.length;
        options('RestoreGroups', groups);
        automaticRestore();
        risk();
        safety=null;
        renderSafety();
        set('DialogMessage','');
        set('Message','');
        el('Dialog').showModal();
        el('Dialog').scrollTop = 0;
    }
    function renderSafety() {
        el('Safety').hidden=!local;
        el('Approval').hidden=local && !safety?.verified;
        el('Prepare').hidden=!!safety?.verified;
        el('CheckCopy').hidden=!safety || safety.verified;
        set('Prepare',state.granted?'Save safety copy':'Download safety copy');
        set('SafetyHint',safety?.verified ? 'Verified · '+safety.name :
            safety ? 'Select the downloaded file to verify it before restoring. File name: '+safety.name :
            state.granted ? 'A full, encrypted copy will be saved in your selected folder.' :
            'Download a full copy and select it again to verify the saved file.');
    }
    async function prepareSafety() {
        if (await pending()) throw new Error('Sync your pending records before making a safety copy.');
        if (safety) await folders.release(safety.id);
        safety=null;
        const result=await folders.save(cfg,state.granted?record:null,
            {kind:'safety', source:selectedId, revision:preview.revision},msg);
        safety={...result,verified:result.direct};
        renderSafety();
        return '';
    }
    async function verifySafety(file) {
        if (!safety || file.size!==safety.size || await folders.checksum(file)!==safety.hash) {
            throw new Error('Select the exact safety file just downloaded.');
        }
        safety.verified=true;
        renderSafety();
        return '';
    }
    function cleanup() {
        el('Password').value='';
        if (local && selectedId) {
            folders.release(selectedId);
            if (safety) folders.release(safety.id);
        }
        safety=null;
        selectedId=null;
    }
    async function restore() {
        const groups = checked('RestoreGroups');

        if (!groups.length) throw new Error('Select a group to restore.');
        if (await pending()) throw new Error('Sync pending changes on this device before restoring.');
        if (local && !safety?.verified) throw new Error('Save and verify the safety copy first.');
        msg('Applying the restore. Keep this window open.');
        const body = { groups, mode:el('Mode').value, password:el('Password').value,
            confirmation:el('Confirm').value, fingerprint:preview.fingerprint, revision:preview.revision };
        if (local) body.safety={id:safety.id,hash:safety.hash};
        el('Password').value = '';
        const result = await api('/' + selectedId + '/restore', 'POST', body);
        el('Dialog').close();
        try {
            await applyRestoreGeneration(result.generation);
            sessionStorage.setItem('frostyRestoreDone', local ?
                'Restore complete. Your previous records are in the verified safety file.' :
                'Restore complete. The previous data is saved in Backup history as Before restore.');
        } catch {
            return 'Restore completed on the server. Refresh this device online before continuing.';
        }
        window.location.reload();
    }
    function init(account) {
        if (account?.role !== 'admin' || !el('Panel') || user) return;
        user = account;
        document.getElementById('backupCard').hidden = false;
        options('Groups', Object.keys(labels));
        el('Groups').onchange = () => {
            const n = checked('Groups').length;
            set('Selected', n === 4 ? 'All data selected' : n + ' of 4 groups selected');
        };
        el('Toggle').onclick = () => {
            el('Panel').hidden = !el('Panel').hidden;
            el('Toggle').setAttribute('aria-expanded', String(!el('Panel').hidden));
            set('Toggle', el('Panel').hidden ? 'Manage backups' : 'Close');
            if (!el('Panel').hidden) run(refresh);
        };
        el('Refresh').onclick = () => run(refresh);
        el('Device').onclick = () => run(async () => { local=true; page=0; return refresh(); });
        el('Remote').onclick = () => run(async () => { local=false; page=0; return refresh(); });
        el('Choose').onclick = () => run(async () => {
            if (record.handle && record.schedule.next &&
                !confirm('Changing folders turns off this browser’s old schedule. Your files stay in the old folder. Continue?')) return '';
            await folders.choose(cfg);
            page=0;
            await refresh();
            return 'Folder selected. Select Back up now to save your first copy.';
        });
        el('Allow').onclick = () => run(async () => {
            await folders.permit(record);
            await folders.tick(true);
            return refresh();
        });
        el('Forget').onclick = () => run(async () => {
            if (!confirm('Forget this folder and stop its schedule on this device? Existing files will stay in place.')) return '';
            await folders.forget(cfg);
            page=0;
            await refresh();
            return 'Folder forgotten. Your files are unchanged.';
        });
        el('Retry').onclick = () => run(async () => { await folders.tick(true); return refresh(); });
        window.addEventListener('frosty-folder-updated', () => {
            if (!busy && local && !el('Panel').hidden && !el('Dialog').open && !el('Schedule').contains(document.activeElement)) run(refresh);
        });
        el('Prepare').onclick = () => run(prepareSafety);
        el('CheckCopy').onclick = () => el('VerifyFile').click();
        el('VerifyFile').onchange = () => {
            const file=el('VerifyFile').files[0];
            el('VerifyFile').value='';
            if (file) run(()=>verifySafety(file));
        };
        el('More').onclick = () => run(() => { page++; return refresh(); });
        el('Prev').onclick = () => run(() => { page--; return refresh(); });
        el('Sync').onclick = () => run(async () => {
            await processSyncQueue();
            return await pending() ? 'Some changes are still waiting to sync. Check the originating account.' : 'No pending changes on this device.';
        });
        el('Now').onclick = () => run(async () => {
            const groups = checked('Groups');
            if (!groups.length) throw new Error('Select at least one data group.');
            if (await pending() && !window.confirm('Unsynced changes will be excluded. Back up server records now?')) return '';
            msg('Saving and verifying the encrypted copy…');
            if (local) {
                const copy=await folders.save(cfg,state.granted?record:null,{kind:'manual',groups},msg);
                page=0;
                await refresh();
                return copy.direct ? 'Saved and verified in the selected folder · '+size(copy.size) :
                    'Download requested. Check your Downloads folder and keep this file safe.';
            }
            const saved = await api('', 'POST', {groups});
            page = 0;
            await refresh();
            return 'Backup verified and saved · ' + size(saved.size);
        });
        el('Schedule').onsubmit = event => {
            event.preventDefault();
            run(async () => {
                const settings={frequency:el('Frequency').value,time:el('Time').value,days:Number(el('Days').value)};
                if (local) {
                    if (settings.frequency!=='off' && settings.days &&
                        (settings.days!==record.schedule.days || record.schedule.frequency==='off') &&
                        !confirm('Expire automatic copies created by this browser after '+settings.days+' days? This can also remove synced copies. At least two automatic copies are kept.')) return '';
                    await folders.schedule(cfg,record,settings);
                } else await api('/schedule','PUT',settings);
                await refresh();
                return 'Schedule saved.';
            });
        };
        el('Import').onclick = () => el('File').click();
        el('File').onchange = () => {
            const file = el('File').files[0];
            el('File').value = '';
            if (file) run(() => upload(file));
        };
        el('Mode').onchange = risk;
        el('Restore').onsubmit = event => { event.preventDefault(); run(restore); };
        el('Close').onclick = () => el('Dialog').close();
        el('Dialog').oncancel = event => { if (busy) event.preventDefault(); };
        el('Dialog').onclose = cleanup;
        const done = sessionStorage.getItem('frostyRestoreDone');
        if (done) {
            sessionStorage.removeItem('frostyRestoreDone');
            set('Summary', done);
            document.getElementById('backupCard').scrollIntoView();
        } else if (navigator.onLine) {
            api('/health').then(async status => {
                if (!el('Panel').hidden || state) return;
                if (!status.configured) return set('Summary', 'Set BACKUP_SITE and BACKUP_KEY on the backend to get started.');
                if (status.device && folders) {
                    const r=await folders.read(status.device);
                    const warning=folderWarning(r,await folders.allowed(r.handle));
                    if (warning) return set('Summary',warning);
                    if (r.handle) return set('Summary','Backup folder · '+r.handle.name+(r.schedule.next?' · Next due '+date(r.schedule.next)+' PKT':''));
                    if (!status.serverStorage) return set('Summary','Choose a backup folder, download an encrypted copy or restore from a file.');
                }
                const warning = scheduleWarning(status.schedule);
                if (warning) set('Summary', warning);
                else if (status.schedule.lastSuccess) set('Summary',
                    'Last automatic backup · ' + date(status.schedule.lastSuccess) + ' PKT');
            }).catch(() => { /* Keep the rest of Settings independent of the backup API. */ });
        }
    }
    return { init };
})();
