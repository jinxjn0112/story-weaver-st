// Reads only the sources explicitly selected in the story planner.
export const SOURCE_DEFAULTS = {
    readPreset: false,
    readCharacter: true,
    readHistory: true,
    historyCount: 20,
    readWorldInfo: false,
    worldBooks: [],
    wordCount: 2000,
    customWordCount: 2000,
};
export const MAX_SOURCE_CHARS = 160000;

function text(value) {
    return typeof value === 'string' ? value.trim() : '';
}

export function normalizeSourceSettings(settings) {
    for (const [key, value] of Object.entries(SOURCE_DEFAULTS)) {
        if (settings[key] === undefined) settings[key] = Array.isArray(value) ? [...value] : value;
    }
    for (const key of ['readPreset', 'readCharacter', 'readHistory', 'readWorldInfo']) {
        settings[key] = settings[key] === true;
    }
    const count = Number(settings.historyCount);
    settings.historyCount = Number.isInteger(count) && count >= 0 && count <= 1000 ? count : 20;
    settings.worldBooks = Array.isArray(settings.worldBooks)
        ? [...new Set(settings.worldBooks.filter(name => typeof name === 'string' && name.trim()))] : [];
    const words = Number(settings.wordCount);
    settings.wordCount = settings.wordCount === 'custom' ? 'custom' : ([1000, 2000, 3000, 5000, 8000].includes(words) ? words : 2000);
    const custom = Number(settings.customWordCount);
    settings.customWordCount = Number.isInteger(custom) && custom >= 300 && custom <= 12000 ? custom : 2000;
    return settings;
}

export function targetWordCount(settings) {
    return settings.wordCount === 'custom' ? settings.customWordCount : Number(settings.wordCount);
}

export function activeCharacters(context) {
    const characters = Array.isArray(context.characters) ? context.characters : [];
    if (context.groupId !== null && context.groupId !== undefined && context.groupId !== '') {
        const group = (context.groups ?? []).find(item => String(item.id) === String(context.groupId));
        if (!group) return [];
        return (group.members ?? []).map(member => {
            // Modern group members are avatar filenames, including numeric filenames.
            const exact = characters.find(item => item?.avatar === member);
            if (exact) return exact;
            return typeof member === 'number' ? characters[member] : characters.find(item => item?.name === member);
        }).filter(Boolean);
    }
    if (context.characterId === null || context.characterId === undefined || context.characterId === '') return [];
    return characters[Number(context.characterId)] ? [characters[Number(context.characterId)]] : [];
}

function characterMaterials(context) {
    const blocks = [];
    const characters = Array.isArray(context.characters) ? context.characters : [];
    for (const character of activeCharacters(context)) {
        const raw = { ...(character.data ?? {}), ...character };
        let fields = {};
        try {
            fields = context.getCharacterCardFields?.({ chid: characters.indexOf(character) }) ?? {};
        } catch { /* Raw V2 card data remains available on older versions. */ }
        const rows = [
            ['姓名', raw.name],
            ['角色描述', fields.description ?? raw.description],
            ['性格', fields.personality ?? raw.personality],
            ['背景与场景', fields.scenario ?? raw.scenario],
            ['开场白', fields.firstMessage ?? raw.first_mes],
            ['对话示例', fields.mesExamples ?? raw.mes_example],
            ['作者备注', fields.creatorNotes ?? raw.creator_notes],
            ['角色提示', fields.system || raw.system_prompt],
            ['历史后提示', fields.jailbreak || raw.post_history_instructions],
        ].filter(([, value]) => text(value));
        if (rows.length) blocks.push(rows.map(([label, value]) => `【${label}】\n${text(value)}`).join('\n\n'));
    }
    const persona = text(context.powerUserSettings?.persona_description ?? context.powerUserSettings?.personaDescription);
    const name = text(context.name1);
    if (persona || name) blocks.push(`【玩家人设】\n${name ? `称呼：${name}\n` : ''}${persona}`);
    return blocks.join('\n\n---\n\n');
}

export function recentChatMaterials(context, count) {
    if (count <= 0) return { content: '', count: 0 };
    const messages = (Array.isArray(context.chat) ? context.chat : []).map((message, index) => ({ message, index }))
        .filter(({ message }) => message && !message.is_system && text(message.mes ?? message.message));
    const selected = messages.slice(-count);
    return {
        count: selected.length,
        content: selected.map(({ message, index }) => {
            const speaker = text(message.name) || (message.is_user ? '玩家' : '角色');
            return `【第 ${index + 1} 楼 · ${speaker}】\n${text(message.mes ?? message.message)}`;
        }).join('\n\n'),
    };
}

