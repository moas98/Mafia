/**
 * UI management and DOM updates
 */
class UIManager {
    constructor() {
        this.currentScreen = 'landing';
        this.unreadChat = 0;
        this.renderedPlayers = new Map(); // id -> { isAlive, votes } from the last card render
        this.phaseDuration = 0;
        this.shown = {}; // last lists drawn, to draw them again in another language
        this.gameMusic = new GameMusic();
        this.gameMusic.setPhase('lobby');
    }

    /**
     * Redraw everything visible after the language changed
     */
    translate() {
        const { rooms, players, banned, end } = this.shown;
        this.gameMusic.renderButton();
        this.updatePlayerIdentity(gameState.playerName);
        if (rooms) this.displayRoomsList(rooms);
        if (players && gameState.roomCode) this.updatePlayersList(...players);
        if (banned) this.updateBannedList(...banned);
        if (end && this.currentScreen === 'end') this.showGameEnd(...end, true);
    }

    /**
     * Short non-blocking notice (alert() would freeze the game)
     */
    toast(message, type = 'info', duration = 3500) {
        const container = document.getElementById('toasts');
        if (!container) return;
        const el = document.createElement('div');
        el.className = `toast ${type}`;
        el.textContent = message;
        container.appendChild(el);
        setTimeout(() => {
            el.classList.add('leaving');
            setTimeout(() => el.remove(), 300);
        }, duration);
    }

    /**
     * Stable colour per player name
     */
    playerHue(name) {
        let hash = 0;
        for (const ch of String(name || '')) hash = (hash * 31 + ch.codePointAt(0)) % 360;
        return hash;
    }

    roleName(role) {
        return { mafia: t('Mafia'), detective: t('Officer'), doctor: t('Doctor'), citizen: t('Citizen') }[role] || '';
    }

    /**
     * Only the host can send everyone back to the lobby
     */
    updateEndActions(isHost) {
        document.getElementById('play-again-btn')?.classList.toggle('hidden', !isHost);
        document.getElementById('return-lobby-btn')?.classList.toggle('hidden', !isHost);
        document.getElementById('end-waiting')?.classList.toggle('hidden', isHost);
    }

    /**
     * Close the public chat box when the room's rules do not allow talking
     */
    updateChatAccess() {
        const input = document.getElementById('public-chat-input');
        const send = document.getElementById('public-send-btn');
        if (!input) return;
        const { nightChat, deadChat, voice } = roomSettings.current;
        let blocked = '';
        if (!gameState.isAlive() && !deadChat) blocked = t('Eliminated players cannot chat');
        else if (gameState.phase === 'night' && !nightChat) blocked = t('Chat opens in the morning');
        input.disabled = !!blocked;
        if (send) send.disabled = !!blocked;
        input.placeholder = blocked || t('Message everyone');
        document.querySelectorAll('.btn-mic').forEach(mic => mic.classList.toggle('hidden', !voice));
        const publicMic = document.querySelector('[data-chat="public"] .btn-mic');
        if (publicMic) publicMic.disabled = !!blocked;
        // Drop a recording whose chat has just closed
        const recording = voiceMessages.session?.chatType;
        if ((recording === 'public' && blocked) || (recording === 'mafia' && gameState.phase !== 'night') || (recording && !gameState.isAlive() && !deadChat)) {
            voiceMessages.stop(false);
            this.toast(t('Chat closed, so the recording was discarded'));
        }
        videoCall.refresh();
    }

    createAvatar(name) {
        const el = document.createElement('span');
        el.className = 'avatar';
        el.setAttribute('aria-hidden', 'true');
        el.style.setProperty('--hue', this.playerHue(name));
        el.textContent = ([...String(name || '?').trim()][0] || '?').toUpperCase();
        return el;
    }

