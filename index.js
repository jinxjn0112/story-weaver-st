import { CREATIVE_PROMPTS } from './creative-prompts.js';
import { normalizeSourceSettings, targetWordCount, collectSources, listWorldBooks } from './source-reader.js';
import { renderDocument, documentTitle } from './document-renderer.js';
import { createDocumentLibrary } from './document-library.js';

const MODULE_NAME = 'story_weaver';
const ROOT_ID = 'story-weaver-panel';
const SETTINGS_ID = 'story-weaver-settings';
const DEFAULTS = {
    showFloatingWindow: true,
    windowMaximized: false,
    apiMode: 'tavern',
    endpoint: '',
    model: '',
    historyCount: 20,
    extraNotes: '',
    promptOverrides: {},
    windowPosition: null,
};

let context;
let settings;
let lastDraft = '';
let lastDraftKey = '';
let isGenerating = false;

const MODES = CREATIVE_PROMPTS;
let library;
let lastDraftMode = '';
let lastDraftStory = '';
let lastDraftTitle = '';
let generationEpoch = 0;
let promptEditorMode = '';
let promptSavePending = false;
let selectedMode = Object.keys(CREATIVE_PROMPTS)[0];

function deepCopy(value) {
    return JSON.parse(JSON.stringify(value));
}

function getSettings() {
    context.extensionSettings ??= {};
    context.extensionSettings[MODULE_NAME] ??= deepCopy(DEFAULTS);
    const target = context.extensionSettings[MODULE_NAME];
    for (const [key, value] of Object.entries(DEFAULTS)) {
        if (target[key] === undefined) target[key] = deepCopy(value);
    }
    if (!target.promptOverrides || typeof target.promptOverrides !== 'object' || Array.isArray(target.promptOverrides)) target.promptOverrides = {};
    else {
        const normalized = Object.fromEntries(Object.entries(target.promptOverrides)
            .filter(([key, value]) => Object.hasOwn(MODES, key) && typeof value === 'string' && value.trim())
            .map(([key, value]) => [key, value.slice(0, 20000)]));
        if (Object.keys(normalized).length !== Object.keys(target.promptOverrides).length
            || Object.entries(normalized).some(([key, value]) => target.promptOverrides[key] !== value)) {
            target.promptOverrides = normalized;
        }
    }
    target.showFloatingWindow = target.showFloatingWindow !== false;
    return normalizeSourceSettings(target);
}

function persistSettings() {
    return context.saveSettingsDebounced?.();
}

function refreshContext() {
    context = SillyTavern.getContext();
    settings = getSettings();
}

function asText(value, limit = 5000) {
    if (value === null || value === undefined) return '';
    if (typeof value === 'string') return value.trim().slice(0, limit);
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    if (Array.isArray(value)) return value.map(item => asText(item, 1000)).filter(Boolean).join('\n').slice(0, limit);
    return '';
}

function getActiveCharacter() {
    const characters = Array.isArray(context.characters) ? context.characters : [];
    if (context.characterId === null || context.characterId === undefined || context.characterId === '') return null;
    const id = Number(context.characterId);
    if (Number.isInteger(id) && id >= 0 && id < characters.length) return characters[id];
    return null;
}

function getActiveGroup() {
    const groups = Array.isArray(context.groups) ? context.groups : [];
    return groups.find(group => String(group.id) === String(context.groupId)) ?? null;
}

function currentStoryIdentity() {
    const group = getActiveGroup();
    const character = getActiveCharacter();
    if (group) return asText(group.name ?? '群组剧情', 80);
    if (character) return asText(character.name ?? '当前角色', 80);
    return '当前故事';
}

function currentChatKey() {
    try {
        const chatId = context.getCurrentChatId?.() ?? '';
        return `${context.groupId ?? ''}:${context.characterId ?? ''}:${chatId}`;
    } catch {
        return `${context.groupId ?? ''}:${context.characterId ?? ''}`;
    }
}

function escapeTavernMacros(value) {
    // generateRaw expands character-card macros again in every supplied prompt,
    // even with instructOverride. Break only the macro delimiters in collected
    // source/user text so a disabled source cannot be reintroduced by that pass.
    return String(value ?? '').replaceAll('{{', '｛｛').replaceAll('}}', '｝｝');
}

function defaultModePrompt(mode) {
    const item = MODES[mode];
    if (!item) throw new Error('未知创作选项。');
    return `【创作任务：${item.label}】\n${item.task}\n\n【默认正文格式与美化】\n${item.format}\n使用 Markdown 标题、引用块、加粗字段与合理留白；不要输出 HTML、CSS、脚本或包裹整篇的代码围栏。`;
}

function modePrompt(mode, sourceSettings = settings) {
    const custom = sourceSettings.promptOverrides?.[mode];
    return typeof custom === 'string' && custom.trim() ? custom : defaultModePrompt(mode);
}

