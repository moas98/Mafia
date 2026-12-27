/**
 * Lobby settings panel. The host edits; everyone else sees the same values read-only.
 */
import { DEFAULT_SETTINGS, LIMITS, sanitizeSettings, roleCounts, checkSettings } from './rules.js?v=16';

const STORAGE_KEY = 'mafia_settings';

const formatTime = (total) => {
    const m = Math.floor(total / 60);
    const s = total % 60;
    if (!m) return t('{s}s', { s });
    return s ? t('{m}m {s}s', { m, s }) : t('{m}m', { m });
};

const FIELDS = [
    { group: 'Room' },
    { key: 'isPrivate', type: 'toggle', label: 'Private room', info: 'Hidden from Open rooms. Friends join with the code.' },
    { key: 'maxPlayers', type: 'stepper', label: 'Player limit', info: 'No limit by default. Increase to cap how many players can join.' },
    { group: 'Roles' },
    { key: 'mafia', role: 'mafia', type: 'stepper', label: 'Mafia', info: 'Choose a victim together each night.' },
    { key: 'detectives', role: 'detective', type: 'stepper', label: 'Officers', info: 'Learn whether one player is mafia each night.' },
    { key: 'doctors', role: 'doctor', type: 'stepper', label: 'Doctors', info: 'Protect one player from the kill each night.' },
    { group: 'Time' },
    { key: 'noTimer', type: 'toggle', label: 'No timer', info: 'Rounds last until everyone has acted or voted, or the Next round button is used. Players who go offline are not waited for.' },
    { key: 'nightSeconds', type: 'stepper', label: 'Night', info: 'Can end early once every role has acted.' },
    { key: 'daySeconds', type: 'stepper', label: 'Day', info: 'Discussion and voting. Ends once everyone has voted.' },
    {
        key: 'skipRound', type: 'choice', label: 'Skip round', options: [['off', 'Off'], ['vote', 'By vote'], ['host', 'Host']],
        info: 'Adds a button that ends the round now. Votes and night actions already made still count. Always on when there is no timer.'
    },
    { group: 'Rules' },
    {
        key: 'killRule', type: 'choice', label: 'Mafia kill', options: [['unanimous', 'All agree'], ['most', 'Most votes']],
        info: 'All agree: a split means no kill. Most votes: the top target dies, a tie means no kill.'
    },
    {
        key: 'voteRule', type: 'choice', label: 'Town vote', options: [['most', 'Most votes'], ['majority', 'Over half']],
        info: 'Over half: someone is only voted out by more than half of the living players. Ties never eliminate.'
    },
    { key: 'mustEliminate', type: 'toggle', label: 'Must eliminate each round', info: 'One player must be killed by mafia and one voted out every round. Skip vote is off and ties break randomly.' },
    { key: 'sequentialNight', type: 'toggle', label: 'Roles act one by one at night', info: 'Mafia acts first, then Doctor, then Officer, instead of all at once.' },
    { key: 'doctorSelf', type: 'toggle', label: 'Doctor can protect themselves', info: 'Off makes the doctor easier to kill.' },
    { key: 'revealRoles', type: 'toggle', label: 'Reveal roles on elimination', info: 'Off keeps everyone guessing until the end.' },
    { key: 'hiddenVotes', type: 'toggle', label: 'Secret voting', info: 'Shows vote totals but not who voted for whom.' },
    { key: 'nightChat', type: 'toggle', label: 'Public chat at night', info: 'The mafia always have their own chat at night.' },
    { key: 'deadChat', type: 'toggle', label: 'Eliminated players can chat', info: 'They may give away what they know.' },
    { key: 'voice', type: 'toggle', label: 'Voice messages', info: 'Up to 30 seconds each. A voice can give a liar away.' },
    { key: 'video', type: 'toggle', label: 'Video call', info: 'Free. Cameras and mics pause at night, and follow the chat rules above.' }
];

class RoomSettings {
    constructor() {
        this.current = { ...DEFAULT_SETTINGS };
        this.isHost = false;
        this.playerCount = 0;
        this.controls = {};
        this.build();
        document.getElementById('settings-reset').addEventListener('click', () => this.save({ ...DEFAULT_SETTINGS, isPrivate: this.current.isPrivate }));
        // Room for everything on large screens; collapsed on phones so players stay in view
        document.getElementById('settings-panel').open = window.matchMedia('(min-width: 960px)').matches;
    }

