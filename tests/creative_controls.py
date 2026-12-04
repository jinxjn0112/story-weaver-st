#!/usr/bin/env python3
"""Exercise prompt editing and archive deletion in the real browser module graph.

All settings, chat data, and generated text are synthetic. No API calls are sent.
"""
import json
import tempfile
from pathlib import Path

from floating_entry import CURRENT, exercise
from document_flow import SETUP

CHECKS = r'''
window.addEventListener('load', async()=>{
    const results=parent.results;
    const check=(name,value)=>{results[name]=Boolean(value);if(!value)throw new Error(name);};
    const pause=()=>new Promise(resolve=>setTimeout(resolve,30));
    const until=async(fn)=>{for(let i=0;i<100;i++){if(fn())return;await pause();}throw new Error('Timed out');};
    const el=id=>document.getElementById(id);
    const state=()=>fixtureContext.extensionSettings.story_weaver;
    const mode=key=>document.querySelector(`[data-sw-mode="${key}"]`);
    const edit=key=>{mode(key).click();mode(key).dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));};
    const savePrompt=async()=>{el('sw-prompt-save').click();await until(()=>!el('sw-prompt-save').disabled);};
    const generate=async()=>{el('sw-generate').click();await until(()=>!el('sw-generate').disabled);};
    const chooseFolder=value=>{el('sw-library-filter').value=value;el('sw-library-filter').dispatchEvent(new Event('change'));};
    const doc=id=>({id,title:'标题 '+id,folderId:'folder-a',text:'# 正文 '+id,mode:'outline',story:'故事',chatKey:'chat',createdAt:'2026-12-01T00:00:00Z'});
    const baseLibrary=()=>({folders:[{id:'folder-a',name:'甲文件夹'},{id:'folder-b',name:'空文件夹'}],documents:[doc('one'),doc('two')]});
    const remove=attribute=>el('sw-library-host').querySelector(`[${attribute}]`);
    const reopenLibrary=()=>{el('sw-library-toggle').click();el('sw-library-toggle').click();};
    try{
        el('sw-toggle').click();
        if(parent.roundtrip){
            edit('mainline');
            check('custom_prompt_survives_reload',el('sw-prompt-text').value==='保留自定义提示词');
            check('folder_delete_survives_reload',state().library.folders.length===0&&state().library.documents.length===1&&state().library.documents[0].folderId==='');
            parent.finish();return;
        }
        const calls=parent.calls.length;
        mode('mainline').click();
        check('single_click_selects_without_generating',parent.calls.length===calls&&mode('mainline').getAttribute('aria-pressed')==='true'&&el('sw-generate-label').textContent.includes('主线剧情'));
        for(const key of ['outline','mainline','sideline','enemies','characters','events','relationships','prequel','sidestory','continue']){
            edit(key);
            check('default_prompt_'+key,!el('sw-prompt-editor').hidden&&el('sw-prompt-text').value.includes('【创作任务：'+mode(key).querySelector('span').textContent+'】')&&el('sw-prompt-text').value.includes('【默认正文格式与美化】'));
            el('sw-prompt-cancel').click();
        }
        check('double_click_never_generates',parent.calls.length===calls);
        edit('mainline');const original=el('sw-prompt-text').value;
        el('sw-prompt-text').value='取消的修改';el('sw-prompt-cancel').click();edit('mainline');
        check('cancel_keeps_original_prompt',el('sw-prompt-text').value===original);
        el('sw-prompt-text').value='';await savePrompt();
        check('empty_prompt_is_rejected',!el('sw-prompt-editor').hidden&&el('sw-prompt-status').classList.contains('sw-error')&&!state().promptOverrides.mainline);
        el('sw-prompt-text').value='x'.repeat(20001);await savePrompt();
        check('overlong_prompt_is_rejected',!state().promptOverrides.mainline&&el('sw-prompt-status').textContent.includes('20000'));
        el('sw-prompt-text').value='只写一场雨。{{description}} <img onerror="window.injected=true">';await savePrompt();
        check('save_closes_editor_and_reenables_controls',el('sw-prompt-editor').hidden&&!el('sw-window').inert&&!el('sw-prompt-save').disabled&&mode('mainline').querySelector('small').textContent.includes('自定义'));
        await generate();
        check('custom_prompt_used_and_macros_inert',parent.calls.at(-1).prompt.includes('只写一场雨。｛｛description｝｝')&&!parent.calls.at(-1).prompt.includes('LEAKED_')&&!window.injected);
        edit('mainline');el('sw-prompt-reset').click();el('sw-prompt-cancel').click();edit('mainline');
        check('reset_then_cancel_keeps_custom_prompt',el('sw-prompt-text').value.startsWith('只写一场雨'));
        el('sw-prompt-reset').click();await savePrompt();
        check('reset_and_save_removes_override',!Object.hasOwn(state().promptOverrides,'mainline'));
        await generate();check('generation_uses_restored_original',parent.calls.at(-1).prompt.includes(original));
        edit('mainline');el('sw-prompt-text').value='保存失败';persistFails=true;await savePrompt();persistFails=false;
        check('prompt_failure_rolls_back_and_keeps_edit',!state().promptOverrides.mainline&&!el('sw-prompt-editor').hidden&&el('sw-prompt-text').value==='保存失败'&&el('sw-prompt-status').classList.contains('sw-error'));
        el('sw-prompt-cancel').click();
        const persist=fixtureContext.saveSettingsDebounced;
        let resolvePrompt;let writes=0;
        fixtureContext.saveSettingsDebounced=()=>{writes++;return new Promise(resolve=>{resolvePrompt=resolve;});};
        callbacks.chat_changed();
        edit('mainline');el('sw-prompt-text').value='异步保存';el('sw-prompt-save').click();el('sw-prompt-save').click();
        el('sw-prompt-editor').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
        callbacks.chat_changed();resolvePrompt(false);await until(()=>!el('sw-prompt-save').disabled);
        check('prompt_pending_lock_and_rejection_after_chat_switch',writes===1&&!state().promptOverrides.mainline&&!el('sw-prompt-editor').hidden&&!el('sw-window').hidden);
        fixtureContext.saveSettingsDebounced=persist;callbacks.chat_changed();
        el('sw-prompt-text').value='保留自定义提示词';await savePrompt();
        edit('outline');
        el('sw-prompt-editor').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
        check('escape_closes_only_editor',el('sw-prompt-editor').hidden&&!el('sw-window').hidden&&document.activeElement===mode('outline'));
        mode('events').dispatchEvent(new KeyboardEvent('keydown',{key:'F2',bubbles:true}));
        check('keyboard_f2_opens_editor',!el('sw-prompt-editor').hidden&&el('sw-prompt-title').textContent.includes('事件'));
        el('sw-prompt-cancel').click();
        const tap=button=>{
            button.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,pointerType:'touch',pointerId:4,isPrimary:true,clientX:4,clientY:4}));
            button.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,pointerType:'touch',pointerId:4,isPrimary:true,clientX:4,clientY:4}));
        };
        tap(mode('prequel'));tap(mode('prequel'));
        check('mobile_double_tap_opens_editor_without_generating',!el('sw-prompt-editor').hidden&&el('sw-prompt-title').textContent.includes('前传'));
        el('sw-prompt-cancel').click();
        state().library=baseLibrary();el('sw-library-toggle').click();
        const before=JSON.stringify(state().library);
        remove('data-delete-document').click();
        check('document_delete_requires_confirmation',JSON.stringify(state().library)===before&&!!remove('data-confirm-delete-document'));
        remove('data-cancel-delete-document').click();
        check('cancel_document_delete_keeps_archive',JSON.stringify(state().library)===before&&!remove('data-confirm-delete-document'));
        remove('data-delete-document').click();persistFails=true;remove('data-confirm-delete-document').click();await pause();persistFails=false;
        check('delete_failure_keeps_document_and_confirmation',JSON.stringify(state().library)===before&&!!remove('data-confirm-delete-document')&&el('sw-status').classList.contains('sw-error'));
        let resolveDelete;writes=0;
        fixtureContext.saveSettingsDebounced=()=>{writes++;return new Promise(resolve=>{resolveDelete=resolve;});};
        callbacks.chat_changed();
        const confirm=remove('data-confirm-delete-document');confirm.click();confirm.click();
        check('pending_delete_locks_buttons',el('sw-library-host').getAttribute('aria-busy')==='true'&&[...el('sw-library-host').querySelectorAll('button')].every(button=>button.disabled));
        resolveDelete(false);await until(()=>el('sw-library-host').getAttribute('aria-busy')==='false');
        check('async_delete_rejection_rolls_back_once',writes===1&&JSON.stringify(state().library)===before);
        fixtureContext.saveSettingsDebounced=persist;callbacks.chat_changed();
        remove('data-confirm-delete-document').click();await pause();
        check('document_delete_removes_only_selected',state().library.documents.length===1&&state().library.folders.length===2);
        chooseFolder('folder:folder-a');const beforeFolder=JSON.stringify(state().library);
        remove('data-delete-folder').click();remove('data-cancel-delete-folder').click();
        check('cancel_folder_delete_keeps_contents',JSON.stringify(state().library)===beforeFolder);
        remove('data-delete-folder').click();persistFails=true;remove('data-confirm-delete-folder').click();await pause();persistFails=false;
        check('folder_delete_failure_rolls_back_membership',JSON.stringify(state().library)===beforeFolder);
        const text=state().library.documents[0].text;
        remove('data-confirm-delete-folder').click();await pause();
        check('folder_delete_moves_body_to_unclassified',state().library.documents.length===1&&state().library.documents[0].folderId===''&&state().library.documents[0].text===text&&state().library.folders.length===1&&el('sw-library-filter').value==='all');
        chooseFolder('folder:folder-b');remove('data-delete-folder').click();remove('data-confirm-delete-folder').click();await pause();
        check('empty_folder_delete_preserves_documents',state().library.folders.length===0&&state().library.documents.length===1);
        chooseFolder('folder:');check('unclassified_cannot_be_deleted',!remove('data-delete-folder'));
        const valid=state().library;state().library={folders:[],documents:[{...doc('broken'),folderId:'missing'}]};reopenLibrary();
        check('malformed_archive_never_exposes_delete',!!el('sw-library-data-error')&&!remove('data-delete-document')&&!remove('data-delete-folder'));
        state().library=valid;persist.call(fixtureContext);parent.roundtrip=true;parent.reloadFixture();
    }catch(error){results.error=String(error);parent.finish();}
});
'''


def main():
    with tempfile.TemporaryDirectory(prefix='story-weaver-controls-') as temporary:
        result = exercise(Path(temporary), 'creative-controls', CURRENT, width=420, height=900,
                          setup=SETUP, checks=CHECKS, budget=14000)
        print(json.dumps(result, ensure_ascii=False, indent=2), flush=True)
        assert result and all(value is True for value in result.values()), result
    print('PASS: prompt editing, selected-mode generation, delete confirmation, locks, rollback and reload.')


if __name__ == '__main__':
    main()