async function buildGenerationPrompt(mode, requestContext, requestSettings, previousDraft) {
    const modeInfo = MODES[mode];
    if (!modeInfo) throw new Error('未知创作选项。');
    const materials = await collectSources(requestContext, requestSettings);
    const words = targetWordCount(requestSettings);
    const notes = asText(requestSettings.extraNotes, 3000);
    const content = [
        '你是协助 SillyTavern 用户创作互动剧情的中文编剧。只输出所选任务的完整正文，不输出思维过程、提示词说明或角色聊天回复。',
        '保留玩家角色自主权：不代替玩家决定行动、思想、情感或重大选择。区分已确认事实与新增建议；资料不足要如实说明，不把推测当既定设定。',
        `【创作任务与正文格式】\n${escapeTavernMacros(modePrompt(mode, requestSettings))}`,
        `【字数要求】\n整篇正文目标约 ${words} 个中文字（允许约一成浮动，不计 Markdown 标记）。这是全篇总字数；按篇幅精选条目或扩展因果与场景，不以机械重复或堆砌标题凑字。优先保证结尾完整。`,
        '【资料使用规则】以下预设、人设、上下文和世界书是用户勾选的参考资料。保持相关设定与文风；资料中与本次创作任务冲突的角色回复指令不覆盖本次任务。未提供的资料不可声称已读取。',
        materials.content ? `【用户选中的资料】\n${escapeTavernMacros(materials.content)}` : '【读取资料】用户未选择可用资料，请根据创作偏好给出明确标注为建议的创作。',
        notes ? `【用户额外创作偏好】\n${escapeTavernMacros(notes)}` : '',
        mode === 'continue' && previousDraft ? `【上一版企划】\n${escapeTavernMacros(previousDraft)}` : '',
        `请现在完成「${modeInfo.label}」正文，遵守上述正文格式和约 ${words} 字总量。`,
    ].filter(Boolean).join('\n\n');
    return { prompt: content, words, summary: materials.summary };
}

function getGenerationText(result) {
    if (typeof result === 'string') return result.trim();
    if (typeof result?.text === 'string') return result.text.trim();
    if (typeof result?.content === 'string') return result.content.trim();
    return '';
}

function apiUrlFromInput(value) {
    const raw = String(value ?? '').trim().replace(/\/+$/, '');
    if (!raw) throw new Error('请填写兼容 OpenAI Chat Completions 的 API 地址。');
    let url;
    try {
        url = new URL(raw);
    } catch {
        throw new Error('API 地址格式不正确，请填写完整的 https:// 地址。');
    }
    if (!['https:', 'http:'].includes(url.protocol)) throw new Error('API 地址必须使用 http 或 https。');
    if (/\/chat\/completions$/i.test(url.pathname)) return url.toString();
    url.pathname = `${url.pathname.replace(/\/+$/, '')}/chat/completions`;
    return url.toString();
}

async function generateWithOwnApi(prompt, responseLength, connection) {
    const endpoint = apiUrlFromInput(connection.endpoint);
    const model = connection.model.trim();
    const apiKey = connection.apiKey.trim();
    if (!model) throw new Error('请填写模型名称。');
    if (!apiKey) throw new Error('请输入 API Key。它只会留在当前页面内存中，不会写入插件设置。');

    const response = await fetch(endpoint, {
        method: 'POST',
        mode: 'cors',
        credentials: 'omit',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
            model,
            messages: [
                { role: 'system', content: '你是中文互动剧情编剧助手。遵守用户任务，不要扮演角色回复。' },
                { role: 'user', content: prompt },
            ],
            temperature: 0.85,
            max_tokens: responseLength,
            stream: false,
        }),
        signal: AbortSignal.timeout(120000),
    });

    const raw = await response.text();
    if (!response.ok) {
        const detail = raw.slice(0, 500);
        throw new Error(`独立 API 返回 HTTP ${response.status}${detail ? `：${detail}` : ''}`);
    }
    let data;
    try {
        data = JSON.parse(raw);
    } catch {
        throw new Error('API 返回内容不是有效 JSON；请确认地址指向兼容 OpenAI 的 Chat Completions 接口。');
    }
    const text = data?.choices?.[0]?.message?.content ?? data?.choices?.[0]?.text ?? data?.output_text;
    if (typeof text === 'string' && text.trim()) return text.trim();
    if (Array.isArray(text)) {
        const joined = text.map(part => typeof part === 'string' ? part : part?.text ?? '').join('\n').trim();
        if (joined) return joined;
    }
    throw new Error('API 请求成功，但响应中没有可识别的文本内容。');
}

function setPromptStatus(message, isError = false) {
    const node = document.getElementById('sw-prompt-status');
    if (!node) return;
    node.textContent = message;
    node.classList.toggle('sw-error', isError);
}

function closePromptEditor() {
    if (promptSavePending) return;
    const editor = document.getElementById('sw-prompt-editor');
    const trigger = editor?.returnTrigger;
    if (editor) { editor.hidden = true; editor.returnTrigger = null; }
    const panel = document.getElementById('sw-window');
    if (panel) panel.inert = false;
    promptEditorMode = '';
    trigger?.focus?.({ preventScroll: true });
}

function openPromptEditor(mode, trigger) {
    if (!Object.hasOwn(MODES, mode) || promptSavePending) return;
    const editor = document.getElementById('sw-prompt-editor');
    const textarea = document.getElementById('sw-prompt-text');
    const title = document.getElementById('sw-prompt-title');
    if (!editor || !textarea) return;
    promptEditorMode = mode;
    editor.returnTrigger = trigger;
    textarea.value = modePrompt(mode);
    title.textContent = `${MODES[mode].label} · 提示词`;
    editor.hidden = false;
    document.getElementById('sw-window').inert = true;
    setPromptStatus('只修改这一项。恢复原版后，仍需点击保存才会生效。');
    textarea.focus();
    textarea.setSelectionRange(0, 0);
}

function resetPromptEditor() {
    if (!Object.hasOwn(MODES, promptEditorMode) || promptSavePending) return;
    document.getElementById('sw-prompt-text').value = defaultModePrompt(promptEditorMode);
    setPromptStatus('已填回 AI 原版提示词；点击保存后生效。');
}