    /** Also runs again when the language changes */
    build() {
        const root = document.getElementById('settings-fields');
        root.innerHTML = '';
        let group = null;
        for (const field of FIELDS) {
            if (field.group) {
                group = document.createElement('fieldset');
                group.className = 'settings-group';
                const legend = document.createElement('legend');
                legend.textContent = t(field.group);
                group.appendChild(legend);
                root.appendChild(group);
                continue;
            }
            const row = document.createElement('div');
            row.className = `setting setting-${field.type}`;
            row.innerHTML = `
                <div class="setting-text">
                    <span class="setting-label" id="label-${field.key}">${t(field.label)}</span>
                    <span class="setting-info" id="info-${field.key}">${t(field.info)}</span>
                </div>`;
            row.appendChild(this.createControl(field));
            group.appendChild(row);
        }

        this.render();
    }

    createControl(field) {
        const { key, type, label } = field;
        const make = (tag, className, text) => {
            const el = document.createElement(tag);
            el.className = className;
            if (tag === 'button') el.type = 'button';
            if (text) el.textContent = text;
            return el;
        };

        if (type === 'stepper') {
            const box = make('div', 'stepper');
            const minus = make('button', 'stepper-btn', '\u2212');
            const value = make('output', 'stepper-value');
            const plus = make('button', 'stepper-btn', '+');
            minus.setAttribute('aria-label', t('Less: {label}', { label: t(label) }));
            plus.setAttribute('aria-label', t('More: {label}', { label: t(label) }));
            minus.addEventListener('click', () => this.step(field, -1));
            plus.addEventListener('click', () => this.step(field, 1));
            box.append(minus, value, plus);
            this.controls[key] = { minus, value, plus };
            return box;
        }

        if (type === 'toggle') {
            const button = make('button', 'switch');
            button.setAttribute('role', 'switch');
            button.setAttribute('aria-labelledby', `label-${key}`);
            button.setAttribute('aria-describedby', `info-${key}`);
            button.addEventListener('click', () => this.save({ ...this.current, [key]: !this.current[key] }));
            this.controls[key] = { button };
            return button;
        }

        const box = make('div', 'segmented');
        box.setAttribute('role', 'group');
        box.setAttribute('aria-labelledby', `label-${key}`);
        const buttons = field.options.map(([value, text]) => {
            const button = make('button', 'segment', t(text));
            button.addEventListener('click', () => this.save({ ...this.current, [key]: value }));
            box.appendChild(button);
            return { value, button };
        });
        this.controls[key] = { buttons };
        return box;
    }

    /** Value shown for a stepper: recommended counts while roles are automatic */
    valueOf(field) {
        return field.role && this.current.autoRoles
            ? roleCounts(this.current, this.playerCount)[field.role]
            : this.current[field.key];
    }

    step(field, direction) {
        const next = { ...this.current };
        if (field.role && next.autoRoles) {
            // Start customising from the recommended numbers
            const counts = roleCounts(next, this.playerCount);
            Object.assign(next, { autoRoles: false, mafia: counts.mafia, detectives: counts.detective, doctors: counts.doctor });
        }
        if (field.key === 'maxPlayers') {
            next.maxPlayers = next.maxPlayers === 0
                ? (direction > 0 ? LIMITS.maxPlayers.min : 0)
                : next.maxPlayers + direction * LIMITS.maxPlayers.step;
            if (next.maxPlayers > 0 && next.maxPlayers < LIMITS.maxPlayers.min) next.maxPlayers = 0;
        } else {
            next[field.key] += direction * LIMITS[field.key].step;
        }
        this.save(next);
    }

    /** Host change: apply locally, remember for next time, tell the room */
    save(settings) {
        if (!this.isHost) return;
        this.current = sanitizeSettings(settings);
        try { localStorage.setItem(STORAGE_KEY, JSON.stringify(this.current)); } catch (e) { /* private mode */ }
        socketClient.send('update-settings', { roomCode: gameState.roomCode, settings: this.current });
        this.render();
    }

