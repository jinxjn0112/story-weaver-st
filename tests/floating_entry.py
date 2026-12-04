#!/usr/bin/env python3
"""Check floating controls, settings and viewport changes without real chat or API calls."""
import argparse
import base64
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
    ['git', 'show', 'cbae338b5eb33570c667d5ef3f085118ca5589fc:index.js'],
    cwd=ROOT, capture_output=True, text=True, check=True,
).stdout
STYLE = (ROOT / 'style.css').read_text()
SHELL = '<div id="sheld"><div id="chat"><div class="mes">Fixture message</div></div><div id="form_sheld"><button id="fixture-send">Send</button></div></div>'
SETTINGS = '<div id="extensions_settings"></div>'
# Reproduce narrow host buttons and a clipping/transformed chat shell.
HOST_STYLE = '''
html, body { margin: 0; height: 100%; font: 16px sans-serif; background: #e9e5df; }
:root { --SmartThemeBodyColor: #333; --SmartThemeBlurTintColor: #faf7f0; --SmartThemeBorderColor: #bdb5aa; --SmartThemeQuoteColor: #ae6969; }
#sheld { position: absolute; top: 48px; left: 12px; width: calc(100% - 24px); height: calc(100vh - 60px); display: flex; flex-direction: column; overflow: hidden; transform: translateZ(0); }
#chat { height: 220px; flex: 1; overflow: auto; backdrop-filter: blur(8px); }
#form_sheld { flex: none; min-height: 48px; }
.menu_button { display: flex; width: min-content; padding: 4px; border: 1px solid #bdb5aa; border-radius: 6px; font: inherit; }
.text_pole { font: inherit; background: #fff; color: #333; padding: 6px; border: 1px solid #bdb5aa; border-radius: 6px; }
#extensions_settings { padding: 12px; max-width: 280px; position: relative; }
.inline-drawer-header { display: flex; justify-content: space-between; margin-bottom: 10px; }
.checkbox_label { display: flex; gap: 8px; align-items: center; }
'''
SETUP = '''
const callbacks = {};
const fixtureContext = {
    extensionSettings: JSON.parse(JSON.stringify(parent.savedSettings || {})),
    characters: [{name: 'Fixture'}], characterId: 0,
    chat: [{mes: 'Fixture message'}], eventTypes: { CHAT_CHANGED: 'chat_changed' },
    eventSource: { on(name, handler) { callbacks[name] = handler; } },
    saveSettingsDebounced() { parent.savedSettings = JSON.parse(JSON.stringify(this.extensionSettings)); },
    getCurrentChatId() { return 'fixture-chat'; }
};
window.SillyTavern = { getContext: () => fixtureContext };
// Keep layout dimensions independent from the visible area, as with a keyboard.
const fixtureViewport = new EventTarget();
for (const key of ['width', 'height', 'offsetLeft', 'offsetTop']) {
    Object.defineProperty(fixtureViewport, key, {
        get: () => fixtureViewport.metrics?.[key] ?? ({width: innerWidth, height: innerHeight, offsetLeft: 0, offsetTop: 0})[key],
    });
}
Object.defineProperty(window, 'visualViewport', {value: fixtureViewport, configurable: true});
'''
CHECKS = '''
window.addEventListener('load', async () => {
    const pause = () => new Promise(resolve => setTimeout(resolve, 70));
    const results = parent.results;
    const check = (name, passed) => { results[name] = Boolean(passed); };
    const contains = (container, element) => {
        const outer = container.getBoundingClientRect();
        const inner = element.getBoundingClientRect();
        return inner.left >= outer.left - 1 && inner.top >= outer.top - 1 && inner.right <= outer.right + 1 && inner.bottom <= outer.bottom + 1;
    };
    const fits = (element) => {
        const r = element.getBoundingClientRect();
        const v = visualViewport;
        return r.width > 0 && r.height > 0 && r.left >= v.offsetLeft - 1 && r.top >= v.offsetTop - 1 && r.right <= v.offsetLeft + v.width + 1 && r.bottom <= v.offsetTop + v.height + 1;
    };
    const buttonWidths = () => [...document.querySelectorAll('.sw-mode-grid .menu_button')].every(button => button.getBoundingClientRect().width >= Math.min(120, innerWidth - 64));
    try {
        if (FIXTURE.late) {
            check('entry_does_not_wait_for_chat', !!document.getElementById('sw-toggle'));
            document.body.insertAdjacentHTML('beforeend', SHELL + SETTINGS);
            await pause();
        }
        if (parent.roundtrip) {
            const root = document.getElementById('story-weaver-panel');
            const checkbox = document.getElementById('sw-show-floating-window');
            check('hidden_setting_survives_reload', root.hidden && !checkbox.checked);
            check('size_and_notes_survive_reload', fixtureContext.extensionSettings.story_weaver.windowMaximized === true && document.getElementById('sw-extra-notes').value === 'Fixture preference');
            document.getElementById('sw-open-window').click();
            await pause();
            check('settings_can_recover_hidden_window', !root.hidden && !document.getElementById('sw-window').hidden && checkbox.checked);
            check('reloaded_maximized_window_fits', fits(document.getElementById('sw-window')));
            parent.finish();
            return;
        }
        const root = document.getElementById('story-weaver-panel');
        check('entry_mounted', !!root && !!document.getElementById('sw-toggle'));
        if (FIXTURE.baseline) {
            for (const child of [...document.getElementById('chat').children]) child.remove();
            await pause();
            check('original_entry_disappears_on_clear', !root.isConnected);
            parent.finish();
            return;
        }
        check('outside_clipping_chat_shell', root.parentElement === document.body);
        check('settings_entry_mounted', !!document.querySelector('#extensions_settings > #story-weaver-settings #sw-show-floating-window'));
        check('entry_fits_viewport', fits(document.getElementById('sw-toggle')));
        for (const child of [...document.getElementById('chat').children]) child.remove();
        await pause();
        check('survives_startup_clear', root.isConnected && !!document.getElementById('sw-toggle'));
        const toggle = document.getElementById('sw-toggle');
        const panel = document.getElementById('sw-window');
        const maximize = document.getElementById('sw-maximize');
        toggle.click();
        await pause();
        check('window_opens_and_fits', !panel.hidden && fits(panel));
        check('buttons_not_squeezed_by_host_css', buttonWidths());
        check('body_has_no_horizontal_overflow', panel.querySelector('.sw-body').scrollWidth <= panel.querySelector('.sw-body').clientWidth + 1);
        document.getElementById('sw-extra-notes').value = 'Fixture preference';
        document.getElementById('sw-extra-notes').dispatchEvent(new Event('input'));
        document.getElementById('sw-output').textContent = 'Fixture draft';
        for (let index = 0; index < 3; index++) document.getElementById('chat').replaceChildren();
        check('redraw_preserves_draft_and_preferences', document.getElementById('story-weaver-panel') === root && document.getElementById('sw-output').textContent === 'Fixture draft' && document.getElementById('sw-extra-notes').value === 'Fixture preference');
        maximize.click();
        await pause();
        check('maximize_fills_available_screen', panel.classList.contains('sw-maximized') && fits(panel) && panel.getBoundingClientRect().width >= innerWidth - 24 && panel.getBoundingClientRect().height >= innerHeight - 24 && maximize.textContent === '还原');
        check('maximize_preserves_draft', document.getElementById('sw-output').textContent === 'Fixture draft');
        parent.resizeFixture(FIXTURE.height, FIXTURE.width);
        await pause();
        check('maximized_rotation_fits', fits(panel) && fits(maximize) && panel.getBoundingClientRect().width >= innerWidth - 24);
        if (!results.maximized_rotation_fits) results.rotation_error = JSON.stringify({viewport: [innerWidth, innerHeight], visual: [visualViewport?.width, visualViewport?.height], root: root.getBoundingClientRect().toJSON(), panel: panel.getBoundingClientRect().toJSON(), maximize: maximize.getBoundingClientRect().toJSON()});
        check('rotated_buttons_are_readable', buttonWidths());
        maximize.click();
        await pause();
        check('restore_fits_and_preserves_draft', !panel.classList.contains('sw-maximized') && fits(panel) && maximize.textContent === '放大' && document.getElementById('sw-output').textContent === 'Fixture draft');
        const header = document.getElementById('sw-window-drag');
        const beforeDrag = panel.getBoundingClientRect();
        const pointer = (type, x, y) => header.dispatchEvent(new PointerEvent(type, {
            bubbles: true, pointerId: 7, pointerType: 'mouse', isPrimary: true, button: 0, clientX: x, clientY: y,
        }));
        pointer('pointerdown', beforeDrag.left + 8, beforeDrag.top + 8);
        pointer('pointermove', 99999, 99999);
        pointer('pointerup', 99999, 99999);
        const dragged = panel.getBoundingClientRect();
        const saved = fixtureContext.extensionSettings.story_weaver.windowPosition;
        check('pointer_drag_moves_and_saves_position', !!saved && dragged.top > beforeDrag.top && Math.abs(saved.left - dragged.left) < 1 && Math.abs(saved.top - dragged.top) < 1);
        parent.resizeFixture(FIXTURE.width, FIXTURE.height);
        await pause();
        check('dragged_window_clamped_after_rotation', fits(panel));
        fixtureViewport.metrics = {width: innerWidth - 48, height: 150, offsetLeft: 24, offsetTop: 40};
        fixtureViewport.dispatchEvent(new Event('resize'));
        await pause();
        check('keyboard_entry_remains_visible', fits(toggle));
        check('keyboard_normal_window_controls_fit', fits(panel) && contains(panel, maximize) && contains(panel, document.getElementById('sw-close')));
        maximize.click();
        await pause();
        check('keyboard_maximized_window_fits', fits(panel) && contains(panel, maximize));
        fixtureViewport.metrics.offsetTop = 70;
        fixtureViewport.dispatchEvent(new Event('scroll'));
        await pause();
        check('visual_viewport_scroll_keeps_window_visible', Math.abs(root.getBoundingClientRect().top - 70) < 1 && fits(panel));
        maximize.click();
        fixtureViewport.metrics.height = 120;
        fixtureViewport.dispatchEvent(new Event('resize'));
        await pause();
        check('compact_keyboard_keeps_entry_and_controls_visible', fits(toggle) && fits(panel) && contains(panel, maximize) && contains(panel, document.getElementById('sw-close')));
        fixtureViewport.metrics = null;
        fixtureViewport.dispatchEvent(new Event('resize'));
        await pause();
        document.getElementById('sw-close').click();
        check('closes', panel.hidden);
        toggle.click();
        check('floating_entry_reopens_closed_window', !panel.hidden && toggle.getAttribute('aria-expanded') === 'true');
        const checkbox = document.getElementById('sw-show-floating-window');
        checkbox.click();
        check('switch_hides_entry_and_window', root.hidden && panel.hidden && getComputedStyle(root).display === 'none' && fixtureContext.extensionSettings.story_weaver.showFloatingWindow === false);
        callbacks.chat_changed?.();
        callbacks.chat_changed?.();
        check('chat_switch_keeps_hidden_setting', root.hidden && !checkbox.checked);
        checkbox.click();
        await pause();
        check('switch_shows_and_opens_window', !root.hidden && !panel.hidden && fits(panel));
        check('single_settings_entry_and_window', document.querySelectorAll('#story-weaver-settings').length === 1 && document.querySelectorAll('#story-weaver-panel').length === 1);
        document.getElementById('sw-close').click();
        const send = document.getElementById('fixture-send');
        const r = send.getBoundingClientRect();
        check('chat_input_remains_clickable', document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === send);
        maximize.click();
        checkbox.click();
        parent.roundtrip = true;
        parent.reloadFixture();
    } catch (error) {
        results.error = String(error);
        parent.finish();
    }
});
'''