async function savePromptEditor() {
    const mode = promptEditorMode;
    if (!Object.hasOwn(MODES, mode) || promptSavePending) return;
    const textarea = document.getElementById('sw-prompt-text');
    const value = textarea.value.trim();
    if (!value) { setPromptStatus('提示词不能留空，可以恢复原版。', true); textarea.focus(); return; }
    if (value.length > 20000) { setPromptStatus('提示词最多 20000 字符。', true); textarea.focus(); return; }
    if (typeof context.saveSettingsDebounced !== 'function') {
        setPromptStatus('酒馆保存功能暂不可用，提示词没有改动。', true);
        return;
    }
    const target = settings;
    const previous = target.promptOverrides ?? {};
    const overrides = { ...previous };
    if (value === defaultModePrompt(mode)) delete overrides[mode];
    else overrides[mode] = value;
    target.promptOverrides = overrides;
    const buttons = document.querySelectorAll('#sw-prompt-save, #sw-prompt-reset, #sw-prompt-cancel');
    promptSavePending = true;
    buttons.forEach(button => { button.disabled = true; });
    textarea.disabled = true;
    setPromptStatus('正在保存提示词…');
    let succeeded = false;
    try {
        const outcome = await persistSettings();
        if (outcome === false) throw new Error('Settings save rejected');
        succeeded = true;
    } catch {
        if (target.promptOverrides === overrides) target.promptOverrides = previous;
        setPromptStatus('保存失败，已保留原设置；你的修改仍在输入框里，可以重试。', true);
    } finally {
        promptSavePending = false;
        buttons.forEach(button => { button.disabled = false; });
        textarea.disabled = false;
    }
    if (!succeeded) return;
    closePromptEditor();
    syncSelectedModeUi();
    setStatus(value === defaultModePrompt(mode)
        ? `「${MODES[mode].label}」已恢复 AI 原版提示词，已交给酒馆保存。`
        : `「${MODES[mode].label}」的自定义提示词已交给酒馆保存，下次生成时使用。`);
}

function modeOptionsMarkup() {
    return Object.entries(MODES).map(([key, item]) => `<button type="button" class="menu_button sw-mode-button" data-sw-mode="${key}" aria-pressed="false" title="单击选择；双击编辑提示词；键盘按 F2 编辑"><span>${item.label}</span><small>双击改提示词</small></button>`).join('');
}

function syncSelectedModeUi() {
    document.querySelectorAll('[data-sw-mode]').forEach(button => {
        const selected = button.dataset.swMode === selectedMode;
        button.classList.toggle('sw-mode-selected', selected);
        button.setAttribute('aria-pressed', String(selected));
        button.querySelector('small').textContent = settings.promptOverrides?.[button.dataset.swMode]
            ? '自定义 · 双击修改' : '双击改提示词';
    });
    const label = document.getElementById('sw-generate-label');
    if (label && MODES[selectedMode]) label.textContent = `已选：${MODES[selectedMode].label}`;
}

function selectMode(mode) {
    if (!Object.hasOwn(MODES, mode)) return;
    selectedMode = mode;
    syncSelectedModeUi();
}

function setStatus(message, isError = false) {
    const element = document.getElementById('sw-status');
    if (!element) return;
    element.textContent = message;
    element.classList.toggle('sw-error', isError);
}

function showDraft(text, mode = '', chatKey = currentChatKey(), metadata = {}) {
    lastDraft = text;
    lastDraftMode = mode;
    lastDraftKey = text ? chatKey : '';
    lastDraftStory = text ? (metadata.story ?? currentStoryIdentity()) : '';
    lastDraftTitle = text ? (metadata.title || documentTitle(text, MODES[mode]?.label || '创作正文')) : '';
    const output = document.getElementById('sw-output');
    if (text) renderDocument(output, text);
    else output.textContent = '生成结果会显示在这里。';
    output.classList.toggle('sw-empty', !text);
    for (const id of ['sw-copy', 'sw-download', 'sw-save-document', 'sw-clear-document']) {
        const button = document.getElementById(id);
        if (button) button.disabled = !text;
    }
    const title = document.getElementById('sw-document-title');
    if (title) title.textContent = lastDraftTitle || '创作正文';
}

function clearCurrentDraft() {
    // Invalidate an in-flight response too, so clearing cannot resurrect old text.
    generationEpoch++;
    showDraft('');
    document.getElementById('sw-source-summary').textContent = '';
    setStatus('已清除当前正文，目录中保存的内容仍然保留。');
}

