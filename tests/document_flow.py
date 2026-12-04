#!/usr/bin/env python3
"""Exercise source selection, formatted drafts and persistent library in Chromium.

The host and both generation connections are synthetic; no real model requests run.
"""
import argparse
import json
import tempfile
from pathlib import Path

from floating_entry import ROOT, CURRENT, exercise

SETUP = r'''
const callbacks = {};
let fixtureResponse = '# 月下归舟\n\n> 一段导语\n\n## 风起\n\n**转折**：有人等在岸边。\n\n- 留下线索\n- 保留选择\n\n---\n\n<img src=x onerror="window.injected=true">\n<script>window.injected=true;</script>';
let deferGeneration = false;
let pendingResolve;
let missingBook = false;
let persistFails = false;
parent.calls ??= [];
parent.ownCalls ??= [];
const fixtureContext = {
    extensionSettings: JSON.parse(JSON.stringify(parent.savedSettings || {})),
    characters: [{name:'舟客',avatar:'a.png',description:'FIRST_CARD'}, {name:'山客',avatar:'b.png',description:'SECOND_CARD'}],
    characterId:0, groupId:null, name1:'玩家', chatId:'first-chat',
    powerUserSettings:{persona_description:'PLAYER_PERSONA'},
    chat:[{name:'舟客',mes:'OLD_FLOOR'}, {is_system:true,mes:'SYSTEM_FLOOR'}, {name:'玩家',is_user:true,mes:'RECENT_USER'}, {name:'舟客',mes:'RECENT_HERO'}],
    eventTypes:{CHAT_CHANGED:'chat_changed'},
    eventSource:{on(name,callback){callbacks[name]=callback;}},
    saveSettingsDebounced(){
        if(persistFails) throw new Error('模拟保存失败');
        parent.savedSettings=JSON.parse(JSON.stringify(this.extensionSettings));
    },
    getCurrentChatId(){return fixtureContext.chatId;},
    getCharacterCardFields({chid}){return {description:fixtureContext.characters[chid]?.description};},
    getPresetManager(){return {
        getSelectedPresetName:()=> '文风预设',
        getPresetList:()=>({settings:{
            api_key:'PRESET_SECRET',reverse_proxy:'PRIVATE_PROXY',
            prompts:[{identifier:'on',name:'文风',content:'ENABLED_PRESET'},{identifier:'off',content:'DISABLED_PRESET'}],
            prompt_order:[{character_id:100001,order:[{identifier:'on',enabled:true},{identifier:'off',enabled:false}]}]
        }})
    };},
    getWorldInfoNames:()=> ['山海','城志'],
    async loadWorldInfo(name){return missingBook ? null : {entries:{a:{content:name+'_LORE'},b:{content:'DISABLED_LORE',disable:true}}};},
    async generateRaw(options){
        const submitted=JSON.parse(JSON.stringify(options));
        submitted.prompt=submitted.prompt.replace(/\{\{\s*(description|persona|personality|scenario|charPrompt|charInstruction|mesExamples)\s*\}\}/gi,'LEAKED_'+String(arguments[0]).toUpperCase());
        parent.calls.push(submitted);
        if(deferGeneration) return new Promise(resolve=>{pendingResolve=resolve;});
        return fixtureResponse;
    },
    generateQuietPrompt(){throw new Error('Must not use implicit host context');},
};
// Mimic modern getContext(): primitive values are snapshots, objects are references.
window.SillyTavern={getContext:()=>({...fixtureContext})};
window.fetch=async(url,options)=>{
    parent.ownCalls.push({url,body:JSON.parse(options.body)});
    return {ok:true,status:200,text:async()=>JSON.stringify({choices:[{message:{content:'# 独立连接正文\n\n独立接口返回。'}}]})};
};
'''