def script(source):
    return '<script>' + source.replace('</script', '<\\/script') + '</script>'


def module_script(source):
    """Load the actual module graph; only rewrite local URLs for the srcdoc fixture."""
    def module_url(match):
        name = match.group(1)
        module_source = (ROOT / name).read_bytes()
        return "from 'data:text/javascript;base64," + base64.b64encode(module_source).decode() + "'"
    linked = re.sub(r"from ['\"]\./([^'\"]+\.js)['\"]", module_url, source)
    return '<script type="module">' + linked.replace('</script', '<\\/script') + '</script>'


def exercise(directory, name, source, width=420, height=900, late=False, baseline=False, screenshots=None, setup=SETUP, checks=CHECKS, budget=3500):
    case = dict(width=width, height=height, late=late, baseline=baseline)
    fixture = directory / (name + '.html')
    child = '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>' + HOST_STYLE + STYLE + '</style>'
    child += '' if late else SHELL + SETTINGS
    child += script('const FIXTURE = ' + json.dumps(case) + '; const SHELL = ' + json.dumps(SHELL) + '; const SETTINGS = ' + json.dumps(SETTINGS) + ';\n' + setup)
    child += (script(source) if baseline else module_script(source)) + script(checks)
    driver = '''
window.results = {}; window.roundtrip = false; window.savedSettings = null;
const frame = document.createElement('iframe');
frame.style.cssText = 'display:block;border:0;';
document.body.append(frame);
window.resizeFixture = (width, height) => {
    frame.style.width = width + 'px'; frame.style.height = height + 'px';
    // Virtual-time headless runs can defer nested-frame resize notifications.
    // Resize the real viewport, flush layout, then deliver its resize event.
    const target = frame.contentWindow;
    if (target?.document.body) {
        target.document.documentElement.getBoundingClientRect();
        target.dispatchEvent(new target.Event('resize'));
    }
};
resizeFixture(CASE.width, CASE.height);
window.reloadFixture = () => { frame.srcdoc = CHILD; };
window.finish = () => {
    const result = document.createElement('pre');
    result.id = 'regression-results'; result.hidden = true;
    result.textContent = JSON.stringify(results); document.body.append(result);
};
reloadFixture();
'''
    fixture.write_text('<!doctype html><meta charset="utf-8"><style>body{margin:0;background:#ddd}</style><body>' + script('const CASE = ' + json.dumps(case) + '; const CHILD = ' + json.dumps(child) + ';\n' + driver))
    command = [
        BROWSER, '--headless', '--no-sandbox', '--disable-gpu',
        '--disable-dev-shm-usage', '--disable-background-networking',
        '--no-first-run', '--no-default-browser-check', '--disable-extensions',
        '--user-data-dir=' + str(directory / (name + '-profile')),
        '--window-size=1400,1200', f'--virtual-time-budget={budget}', '--dump-dom',
    ]
    if screenshots and not baseline:
        command.append('--screenshot=' + str(screenshots / (name + '.png')))
    command.append(fixture.as_uri())
    result = subprocess.run(command, capture_output=True, text=True, timeout=45)
    if result.returncode:
        raise RuntimeError(f'{name}: Chromium exited {result.returncode}: {result.stderr[-1000:]}')
    match = re.search(r'<pre id="regression-results"[^>]*>(.*?)</pre>', result.stdout, re.S)
    if not match:
        raise RuntimeError(f'{name}: browser did not report results: {result.stderr[-1000:]}')
    return json.loads(html.unescape(match.group(1)))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--screenshots', type=Path, help='Optional directory for synthetic UI screenshots')
    args = parser.parse_args()
    if args.screenshots:
        args.screenshots.mkdir(parents=True, exist_ok=True)
        args.screenshots = args.screenshots.resolve()
    with tempfile.TemporaryDirectory(prefix='story-weaver-regression-') as temporary:
        directory = Path(temporary)
        cases = [
            ('baseline', BASELINE, 420, 900, False, True),
            ('phone-portrait', CURRENT, 360, 800, False, False),
            ('phone-landscape', CURRENT, 800, 360, False, False),
            ('tablet-portrait', CURRENT, 800, 1100, False, False),
            ('tablet-landscape', CURRENT, 1100, 800, False, False),
            ('delayed-containers', CURRENT, 420, 900, True, False),
        ]
        for name, source, width, height, late, baseline in cases:
            result = exercise(directory, name, source, width, height, late, baseline, args.screenshots)
            print(name + ':', json.dumps(result, ensure_ascii=False), flush=True)
            assert result and all(value is True for value in result.values()), result
    print('PASS: floating settings, maximize/restore, portrait/landscape rotation and saved preferences.')


if __name__ == '__main__':
    main()