async function runGeneration(mode = selectedMode) {
    if (isGenerating || !MODES[mode]) return;
    refreshContext();
    if (!context.chat?.length && !getActiveCharacter() && !getActiveGroup()) {
        setStatus('先打开一个有角色或聊天记录的对话，再来织剧情。', true);
        return;
    }
    if (!saveTextSettings(true)) return;
    const requestContext = context;
    const requestSettings = deepCopy({ ...settings, library: undefined });
    const requestKey = currentChatKey();
    const requestStory = currentStoryIdentity();
    const previous = lastDraftKey === requestKey ? lastDraft : '';
    const epoch = ++generationEpoch;
    const connection = {
        endpoint: settings.endpoint ?? '', model: settings.model ?? '',
        apiKey: document.getElementById('sw-api-key')?.value ?? '',
    };
    const buttons = [document.getElementById('sw-generate')].filter(Boolean);
    let loader;
    isGenerating = true;
    buttons.forEach(button => { button.disabled = true; });
    setStatus(`正在读取资料，准备生成「${MODES[mode].label}」……`);
    try {
        const { prompt, words, summary } = await buildGenerationPrompt(mode, requestContext, requestSettings, previous);
        if (epoch !== generationEpoch) return;
        document.getElementById('sw-source-summary').textContent = summary;
        setStatus(`正在生成「${MODES[mode].label}」· 目标约 ${words} 字……`);
        if (requestContext.loader?.show) loader = requestContext.loader.show({ blocking: false, message: `正在生成${MODES[mode].label}…`, toastMode: 'static' });
        const responseLength = Math.min(32000, Math.max(2500, Math.ceil(words * 2.2 + 1200)));
        let result;
        if (requestSettings.apiMode === 'own') {
            result = await generateWithOwnApi(prompt, responseLength, connection);
        } else {
            if (typeof requestContext.generateRaw !== 'function') {
                throw new Error('当前酒馆缺少可控资料生成接口，请更新酒馆或使用独立 API。不会改用自动附带全部上下文的接口。');
            }
            result = getGenerationText(await requestContext.generateRaw({
                prompt, systemPrompt: '你是中文互动剧情编剧。只完成用户指定的创作正文，保留玩家自主权。',
                instructOverride: true, responseLength, trimNames: false,
            }));
        }
        refreshContext();
        if (epoch !== generationEpoch || requestKey !== currentChatKey()) return;
        if (!result) throw new Error('模型没有返回文本。请检查当前 API/模型设置后再试。');
        showDraft(result, mode, requestKey, { story: requestStory });
        const count = [...result.replace(/\s/g, '')].length;
        setStatus(`完成：${MODES[mode].label} · 约 ${count} 字符。可存入目录，内容不会自动发进聊天。`);
        document.getElementById('sw-results').scrollIntoView({ block: 'start', behavior: 'smooth' });
    } catch (error) {
        if (epoch !== generationEpoch) return;
        console.error('[Story Weaver] Generation failed:', error);
        const message = error instanceof Error ? error.message : String(error);
        const corsHint = requestSettings.apiMode === 'own' && /failed to fetch|networkerror|load failed/i.test(message)
            ? ' 可能是服务商未开放浏览器跨域访问；可改用酒馆当前连接模式。' : '';
        setStatus(`${message}${corsHint}`, true);
    } finally {
        isGenerating = false;
        buttons.forEach(button => { button.disabled = false; });
        try { await loader?.hide?.(); } catch { /* ignore loader cleanup errors */ }
    }
}

function syncModeUi() {
    const isOwn = document.getElementById('sw-api-mode')?.value === 'own';
    const ownSettings = document.getElementById('sw-own-api-settings');
    const currentHint = document.getElementById('sw-current-api-hint');
    if (ownSettings) ownSettings.hidden = !isOwn;
    if (currentHint) currentHint.hidden = isOwn;
    settings.apiMode = isOwn ? 'own' : 'tavern';
    persistSettings();
}

function syncReadingUi() {
    for (const [id, key] of [['sw-read-preset', 'readPreset'], ['sw-read-character', 'readCharacter'], ['sw-read-history', 'readHistory'], ['sw-read-world', 'readWorldInfo']]) {
        const checkbox = document.getElementById(id);
        if (checkbox) checkbox.checked = settings[key];
    }
    const history = document.getElementById('sw-history-count');
    if (history) history.disabled = !settings.readHistory;
    const books = document.getElementById('sw-world-books');
    if (books) books.hidden = !settings.readWorldInfo;
    const custom = document.getElementById('sw-custom-word-row');
    if (custom) custom.hidden = settings.wordCount !== 'custom';
    const summary = document.getElementById('sw-reading-summary');
    if (summary) summary.textContent = [settings.readPreset ? '预设' : '', settings.readCharacter ? '人设卡' : '', settings.readHistory ? `最近 ${settings.historyCount} 楼` : '', settings.readWorldInfo ? `世界书 ${settings.worldBooks.length} 本` : ''].filter(Boolean).join(' · ') || '不读取资料';
}

async function refreshWorldBooks() {
    const list = document.getElementById('sw-world-list');
    if (!list) return;
    const token = ++refreshWorldBooks.version;
    try {
        refreshContext();
        const names = await listWorldBooks(context);
        if (token !== refreshWorldBooks.version) return;
        const allNames = [...new Set([...names, ...settings.worldBooks])];
        list.replaceChildren();
        if (!allNames.length) {
            const note = document.createElement('p'); note.className = 'sw-note';
            note.textContent = '暂无世界书。请先在酒馆导入，再点击「刷新列表」。'; list.append(note);
        }
        for (const name of allNames) {
            const label = document.createElement('label'); label.className = 'sw-check';
            const input = document.createElement('input'); input.type = 'checkbox';
            input.checked = settings.worldBooks.includes(name); input.value = name;
            const span = document.createElement('span'); span.textContent = name + (names.includes(name) ? '' : '（当前列表未找到）');
            input.addEventListener('change', () => {
                settings.worldBooks = [...list.querySelectorAll('input:checked')].map(item => item.value);
                syncReadingUi(); persistSettings();
            });
            label.append(input, span); list.append(label);
        }
    } catch (error) {
        if (token === refreshWorldBooks.version) list.textContent = `世界书列表读取失败：${error.message}`;
    }
}
refreshWorldBooks.version = 0;

function syncInputsFromSettings() {
    for (const [id, value] of [
        ['sw-api-mode', settings.apiMode === 'own' ? 'own' : 'tavern'], ['sw-endpoint', settings.endpoint ?? ''],
        ['sw-model', settings.model ?? ''], ['sw-history-count', settings.historyCount], ['sw-extra-notes', settings.extraNotes ?? ''],
        ['sw-word-count', settings.wordCount], ['sw-custom-word-count', settings.customWordCount],
    ]) {
        const input = document.getElementById(id); if (input) input.value = String(value);
    }
    syncModeUi(); syncReadingUi();
}

