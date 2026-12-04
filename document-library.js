// Only this whitelisted archive is stored in settings.library. The virtual
// "未分类" folder has id "" and is not counted toward the 50 custom folders.
const MAX_DOCUMENTS = 200;
const MAX_TEXT_LENGTH = 2_000_000; // JavaScript UTF-16 code units, across all bodies.
const MAX_FOLDERS = 50;
const MAX_TITLE_LENGTH = 200;
const MAX_FOLDER_LENGTH = 80;
const LIBRARY_KEYS = ['folders', 'documents'];
const FOLDER_KEYS = ['id', 'name'];
const DOCUMENT_KEYS = ['id', 'title', 'folderId', 'text', 'mode', 'story', 'chatKey', 'createdAt'];
let idSequence = 0;

function isRecord(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

function hasOnlyKeys(value, allowed) {
    return Object.keys(value).every(key => allowed.includes(key));
}

function dateValue(value) {
    if (typeof value !== 'string' && typeof value !== 'number') return NaN;
    if (typeof value === 'string' && !value.trim()) return NaN;
    return new Date(value).getTime();
}

function copyDocument(saved) {
    return {
        id: saved.id, title: saved.title, folderId: saved.folderId,
        text: saved.text, mode: saved.mode ?? '', story: saved.story ?? '',
        chatKey: saved.chatKey ?? '', createdAt: saved.createdAt,
    };
}

function newId(prefix, existing) {
    let id;
    do {
        const random = globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2);
        id = `${prefix}-${Date.now().toString(36)}-${(++idSequence).toString(36)}-${random}`;
    } while (existing.some(item => item.id === id));
    return id;
}

