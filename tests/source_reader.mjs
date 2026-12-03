import assert from 'node:assert/strict';
import { normalizeSourceSettings, collectSources, recentChatMaterials, targetWordCount, listWorldBooks, activeCharacters } from '../source-reader.js';
import { CREATIVE_PROMPTS } from '../creative-prompts.js';

let booksRead = [];
const context = {
    characterId: 1, groupId: null, name1: 'Player',
    characters: [{ name: 'Wrong person', description: 'WRONG_CARD' }, { name: 'Hero', avatar: '1.png', data: { description: 'V2_CARD' }, system_prompt: 'RAW_SYSTEM', post_history_instructions: 'RAW_JAILBREAK' }],
    powerUserSettings: { persona_description: 'PLAYER_PERSONA' },
    getCharacterCardFields({ chid }) { assert.equal(chid, 1); return { description: 'HELPER_CARD', mesExamples: 'DIALOGUE_EXAMPLE', system: '', jailbreak: '' }; },
    chat: [
        { name: 'Hero', mes: 'OLD_FLOOR' },
        { is_system: true, mes: 'SYSTEM_MESSAGE' },
        { name: 'Player', is_user: true, mes: 'RECENT_USER' },
        { name: 'Hero', mes: 'RECENT_HERO' },
    ],
    getPresetManager() {
        return {
            getSelectedPresetName: () => 'Preset A',
            getPresetList: () => ({ settings: {
                api_key: 'SECRET_MUST_NEVER_LEAVE',
                reverse_proxy: 'PRIVATE_URL',
                prompts: [{ identifier: 'off', content: 'DISABLED_PROMPT' }, { identifier: 'on', name: 'Style', content: 'ENABLED_PRESET' }],
                prompt_order: [{ character_id: 100001, order: [{ identifier: 'off', enabled: false }, { identifier: 'on', enabled: true }] }],
            } }),
        };
    },
    getWorldInfoNames: () => ['Book A', 'Book B', 'Book A'],
    async loadWorldInfo(name) {
        booksRead.push(name);
        if (name === 'Missing') return null;
        return { entries: {
            1: { comment: 'Lore', content: `${name}_ENABLED` },
            2: { disable: true, content: 'DISABLED_LORE' },
            3: { enabled: false, content: 'DISABLED_V2' },
        } };
    },
};

const defaults = normalizeSourceSettings({});
assert.equal(defaults.readCharacter, true);
assert.equal(defaults.historyCount, 20);
assert.equal(defaults.readPreset, false);
assert.equal(defaults.readWorldInfo, false);
assert.deepEqual(defaults.worldBooks, []);
assert.equal(targetWordCount(defaults), 2000);
assert.equal(normalizeSourceSettings({ historyCount: 0 }).historyCount, 0);
assert.equal(targetWordCount(normalizeSourceSettings({ wordCount: 'custom', customWordCount: 4200 })), 4200);
assert.equal(normalizeSourceSettings({ historyCount: 2.5 }).historyCount, 20);
assert.equal(normalizeSourceSettings({ customWordCount: 12001 }).customWordCount, 2000);
assert.deepEqual(normalizeSourceSettings({ worldBooks: ['Book A', 'Book A', '', null] }).worldBooks, ['Book A']);
const groupCharacters = [{ name: 'Numeric avatar', avatar: '1' }, { name: 'Other', avatar: 'other.png' }];
assert.deepEqual(activeCharacters({ characters: groupCharacters, groupId: 'g', groups: [{ id: 'g', members: ['1', 'other.png'] }] }), groupCharacters);

const allOff = { ...defaults, readCharacter: false, readHistory: false };
assert.equal((await collectSources(context, allOff)).content, '');
assert.deepEqual(booksRead, []);
const history = recentChatMaterials(context, 2);
assert.equal(history.count, 2);
assert.match(history.content, /第 3 楼/);
assert.match(history.content, /RECENT_USER/);
assert.match(history.content, /RECENT_HERO/);
assert.doesNotMatch(history.content, /OLD_FLOOR|SYSTEM_MESSAGE/);
assert.equal(recentChatMaterials(context, 0).content, '');

const card = await collectSources(context, { ...allOff, readCharacter: true });
assert.match(card.content, /HELPER_CARD/);
assert.match(card.content, /DIALOGUE_EXAMPLE/);
assert.match(card.content, /PLAYER_PERSONA/);
assert.match(card.content, /RAW_SYSTEM/);
assert.match(card.content, /RAW_JAILBREAK/);
assert.doesNotMatch(card.content, /WRONG_CARD|OLD_FLOOR/);
const noCharacter = { ...context, characterId: null, name1: '', powerUserSettings: {} };
assert.doesNotMatch((await collectSources(noCharacter, { ...allOff, readCharacter: true })).content, /WRONG_CARD|HELPER_CARD/);

const preset = await collectSources(context, { ...allOff, readPreset: true });
assert.match(preset.content, /ENABLED_PRESET/);
assert.doesNotMatch(preset.content, /DISABLED_PROMPT|SECRET_MUST_NEVER_LEAVE|PRIVATE_URL/);
await assert.rejects(collectSources({ ...context, getPresetManager: undefined }, { ...allOff, readPreset: true }), /预设读取接口/);

assert.deepEqual(await listWorldBooks(context), ['Book A', 'Book B']);
const world = await collectSources(context, { ...allOff, readWorldInfo: true, worldBooks: ['Book A', 'Book B'] });
assert.deepEqual(booksRead, ['Book A', 'Book B']);
assert.match(world.content, /Book A_ENABLED/);
assert.match(world.content, /Book B_ENABLED/);
assert.doesNotMatch(world.content, /DISABLED_LORE|DISABLED_V2|HELPER_CARD|OLD_FLOOR/);
await assert.rejects(collectSources(context, { ...allOff, readWorldInfo: true, worldBooks: ['Missing'] }), /已不存在或无法读取/);
await assert.rejects(collectSources({ ...context, chat: [{ mes: 'x'.repeat(160001) }] }, { ...allOff, readHistory: true, historyCount: 1 }), /本次未发送/);

const expected = ['outline', 'mainline', 'sideline', 'enemies', 'characters', 'events', 'relationships', 'prequel', 'sidestory', 'continue'];
assert.deepEqual(Object.keys(CREATIVE_PROMPTS), expected);
for (const mode of Object.values(CREATIVE_PROMPTS)) {
    assert.ok(mode.label && mode.task.length > 200 && mode.format.length > 80);
}
assert.equal(new Set(Object.values(CREATIVE_PROMPTS).map(mode => mode.task)).size, 10);
console.log('PASS: selected-source isolation, precise floors, cards, enabled preset prompts, multi-book reads, errors, word counts and all 10 DeepSeek templates.');