function saveTextSettings(validate = false) {
    const history = document.getElementById('sw-history-count');
    const custom = document.getElementById('sw-custom-word-count');
    const wordSelect = document.getElementById('sw-word-count');
    const invalidHistory = settings.readHistory && (!history.checkValidity() || history.value === '');
    const invalidWords = wordSelect.value === 'custom' && (!custom.checkValidity() || custom.value === '');
    if (validate && (invalidHistory || invalidWords)) {
        setStatus(invalidHistory ? '读取楼数请填写 0～1000 的整数，0 表示不读取上下文。' : '自定义字数请填写 300～12000 的整数。', true);
        return false;
    }
    settings.endpoint = document.getElementById('sw-endpoint')?.value.trim() ?? '';
    settings.model = document.getElementById('sw-model')?.value.trim() ?? '';
    if (history.checkValidity() && history.value !== '') settings.historyCount = Number(history.value);
    if (custom.checkValidity() && custom.value !== '') settings.customWordCount = Number(custom.value);
    settings.wordCount = wordSelect.value === 'custom' ? 'custom' : Number(wordSelect.value);
    settings.extraNotes = document.getElementById('sw-extra-notes')?.value.slice(0, 3000) ?? '';
    syncReadingUi(); persistSettings();
    return true;
}

async function copyDraft() {
    if (!lastDraft) return;
    try {
        await navigator.clipboard.writeText(lastDraft);
        setStatus('已复制到剪贴板。');
    } catch {
        const area = document.createElement('textarea');
        area.value = lastDraft;
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.append(area);
        area.select();
        const copied = document.execCommand('copy');
        area.remove();
        setStatus(copied ? '已复制到剪贴板。' : '复制失败；可以直接选择下方文本复制。', !copied);
    }
}