    /**
     * Phones: switch between the table and the chat
     */
    setGameView(view) {
        const main = document.getElementById('game-main');
        if (main) main.dataset.view = view;
        document.querySelectorAll('.nav-btn').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.viewTarget === view);
        });
        if (view === 'chat') {
            this.setUnread(0);
            const messages = document.querySelector('.chat-window.active .messages');
            if (messages) messages.scrollTop = messages.scrollHeight;
        }
    }

    setUnread(count) {
        this.unreadChat = count;
        const badge = document.getElementById('chat-badge');
        if (!badge) return;
        badge.textContent = count > 9 ? '9+' : count;
        badge.classList.toggle('hidden', count === 0);
    }

    /**
     * Clear everything left over from a previous game
     */
    resetGameView() {
        voiceMessages.stop(false);
        voiceMessages.pause();
        this.renderedPlayers.clear();
        this.setGameView('table');
        this.setUnread(0);
        document.body.dataset.phase = 'lobby';
        ['public-messages', 'mafia-messages', 'moderator-messages', 'players-grid',
            'create-room-status', 'room-status-display'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.innerHTML = '';
        });
        this.toggleMafiaChat(false);
        this.hideRoleCard();
        document.getElementById('vote-dialog-modal')?.classList.add('hidden');
    }

    /**
     * Show a specific screen
     */
    showScreen(screenName) {
        console.log('🖥️ Switching to screen:', screenName);
        document.querySelectorAll('.screen').forEach(screen => {
            screen.classList.remove('active');
        });
        
        const targetScreen = document.getElementById(`${screenName}-screen`);
        if (targetScreen) {
            targetScreen.classList.add('active');
            if (this.currentScreen !== screenName) {
                window.scrollTo(0, 0);
                requestAnimationFrame(() => window.scrollTo(0, 0));
            }
            this.currentScreen = screenName;
            document.body.dataset.screen = screenName;
            const screenPhase = screenName === 'landing' || screenName === 'lobby'
                ? 'lobby'
                : screenName === 'end'
                    ? 'end'
                    : screenName === 'game' && ['day', 'night'].includes(gameState.phase)
                        ? gameState.phase
                        : null;
            this.gameMusic.placeControl(screenName === 'game');
            this.gameMusic.setPhase(screenPhase);
            videoCall.refresh();
            console.log('✅ Screen switched to:', screenName);
        } else {
            console.error('❌ Screen not found:', `${screenName}-screen`);
        }
    }

    /**
     * Update room code display
     */
    updateRoomCode(roomCode) {
        const displays = document.querySelectorAll('#room-code-display, #room-code-header');
        displays.forEach(el => {
            if (el) el.textContent = roomCode;
        });
        this.updatePlayerIdentity(gameState.playerName);
    }

    /**
     * Show the current player's own name badge in the lobby and game header
     */
    updatePlayerIdentity(name) {
        const clean = String(name || '').trim();
        const lobbyBadge = document.getElementById('lobby-player-badge');
        const gameBadge = document.getElementById('game-player-badge');
        [lobbyBadge, gameBadge].forEach((badge, idx) => {
            if (!badge) return;
            badge.innerHTML = '';
            if (!clean) {
                badge.classList.add('hidden');
                return;
            }
            badge.classList.remove('hidden');
            badge.appendChild(this.createAvatar(clean));
            const label = document.createElement('span');
            label.className = 'player-badge-text';
            if (idx === 0) {
                const prefix = document.createElement('span');
                prefix.className = 'player-badge-prefix';
                prefix.textContent = `${t('Playing as')} `;
                label.appendChild(prefix);
            }
            const strong = document.createElement('strong');
            strong.textContent = clean;
            label.appendChild(strong);
            badge.appendChild(label);
            badge.title = t('Playing as {name}', { name: clean });
        });
    }

    /**
     * Update players list in lobby
     */
    updatePlayersList(players, isCreator = false) {
        console.log('🔄 updatePlayersList called with:', {
            playersCount: players?.length,
            players: players,
            isCreator: isCreator
        });
        
        this.shown.players = [players, isCreator];
        const list = document.getElementById('players-list');
        const count = document.getElementById('player-count');
        const startSection = document.getElementById('start-game-section');
        
        if (!list) {
            console.error('❌ Players list element (#players-list) not found in DOM!');
            console.error('❌ Current screen:', this.currentScreen);
            return;
        }

        if (!players || !Array.isArray(players)) {
            console.error('❌ Invalid players data:', players);
            console.error('❌ Type:', typeof players);
            return;
        }

        console.log('🔄 Updating players list with', players.length, 'players');
        
        const previousIds = new Set([...list.children].map(li => li.dataset.playerId));
        list.innerHTML = '';

        const roomCount = document.getElementById('room-online-count');
        if (roomCount) roomCount.textContent = players.filter(p => !p.disconnected).length;
        roomSettings.sync({ isHost: isCreator, playerCount: players.length });
        const waiting = document.getElementById('waiting-message');
        if (waiting) {
            const missing = 3 - players.length;
            waiting.textContent = missing > 0
                ? tn('{n} more player needed to start', '{n} more players needed to start', missing)
                : (isCreator ? t('Ready when you are') : t('Waiting for the host to start'));
        }

        if (players.length === 0) {
            const emptyMsg = document.createElement('li');
            emptyMsg.className = 'empty-note';
            emptyMsg.textContent = t('No players yet');
            list.appendChild(emptyMsg);
        } else {
            const currentPlayerId = gameState.playerId;
            players.forEach((player, index) => {
                const li = document.createElement('li');
                li.className = 'player-list-item';
                li.dataset.playerId = player.id || '';
                if (!previousIds.has(li.dataset.playerId)) li.classList.add('is-new');
                if (player.disconnected) li.classList.add('disconnected');
                const nameSpan = document.createElement('span');
                nameSpan.className = 'player-list-name';
                nameSpan.textContent = player.name || t('Player {n}', { n: index + 1 });
                li.append(this.createAvatar(player.name), nameSpan);
                const tags = [];
                if (index === 0) tags.push(t('Host'));
                if (player.id === currentPlayerId) tags.push(t('You'));
                if (player.disconnected) tags.push(t('Offline'));
                if (tags.length) {
                    const tag = document.createElement('span');
                    tag.className = 'player-list-tag';
                    tag.textContent = i18n.list(tags);
                    li.appendChild(tag);
                }
                if (isCreator && player.id !== currentPlayerId) {
                    const actions = document.createElement('div');
                    actions.className = 'player-list-actions';

                    const kickBtn = document.createElement('button');
                    kickBtn.type = 'button';
                    kickBtn.className = 'btn-kick';
                    kickBtn.title = t('Kick player');
                    kickBtn.textContent = t('Kick');
                    kickBtn.dataset.playerId = player.id || '';
                    kickBtn.addEventListener('click', (e) => {
                        e.stopPropagation();
                        const pid = kickBtn.dataset.playerId;
                        if (pid && confirm(t('Kick {name} from the room?', { name: player.name }))) {
                            socketClient.kickPlayer(gameState.roomCode, pid);
                        }
                    });

                    const banBtn = document.createElement('button');
                    banBtn.type = 'button';
                    banBtn.className = 'btn-ban';
                    banBtn.title = t('Ban player');
                    banBtn.textContent = t('Ban');
                    banBtn.dataset.playerId = player.id || '';
                    banBtn.addEventListener('click', (e) => {
                        e.stopPropagation();
                        const pid = banBtn.dataset.playerId;
                        if (pid && confirm(t("Ban {name} from this room? They won't be able to rejoin unless unbanned.", { name: player.name }))) {
                            socketClient.banPlayer(gameState.roomCode, pid);
                        }
                    });

                    actions.append(kickBtn, banBtn);
                    li.appendChild(actions);
                }
                list.appendChild(li);
            });
        }

        if (count) {
            const oldCount = count.textContent;
            count.textContent = players.length;
            console.log(`✅ Player count updated: ${oldCount} → ${players.length}`);
            
            // Force a re-render check
            if (count.textContent !== String(players.length)) {
                console.error('❌ Player count element not updating!');
                count.textContent = players.length;
            }
        } else {
            console.error('❌ Player count element not found!');
        }
        const playerLimit = document.getElementById('player-limit');
        if (playerLimit) playerLimit.textContent = roomSettings.current.maxPlayers || t('No limit');

        if (startSection) {
            if (isCreator && players.length >= 3) {
                startSection.classList.remove('hidden');
                console.log('✅ Start game button shown');
            } else {
                startSection.classList.add('hidden');
            }
        }
    }

    /**
     * Update banned players list in lobby (host only)
     */
    updateBannedList(banned = [], isCreator = false) {
        this.shown.banned = [banned, isCreator];
        const section = document.getElementById('banned-section');
        const list = document.getElementById('banned-list');
        const count = document.getElementById('banned-count');
        if (!section || !list) return;

        const items = isCreator && Array.isArray(banned) ? banned : [];
        section.classList.toggle('hidden', items.length === 0);
        if (count) count.textContent = items.length;
        list.innerHTML = '';

        items.forEach((entry) => {
            const li = document.createElement('li');
            li.className = 'player-list-item';
            li.appendChild(this.createAvatar(entry.name || t('Player')));

            const name = document.createElement('span');
            name.className = 'player-list-name';
            name.textContent = entry.name || t('Player');
            li.appendChild(name);

            const unbanBtn = document.createElement('button');
            unbanBtn.type = 'button';
            unbanBtn.className = 'btn-unban';
            unbanBtn.title = t('Remove from ban list');
            unbanBtn.textContent = t('Unban');
            unbanBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                socketClient.unbanPlayer(gameState.roomCode, entry.id);
            });
            li.appendChild(unbanBtn);
            list.appendChild(li);
        });
    }

    /**
     * Render player cards in game
     */
    renderPlayerCards(players, currentPlayerId) {
        const grid = document.getElementById('players-grid');
        if (!grid) return;

        grid.innerHTML = '';
        
        const isNight = gameState.phase === 'night';
        const isDay = gameState.phase === 'day';
        const canAct = gameState.canPerformAction();
        const isCurrentPlayer = (playerId) => playerId === currentPlayerId;
        
        players.forEach((player, index) => {
            const isOfficer = gameState.role === 'detective';
            const hasBeenInvestigated = isOfficer && gameState.investigationResults && player.id in gameState.investigationResults;
            const invClass = !hasBeenInvestigated ? '' : (gameState.investigationResults[player.id] === true ? 'investigated-mafia' : 'investigated-clean');
            const card = document.createElement('div');
            card.className = `player-card ${!player.isAlive ? 'dead' : ''} ${player.disconnected ? 'disconnected' : ''} ${invClass}`.trim();
            card.dataset.playerId = player.id || '';
            const isMe = isCurrentPlayer(player.id);
            const before = this.renderedPlayers.get(player.id);
            if (isMe) card.classList.add('is-me');
            if (!before) {
                card.classList.add('is-entering');
                card.style.setProperty('--i', index);
            } else if (before.isAlive && !player.isAlive) {
                card.classList.add('just-died');
            }
            if (isDay && gameState.selectedTarget && gameState.selectedTarget === player.id) card.classList.add('selected');

            // Your own card shows your role art; everyone else gets an initial
            if (isMe && gameState.roleImage) {
                const icon = document.createElement('img');
                icon.className = 'role-icon';
                icon.src = gameState.roleImage;
                icon.alt = t('Your role: {role}', { role: this.roleName(gameState.role) });
                card.appendChild(icon);
            } else {
                card.appendChild(this.createAvatar(player.name));
            }

            const name = document.createElement('div');
            name.className = 'player-name';
            name.textContent = player.name;

            const status = document.createElement('div');
            status.className = 'player-status';
            const notes = [];
            if (isMe) notes.push(t('You'));
            if (gameState.role === 'mafia' && (gameState.mafiaTeammateIds || []).includes(player.id)) notes.push(t('Mafia'));
            if (hasBeenInvestigated) notes.push(gameState.investigationResults[player.id] ? t('Mafia') : t('Not mafia'));
            if (!player.isAlive) notes.push(player.role ? t('Eliminated, {role}', { role: this.roleName(player.role) }) : t('Eliminated'));
            else if (player.disconnected) notes.push(t('Offline'));
            status.textContent = i18n.list(notes) || t('Alive');

            card.appendChild(name);
            card.appendChild(status);

            // Show vote count during day phase once someone has votes
            if (isDay && player.votes > 0) {
                const voteCount = document.createElement('div');
                voteCount.className = 'vote-count';
                if (before && before.votes !== player.votes) voteCount.classList.add('bump');
                const v = player.votes || 0;
                voteCount.textContent = v;
                voteCount.title = tn('{n} vote', '{n} votes', v);
                card.appendChild(voteCount);
            }

            // Add action buttons during night phase (mafia: no Kill button on teammates)
            const isMafiaTeammate = gameState.role === 'mafia' && gameState.mafiaTeammateIds && gameState.mafiaTeammateIds.includes(player.id);
            if (isNight && canAct && player.isAlive && !isCurrentPlayer(player.id) && !isMafiaTeammate) {
                const actionBtn = this.createActionButton(player.id, gameState.role);
                if (actionBtn) {
                    card.appendChild(actionBtn);
                }
            } else if (isNight && canAct && gameState.role === 'doctor' && isCurrentPlayer(player.id) && player.isAlive && roomSettings.current.doctorSelf) {
                // Doctor can protect themselves
                const actionBtn = this.createActionButton(player.id, 'doctor');
                if (actionBtn) {
                    card.appendChild(actionBtn);
                }
            }

            // Add vote button during day phase
            if (isDay && canAct && player.isAlive && !isCurrentPlayer(player.id)) {
                const voteBtn = this.createVoteButton(player.id);
                card.appendChild(voteBtn);
            }

            grid.appendChild(card);
        });
        this.renderedPlayers = new Map(players.map(p => [p.id, { isAlive: p.isAlive, votes: p.votes || 0 }]));
    }

    /**
     * Create action button for night phase
     */
    createActionButton(targetId, role) {
        if (!role || role === 'citizen') return null;

        const btn = document.createElement('button');
        btn.className = 'player-action-btn';
        btn.dataset.targetId = targetId;
        
        let btnText = '';
        let btnClass = '';
        
        switch (role) {
            case 'mafia':
                btnText = t('Kill');
                btnClass = 'action-kill';
                break;
            case 'doctor':
                btnText = t('Protect');
                btnClass = 'action-protect';
                break;
            case 'detective':
                btnText = t('Investigate');
                btnClass = 'action-investigate';
                break;
            default:
                return null;
        }
        
        btn.textContent = btnText;
        btn.classList.add(btnClass);
        
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            this.handleNightAction(targetId, role);
        });
        
        return btn;
    }

    /**
     * Create vote button for day phase — selects this player; user must click Submit Vote to confirm
     */
    createVoteButton(targetId) {
        const btn = document.createElement('button');
        btn.className = 'player-action-btn action-vote';
        btn.textContent = t('Vote');
        btn.dataset.targetId = targetId;
        
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            if (gameState.phase !== 'day' || !gameState.canPerformAction()) return;
            this.selectVoteTarget(targetId);
            document.getElementById('submit-vote-btn')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        });
        
        return btn;
    }

    /**
     * Show the current day-vote choice everywhere it appears (null = skip)
     */
    selectVoteTarget(targetId) {
        gameState.selectedTarget = targetId || null;
        document.querySelectorAll('#vote-targets .target-btn').forEach(b => {
            b.classList.toggle('selected', (b.dataset.targetId || '') === (targetId || ''));
        });
        document.querySelectorAll('#players-grid .player-card').forEach(card => {
            card.classList.toggle('selected', !!targetId && card.dataset.playerId === targetId);
        });
        const submitBtn = document.getElementById('submit-vote-btn');
        const target = gameState.players.find(p => p.id === targetId);
        const mustElim = !!roomSettings.current.mustEliminate;
        if (submitBtn) {
            submitBtn.textContent = target ? t('Vote out {name}', { name: target.name }) : (mustElim ? t('Select a player to vote out') : t('Skip vote'));
            submitBtn.disabled = !gameState.canPerformAction() || (mustElim && !target);
        }
    }

    /**
     * Handle night action
     */
    handleNightAction(targetId, role) {
        if (!gameState.canPerformAction() || gameState.phase !== 'night') return;
        
        socketClient.sendNightAction(gameState.roomCode, role, targetId);
        // Mafia can change their kill decision; others get one action per night
        if (role !== 'mafia') gameState.markActionSubmitted();
        
        // Update UI (mafia keeps panel open to change decision)
        this.updateActionPanel();
        this.renderPlayerCards(gameState.players, gameState.playerId);
        
        // Show confirmation
        const targetPlayer = gameState.players.find(p => p.id === targetId);
        if (targetPlayer) {
            const actionNames = {
                'mafia': 'eliminate',
                'doctor': 'protect',
                'detective': 'investigate'
            };
            console.log(`✅ Action submitted: ${actionNames[role]} ${targetPlayer.name}`);
        }
    }

    /**
     * Handle vote
     */
    handleVote(targetId) {
        if (gameState.phase !== 'day') return;
        if (!gameState.canPerformAction()) return;
        const id = targetId !== undefined && targetId !== null ? targetId : null;
        if (!gameState.roomCode) return;
        socketClient.sendVote(gameState.roomCode, id);
        gameState.markActionSubmitted();
        
        // Update UI
        this.updateActionPanel();
        this.renderPlayerCards(gameState.players, gameState.playerId);
        
        if (id === null) {
            console.log(`✅ Vote skipped`);
        } else {
            const targetPlayer = gameState.players.find(p => p.id === id);
            if (targetPlayer) {
                console.log(`✅ Vote submitted for: ${targetPlayer.name}`);
            }
        }
    }

    /**
     * Update phase indicator
     * @param {number} [nightNumber] - Current night number (1, 2, 3...)
     */
    updatePhaseIndicator(phase, timeRemaining, nightNumber) {
        this.gameMusic.setPhase(phase);
        const phaseText = document.getElementById('phase-text');
        const timer = document.getElementById('timer');
        const indicator = document.getElementById('phase-indicator');

        if (phaseText) {
            if (phase === 'night' && nightNumber) {
                phaseText.textContent = t('Night {n}', { n: nightNumber });
            } else {
                phaseText.textContent = phase === 'night' ? t('Night') : t('Day');
            }
        }

        if (document.body.dataset.phase !== phase) {
            document.body.dataset.phase = phase;
            this.phaseDuration = 0;
            if (indicator) {
                indicator.className = `phase-indicator ${phase}`;
                void indicator.offsetWidth; // restart the icon animation
                indicator.classList.add('phase-change');
            }
            const icon = document.getElementById('phase-icon');
            if (icon) icon.textContent = phase === 'day' ? 'wb_sunny' : 'nights_stay';
        }

        const noTimer = !!window.roomSettings?.current?.noTimer;
        this.phaseDuration = noTimer ? 0 : Math.max(this.phaseDuration, timeRemaining);
        const bar = document.getElementById('timer-bar');
        if (bar) bar.style.transform = `scaleX(${!noTimer && this.phaseDuration ? timeRemaining / this.phaseDuration : 0})`;
        if (timer) timer.classList.toggle('urgent', !noTimer && timeRemaining > 0 && timeRemaining <= 10);

        if (timer) {
            timer.classList.toggle('no-timer', noTimer);
            if (noTimer) {
                timer.textContent = t('No timer');
            } else {
                const minutes = Math.floor(timeRemaining / 60);
                const seconds = timeRemaining % 60;
                timer.textContent = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
            }
        }
    }

    /**
     * Show or hide the skip-round button (host or vote mode)
     */
    updateSkipRoundButton(skipState) {
        const btn = document.getElementById('skip-round-btn');
        if (!btn) return;
        const phase = gameState.phase;
        const noTimer = !!window.roomSettings?.current?.noTimer;
        if (!skipState || (phase !== 'night' && phase !== 'day') || skipState.mode === 'off') {
            btn.classList.add('hidden');
            btn.classList.remove('is-active');
            return;
        }
        if (skipState.mode === 'host') {
            if (!window.roomSettings?.isHost) {
                btn.classList.add('hidden');
                return;
            }
            const night = phase === 'night';
            btn.textContent = noTimer
                ? (night ? t('Next round (end the night)') : t('Next round (end the day)'))
                : (night ? t('End the night now') : t('End the day now'));
            btn.classList.remove('hidden', 'is-active');
            return;
        }
        if (skipState.mode === 'vote') {
            if (!gameState.isAlive()) {
                btn.classList.add('hidden');
                return;
            }
            const voters = skipState.voters || [];
            const voted = voters.includes(gameState.playerId);
            const needed = skipState.needed || 1;
            const counts = { n: voters.length, m: needed };
            if (voted) btn.textContent = noTimer ? t('Cancel my next round vote ({n} of {m})', counts) : t('Cancel my skip vote ({n} of {m})', counts);
            else if (noTimer) btn.textContent = t('Vote for next round ({n} of {m})', counts);
            else btn.textContent = phase === 'night' ? t('Vote to skip this night ({n} of {m})', counts) : t('Vote to skip this day ({n} of {m})', counts);
            btn.classList.toggle('is-active', voted);
            btn.classList.remove('hidden');
        }
    }

    /**
     * Show role card modal
     */
    showRoleCard(role, roleImage) {
        const modal = document.getElementById('role-modal');
        const content = document.getElementById('role-card-content');
        
        if (!modal || !content) return;

        const roleImageMap = {
            citizen: '/images/citizen.jpg',
            mafia: '/images/mafia.jpg',
            detective: '/images/officer.jpg',
            doctor: '/images/doctor.jpg'
        };
        const resolvedImage = roleImage || roleImageMap[role] || '/images/citizen.jpg';

        content.innerHTML = `
            <div class="flip-card">
                <img src="${resolvedImage}" alt="${t('Your role: {role}', { role: this.roleName(role) })}" class="flip-face flip-front">
                <div class="flip-face flip-back" aria-hidden="true"></div>
            </div>
        `;

        modal.classList.remove('hidden');
        document.getElementById('close-role-modal')?.focus({ preventScroll: true });
    }

    /**
     * Hide role card modal
     */
    hideRoleCard() {
        const modal = document.getElementById('role-modal');
        if (modal) {
            modal.classList.add('hidden');
        }
    }

    /**
     * Update action panel based on phase and role
     */
    updateActionPanel() {
        const nightActions = document.getElementById('night-actions');
        const dayActions = document.getElementById('day-actions');
        const detectiveAction = document.getElementById('detective-action');
        const doctorAction = document.getElementById('doctor-action');
        const mafiaAction = document.getElementById('mafia-action');

        // Hide all actions
        if (nightActions) nightActions.classList.add('hidden');
        if (dayActions) dayActions.classList.add('hidden');
        if (detectiveAction) detectiveAction.classList.add('hidden');
        if (doctorAction) doctorAction.classList.add('hidden');
        if (mafiaAction) mafiaAction.classList.add('hidden');

        this.updateChatAccess();
        const { killRule, doctorSelf, deadChat } = roomSettings.current;
        const doctorHint = document.querySelector('#doctor-action .panel-hint');
        if (doctorHint) doctorHint.textContent = doctorSelf
            ? t('Choose one player to protect. You can protect yourself.')
            : t('Choose one player to protect.');
        const voteHint = document.querySelector('#vote-dialog-modal .panel-hint');
        if (voteHint) voteHint.textContent = roomSettings.current.noTimer
            ? t('Close this to discuss first. The day ends once everyone has voted.')
            : t('Close this to discuss first. You can vote until the timer runs out.');
        const mafiaHint = document.querySelector('#mafia-action .panel-hint');
        if (mafiaHint) {
            mafiaHint.textContent = killRule === 'unanimous'
                ? t('Choose a target. The kill only happens if every mafia member picks the same player.')
                : t('Choose a target. The player picked by the most mafia dies. A tie means no kill.');
        }

        // Players with nothing to do get an explanation instead of an empty box
        const alive = gameState.isAlive();
        const inGame = gameState.phase === 'night' || gameState.phase === 'day';
        const waitingTurn = gameState.phase === 'night' && Boolean(gameState.nightRole) && gameState.role !== gameState.nightRole;
        const sleeping = (gameState.phase === 'night' && gameState.role === 'citizen' && !gameState.nightCanFinish) || waitingTurn;
        const idle = document.getElementById('idle-msg');
        if (idle) {
            idle.textContent = !alive
                ? (deadChat ? t('You have been eliminated. You can keep watching and chatting.') : t('You have been eliminated. You can keep watching.'))
                : waitingTurn
                    ? t('Waiting for {role}...', { role: this.roleName(gameState.nightRole) })
                    : t('The town is asleep. Wait for morning, then help find the mafia.');
            idle.classList.toggle('hidden', !inGame || (alive && !sleeping));
        }

        if (!alive || sleeping) return;

        if (gameState.phase === 'night') {
            const nightTitle = document.getElementById('night-title');
            if (nightTitle) nightTitle.textContent = gameState.role === 'citizen' ? t('Everyone has acted') : t('Your move');
            if (nightActions) nightActions.classList.remove('hidden');
            const nightMsg = document.getElementById('night-no-actions-msg');
            if (nightMsg) nightMsg.classList.add('hidden');
            const nightActionUsedMsg = document.getElementById('night-action-used-msg');
            if (gameState.role === 'detective' && detectiveAction) {
                detectiveAction.classList.remove('hidden');
                if (gameState.canPerformAction()) {
                    if (nightActionUsedMsg) nightActionUsedMsg.classList.add('hidden');
                    this.renderTargetList('detective-targets', gameState.getTargetablePlayers());
                } else {
                    if (nightActionUsedMsg) nightActionUsedMsg.classList.remove('hidden');
                    detectiveAction.querySelector('.target-list') && (detectiveAction.querySelector('.target-list').innerHTML = '');
                }
            } else if (gameState.role === 'doctor' && doctorAction) {
                doctorAction.classList.remove('hidden');
                if (gameState.canPerformAction()) {
                    if (nightActionUsedMsg) nightActionUsedMsg.classList.add('hidden');
                    this.renderTargetList('doctor-targets', 
                        gameState.getAlivePlayers().filter(p => doctorSelf || p.id !== gameState.playerId));
                } else {
                    if (nightActionUsedMsg) nightActionUsedMsg.classList.remove('hidden');
                    doctorAction.querySelector('.target-list') && (doctorAction.querySelector('.target-list').innerHTML = '');
                }
            } else if (gameState.role === 'mafia' && mafiaAction) {
                mafiaAction.classList.remove('hidden');
                this.renderMafiaKillVotes(gameState.mafiaKillVotes || []);
                if (gameState.canPerformAction()) {
                    if (nightActionUsedMsg) nightActionUsedMsg.classList.add('hidden');
                    this.renderTargetList('mafia-targets', gameState.getTargetablePlayers());
                } else {
                    if (nightActionUsedMsg) nightActionUsedMsg.classList.remove('hidden');
                    mafiaAction.querySelector('.target-list') && (mafiaAction.querySelector('.target-list').innerHTML = '');
                }
            }
            const finishNightBtn = document.getElementById('finish-night-btn');
            if (finishNightBtn) {
                if (gameState.nightCanFinish) {
                    finishNightBtn.classList.remove('hidden');
                    finishNightBtn.disabled = false;
                } else {
                    finishNightBtn.classList.add('hidden');
                    finishNightBtn.disabled = true;
                }
            }
        } else if (gameState.phase === 'day') {
            if (dayActions) dayActions.classList.remove('hidden');
            const finishNightBtn = document.getElementById('finish-night-btn');
            if (finishNightBtn) {
                finishNightBtn.classList.add('hidden');
                finishNightBtn.disabled = true;
            }
            this.renderVoteBreakdown(gameState.voteBreakdown || []);
            this.renderVoteList('vote-targets', gameState.getTargetablePlayers());
            const submitVoteBtn = document.getElementById('submit-vote-btn');
            if (submitVoteBtn) {
                if (gameState.canPerformAction()) {
                    submitVoteBtn.classList.remove('hidden');
                    submitVoteBtn.disabled = false;
                } else {
                    submitVoteBtn.classList.add('hidden');
                    submitVoteBtn.disabled = true;
                }
            }
        } else {
            const finishNightBtn = document.getElementById('finish-night-btn');
            if (finishNightBtn) {
                finishNightBtn.classList.add('hidden');
                finishNightBtn.disabled = true;
            }
        }
    }

    /**
     * Render mafia kill votes (mafia only — who voted to kill whom this night)
     */
    renderMafiaKillVotes(votes) {
        const container = document.getElementById('mafia-kill-votes');
        if (!container) return;
        if (!votes || votes.length === 0) {
            container.classList.add('hidden');
            container.innerHTML = '';
            return;
        }
        container.classList.remove('hidden');
        container.innerHTML = `<p class="vote-lines-title">${t('Targets chosen tonight')}</p>`;
        votes.forEach(v => {
            const line = document.createElement('div');
            line.className = 'vote-line';
            line.textContent = t('{voter} → {target}', { voter: v.voterName, target: v.targetName });
            container.appendChild(line);
        });
    }

    /**
     * Render day vote breakdown (who voted for whom — visible to all players)
     */
    renderVoteBreakdown(breakdown) {
        const container = document.getElementById('vote-breakdown');
        if (!container) return;
        if (!breakdown || breakdown.length === 0) {
            container.classList.add('hidden');
            container.innerHTML = '';
            return;
        }
        container.classList.remove('hidden');
        container.innerHTML = `<p class="vote-lines-title">${t('Votes so far')}</p>`;
        breakdown.forEach(v => {
            const line = document.createElement('div');
            line.className = 'vote-line';
            line.textContent = t('{voter} → {target}', { voter: v.voterName, target: v.targetName });
            container.appendChild(line);
        });
    }

    /**
     * Render target list for actions (legacy - for separate action panel)
     */
    renderTargetList(containerId, players) {
        const container = document.getElementById(containerId);
        if (!container) return;

        container.innerHTML = '';

        players.forEach(player => {
            const btn = document.createElement('button');
            btn.className = 'target-btn';
            btn.textContent = player.id === gameState.playerId ? t('{name} (you)', { name: player.name }) : player.name;
            btn.dataset.targetId = player.id;
            btn.addEventListener('click', () => this.handleNightAction(player.id, gameState.role));
            container.appendChild(btn);
        });
    }

    /**
     * Render vote list with skip option — select target first, then user clicks Submit Vote
     */
    renderVoteList(containerId, players) {
        const container = document.getElementById(containerId);
        if (!container) return;

        container.innerHTML = '';

        if (!gameState.canPerformAction()) {
            container.innerHTML = `<p class="panel-hint is-done">${t('Your vote is in.')}</p>`;
            return;
        }

        // Add skip button (only when skipping votes is allowed)
        if (!roomSettings.current.mustEliminate) {
            const skipBtn = document.createElement('button');
            skipBtn.className = 'target-btn skip-btn';
            skipBtn.textContent = t('Skip vote');
            skipBtn.dataset.targetId = '';
            skipBtn.addEventListener('click', () => this.selectVoteTarget(null));
            container.appendChild(skipBtn);
        }

        // Add player buttons
        players.forEach(player => {
            const btn = document.createElement('button');
            btn.className = 'target-btn';
            btn.textContent = player.name;
            btn.dataset.targetId = player.id;
            btn.addEventListener('click', () => this.selectVoteTarget(player.id));
            container.appendChild(btn);
        });
        this.selectVoteTarget(gameState.selectedTarget); // survive re-renders when others vote
    }

    /**
     * Add chat message
     */
    addChatMessage(playerId, playerName, message, chatType, { audio, duration } = {}) {
        const messagesContainer = chatType === 'mafia'
            ? document.getElementById('mafia-messages')
            : document.getElementById('public-messages');
        
        if (!messagesContainer) return;

        const messageDiv = document.createElement('div');
        messageDiv.className = 'message';
        messageDiv.style.setProperty('--hue', this.playerHue(playerName));
        if (playerId === gameState.playerId) messageDiv.classList.add('mine');
        
        const author = document.createElement('span');
        author.className = 'message-author';
        author.textContent = playerName;
        
        const text = document.createElement('span');
        text.className = 'message-text';
        text.textContent = message;

        messageDiv.appendChild(author);
        messageDiv.appendChild(audio ? voiceMessages.createPlayer(audio, duration, playerName) : text);
        messagesContainer.appendChild(messageDiv);
        messagesContainer.scrollTop = messagesContainer.scrollHeight;

        // Unread markers: phone nav badge, and a dot on the tab that is not open
        if (playerId === gameState.playerId) return;
        if (messagesContainer.offsetParent === null) {
            const chatHidden = !document.querySelector('.chat-section')?.offsetParent;
            if (chatHidden) this.setUnread(this.unreadChat + 1);
            const tab = document.getElementById(chatType === 'mafia' ? 'mafia-chat-tab' : 'public-chat-tab');
            if (tab && !tab.classList.contains('active')) tab.classList.add('has-unread');
        }
    }

    /**
     * Show moderator message
     */
    showModeratorMessage(message) {
        this.lastModeratorMessage = message;
        const container = document.getElementById('moderator-messages');
        if (!container) return;

        const messageDiv = document.createElement('div');
        messageDiv.className = 'moderator-message';
        messageDiv.textContent = i18n.server(message);
        
        container.innerHTML = '';
        container.appendChild(messageDiv);

        // Auto-remove after 5 seconds
        setTimeout(() => {
            if (messageDiv.parentNode) {
                messageDiv.style.opacity = '0';
                setTimeout(() => {
                    if (messageDiv.parentNode) {
                        messageDiv.remove();
                    }
                }, 500);
            }
        }, 5000);
    }

    /**
     * Update vote counts
     */
    updateVotes(votes) {
        votes.forEach(voteData => {
            const player = gameState.players.find(p => p.id === voteData.id);
            if (player) {
                player.votes = voteData.votes || 0;
            }
        });
        this.renderPlayerCards(gameState.players, gameState.playerId);
    }

    /**
     * Show game end screen
     */
    showGameEnd(winner, reason, playerRole, players = [], redraw = false) {
        this.shown.end = [winner, reason, playerRole, players];
        this.hideRoleCard();
        const roster = document.getElementById('end-players');
        if (roster) {
            roster.innerHTML = '';
            players.forEach(player => {
                const isWinner = (winner === 'mafia' && player.role === 'mafia') ||
                    (winner === 'citizens' && player.role !== 'mafia');
                const li = document.createElement('li');
                li.className = `player-list-item end-player${isWinner ? ' is-winner' : ''}${isWinner && winner === 'mafia' ? ' is-mafia-winner' : ''}`;
                const name = document.createElement('span');
                name.className = 'player-list-name';
                name.textContent = player.name;
                const tag = document.createElement('span');
                tag.className = `player-list-tag${player.role === 'mafia' ? ' is-mafia' : ''}`;
                tag.textContent = player.isAlive
                    ? this.roleName(player.role) || t('Unknown')
                    : t('{role}, eliminated', { role: this.roleName(player.role) || t('Unknown') });
                li.append(this.createAvatar(player.name), name, tag);
                if (isWinner) {
                    const winnerTag = document.createElement('span');
                    winnerTag.className = `player-list-winner${winner === 'mafia' ? ' is-mafia' : ''}`;
                    winnerTag.textContent = t('Winner');
                    li.appendChild(winnerTag);
                }
                roster.appendChild(li);
            });
        }

        const endTitle = document.getElementById('end-title');
        const endMessage = document.getElementById('end-message');
        const endRoleDisplay = document.getElementById('end-role-display');

        if (endTitle) {
            if (winner === 'draw') {
                endTitle.textContent = t('Draw');
                endTitle.className = 'end-title';
            } else {
                const isWinner = (winner === 'citizens' && (playerRole === 'citizen' || playerRole === 'detective' || playerRole === 'doctor')) ||
                    (winner === 'mafia' && playerRole === 'mafia');
                endTitle.textContent = isWinner ? t('Victory') : t('Defeat');
                endTitle.className = `end-title ${isWinner ? 'victory' : 'defeat'}`;
            }
        }

        if (endMessage) {
            endMessage.textContent = i18n.server(reason);
        }

        if (endRoleDisplay && gameState.roleImage) {
            endRoleDisplay.innerHTML = `
                <p>${t('You played')}</p>
                <img src="${gameState.roleImage}" alt="${this.roleName(gameState.role)}" class="role-card-image">
            `;
        }

        if (!redraw) this.showScreen('end');
    }

    /**
     * Show/hide Mafia chat tab
     */
    toggleMafiaChat(show) {
        const mafiaTab = document.getElementById('mafia-chat-tab');
        if (mafiaTab) mafiaTab.classList.toggle('hidden', !show);
        if (!show) {
            mafiaTab?.classList.remove('active', 'has-unread');
            document.getElementById('mafia-chat')?.classList.remove('active');
            document.getElementById('public-chat-tab')?.classList.add('active');
            document.getElementById('public-chat')?.classList.add('active');
        }
    }

    /**
     * Update round number
     */
    updateRound(round) {
        const roundEl = document.getElementById('round-number');
        if (roundEl) {
            roundEl.textContent = round ? t('Round {n}', { n: round }) : '';
        }
    }

    /**
     * Display available rooms list
     */
    displayRoomsList(rooms) {
        this.shown.rooms = rooms;
        const listContainer = document.getElementById('rooms-list');
        if (!listContainer) return;

        if (rooms.length === 0) {
            listContainer.innerHTML = `<p class="empty-note">${t('No open rooms right now. Create one and share the code.')}</p>`;
            return;
        }

        listContainer.innerHTML = '';

        rooms.forEach(room => {
            const roomItem = document.createElement('div');
            roomItem.className = `room-item ${!room.canJoin ? 'disabled' : ''}`;
            
            const info = document.createElement('div');
            info.className = 'room-item-info';
            
            const code = document.createElement('div');
            code.className = 'room-item-code';
            code.textContent = room.roomCode;
            
            const details = document.createElement('div');
            details.className = 'room-item-details';
            details.textContent = room.maxPlayers
                ? t('{n} of {max} players', { n: room.playerCount, max: room.maxPlayers })
                : tn('{n} player', '{n} players', room.playerCount);
            
            info.appendChild(code);
            info.appendChild(details);
            
            const action = document.createElement('div');
            action.className = 'room-item-action';
            if (room.canJoin) {
                const joinBtn = document.createElement('button');
                joinBtn.className = 'btn btn-primary';
                joinBtn.textContent = t('Join');
                joinBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    this.joinRoomFromList(room.roomCode);
                });
                action.appendChild(joinBtn);
            } else {
                action.innerHTML = `<span class="room-item-details">${t('In game')}</span>`;
            }
            
            roomItem.appendChild(info);
            roomItem.appendChild(action);
            
            if (room.canJoin) {
                roomItem.addEventListener('click', () => {
                    this.joinRoomFromList(room.roomCode);
                });
            }
            
            listContainer.appendChild(roomItem);
        });
    }

    /**
     * Join room from rooms list
     */
    joinRoomFromList(roomCode) {
        // Switch to join tab
        const joinTab = document.getElementById('join-tab');
        if (joinTab) {
            joinTab.click();
        }

        // Fill in room code
        const roomCodeInput = document.getElementById('room-code-input');
        if (roomCodeInput) {
            roomCodeInput.value = roomCode;
        }
        const nameInput = document.getElementById('player-name-input');
        const createName = document.getElementById('player-name-create')?.value.trim();
        if (nameInput && !nameInput.value && createName) nameInput.value = createName;
        if (nameInput && !nameInput.value) nameInput.focus();

        // Check room status
        socketClient.checkRoom(roomCode);
    }

    /**
     * Show voting dialog when day phase starts
     */
    showVotingDialog(players) {
        const modal = document.getElementById('vote-dialog-modal');
        const playersContainer = document.getElementById('vote-dialog-players');
        const confirmBtn = document.getElementById('vote-dialog-confirm-btn');
        const skipBtn = document.getElementById('vote-dialog-skip-btn');
        const status = document.getElementById('vote-dialog-status');
        const dayActions = document.getElementById('day-actions');

        if (!modal || !playersContainer) return;

        // Clear previous selection
        gameState.selectedVoteTarget = null;
        confirmBtn.disabled = true;
        if (skipBtn) skipBtn.classList.toggle('hidden', !!roomSettings.current.mustEliminate);

        // Clear and render players
        playersContainer.innerHTML = '';
        const aliveEnemies = players.filter(p => p.isAlive && p.id !== gameState.playerId);
        
        if (aliveEnemies.length === 0) {
            // No other alive players to vote for
            playersContainer.innerHTML = `<p class="empty-note">${t('No other players to vote for')}</p>`;
            confirmBtn.disabled = true;
            skipBtn.disabled = false;
        } else {
            aliveEnemies.forEach(player => {
                const btn = document.createElement('button');
                btn.className = 'vote-dialog-player';
                btn.dataset.playerId = player.id;
                btn.type = 'button';
                const label = document.createElement('span');
                label.className = 'vote-dialog-player-name';
                label.textContent = player.name;
                const check = document.createElement('span');
                check.className = 'material-icons';
                check.setAttribute('aria-hidden', 'true');
                check.textContent = 'check_circle';
                btn.append(this.createAvatar(player.name), label, check);
                btn.addEventListener('click', () => {
                    // Unselect previous
                    playersContainer.querySelectorAll('.vote-dialog-player').forEach(b => {
                        b.classList.remove('selected');
                    });
                    // Select this one
                    btn.classList.add('selected');
                    gameState.selectedVoteTarget = player.id;
                    confirmBtn.disabled = false;
                });
                playersContainer.appendChild(btn);
            });
        }

        // Show the night/phase announcement inside the existing status slot so players know who died
        if (status) {
            if (this.lastModeratorMessage) {
                status.textContent = i18n.server(this.lastModeratorMessage);
                status.classList.remove('hidden');
            } else {
                status.classList.add('hidden');
                status.textContent = '';
            }
        }

        // Enable skip button always
        skipBtn.disabled = false;

        // Hide old day-actions UI (legacy voting interface)
        if (dayActions) {
            dayActions.classList.add('hidden');
        }

        // Show modal
        modal.classList.remove('hidden');
    }

    /**
     * Hide voting dialog
     */
    hideVotingDialog() {
        const modal = document.getElementById('vote-dialog-modal');
        const dayActions = document.getElementById('day-actions');
        
        if (modal) {
            modal.classList.add('hidden');
        }
        
        // Restore day-actions if needed (in case voting continues or UI needs it)
        if (dayActions && gameState.phase === 'day') {
            dayActions.classList.remove('hidden');
        }
    }

    /**
     * Show vote submitted status
     */
    showVoteSubmittedStatus(playersRemaining) {
        const status = document.getElementById('vote-dialog-status');
        if (!status) return;
        
        status.classList.remove('hidden');
        status.classList.add('success');
        status.classList.remove('waiting');
        status.textContent = playersRemaining > 0
            ? t('Your vote is in.')
            : t('Everyone has voted.');
    }

    /**
     * Show players waiting message
     */
    showVotingWaitingStatus(playersRemaining) {
        const status = document.getElementById('vote-dialog-status');
        if (!status) return;
        
        status.classList.remove('hidden');
        status.classList.remove('success');
        status.classList.add('waiting');
        status.textContent = tn('Waiting for {n} more vote', 'Waiting for {n} more votes', playersRemaining);
    }
}

// Export singleton instance
const uiManager = new UIManager();