    /** New room: start from this host's last settings */
    restoreSaved() {
        try {
            const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
            // Private or not was just chosen on the create form
            if (saved) this.save({ ...saved, isPrivate: this.current.isPrivate });
        } catch (e) { /* nothing usable saved */ }
    }

    /** Update from the server */
    sync({ settings, isHost, playerCount }) {
        if (settings) this.current = sanitizeSettings(settings);
        if (isHost !== undefined) this.isHost = isHost;
        if (playerCount !== undefined) this.playerCount = playerCount;
        this.render();
    }

    render() {
        const { current, isHost } = this;
        const playerLimit = document.getElementById('player-limit');
        if (playerLimit) playerLimit.textContent = current.maxPlayers || t('No limit');
        for (const field of FIELDS) {
            const control = this.controls[field.key];
            if (!control) continue;
            if (field.type === 'stepper') {
                const value = this.valueOf(field);
                const { min, max } = LIMITS[field.key];
                const timeLocked = field.key.endsWith('Seconds') && current.noTimer;
                const unlimited = field.key === 'maxPlayers' && value === 0;
                control.value.textContent = field.key.endsWith('Seconds')
                    ? (timeLocked ? t('Off') : formatTime(value))
                    : (unlimited ? t('No limit') : value);
                control.minus.disabled = !isHost || timeLocked || (field.key === 'maxPlayers' ? unlimited : value <= min);
                control.plus.disabled = !isHost || timeLocked || value >= max;
            } else if (field.type === 'toggle') {
                control.button.setAttribute('aria-checked', String(current[field.key]));
                control.button.disabled = !isHost;
            } else {
                control.buttons.forEach(({ value, button }) => {
                    button.setAttribute('aria-pressed', String(current[field.key] === value));
                    button.disabled = !isHost || (field.key === 'skipRound' && value === 'off' && current.noTimer);
                });
            }
        }

        const counts = roleCounts(current, this.playerCount);
        const check = checkSettings(current, this.playerCount);
        document.getElementById('settings-panel').classList.toggle('read-only', !isHost);
        document.getElementById('settings-reset').classList.toggle('hidden', !isHost);
        document.getElementById('settings-who').textContent = isHost
            ? (current.autoRoles ? t('Roles adjust to the number of players. Change one to set them yourself.') : t('You are setting the roles yourself.'))
            : t('Only the host can change these.');
        document.getElementById('settings-summary').textContent = i18n.list([
            ...(current.isPrivate ? [t('private')] : []),
            current.maxPlayers ? tn('up to {n} players', 'up to {n} players', current.maxPlayers) : t('unlimited players'),
            t('{n} mafia', { n: counts.mafia }),
            tn('{n} officer', '{n} officers', counts.detective),
            tn('{n} doctor', '{n} doctors', counts.doctor),
            ...(current.noTimer ? [t('no timer')] : [t('night {time}', { time: formatTime(current.nightSeconds) }), t('day {time}', { time: formatTime(current.daySeconds) })]),
            ...(current.skipRound !== 'off' ? [current.skipRound === 'vote' ? t('skip by vote') : t('host can skip')] : [])
        ]);

        // Problems sit next to Start, outside the collapsible panel, so they are never hidden
        const alerts = document.getElementById('settings-alerts');
        alerts.innerHTML = '';
        const add = (kind, icon, text) => {
            const line = document.createElement('p');
            line.className = `notice notice-${kind}`;
            const mark = document.createElement('span');
            mark.className = 'material-icons';
            mark.setAttribute('aria-hidden', 'true');
            mark.textContent = icon;
            line.append(mark, text);
            alerts.appendChild(line);
        };
        check.errors.forEach(text => add('error', 'block', i18n.server(text)));
        check.warnings.forEach(text => add('warning', 'warning', i18n.server(text)));
        check.notes.forEach(text => add('info', 'info', i18n.server(text)));

        document.getElementById('start-game-btn').disabled = check.errors.length > 0;
    }
}

window.roomSettings = new RoomSettings();

window.addEventListener('languagechanged', () => {
    window.roomSettings.build();
    uiManager.translate();
    videoCall.translate();
});
