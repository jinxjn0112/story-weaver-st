#!/usr/bin/env python3
"""Check responsive picker and prompt modal geometry with synthetic viewports."""
import argparse
import json
import tempfile
from pathlib import Path

from floating_entry import CURRENT, exercise

CHECKS = r'''
window.addEventListener('load',async()=>{
    const results=parent.results;
    const check=(key,value)=>{results[key]=Boolean(value);if(!value)throw new Error(key);};
    const pause=()=>new Promise(resolve=>setTimeout(resolve,60));
    const el=id=>document.getElementById(id);
    const inside=(outer,inner)=>{
        const a=outer.getBoundingClientRect(),b=inner.getBoundingClientRect();
        return b.width>0&&b.height>0&&b.left>=a.left-1&&b.right<=a.right+1&&b.top>=a.top-1&&b.bottom<=a.bottom+1;
    };
    try{
        el('sw-toggle').click();
        await pause();
        const panel=el('sw-window');
        const body=panel.querySelector('.sw-body');
        check('mode_grid_has_no_horizontal_overflow',el('sw-mode-actions').scrollWidth<=el('sw-mode-actions').clientWidth+1);
        check('all_mode_buttons_are_readable',[...el('sw-mode-actions').children].every(button=>button.getBoundingClientRect().width>=120));
        check('phone_has_two_columns',innerWidth!==360||getComputedStyle(el('sw-mode-actions')).gridTemplateColumns.split(' ').length===2);
        el('sw-mode-actions').scrollIntoView({block:'start'});
        if(!parent.editorOnly){parent.finish();return;}
        document.querySelector('[data-sw-mode="mainline"]').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));
        await pause();
        const dialog=el('sw-prompt-editor').querySelector('[role=dialog]');
        check('prompt_dialog_fits_viewport',inside(el('story-weaver-panel'),dialog));
        check('prompt_controls_fit_dialog',['sw-prompt-save','sw-prompt-cancel','sw-prompt-reset'].every(id=>inside(dialog,el(id))));
        check('prompt_text_has_room',el('sw-prompt-text').getBoundingClientRect().height>60);
        fixtureViewport.metrics={width:innerWidth-24,height:180,offsetLeft:12,offsetTop:20};fixtureViewport.dispatchEvent(new Event('resize'));
        await pause();
        check('keyboard_dialog_fits',inside(el('story-weaver-panel'),dialog));
        check('keyboard_save_cancel_stay_visible',inside(dialog,el('sw-prompt-save'))&&inside(dialog,el('sw-prompt-cancel')));
        fixtureViewport.metrics=null;fixtureViewport.dispatchEvent(new Event('resize'));await pause();
        check('body_still_has_no_horizontal_overflow',body.scrollWidth<=body.clientWidth+1);
        parent.finish();
    }catch(error){results.error=String(error);parent.finish();}
});
'''


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--screenshots',type=Path)
    args=parser.parse_args()
    if args.screenshots:
        args.screenshots.mkdir(parents=True,exist_ok=True)
        args.screenshots=args.screenshots.resolve()
    from floating_entry import SETUP
    with tempfile.TemporaryDirectory(prefix='story-weaver-layout-') as temporary:
        for name,width,height,editor in [('picker-phone',360,800,False),('editor-phone',360,800,True),('editor-landscape',800,360,True),('editor-tablet',800,1100,True)]:
            setup=SETUP+f'\nparent.editorOnly={str(editor).lower()};'
            result=exercise(Path(temporary),name,CURRENT,width,height,screenshots=args.screenshots,setup=setup,checks=CHECKS,budget=2500)
            print(name+': '+json.dumps(result,ensure_ascii=False),flush=True)
            assert result and all(value is True for value in result.values()),result
    print('PASS: responsive picker and prompt editor, including keyboard viewport.')


if __name__=='__main__':
    main()
