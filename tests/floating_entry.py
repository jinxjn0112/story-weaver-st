#!/usr/bin/env python3
"""Exercise the floating entry in isolated Chromium pages; no account or API calls."""
import html
import json
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BROWSER = shutil.which('chromium') or shutil.which('chromium-browser')
if not BROWSER:
    raise SystemExit('Chromium is required for the floating-entry regression check.')

CURRENT = (ROOT / 'index.js').read_text()
BASELINE = subprocess.run(
    ['git', 'show', 'cbae338b5eb33570c667d5ef3f085118ca5589fc:index.js'], cwd=ROOT, capture_output=True,
    text=True, check=True,
).stdout
STYLE = (ROOT / 'style.css').read_text()

SHELL = '<div id="sheld"><div id="chat"><div class="mes">Fixture message</div></div><div id="form_sheld"><button id="fixture-send">Send</button></div></div>'
SETUP = '''
const callbacks = {};
const fixtureContext = {
    extensionSettings: {}, characters: [{name: 'Fixture'}], characterId: 0,
    chat: [{mes: 'Fixture message'}], eventTypes: { CHAT_CHANGED: 'chat_changed' },
    eventSource: { on(name, handler) { callbacks[name] = handler; } },
    saveSettingsDebounced() {}, getCurrentChatId() { return 'fixture-chat'; }
};
window.SillyTavern = { getContext: () => fixtureContext };
'''
CHECKS = '''
window.addEventListener('load', async () => {
    const pause = () => new Promise(resolve => setTimeout(resolve, 60));
    const results = {};
    const check = (name, passed) => { results[name] = Boolean(passed); };
    try {
        if (LATE) {
            check('waits_for_chat_shell', !document.getElementById('story-weaver-panel'));
            document.body.insertAdjacentHTML('afterbegin', SHELL);
            await pause();
        }
        let root = document.getElementById('story-weaver-panel');
        check('entry_mounted', root && document.getElementById('sw-toggle'));
        check('outside_message_list', root?.parentElement.id === 'sheld');
        const bounds = root?.getBoundingClientRect();
        check('viewport_coordinates', bounds && Math.abs(bounds.left) < 1 && Math.abs(bounds.top) < 1 && Math.abs(bounds.width - innerWidth) < 1 && Math.abs(bounds.height - innerHeight) < 1);
        // Mirrors SillyTavern clearChat(): chatElement.children().remove().
        for (const child of [...document.getElementById('chat').children]) child.remove();
        await pause();
        check('survives_startup_clear_without_event', root?.isConnected && !!document.getElementById('sw-toggle'));
        if (root?.isConnected) {
            const toggle = document.getElementById('sw-toggle');
            const panel = document.getElementById('sw-window');
            toggle.click();
            await pause();
            check('opens_after_clear', !panel.hidden && toggle.getAttribute('aria-expanded') === 'true');
            document.getElementById('sw-extra-notes').value = 'Fixture preference';
            document.getElementById('sw-extra-notes').dispatchEvent(new Event('input'));
            document.getElementById('sw-output').textContent = 'Fixture draft';
            for (let index = 0; index < 3; index++) {
                const chat = document.getElementById('chat');
                chat.replaceChildren();
                const message = document.createElement('div');
                message.className = 'mes';
                message.textContent = 'Redrawn fixture';
                chat.append(message);
            }
            check('redraw_preserves_window_and_draft', document.getElementById('story-weaver-panel') === root && !panel.hidden && document.getElementById('sw-output').textContent === 'Fixture draft');
            check('redraw_preserves_preferences', document.getElementById('sw-extra-notes').value === 'Fixture preference');
            document.getElementById('sw-close').click();
            check('closes', panel.hidden);
            toggle.click();
            check('reopens', !panel.hidden);
            callbacks.chat_changed?.();
            callbacks.chat_changed?.();
            check('chat_switch_has_single_entry', document.querySelectorAll('#story-weaver-panel').length === 1 && document.querySelectorAll('#sw-toggle').length === 1);
            check('chat_switch_clears_old_draft', document.getElementById('sw-output').textContent === '生成结果会显示在这里。');
            check('chat_switch_retains_preferences', fixtureContext.extensionSettings.story_weaver.extraNotes === 'Fixture preference');
            setWindowOpen(false);
            const send = document.getElementById('fixture-send');
            const sendBounds = send.getBoundingClientRect();
            check('chat_input_remains_clickable', document.elementFromPoint(sendBounds.left + sendBounds.width / 2, sendBounds.top + sendBounds.height / 2) === send);
        }
    } catch (error) {
        results.error = String(error);
    }
    const result = document.createElement('pre');
    result.id = 'regression-results';
    result.textContent = JSON.stringify(results);
    document.body.append(result);
});
'''


def script(source):
    return '<script>' + source.replace('</script', '<\\/script') + '</script>'


def exercise(directory, name, source, late=False):
    fixture = directory / (name + '.html')
    css = '''
html, body { margin: 0; min-height: 100%; }
#sheld { position: absolute; top: 48px; left: 12px; width: calc(100% - 24px); height: calc(100vh - 60px); display: flex; flex-direction: column; overflow-x: hidden; }
#chat { height: 220px; flex: 1; overflow-x: hidden; overflow-y: scroll; backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px); }
#form_sheld { flex: none; min-height: 48px; }
'''
    fixture.write_text('<!doctype html><meta charset="utf-8"><style>' + css + STYLE + '</style>' + ('' if late else SHELL) + script(SETUP) + script(source) + script('const LATE = ' + json.dumps(late) + '; const SHELL = ' + json.dumps(SHELL) + ';\n' + CHECKS))
    result = subprocess.run([
        BROWSER, '--headless', '--no-sandbox', '--disable-gpu',
        '--disable-dev-shm-usage', '--disable-background-networking',
        '--no-first-run', '--no-default-browser-check', '--disable-extensions',
        '--user-data-dir=' + str(directory / (name + '-profile')),
        '--window-size=420,900', '--virtual-time-budget=2500', '--dump-dom',
        fixture.as_uri(),
    ], capture_output=True, text=True, timeout=40)
    if result.returncode:
        raise RuntimeError(f'{name}: Chromium exited {result.returncode}: {result.stderr[-1200:]}')
    match = re.search(r'<pre id="regression-results">(.*?)</pre>', result.stdout, re.S)
    if not match:
        raise RuntimeError(f'{name}: browser did not report results: {result.stderr[-1200:]}')
    return json.loads(html.unescape(match.group(1)))


with tempfile.TemporaryDirectory(prefix='story-weaver-regression-') as temporary:
    directory = Path(temporary)
    before = exercise(directory, 'baseline', BASELINE)
    print('baseline:', json.dumps(before, ensure_ascii=False), flush=True)
    assert before.get('entry_mounted') is True, before
    assert before.get('survives_startup_clear_without_event') is False, before
    for name, late in [('fixed', False), ('fixed-delayed-shell', True)]:
        result = exercise(directory, name, CURRENT, late=late)
        print(name + ':', json.dumps(result, ensure_ascii=False), flush=True)
        assert result and all(value is True for value in result.values()), result
print('PASS: baseline reproduces the disappearing entry; fixed startup, redraw and delayed mounting pass.')