export function createDocumentLibrary({ settings, persist, host, getDraft, onOpen, onStatus }) {
    if (!isRecord(settings) || !host?.ownerDocument || typeof host.replaceChildren !== 'function') {
        throw new TypeError('正文目录需要有效的设置对象和挂载节点。');
    }
    const dom = host.ownerDocument;
    let view = 'closed';
    let returnView = 'closed';
    let filter = null; // null = all folders; "" = unclassified.
    let snapshot = null;
    let formState = { title: '', folderId: '', newFolder: '' };
    let pendingDelete = null;
    let saving = false;
    let notice = '';
    let noticeIsError = false;

    function element(tag, text, className = '', id = '') {
        const node = dom.createElement(tag);
        if (text !== undefined) node.textContent = text;
        if (className) node.className = className;
        if (id) node.id = id;
        return node;
    }

    function button(text, id, action) {
        const node = element('button', text, 'menu_button', id);
        node.type = 'button';
        node.disabled = saving;
        node.addEventListener('click', action);
        return node;
    }

    function report(message, isError = false) {
        notice = message;
        noticeIsError = isError;
        const node = host.querySelector('#sw-library-notice');
        if (node) {
            node.textContent = message;
            node.hidden = !message;
            node.setAttribute('role', isError ? 'alert' : 'status');
        }
        // A status display failure must never undo an otherwise successful save.
        try { onStatus?.(message, isError); } catch { /* keep archive state intact */ }
    }

    function readLibrary() {
        // Validation is deliberately read-only: malformed or unfamiliar data must
        // never be replaced with an empty library or a filtered subset.
        try {
            const source = settings.library;
            const invalid = detail => ({ source, folders: [], documents: [], problem: `原目录${detail}，已保留原数据并暂停存入。请先备份目录，再检查数据。` });
            if (source === undefined) return { source, folders: [], documents: [], problem: '' };
            if (!isRecord(source) || !hasOnlyKeys(source, LIBRARY_KEYS)
                || !Array.isArray(source.folders) || !Array.isArray(source.documents)) {
                return invalid('格式异常或含未知字段');
            }
            const folderIds = new Set(['']);
            for (const folder of source.folders) {
                if (!isRecord(folder) || !hasOnlyKeys(folder, FOLDER_KEYS)
                    || typeof folder.id !== 'string' || !folder.id.trim() || folderIds.has(folder.id)
                    || typeof folder.name !== 'string' || !folder.name.trim()) {
                    return invalid('含无法识别或重复的文件夹');
                }
                folderIds.add(folder.id);
            }
            const documentIds = new Set();
            for (const saved of source.documents) {
                if (!isRecord(saved) || !hasOnlyKeys(saved, DOCUMENT_KEYS)
                    || typeof saved.id !== 'string' || !saved.id.trim() || documentIds.has(saved.id)
                    || typeof saved.title !== 'string' || !saved.title.trim()
                    || typeof saved.text !== 'string' || !saved.text.trim()
                    || typeof saved.folderId !== 'string' || !folderIds.has(saved.folderId)
                    || ['mode', 'story', 'chatKey'].some(key => saved[key] !== undefined && typeof saved[key] !== 'string')
                    || !Number.isFinite(dateValue(saved.createdAt))) {
                    return invalid('含无法识别的正文、重复编号或失效文件夹引用');
                }
                documentIds.add(saved.id);
            }
            return { source, folders: source.folders, documents: source.documents, problem: '' };
        } catch {
            return { folders: [], documents: [], problem: '目录数据无法读取，已保留原数据并暂停存入。请先备份目录，再检查数据。' };
        }
    }

    function syncExpanded() {
        const toggleButton = dom.getElementById('sw-library-toggle');
        toggleButton?.setAttribute('aria-expanded', String(view !== 'closed'));
        if (host.id) toggleButton?.setAttribute('aria-controls', host.id);
    }

    function folderSelect(id, folders, selected, includeAll = false) {
        const select = element('select', undefined, 'text_pole', id);
        select.disabled = saving;
        if (includeAll) {
            const all = element('option', '全部文件夹');
            all.value = 'all';
            select.append(all);
        }
        for (const folder of [{ id: '', name: '未分类' }, ...folders]) {
            const option = element('option', folder.name);
            option.value = `folder:${folder.id}`;
            select.append(option);
        }
        select.value = selected === null ? 'all' : `folder:${selected}`;
        return select;
    }

    function field(labelText, control) {
        const label = element('label', undefined, 'sw-field');
        label.htmlFor = control.id;
        label.append(element('span', labelText), control);
        return label;
    }

    function requestDelete(kind, id) {
        if (saving) return;
        pendingDelete = { kind, id };
        notice = '';
        noticeIsError = false;
        render();
    }

    function cancelDelete(kind, id) {
        if (saving || pendingDelete?.kind !== kind || pendingDelete.id !== id) return;
        pendingDelete = null;
        render();
    }

    async function persistLibraryChange(next, successMessage, afterSuccess) {
        if (saving) return false;
        if (typeof persist !== 'function') {
            report('当前没有可用的酒馆保存回调，目录没有改动。', true);
            render();
            return false;
        }
        const hadLibrary = Object.prototype.hasOwnProperty.call(settings, 'library');
        const previous = settings.library;
        let assigned = false;
        let succeeded = false;
        let waited = false;
        saving = true;
        report('正在保存目录更改…');
        render();
        try {
            settings.library = next;
            assigned = true;
            const result = persist();
            waited = Boolean(result && typeof result.then === 'function');
            const outcome = waited ? await result : result;
            if (outcome === false) throw new Error('Save callback reported failure');
            succeeded = true;
        } catch {
            let restored = !assigned;
            if (assigned) {
                try {
                    // Do not overwrite an independent update made while persistence was pending.
                    if (settings.library === next) {
                        if (hadLibrary) settings.library = previous;
                        else delete settings.library;
                        restored = true;
                    }
                } catch { /* report that rollback could not be verified */ }
            }
            report(restored
                ? '保存失败，原目录内存值已还原，删除操作未生效。请检查酒馆保存功能后重试。'
                : '保存失败，期间目录另有变化或无法还原。为保护现有数据，未强行覆盖；请检查目录后重试。', true);
        } finally {
            saving = false;
        }
        if (succeeded) {
            afterSuccess?.();
            report(waited
                ? `${successMessage}酒馆保存回调已完成。`
                : `${successMessage}已交给酒馆保存；当前接口尚未确认落盘。`);
        }
        render();
        return succeeded;
    }

    async function confirmDeleteDocument(id) {
        if (saving || pendingDelete?.kind !== 'document' || pendingDelete.id !== id) return;
        const data = readLibrary();
        if (data.problem) { report(data.problem, true); render(); return; }
        const saved = data.documents.find(item => item.id === id);
        if (!saved) {
            pendingDelete = null;
            report('这篇正文已不在当前目录中，未执行删除。', true);
            render();
            return;
        }
        const next = { folders: [...data.folders], documents: data.documents.filter(item => item.id !== id) };
        await persistLibraryChange(next, `已删除「${saved.title}」。`, () => { pendingDelete = null; });
    }

    async function confirmDeleteFolder(id) {
        if (saving || pendingDelete?.kind !== 'folder' || pendingDelete.id !== id) return;
        const data = readLibrary();
        if (data.problem) { report(data.problem, true); render(); return; }
        const folder = data.folders.find(item => item.id === id);
        if (!folder) {
            pendingDelete = null;
            report('这个文件夹已不在当前目录中，未执行删除。', true);
            render();
            return;
        }
        const moved = data.documents.filter(item => item.folderId === id).length;
        const next = {
            folders: data.folders.filter(item => item.id !== id),
            documents: data.documents.map(item => item.folderId === id ? { ...item, folderId: '' } : item),
        };
        await persistLibraryChange(next, `已删除文件夹「${folder.name}」，其中 ${moved} 篇正文已移到未分类。`, () => {
            pendingDelete = null;
            filter = null;
        });
    }

    function close() {
        if (saving) return;
        view = 'closed';
        render();
    }

    async function openDocument(id) {
        if (saving) return;
        const data = readLibrary();
        if (data.problem) { report(data.problem, true); render(); return; }
        const saved = data.documents.find(item => item.id === id);
        if (!saved) { report('这篇正文已不在当前目录中，请刷新目录。', true); render(); return; }
        try {
            if (typeof onOpen !== 'function') throw new Error('missing callback');
            // Give the host a copy so displaying/editing a draft cannot mutate its archive.
            await onOpen(copyDocument(saved));
            view = 'closed';
            render();
        } catch {
            report('打开正文失败，目录中的原文没有改动。', true);
        }
    }

    function renderBrowse(panel, data) {
        if (filter !== null && filter !== '' && !data.folders.some(item => item.id === filter)) filter = null;
        const select = folderSelect('sw-library-filter', data.folders, filter, true);
        select.addEventListener('change', () => {
            filter = select.value === 'all' ? null : select.value.slice('folder:'.length);
            pendingDelete = null;
            render();
        });
        panel.append(field('按文件夹筛选', select));

        if (filter) {
            const folder = data.folders.find(item => item.id === filter);
            if (folder) {
                const folderActions = element('div', undefined, 'sw-library-item', 'sw-library-folder-actions');
                folderActions.append(element('strong', folder.name));
                if (pendingDelete?.kind === 'folder' && pendingDelete.id === folder.id) {
                    folderActions.append(element('p', `确认删除文件夹「${folder.name}」？其中正文会全部移到「未分类」，不会删除正文。`, 'sw-note'));
                    const confirmFolder = button('确认删除文件夹', '', () => { void confirmDeleteFolder(folder.id); });
                    confirmFolder.setAttribute('data-confirm-delete-folder', folder.id);
                    const cancelFolder = button('取消', '', () => cancelDelete('folder', folder.id));
                    cancelFolder.setAttribute('data-cancel-delete-folder', folder.id);
                    folderActions.append(confirmFolder, cancelFolder);
                } else {
                    const deleteFolder = button('删除文件夹…', '', () => requestDelete('folder', folder.id));
                    deleteFolder.setAttribute('data-delete-folder', folder.id);
                    folderActions.append(deleteFolder);
                }
                panel.append(folderActions);
            }
        }

        const list = element('div', undefined, '', 'sw-library-list');
        const documents = data.documents.filter(item => filter === null || item.folderId === filter)
            .slice().sort((left, right) => dateValue(right.createdAt) - dateValue(left.createdAt));
        if (!documents.length) {
            list.append(element('p', data.documents.length
                ? '这个文件夹还没有正文。'
                : '目录里还没有正文。生成后点击「存入目录」，就能在这里重新打开；清除当前正文不会删除存档。', 'sw-note', 'sw-library-empty'));
        }
        for (const saved of documents) {
            const item = element('div', undefined, 'sw-library-item');
            const open = button(saved.title, '', () => { void openDocument(saved.id); });
            open.setAttribute('data-open-document', saved.id);
            open.setAttribute('aria-label', `打开正文：${saved.title}`);
            const folderName = data.folders.find(folder => folder.id === saved.folderId)?.name ?? '未分类';
            const time = new Date(saved.createdAt).toLocaleString('zh-CN', { hour12: false });
            item.append(open, element('small', `${saved.story || '未标注故事'} · ${folderName} · ${time}`, 'sw-note'));
            if (pendingDelete?.kind === 'document' && pendingDelete.id === saved.id) {
                item.append(element('p', `确认删除「${saved.title}」？删除后无法从目录恢复。`, 'sw-note'));
                const confirmDocument = button('确认删除正文', '', () => { void confirmDeleteDocument(saved.id); });
                confirmDocument.setAttribute('data-confirm-delete-document', saved.id);
                const cancelDocument = button('取消', '', () => cancelDelete('document', saved.id));
                cancelDocument.setAttribute('data-cancel-delete-document', saved.id);
                item.append(confirmDocument, cancelDocument);
            } else {
                const deleteDocument = button('删除…', '', () => requestDelete('document', saved.id));
                deleteDocument.setAttribute('data-delete-document', saved.id);
                item.append(deleteDocument);
            }
            list.append(item);
        }
        panel.append(list);
    }

    function renderSave(panel, data) {
        const form = element('form', undefined, '', 'sw-library-form');
        form.noValidate = true;
        const title = element('input', undefined, 'text_pole', 'sw-library-title');
        title.type = 'text'; title.required = true; title.maxLength = MAX_TITLE_LENGTH;
        title.value = formState.title; title.disabled = saving || Boolean(data.problem);
        title.addEventListener('input', () => { formState.title = title.value; });
        const folder = folderSelect('sw-library-folder', data.folders, formState.folderId);
        folder.disabled = saving || Boolean(data.problem);
        folder.addEventListener('change', () => { formState.folderId = folder.value.slice('folder:'.length); });
        const newFolder = element('input', undefined, 'text_pole', 'sw-library-new-folder');
        newFolder.type = 'text'; newFolder.maxLength = MAX_FOLDER_LENGTH;
        newFolder.placeholder = '可留空，使用上方文件夹';
        newFolder.value = formState.newFolder; newFolder.disabled = saving || Boolean(data.problem);
        newFolder.addEventListener('input', () => { formState.newFolder = newFolder.value; });
        form.append(field('标题（必填，最多 200 字符）', title), field('已有文件夹', folder), field('新文件夹名称（可选，最多 80 字符）', newFolder));
        form.append(element('p', '填写新文件夹名时优先使用该名称；重名会存入已有文件夹。「未分类」是默认文件夹。', 'sw-note'));
        form.append(element('p', `本次保存打开表单时的正文：${snapshot?.story || '未标注故事'} · ${snapshot?.text.length ?? 0} 字符。只保存正文及标题、故事等元数据。`, 'sw-note'));
        const confirm = button(saving ? '正在保存…' : '确认存入', 'sw-library-confirm', () => {});
        confirm.type = 'submit'; confirm.disabled = saving || Boolean(data.problem);
        const cancel = button('取消', 'sw-library-cancel', () => {
            view = returnView;
            snapshot = null;
            notice = '';
            render();
        });
        form.append(confirm, cancel);
        form.addEventListener('submit', event => { event.preventDefault(); void save(); });
        panel.append(form);
    }

    function render() {
        host.hidden = view === 'closed';
        host.setAttribute('aria-busy', String(saving));
        syncExpanded();
        host.replaceChildren();
        if (view === 'closed') return;
        const data = readLibrary();
        const panel = element('section', undefined, 'sw-library', 'sw-library-panel');
        panel.setAttribute('aria-labelledby', 'sw-library-heading');
        panel.append(element('strong', view === 'save' ? '存入正文目录' : '正文目录', '', 'sw-library-heading'));
        panel.append(element('p', '上限：200 篇正文、正文累计 200 万字符（UTF-16 码元）、50 个自建文件夹。容量满后停止新增，不覆盖或删除旧文。', 'sw-note'));
        const message = element('p', notice, 'sw-note', 'sw-library-notice');
        message.hidden = !notice;
        message.setAttribute('role', noticeIsError ? 'alert' : 'status');
        message.setAttribute('aria-live', 'polite');
        panel.append(message);
        if (data.problem) {
            const error = element('p', data.problem, 'sw-note', 'sw-library-data-error');
            error.setAttribute('role', 'alert');
            panel.append(error);
        }
        if (view === 'save') renderSave(panel, data);
        else {
            if (!data.problem) renderBrowse(panel, data);
            panel.append(button('收起目录', 'sw-library-close', close));
        }
        host.append(panel);
    }

    async function save() {
        if (saving || view !== 'save' || !snapshot) return;
        const data = readLibrary();
        if (data.problem) { report(data.problem, true); render(); return; }
        const title = formState.title.trim();
        const newName = formState.newFolder.trim();
        if (!title || title.length > MAX_TITLE_LENGTH) {
            report('请填写 1～200 字符的正文标题。', true);
            host.querySelector('#sw-library-title')?.focus();
            return;
        }
        if (newName.length > MAX_FOLDER_LENGTH) { report('文件夹名称最多 80 字符，请缩短后重试。', true); return; }
        let folderId = formState.folderId;
        let addedFolder = null;
        if (newName) {
            const found = data.folders.find(folder => folder.name.trim() === newName);
            if (newName === '未分类') folderId = '';
            else if (found) folderId = found.id;
            else {
                if (data.folders.length >= MAX_FOLDERS) { report('已达到 50 个自建文件夹上限，请选择已有文件夹；旧目录未改动。', true); return; }
                folderId = newId('sw-folder', data.folders);
                addedFolder = { id: folderId, name: newName };
            }
        } else if (folderId !== '' && !data.folders.some(folder => folder.id === folderId)) {
            report('所选文件夹已失效，请重新选择。', true); return;
        }
        if (data.documents.some(saved => saved.folderId === folderId && saved.text === snapshot.text)) {
            report('此文件夹已存有相同正文，没有重复保存，也没有覆盖旧文。', true); return;
        }
        if (data.documents.length >= MAX_DOCUMENTS) { report('已达到 200 篇正文上限，未保存；所有旧文继续保留。', true); return; }
        const total = data.documents.reduce((count, saved) => count + saved.text.length, 0);
        if (total + snapshot.text.length > MAX_TEXT_LENGTH) { report('正文累计将超过 200 万字符上限，未保存；所有旧文继续保留。', true); return; }
        if (typeof persist !== 'function') { report('当前没有可用的酒馆保存回调，未改动目录。', true); return; }
        const saved = {
            id: newId('sw-document', data.documents), title, folderId,
            text: snapshot.text, mode: snapshot.mode, story: snapshot.story,
            chatKey: snapshot.chatKey, createdAt: new Date().toISOString(),
        };
        const next = {
            folders: addedFolder ? [...data.folders, addedFolder] : [...data.folders],
            documents: [...data.documents, saved],
        };
        const hadLibrary = Object.prototype.hasOwnProperty.call(settings, 'library');
        const previous = data.source;
        let assigned = false;
        let succeeded = false;
        let waited = false;
        saving = true;
        report('正在把正文存入目录…');
        render();
        try {
            settings.library = next;
            assigned = true;
            const result = persist();
            waited = Boolean(result && typeof result.then === 'function');
            const outcome = waited ? await result : result;
            if (outcome === false) throw new Error('Save callback reported failure');
            succeeded = true;
        } catch {
            let restored = !assigned;
            if (assigned) {
                try {
                    // Never overwrite an independent update made while awaiting persistence.
                    if (settings.library === next) {
                        if (hadLibrary) settings.library = previous;
                        else delete settings.library;
                        restored = true;
                    }
                } catch { /* report that rollback could not be verified */ }
            }
            report(restored
                ? '保存失败，原目录内存值已还原，未新增存档。请检查酒馆保存功能后重试。'
                : '保存失败，期间目录另有变化或无法还原。为保护现有数据，未强行覆盖；请检查目录后重试。', true);
        } finally {
            saving = false;
        }
        if (succeeded) {
            filter = folderId;
            snapshot = null;
            view = 'browse';
            report(waited
                ? `「${title}」已存入目录，酒馆保存回调已完成。`
                : `「${title}」已存入目录，已交给酒馆保存；当前接口尚未确认落盘。`);
        }
        render();
    }

    function showSave() {
        if (saving) { report('正在保存正文，请等待本次保存结束。'); return; }
        if (view === 'save') { host.querySelector('#sw-library-title')?.focus(); return; }
        let draft;
        try { draft = getDraft?.(); } catch { report('读取当前正文失败，未改动目录。', true); return; }
        if (!draft || typeof draft.text !== 'string' || !draft.text.trim()) {
            report('当前没有可存入目录的正文，请先生成或打开一篇正文。', true); return;
        }
        // Never spread the draft/settings: API keys, connections, and collected
        // source materials are deliberately excluded, including nested objects.
        snapshot = {
            text: draft.text,
            mode: typeof draft.mode === 'string' ? draft.mode : '',
            story: typeof draft.story === 'string' ? draft.story : '',
            chatKey: typeof draft.chatKey === 'string' ? draft.chatKey : '',
        };
        const data = readLibrary();
        returnView = view;
        formState = {
            title: (typeof draft.title === 'string' && draft.title.trim() ? draft.title.trim() : '创作正文').slice(0, MAX_TITLE_LENGTH),
            folderId: filter !== null && (filter === '' || data.folders.some(folder => folder.id === filter)) ? filter : '',
            newFolder: '',
        };
        notice = ''; noticeIsError = false;
        view = 'save';
        render();
        if (data.problem) report(data.problem, true);
        else host.querySelector('#sw-library-title')?.focus();
    }

    function toggle() {
        if (saving) { report('正在保存正文，请等待本次保存结束。'); return; }
        view = view === 'closed' ? 'browse' : 'closed';
        snapshot = null;
        notice = ''; noticeIsError = false;
        render();
        if (view !== 'closed') {
            const data = readLibrary();
            if (data.problem) report(data.problem, true);
        }
    }

    function refresh() { render(); }

    render();
    return { showSave, toggle, refresh };
}
