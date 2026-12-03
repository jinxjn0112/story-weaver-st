// A small, dependency-free Markdown renderer. Model text never becomes executable HTML.
function inline(parent, source) {
    const pattern = /\*\*([^*\n]+)\*\*|`([^`\n]+)`|\*([^*\n]+)\*/g;
    let start = 0;
    for (const match of source.matchAll(pattern)) {
        parent.append(document.createTextNode(source.slice(start, match.index)));
        const node = document.createElement(match[1] ? 'strong' : match[2] ? 'code' : 'em');
        node.textContent = match[1] ?? match[2] ?? match[3];
        parent.append(node);
        start = match.index + match[0].length;
    }
    parent.append(document.createTextNode(source.slice(start)));
}

export function documentTitle(text, fallback = '未命名正文') {
    const heading = String(text ?? '').split('\n').find(line => /^#\s+\S/.test(line));
    return (heading?.replace(/^#\s+/, '').trim() || fallback).slice(0, 100);
}

export function renderDocument(target, source) {
    target.replaceChildren();
    const lines = String(source ?? '').replace(/\r\n?/g, '\n').split('\n');
    let paragraph = [];
    let list = null;
    let quote = null;
    let code = null;
    const flush = () => {
        if (paragraph.length) {
            const p = document.createElement('p');
            inline(p, paragraph.join('\n'));
            target.append(p);
            paragraph = [];
        }
    };
    for (const line of lines) {
        if (/^\s*```/.test(line)) {
            flush(); list = null; quote = null;
            if (code) code = null;
            else {
                const pre = document.createElement('pre');
                code = document.createElement('code');
                pre.append(code); target.append(pre);
            }
            continue;
        }
        if (code) { code.append(document.createTextNode(line + '\n')); continue; }
        if (!line.trim()) { flush(); list = null; quote = null; continue; }
        const heading = line.match(/^(#{1,6})\s+(.+?)\s*#*$/);
        if (heading) {
            flush(); list = null; quote = null;
            const element = document.createElement('h' + Math.min(4, heading[1].length));
            inline(element, heading[2]); target.append(element); continue;
        }
        if (/^\s*(---+|\*\*\*+|___+)\s*$/.test(line)) {
            flush(); list = null; quote = null; target.append(document.createElement('hr')); continue;
        }
        const quoted = line.match(/^\s*>\s?(.*)$/);
        if (quoted) {
            flush(); list = null;
            if (!quote) { quote = document.createElement('blockquote'); target.append(quote); }
            const p = document.createElement('p'); inline(p, quoted[1]); quote.append(p); continue;
        }
        const item = line.match(/^\s*(?:([-*+])|\d+[.)、])\s+(.+)$/);
        if (item) {
            flush(); quote = null;
            const kind = item[1] ? 'UL' : 'OL';
            if (!list || list.tagName !== kind) { list = document.createElement(kind.toLowerCase()); target.append(list); }
            const li = document.createElement('li'); inline(li, item[2]); list.append(li); continue;
        }
        list = null; quote = null; paragraph.push(line);
    }
    flush();
}