function presetMaterials(context) {
    const manager = context.getPresetManager?.();
    if (!manager) throw new Error('当前酒馆未提供预设读取接口。请更新酒馆，或关闭「读取预设」。');
    const name = text(manager.getSelectedPresetName?.());
    const live = manager.getPresetList?.().settings;
    const preset = live && Object.keys(live).length ? live : manager.getPresetSettings?.(name);
    if (!preset || typeof preset !== 'object') throw new Error('无法读取当前预设，请重新选择酒馆预设后重试。');
    const blocks = [];
    if (Array.isArray(preset.prompts)) {
        const orders = Array.isArray(preset.prompt_order) ? preset.prompt_order : [];
        const order = orders.find(item => Number(item.character_id) === 100001)
            ?? orders.find(item => String(item.character_id) === String(context.characterId))
            ?? orders.find(item => Number(item.character_id) === 100000);
        const prompts = new Map(preset.prompts.filter(Boolean).map(item => [item.identifier, item]));
        const selected = order?.order
            ? order.order.filter(item => item.enabled === true).map(item => prompts.get(item.identifier)).filter(Boolean)
            : preset.prompts.filter(item => item && item.enabled !== false && !item.marker);
        for (const prompt of selected) {
            if (text(prompt.content)) blocks.push(`【${text(prompt.name) || '预设提示'}】\n${text(prompt.content)}`);
        }
    }
    // Use a strict allow-list: a preset can contain service URLs and credentials.
    for (const key of ['main_prompt', 'nsfw_prompt', 'jailbreak_prompt', 'system_prompt']) {
        if (text(preset[key]) && !Array.isArray(preset.prompts)) blocks.push(text(preset[key]));
    }
    if (!Array.isArray(preset.prompts)) {
        const system = context.powerUserSettings?.sysprompt;
        if (system?.enabled && text(system.content)) blocks.push(`【系统提示】\n${text(system.content)}`);
    }
    return { name: name || '当前预设', content: blocks.join('\n\n') };
}

export async function listWorldBooks(context) {
    let names;
    if (typeof context.getWorldInfoNames === 'function') names = await context.getWorldInfoNames();
    if (!Array.isArray(names)) {
        // Older hosts expose the existing world-editor select, without a names API.
        const options = globalThis.document?.querySelectorAll('#world_editor_select option');
        names = [...(options ?? [])].filter(option => option.value !== '').map(option => option.textContent);
    }
    return [...new Set((names ?? []).filter(name => typeof name === 'string' && name.trim()))];
}

async function loadBook(context, name) {
    if (typeof context.loadWorldInfo === 'function') return context.loadWorldInfo(name);
    if (typeof context.getRequestHeaders !== 'function') throw new Error('当前酒馆未提供世界书读取接口，请更新酒馆。');
    const response = await fetch('/api/worldinfo/get', {
        method: 'POST', headers: context.getRequestHeaders(), body: JSON.stringify({ name }),
    });
    if (!response.ok) throw new Error(`无法读取世界书「${name}」（HTTP ${response.status}）。`);
    return response.json();
}

export async function collectSources(context, settings) {
    const parts = [];
    const summary = [];
    if (settings.readPreset) {
        const preset = presetMaterials(context);
        parts.push(`【当前预设：${preset.name}】\n${preset.content || '当前预设没有可读取的提示词正文。'}`);
        summary.push(`预设：${preset.name}`);
    }
    if (settings.readCharacter) {
        const dossier = characterMaterials(context);
        parts.push(`【角色卡与玩家人设】\n${dossier || '当前没有可读取的人设资料。'}`);
        summary.push('人设卡');
    }
    if (settings.readHistory) {
        const history = recentChatMaterials(context, settings.historyCount);
        if (history.content) parts.push(`【选定上下文 · 最近 ${history.count} 楼】\n${history.content}`);
        summary.push(`上下文 ${history.count} 楼`);
    }
    if (settings.readWorldInfo && settings.worldBooks.length) {
        // An unreadable selected book must be reported instead of silently omitted.
        for (const name of settings.worldBooks) {
            const book = await loadBook(context, name);
            if (!book || !book.entries || typeof book.entries !== 'object') throw new Error(`世界书「${name}」已不存在或无法读取，请刷新目录并重新选择。`);
            const entries = Object.values(book.entries).filter(entry => entry && entry.disable !== true && entry.enabled !== false && text(entry.content));
            const content = entries.map(entry => `【${text(entry.comment) || '世界书条目'}】\n${text(entry.content)}`).join('\n\n');
            parts.push(`【世界书：${name} · ${entries.length} 条启用条目】\n${content || '没有启用的正文条目。'}`);
        }
        summary.push(`世界书 ${settings.worldBooks.length} 本`);
    }
    const content = parts.join('\n\n');
    if (content.length > MAX_SOURCE_CHARS) throw new Error(`本次读取资料共 ${content.length} 字符，超过 ${MAX_SOURCE_CHARS} 字符上限。请减少上下文楼数或勾选的世界书后重试；本次未发送。`);
    return { content, summary: summary.join('；') || '未读取外部资料' };
}