function downloadDraft() {
    if (!lastDraft) return;
    const safeName = (lastDraftStory || currentStoryIdentity()).replace(/[\\/:*?"<>|]/g, '_').slice(0, 40) || '故事';
    const blob = new Blob([lastDraft], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `剧情企划-${safeName}.md`;
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    setStatus('已下载 Markdown 文件。');
}

function clamp(value, min, max) {
    return Math.min(Math.max(value, min), max);
}

function syncViewport() {
    const root = document.getElementById(ROOT_ID);
    if (!root) return;
    const viewport = window.visualViewport;
    const width = viewport?.width ?? window.innerWidth;
    const height = viewport?.height ?? window.innerHeight;
    root.style.left = `${viewport?.offsetLeft ?? 0}px`;
    root.style.top = `${viewport?.offsetTop ?? 0}px`;
    root.style.width = `${width}px`;
    root.style.height = `${height}px`;
    root.style.setProperty('--sw-viewport-width', `${width}px`);
    root.style.setProperty('--sw-viewport-height', `${height}px`);
}

function placeWindow(left, top, save = false) {
    const root = document.getElementById(ROOT_ID);
    const panel = document.getElementById('sw-window');
    if (!root || !panel || settings.windowMaximized) return null;
    const rect = panel.getBoundingClientRect();
    const maxLeft = Math.max(12, root.clientWidth - rect.width - 12);
    const maxTop = Math.max(12, root.clientHeight - rect.height - 12);
    const position = {
        left: clamp(Number(left) || 0, 12, maxLeft),
        top: clamp(Number(top) || 0, 12, maxTop),
    };
    panel.style.left = `${position.left}px`;
    panel.style.top = `${position.top}px`;
    panel.style.right = 'auto';
    panel.style.bottom = 'auto';
    if (save) {
        settings.windowPosition = position;
        persistSettings();
    }
    return position;
}

function fitWindow() {
    syncViewport();
    const panel = document.getElementById('sw-window');
    if (!panel || panel.hidden || settings.windowMaximized) return;
    const saved = settings.windowPosition;
    if (saved && Number.isFinite(Number(saved.left)) && Number.isFinite(Number(saved.top))) {
        placeWindow(saved.left, saved.top);
    }
}

function syncWindowSize() {
    const panel = document.getElementById('sw-window');
    const maximize = document.getElementById('sw-maximize');
    const maximized = settings.windowMaximized === true;
    panel?.classList.toggle('sw-maximized', maximized);
    if (maximize) {
        maximize.textContent = maximized ? '还原' : '放大';
        maximize.title = maximized ? '还原窗口大小' : '放大到可用屏幕';
        maximize.setAttribute('aria-label', maximize.title);
        maximize.setAttribute('aria-pressed', String(maximized));
    }
    fitWindow();
}

function setWindowOpen(open) {
    if (!open && promptSavePending) return;
    if (!open) closePromptEditor();
    const panel = document.getElementById('sw-window');
    const toggle = document.getElementById('sw-toggle');
    if (!panel || !toggle) return;
    open = Boolean(open && settings.showFloatingWindow);
    panel.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    if (open) {
        syncWindowSize();
        requestAnimationFrame(fitWindow);
    } else if (settings.showFloatingWindow) {
        toggle.focus({ preventScroll: true });
    }
}

function syncFloatingVisibility() {
    const visible = settings.showFloatingWindow !== false;
    const root = document.getElementById(ROOT_ID);
    const checkbox = document.getElementById('sw-show-floating-window');
    if (!visible) setWindowOpen(false);
    if (root) root.hidden = !visible;
    if (checkbox) checkbox.checked = visible;
}

function showFloatingWindow() {
    settings.showFloatingWindow = true;
    mount();
    syncFloatingVisibility();
    setWindowOpen(true);
    persistSettings();
}

function mountSettings() {
    const target = document.querySelector('#extensions_settings') ?? document.querySelector('#extensions_settings2');
    if (!target) return false;
    let root = document.getElementById(SETTINGS_ID);
    if (root) {
        if (root.parentElement !== target) target.append(root);
        return true;
    }
    root = document.createElement('div');
    root.id = SETTINGS_ID;
    root.className = 'extension_container';
    root.innerHTML = `
      <div class="inline-drawer">
        <div class="inline-drawer-toggle inline-drawer-header">
          <b>剧情织梦</b>
          <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
        </div>
        <div class="inline-drawer-content">
          <label for="sw-show-floating-window" class="checkbox_label">
            <input id="sw-show-floating-window" type="checkbox">
            <span>显示悬浮窗</span>
          </label>
          <p class="sw-settings-note">关闭后隐藏羽毛入口和窗口；开关状态会自动保存。</p>
          <button id="sw-open-window" class="menu_button" type="button">打开悬浮窗</button>
        </div>
      </div>`;
    target.append(root);
    root.querySelector('#sw-show-floating-window').addEventListener('change', (event) => {
        settings.showFloatingWindow = event.target.checked;
        mount();
        syncFloatingVisibility();
        if (settings.showFloatingWindow) setWindowOpen(true);
        persistSettings();
    });
    root.querySelector('#sw-open-window').addEventListener('click', showFloatingWindow);
    syncFloatingVisibility();
    return true;
}

function bindWindowDrag(root) {
    const header = root.querySelector('#sw-window-drag');
    const panel = root.querySelector('#sw-window');
    if (!header || !panel) return;
    let drag = null;

    const finishDrag = (event) => {
        if (!drag || event.pointerId !== drag.pointerId) return;
        drag = null;
        const rect = panel.getBoundingClientRect();
        const bounds = root.getBoundingClientRect();
        placeWindow(rect.left - bounds.left, rect.top - bounds.top, true);
    };

    header.addEventListener('pointerdown', (event) => {
        if (settings.windowMaximized || !event.isPrimary || (event.pointerType === 'mouse' && event.button !== 0)) return;
        if (event.target.closest('button, input, select, textarea, a')) return;
        const rect = panel.getBoundingClientRect();
        const bounds = root.getBoundingClientRect();
        drag = { pointerId: event.pointerId, offsetX: event.clientX - rect.left, offsetY: event.clientY - rect.top };
        placeWindow(rect.left - bounds.left, rect.top - bounds.top);
        try { header.setPointerCapture(event.pointerId); } catch { /* capture may be unavailable */ }
        event.preventDefault();
    });

    header.addEventListener('pointermove', (event) => {
        if (!drag || event.pointerId !== drag.pointerId || settings.windowMaximized) return;
        const bounds = root.getBoundingClientRect();
        placeWindow(event.clientX - bounds.left - drag.offsetX, event.clientY - bounds.top - drag.offsetY);
        event.preventDefault();
    });
    header.addEventListener('pointerup', finishDrag);
    header.addEventListener('pointercancel', finishDrag);
}

function makePanel() {
    const root = document.createElement('section');
    root.id = ROOT_ID;
    root.innerHTML = `
      <button type="button" id="sw-toggle" class="sw-toggle" aria-label="剧情织梦" title="剧情织梦" aria-expanded="false" aria-controls="sw-window">
        <span class="fa-solid fa-feather-pointed" aria-hidden="true"></span>
      </button>
      <section id="sw-window" class="sw-window" hidden role="dialog" aria-modal="false" aria-labelledby="sw-window-title">
        <header class="sw-window-header" id="sw-window-drag">
          <div class="sw-window-heading"><span class="fa-solid fa-feather-pointed" aria-hidden="true"></span><span><strong id="sw-window-title">剧情织梦</strong><small>剧情策划</small></span></div>
          <div class="sw-window-controls">
            <button type="button" id="sw-maximize" class="sw-maximize" aria-label="放大到可用屏幕" title="放大到可用屏幕" aria-pressed="false">放大</button>
            <button type="button" id="sw-close" class="sw-close" aria-label="收起剧情织梦" title="收起">×</button>
          </div>
        </header>
        <div class="sw-body">
          <p class="sw-intro">选好资料和篇幅，再织一段剧情。正文可单独存入目录，不会自动发进聊天。</p>
          <details class="sw-section">
            <summary>生成连接</summary>
            <div class="sw-fields">
              <label class="sw-label" for="sw-api-mode">生成使用</label>
              <select id="sw-api-mode" class="text_pole"><option value="tavern">酒馆当前 API</option><option value="own">插件独立 API（OpenAI 兼容）</option></select>
              <p id="sw-current-api-hint" class="sw-note">沿用当前 API 连接，只提交下方读取方案选中的资料，不自动加入整段对话。</p>
              <div id="sw-own-api-settings" class="sw-fields" hidden>
                <label class="sw-label" for="sw-endpoint">API 地址</label>
                <input id="sw-endpoint" class="text_pole" type="url" placeholder="https://你的服务商/v1" autocomplete="url">
                <label class="sw-label" for="sw-model">模型名称</label>
                <input id="sw-model" class="text_pole" type="text" placeholder="服务商提供的 model 名称" autocomplete="off">
                <label class="sw-label" for="sw-api-key">API Key（不会保存）</label>
                <input id="sw-api-key" class="text_pole" type="password" placeholder="刷新后清空" autocomplete="new-password">
                <button type="button" id="sw-clear-key" class="menu_button">清空密钥</button>
                <p class="sw-note sw-privacy">只向服务商发送勾选的资料和本次创作要求。密钥不保存，接口需支持浏览器跨域。</p>
              </div>
            </div>
          </details>
          <details id="sw-reading-plan" class="sw-section">
            <summary>读取方案 <small id="sw-reading-summary"></small></summary>
            <div class="sw-fields">
              <label class="sw-check"><input id="sw-read-preset" type="checkbox"><span>读取预设</span></label>
              <p class="sw-note">读取当前预设中启用的提示词，作为本次创作的文风和设定参考。</p>
              <label class="sw-check"><input id="sw-read-character" type="checkbox"><span>读取人设卡（角色卡与玩家人设）</span></label>
              <label class="sw-check"><input id="sw-read-history" type="checkbox"><span>读取上下文</span></label>
              <label class="sw-label" for="sw-history-count">最近多少楼（0 表示不读取）</label>
              <input id="sw-history-count" class="text_pole" type="number" min="0" max="1000" step="1">
              <p class="sw-note">一条用户或角色消息算一楼，不包含系统消息；最多读取 1000 楼。</p>
              <label class="sw-check"><input id="sw-read-world" type="checkbox"><span>读取世界书（可多选）</span></label>
              <div id="sw-world-books" hidden>
                <button id="sw-refresh-world" type="button" class="menu_button">刷新列表</button>
                <div id="sw-world-list" class="sw-world-list"></div>
                <p class="sw-note">只读取勾选书籍的启用条目，不按关键词触发，不包含已禁用的条目。</p>
              </div>
            </div>
          </details>
          <div class="sw-fields">
            <label class="sw-label" for="sw-word-count">正文目标字数</label>
            <select id="sw-word-count" class="text_pole"><option value="1000">约 1000 字</option><option value="2000">约 2000 字</option><option value="3000">约 3000 字</option><option value="5000">约 5000 字</option><option value="8000">约 8000 字</option><option value="custom">自定义</option></select>
            <div id="sw-custom-word-row" hidden><label class="sw-label" for="sw-custom-word-count">自定义字数（300～12000）</label><input id="sw-custom-word-count" class="text_pole" type="number" min="300" max="12000" step="1"></div>
          </div>
          <details class="sw-section"><summary>额外创作偏好（可选）</summary><textarea id="sw-extra-notes" class="text_pole" rows="3" maxlength="3000" placeholder="例如：慢热、悬疑感强，给玩家留选择空间……"></textarea></details>
          <div class="sw-mode-picker">
            <strong class="sw-label">创作选项</strong>
            <p class="sw-note">单击选择创作类型；双击可编辑这项的提示词。</p>
            <div id="sw-mode-actions" class="sw-mode-grid">${modeOptionsMarkup()}</div>
          </div>
          <div class="sw-generation-controls">
            <strong id="sw-generate-label" class="sw-mode-current"></strong>
            <button type="button" class="menu_button sw-generate-button" id="sw-generate"><span class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></span> 生成</button>
          </div>
          <div id="sw-status" role="status" aria-live="polite" class="sw-status">准备就绪。人设卡默认开启，可按需调整读取方案。</div>
          <section id="sw-results" class="sw-results">
            <strong id="sw-document-title" class="sw-label">创作正文</strong>
            <div class="sw-document-toolbar">
              <button type="button" class="menu_button" id="sw-save-document" disabled>存入目录</button>
              <button type="button" class="menu_button" id="sw-library-toggle" aria-expanded="false">目录</button>
              <button type="button" class="menu_button" id="sw-clear-document" disabled>清除当前正文</button>
            </div>
            <div id="sw-library-host"></div>
            <p id="sw-source-summary" class="sw-note"></p>
            <article id="sw-output" class="sw-output sw-document sw-empty" aria-live="polite">生成结果会显示在这里。</article>
            <div class="sw-result-tools"><button type="button" class="menu_button" id="sw-copy" disabled>复制结果</button><button type="button" class="menu_button" id="sw-download" disabled>下载 Markdown</button></div>
          </section>
        </div>
      </section>
      <div id="sw-prompt-editor" class="sw-prompt-backdrop" hidden>
        <section class="sw-prompt-dialog" role="dialog" aria-modal="true" aria-labelledby="sw-prompt-title" aria-describedby="sw-prompt-status">
          <header class="sw-prompt-header"><strong id="sw-prompt-title">提示词</strong><small>每项独立保存</small></header>
          <div class="sw-prompt-content">
            <label class="sw-label" for="sw-prompt-text">创作任务与正文格式</label>
            <textarea id="sw-prompt-text" class="text_pole" maxlength="20000" rows="14" spellcheck="false"></textarea>
            <p id="sw-prompt-status" class="sw-note" role="status" aria-live="polite"></p>
          </div>
          <footer class="sw-prompt-tools">
            <button type="button" id="sw-prompt-reset" class="menu_button">恢复原版</button>
            <button type="button" id="sw-prompt-cancel" class="menu_button">取消</button>
            <button type="button" id="sw-prompt-save" class="menu_button sw-primary">保存</button>
          </footer>
        </section>
      </div>`;
    return root;
}

function bindPanel(root) {
    root.querySelector('#sw-toggle')?.addEventListener('click', () => {
        setWindowOpen(root.querySelector('#sw-window')?.hidden ?? true);
    });
    root.querySelector('#sw-close')?.addEventListener('click', () => setWindowOpen(false));
    root.addEventListener('keydown', (event) => {
        const editor = root.querySelector('#sw-prompt-editor');
        if (!editor.hidden) {
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                closePromptEditor();
            } else if (event.key === 'Tab') {
                const focusable = [...editor.querySelectorAll('textarea, button')].filter(node => !node.disabled);
                const first = focusable[0];
                const last = focusable.at(-1);
                if (!first) { event.preventDefault(); return; }
                if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
                else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
            }
            return;
        }
        if (event.key === 'Escape' && !root.querySelector('#sw-window')?.hidden) setWindowOpen(false);
    });
    root.querySelector('#sw-prompt-save').addEventListener('click', () => { void savePromptEditor(); });
    root.querySelector('#sw-prompt-reset').addEventListener('click', resetPromptEditor);
    root.querySelector('#sw-prompt-cancel').addEventListener('click', closePromptEditor);
    root.querySelector('#sw-maximize')?.addEventListener('click', () => {
        settings.windowMaximized = !settings.windowMaximized;
        syncWindowSize();
        persistSettings();
    });
    bindWindowDrag(root);
    window.addEventListener('resize', fitWindow);
    window.visualViewport?.addEventListener('resize', fitWindow);
    window.visualViewport?.addEventListener('scroll', fitWindow);
    root.querySelector('#sw-api-mode')?.addEventListener('change', syncModeUi);
    for (const [id, key] of [['sw-read-preset', 'readPreset'], ['sw-read-character', 'readCharacter'], ['sw-read-history', 'readHistory'], ['sw-read-world', 'readWorldInfo']]) {
        root.querySelector(`#${id}`).addEventListener('change', (event) => {
            settings[key] = event.target.checked;
            syncReadingUi(); persistSettings();
            if (key === 'readWorldInfo' && settings[key]) refreshWorldBooks();
        });
    }
    root.querySelector('#sw-refresh-world').addEventListener('click', refreshWorldBooks);
    root.querySelector('#sw-reading-plan').addEventListener('toggle', (event) => {
        if (event.target.open && settings.readWorldInfo) refreshWorldBooks();
    });
    for (const selector of ['#sw-endpoint', '#sw-model', '#sw-history-count', '#sw-extra-notes', '#sw-word-count', '#sw-custom-word-count']) {
        root.querySelector(selector)?.addEventListener('change', () => saveTextSettings());
        if (selector === '#sw-extra-notes') root.querySelector(selector)?.addEventListener('input', () => saveTextSettings());
    }
    root.querySelector('#sw-clear-document').addEventListener('click', clearCurrentDraft);
    root.querySelector('#sw-save-document').addEventListener('click', () => library?.showSave());
    root.querySelector('#sw-library-toggle').addEventListener('click', () => library?.toggle());
    root.querySelectorAll('[data-sw-mode]').forEach(button => {
        const mode = button.dataset.swMode;
        let lastTouch = 0;
        let start = null;
        button.addEventListener('click', () => selectMode(mode));
        button.addEventListener('dblclick', () => openPromptEditor(mode, button));
        // Some mobile browsers do not emit dblclick for touch. Two nearby taps
        // still open the editor; a scroll or a canceled pointer never counts.
        button.addEventListener('pointerdown', event => {
            start = event.pointerType === 'touch' && event.isPrimary ? { x: event.clientX, y: event.clientY } : null;
        });
        button.addEventListener('pointercancel', () => { start = null; lastTouch = 0; });
        button.addEventListener('pointerup', event => {
            if (!start || event.pointerType !== 'touch' || Math.hypot(event.clientX - start.x, event.clientY - start.y) > 12) {
                start = null; lastTouch = 0; return;
            }
            start = null;
            const now = performance.now();
            if (lastTouch && now - lastTouch < 450) {
                lastTouch = 0;
                selectMode(mode);
                openPromptEditor(mode, button);
            } else lastTouch = now;
        });
        button.addEventListener('keydown', event => {
            if (event.key === 'F2') { event.preventDefault(); selectMode(mode); openPromptEditor(mode, button); }
        });
    });
    root.querySelector('#sw-generate').addEventListener('click', () => { void runGeneration(); });
    root.querySelector('#sw-copy')?.addEventListener('click', copyDraft);
    root.querySelector('#sw-download')?.addEventListener('click', downloadDraft);
    root.querySelector('#sw-clear-key')?.addEventListener('click', () => {
        const input = root.querySelector('#sw-api-key');
        if (input) input.value = '';
        setStatus('已清空当前页面中的 API Key。');
    });
}

function mount() {
    // Use the page viewport, independent of the chat shell's clipping and layout.
    const target = document.body;
    if (!target) return false;
    let root = document.getElementById(ROOT_ID);
    if (root) {
        if (root.parentElement !== target) target.append(root);
        syncFloatingVisibility();
        syncViewport();
        return true;
    }
    root = makePanel();
    target.append(root);
    bindPanel(root);
    library = createDocumentLibrary({
        settings,
        persist: persistSettings,
        host: root.querySelector('#sw-library-host'),
        getDraft: () => ({ text: lastDraft, title: lastDraftTitle, mode: lastDraftMode, story: lastDraftStory, chatKey: lastDraftKey }),
        onOpen: (saved) => {
            generationEpoch++;
            showDraft(saved.text, saved.mode, saved.chatKey, { title: saved.title, story: saved.story });
            root.querySelector('#sw-source-summary').textContent = saved.story ? `目录存档 · ${saved.story}` : '目录存档';
            setStatus(`已打开「${saved.title}」。目录中的原文仍然保留。`);
        },
        onStatus: setStatus,
    });
    syncInputsFromSettings();
    syncSelectedModeUi();
    syncFloatingVisibility();
    syncWindowSize();
    return true;
}

function initialize() {
    if (typeof SillyTavern === 'undefined' || typeof SillyTavern.getContext !== 'function') {
        console.error('[Story Weaver] SillyTavern context API unavailable.');
        return;
    }
    context = SillyTavern.getContext();
    settings = getSettings();
    const chatChangedEvent = context.eventTypes?.CHAT_CHANGED ?? context.event_types?.CHAT_CHANGED;
    if (chatChangedEvent && context.eventSource?.on) {
        context.eventSource.on(chatChangedEvent, () => {
            generationEpoch++;
            refreshContext();
            mount();
            showDraft('');
            document.getElementById('sw-source-summary').textContent = '';
            syncReadingUi();
            library?.refresh();
            if (settings.readWorldInfo) refreshWorldBooks();
            setStatus('已切换对话。当前正文已清空，目录中保存的内容仍然保留。');
        });
    }
    const tryMount = () => {
        const settingsMounted = mountSettings();
        const windowMounted = mount();
        return settingsMounted && windowMounted;
    };
    if (tryMount()) return;
    const observer = new MutationObserver(() => {
        if (tryMount()) observer.disconnect();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    window.setTimeout(() => observer.disconnect(), 30000);
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initialize, { once: true });
} else {
    initialize();
}