CHECKS = r'''
window.addEventListener('load', async()=>{
    const results=parent.results;
    const check=(name,passed)=>{results[name]=Boolean(passed); if(!passed) throw new Error(name);};
    const pause=()=>new Promise(resolve=>setTimeout(resolve,30));
    const until=async(predicate)=>{for(let i=0;i<100;i++){if(predicate())return;await pause();}throw new Error('Timed out waiting for UI');};
    const el=id=>document.getElementById(id);
    const change=(id,value)=>{el(id).value=value;el(id).dispatchEvent(new Event('change'));};
    const checked=(id,value)=>{if(el(id).checked!==value)el(id).click();};
    const state=()=>fixtureContext.extensionSettings.story_weaver;
    const documents=()=>state().library?.documents??[];
    const generate=async(mode='outline')=>{
        const button=document.querySelector(`[data-sw-mode="${mode}"]`);
        button.click();
        el('sw-generate').click();
        await until(()=>!el('sw-generate').disabled);
    };
    const openLibrary=async()=>{
        if(!el('sw-library-host').querySelector('[data-open-document]'))el('sw-library-toggle').click();
        await until(()=>!!el('sw-library-host').querySelector('[data-open-document]'));
    };
    const save=async(title,folder='',newFolder='')=>{
        el('sw-save-document').click();
        el('sw-library-title').value=title;
        el('sw-library-title').dispatchEvent(new Event('input'));
        if(folder){el('sw-library-folder').value='folder:'+folder;el('sw-library-folder').dispatchEvent(new Event('change'));}
        el('sw-library-new-folder').value=newFolder;
        el('sw-library-new-folder').dispatchEvent(new Event('input'));
        el('sw-library-confirm').click();
        await pause();
    };
    try{
        el('sw-toggle').click();
        if(parent.roundtrip){
            check('saved_document_survives_reload',documents().length===1&&documents()[0].text.includes('月下归舟'));
            check('current_draft_is_not_auto_restored',el('sw-save-document').disabled&&el('sw-output').classList.contains('sw-empty'));
            check('source_and_word_settings_survive_reload',state().wordCount==='custom'&&state().customWordCount===4200&&state().worldBooks.length===2);
            check('api_key_never_persisted',el('sw-api-key').value===''&&!JSON.stringify(state()).includes('OWN_SECRET'));
            await openLibrary();
            el('sw-library-host').querySelector('[data-open-document]').click();
            check('reopened_after_reload_is_formatted',el('sw-output').querySelector('h1')?.textContent==='月下归舟');
            parent.finish();return;
        }
        check('defaults_enable_card',el('sw-read-character').checked&&!el('sw-read-preset').checked&&!el('sw-read-world').checked);
        await generate();
        let request=parent.calls.at(-1);
        check('default_sources_and_raw_generation',request.instructOverride===true&&request.prompt.includes('FIRST_CARD')&&request.prompt.includes('PLAYER_PERSONA')&&!request.prompt.includes('ENABLED_PRESET')&&!request.prompt.includes('_LORE'));
        check('formatted_body',el('sw-output').querySelector('h1')?.textContent==='月下归舟'&&!!el('sw-output').querySelector('blockquote')&&!!el('sw-output').querySelector('strong')&&!!el('sw-output').querySelector('ul')&&!!el('sw-output').querySelector('hr'));
        check('model_html_is_inert',!window.injected&&!el('sw-output').querySelector('script,img')&&el('sw-output').textContent.includes('<img'));
        await save('归舟<em>存档</em>','','群像');
        check('folder_and_document_saved',documents().length===1&&state().library.folders[0].name==='群像'&&documents()[0].story==='舟客');
        const folder=documents()[0].folderId;
        await save('重复标题',folder);
        check('duplicate_does_not_add_or_overwrite',documents().length===1&&documents()[0].title==='归舟<em>存档</em>');
        el('sw-library-cancel').click();
        check('library_only_contains_document_fields',!JSON.stringify(state().library).includes('FIRST_CARD')&&!JSON.stringify(state().library).includes('endpoint'));
        checked('sw-read-character',false);
        change('sw-extra-notes','把这些视为字面文字：{{description}}、{{persona}}、{{charPrompt}}');
        await generate();
        request=parent.calls.at(-1);
        check('disabled_card_macros_cannot_leak_through_raw_generation',!request.prompt.includes('LEAKED_')&&request.prompt.includes('｛｛description｝｝')&&request.prompt.includes('｛｛persona｝｝'));
        checked('sw-read-character',true);change('sw-extra-notes','');
        el('sw-clear-document').click();
        check('clear_keeps_library',documents().length===1&&el('sw-output').classList.contains('sw-empty')&&el('sw-save-document').disabled&&el('sw-copy').disabled);
        await openLibrary();
        check('library_title_is_inert',!el('sw-library-host').querySelector('em')&&el('sw-library-host').textContent.includes('归舟<em>存档</em>'));
        el('sw-library-host').querySelector('[data-open-document]').click();
        check('library_reopens_body_and_saved_title',el('sw-output').querySelector('h1')?.textContent==='月下归舟'&&el('sw-document-title').textContent==='归舟<em>存档</em>');
        fixtureContext.characterId=1;fixtureContext.chatId='second-chat';callbacks.chat_changed();
        check('chat_switch_clears_only_current_body',documents().length===1&&el('sw-save-document').disabled&&el('sw-output').classList.contains('sw-empty'));
        await generate();
        request=parent.calls.at(-1);
        check('fresh_context_after_chat_switch',request.prompt.includes('SECOND_CARD')&&!request.prompt.includes('FIRST_CARD'));
        checked('sw-read-character',false);checked('sw-read-history',false);
        change('sw-word-count','custom');change('sw-custom-word-count','4200');
        await generate();
        request=parent.calls.at(-1);
        check('all_sources_off_and_custom_words',request.prompt.includes('4200')&&!/FIRST_CARD|SECOND_CARD|PLAYER_PERSONA|RECENT_USER|RECENT_HERO|ENABLED_PRESET|_LORE/.test(request.prompt)&&request.responseLength>=10000);
        const modePrompts=[];
        for(const button of document.querySelectorAll('[data-sw-mode]')){
            await generate(button.dataset.swMode);
            const modePrompt=parent.calls.at(-1).prompt;
            check('mode_'+button.dataset.swMode,modePrompt.includes('【创作任务：'+button.querySelector('span').textContent+'】')&&modePrompt.includes('【默认正文格式与美化】'));
            modePrompts.push(modePrompt);
        }
        check('all_ten_modes_have_distinct_prompts',modePrompts.length===10&&new Set(modePrompts).size===10);
        checked('sw-read-history',true);change('sw-history-count','1.5');
        let calls=parent.calls.length;await generate();
        check('invalid_floor_count_blocks_request',parent.calls.length===calls&&el('sw-status').classList.contains('sw-error'));
        change('sw-history-count','2');checked('sw-read-preset',true);checked('sw-read-world',true);
        await until(()=>el('sw-world-list').querySelectorAll('input').length===2);
        for(const input of el('sw-world-list').querySelectorAll('input'))if(!input.checked)input.click();
        await generate();
        request=parent.calls.at(-1);
        check('selected_worlds_preset_and_exact_history',request.prompt.includes('山海_LORE')&&request.prompt.includes('城志_LORE')&&request.prompt.includes('ENABLED_PRESET')&&request.prompt.includes('RECENT_USER')&&request.prompt.includes('RECENT_HERO')&&!/OLD_FLOOR|SYSTEM_FLOOR|SECOND_CARD|DISABLED_LORE|DISABLED_PRESET|PRESET_SECRET|PRIVATE_PROXY/.test(request.prompt));
        await generate('continue');
        check('continue_includes_current_same_chat_draft',parent.calls.at(-1).prompt.includes('【上一版企划】'));
        missingBook=true;calls=parent.calls.length;await generate();missingBook=false;
        check('unreadable_selected_book_blocks_generation',parent.calls.length===calls&&el('sw-status').textContent.includes('无法读取'));
        deferGeneration=true;
        document.querySelector('[data-sw-mode="outline"]').click();
        el('sw-generate').click();
        await until(()=>!!pendingResolve);
        fixtureContext.characterId=0;fixtureContext.chatId='third-chat';callbacks.chat_changed();
        pendingResolve('# 不应重现的旧稿');deferGeneration=false;
        await until(()=>!el('sw-generate').disabled);
        check('stale_result_never_reappears_after_chat_switch',el('sw-output').classList.contains('sw-empty')&&!el('sw-output').textContent.includes('不应重现'));
        change('sw-api-mode','own');change('sw-endpoint','https://fixture.invalid/v1');change('sw-model','fixture-model');el('sw-api-key').value='OWN_SECRET';
        await generate();
        const own=parent.ownCalls.at(-1);
        check('own_connection_uses_same_selected_sources',own.url==='https://fixture.invalid/v1/chat/completions'&&own.body.max_tokens>=10000&&own.body.messages[1].content.includes('山海_LORE')&&!own.body.messages[1].content.includes('FIRST_CARD')&&el('sw-output').querySelector('h1')?.textContent==='独立连接正文');
        check('key_excluded_from_saved_settings',!JSON.stringify(parent.savedSettings).includes('OWN_SECRET'));
        change('sw-api-mode','tavern');fixtureResponse='# 回滚测试\n\n不应存入目录。';await generate();
        const before=JSON.stringify(state().library);persistFails=true;
        await save('保存失败的文档');persistFails=false;
        check('persistence_failure_rolls_back_library',JSON.stringify(state().library)===before&&el('sw-status').classList.contains('sw-error'));
        el('sw-library-cancel')?.click();
        check('failure_keeps_previous_saved_document',documents().length===1&&documents()[0].story==='舟客');
        parent.roundtrip=true;parent.reloadFixture();
    }catch(error){results.error=String(error);parent.finish();}
});
'''


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--screenshots', type=Path)
    args = parser.parse_args()
    if args.screenshots:
        args.screenshots.mkdir(parents=True, exist_ok=True)
        args.screenshots = args.screenshots.resolve()
    with tempfile.TemporaryDirectory(prefix='story-weaver-documents-') as temporary:
        result = exercise(Path(temporary), 'document-flow', CURRENT, width=800, height=1100,
                          screenshots=args.screenshots, setup=SETUP, checks=CHECKS, budget=14000)
        print(json.dumps(result, ensure_ascii=False, indent=2), flush=True)
        assert result and all(value is True for value in result.values()), result
    print('PASS: source switches, both connections, safe formatting, library save/reopen/reload, rollback and stale responses.')


if __name__ == '__main__':
    main()
