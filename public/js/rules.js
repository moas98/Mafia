/**
 * Room settings and role rules. Imported by both the page (settings.js) and the
 * Worker (src/index.js), so what the host is told matches what the server enforces.
 */
export const MIN_PLAYERS = 3;

export const ROLE_NAMES = { mafia: 'Mafia', detective: 'Officer', doctor: 'Doctor', citizen: 'Citizen' };

export const DEFAULT_SETTINGS = {
    isPrivate: false, // not listed under Open rooms; the code still works
    maxPlayers: 0, // zero means unlimited
    autoRoles: true,
    mafia: 1,
    detectives: 1,
    doctors: 1,
    nightSeconds: 60,
    daySeconds: 120,
    noTimer: false,
    skipRound: 'off', // 'off' | 'vote' | 'host'
    killRule: 'unanimous', // or 'most'
    voteRule: 'most', // or 'majority'
    mustEliminate: false,
    sequentialNight: false,
    doctorSelf: true,
    revealRoles: true,
    hiddenVotes: false,
    nightChat: false,
    deadChat: false,
    voice: true,
    video: true
};

export const LIMITS = {
    maxPlayers: { min: 3, max: Infinity, step: 1 },
    mafia: { min: 1, max: 4, step: 1 },
    detectives: { min: 0, max: 2, step: 1 },
    doctors: { min: 0, max: 2, step: 1 },
    nightSeconds: { min: 20, max: 180, step: 10 },
    daySeconds: { min: 30, max: 600, step: 30 }
};

const CHOICES = {
    killRule: ['unanimous', 'most'],
    voteRule: ['most', 'majority'],
    skipRound: ['off', 'vote', 'host']
};

/** Return a complete, in-range settings object whatever the input was */
export function sanitizeSettings(input) {
    const source = input && typeof input === 'object' ? input : {};
    const result = { ...DEFAULT_SETTINGS };
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
        const value = source[key];
        if (key === 'maxPlayers') {
            if (Number.isFinite(value)) result[key] = value <= 0 ? 0 : Math.max(3, Math.floor(value));
        } else if (LIMITS[key]) {
            const { min, max } = LIMITS[key];
            if (Number.isFinite(value)) result[key] = Math.min(max, Math.max(min, Math.round(value)));
        } else if (CHOICES[key]) {
            if (CHOICES[key].includes(value)) result[key] = value;
        } else if (typeof value === 'boolean') {
            result[key] = value;
        }
    }
    // Without a timer someone must always be able to move the game on
    if (result.noTimer && result.skipRound === 'off') result.skipRound = 'host';
    return result;
}

/** How many of each role a game with this many players will have */
export function roleCounts(settings, playerCount) {
    const n = Math.max(playerCount, MIN_PLAYERS);
    const counts = settings.autoRoles
        ? { mafia: Math.max(1, Math.floor(n / 3)), detective: n >= 4 ? 1 : 0, doctor: n >= 5 ? 1 : 0 }
        : { mafia: settings.mafia, detective: settings.detectives, doctor: settings.doctors };
    // Auto never gives mafia an instant win
    if (settings.autoRoles && counts.mafia * 2 >= n) counts.mafia = Math.max(1, Math.ceil(n / 2) - 1);
    return { ...counts, citizen: n - counts.mafia - counts.detective - counts.doctor };
}

/**
 * errors block the start; warnings and notes are advice.
 */
export function checkSettings(settings, playerCount) {
    const n = Math.max(playerCount, MIN_PLAYERS);
    const c = roleCounts(settings, n);
    const errors = [];
    const warnings = [];
    const notes = [];

    if (c.citizen < 0) {
        errors.push(`${n - c.citizen} roles chosen for ${n} players. Remove ${-c.citizen}, or wait for more players.`);
    }
    if (c.mafia * 2 >= n) {
        const needed = c.mafia * 2 + 1;
        errors.push(`${c.mafia} mafia needs at least ${needed} players. With ${n}, the mafia would win immediately.`);
    }
    if (errors.length) return { errors, warnings, notes };

    // After one night kill: do the mafia already equal everyone else?
    if (c.mafia >= n - 1 - c.mafia) {
        warnings.push('One successful kill on the first night wins the game for the mafia. Add players for a longer game.');
    } else if (c.mafia > n / 3) {
        warnings.push('More than a third of the players are mafia. This will be hard for the town.');
    }
    if (c.detective + c.doctor >= 3) warnings.push('Three or more special roles make it hard for the mafia.');
    if (!settings.noTimer && settings.daySeconds < 60 && n >= 6) warnings.push('Under a minute is short for this many players to talk and vote.');

    if (c.detective === 0) notes.push('No officer: the town has only discussion to go on.');
    if (c.detective > 1) notes.push('Each officer investigates separately and sees only their own results.');
    if (c.doctor > 1) notes.push('Each doctor protects one player.');
    if (c.mafia > 1 && settings.killRule === 'unanimous') notes.push('If the mafia pick different targets, nobody dies.');
    if (settings.skipRound === 'vote') notes.push('A round is skipped once more than half of the living players ask for it.');
    if (settings.video && n > 6) notes.push('Video calls work best with up to 6 cameras. With more, turn some off if it slows down.');
    if (settings.skipRound === 'host') notes.push('The host can end any night or day early.');
    return { errors, warnings, notes };
}
