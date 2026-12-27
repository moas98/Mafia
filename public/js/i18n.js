/**
 * Languages. English is written directly in the page and the code and doubles as the
 * lookup key; other languages live in /locales. Each player picks their own, so people in
 * one room can use different languages.
 */
class I18n {
    constructor() {
        this.static = null; // texts that are part of index.html, with their English originals
        let saved = null;
        try { saved = localStorage.getItem('mafia_language'); } catch (e) { /* private mode */ }
        const wanted = saved || (navigator.language || 'en').slice(0, 2).toLowerCase();
        this.use(LOCALES[wanted] ? wanted : 'en');
    }

    use(lang) {
        this.lang = lang;
        this.locale = LOCALES[lang] || null;
        this.rtl = lang === 'ar';
        this.plurals = new Intl.PluralRules(lang);
        this.sentences = null;
        document.documentElement.lang = lang;
        document.documentElement.dir = this.rtl ? 'rtl' : 'ltr';
    }

    /** Switch while running; the page redraws in place, so a call or game is not interrupted */
    set(lang) {
        try { localStorage.setItem('mafia_language', lang); } catch (e) { /* private mode */ }
        this.use(lang);
        this.applyStatic();
        window.dispatchEvent(new Event('languagechanged'));
    }

    fill(text, params) {
        return text.replace(/\{(\w+)\}/g, (whole, key) => {
            if (!(key in params)) return whole;
            const value = params[key];
            // Keep a Latin name or code from reordering the Arabic around it
            return this.rtl && typeof value === 'string' ? `\u2068${value}\u2069` : value;
        });
    }

    translate(section, key, params) {
        const entry = this.locale?.[section][key];
        if (entry === undefined) return this.fill(key, params);
        return this.fill(typeof entry === 'string' ? entry : entry[this.plurals.select(params.n)] || entry.other, params);
    }

    t(key, params = {}) {
        return this.translate('text', key, params);
    }

    /** Counted text: tn('{n} player', '{n} players', 3) */
    tn(one, many, n, params = {}) {
        return this.locale ? this.t(many, { ...params, n }) : this.fill(n === 1 ? one : many, { ...params, n });
    }

    list(items) {
        return items.join(this.rtl ? '، ' : ', ');
    }

    /** Translate a message written by the server: one or more known sentences in a row */
    server(message) {
        if (!this.locale || !message) return message || '';
        this.sentences ||= Object.keys(this.locale.server).map(key => ({
            key,
            names: [...key.matchAll(/\{(\w+)\}/g)].map(m => m[1]),
            pattern: new RegExp('^' + key.replace(/[.*+?^$()|[\]\\]/g, '\\$&')
                .replace(/\{(\w+)\}/g, (m, name) => (name.length === 1 ? '(\\d+)' : '(.+?)')) + '(?:\\s+|$)')
            // A sentence that starts with a name could swallow the one before it: try those last
        })).sort((a, b) => a.key.startsWith('{name}') - b.key.startsWith('{name}') || b.key.length - a.key.length);

        const out = [];
        let rest = message.trim();
        while (rest) {
            let match = null;
            const found = this.sentences.find(s => (match = s.pattern.exec(rest)));
            if (!found) {
                out.push(rest);
                break;
            }
            const params = {};
            found.names.forEach((name, i) => {
                const value = match[i + 1];
                params[name] = name.length === 1 ? Number(value) : name === 'role' ? this.t(value) : value;
            });
            out.push(this.translate('server', found.key, params));
            rest = rest.slice(match[0].length);
        }
        return out.join(' ');
    }

    /** Translate index.html itself. Must first run before other scripts add their own content */
    applyStatic() {
        if (!this.static) {
            this.static = [{ key: document.title, write: text => { document.title = text; } }];
            const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
            while (walker.nextNode()) {
                const node = walker.currentNode;
                const key = node.data.trim().replace(/\s+/g, ' ');
                if (!key || node.parentElement.closest('script, .material-icons')) continue;
                const [before] = node.data.match(/^\s*/);
                const [after] = node.data.match(/\s*$/);
                this.static.push({ key, write: text => { node.data = before + text + after; } });
            }
            for (const name of ['aria-label', 'title', 'placeholder', 'data-empty']) {
                document.querySelectorAll(`body [${name}]`).forEach(el => {
                    this.static.push({ key: el.getAttribute(name), write: text => el.setAttribute(name, text) });
                });
            }
        }
        this.static.forEach(({ key, write }) => write(this.t(key)));
    }
}

const i18n = new I18n();
const t = (key, params) => i18n.t(key, params);
const tn = (one, many, n, params) => i18n.tn(one, many, n, params);
