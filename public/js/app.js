/**
 * Main application initialization and event handling
 */
class App {
    constructor() {
        this.isCreator = false;
        this.privateRoom = false;
        this.initializeEventListeners();
        this.setupSocketListeners();
    }

    /**
     * Initialize DOM event listeners
     */
    initializeEventListeners() {
        // Room tabs
        const createTab = document.getElementById('create-tab');
        const joinTab = document.getElementById('join-tab');
        const createSection = document.getElementById('create-room-section');
        const joinSection = document.getElementById('join-room-section');

        if (createTab) {
            createTab.addEventListener('click', () => this.switchRoomTab('create'));
        }
        if (joinTab) {
            joinTab.addEventListener('click', () => this.switchRoomTab('join'));
        }

        // Landing screen
        const joinBtn = document.getElementById('join-btn');
        const createRoomBtn = document.getElementById('create-room-btn');
        const roomCodeInput = document.getElementById('room-code-input');
        const playerNameInput = document.getElementById('player-name-input');
        const checkRoomBtn = document.getElementById('check-room-btn');
        const refreshRoomsBtn = document.getElementById('refresh-rooms-btn');

        if (joinBtn) {
            joinBtn.addEventListener('click', () => this.handleJoinRoom());
        }

        if (createRoomBtn) {
            createRoomBtn.addEventListener('click', () => this.handleCreateRoom());
        }

        // Check room button
        if (checkRoomBtn) {
            checkRoomBtn.addEventListener('click', () => this.handleCheckRoom());
        }

        // Refresh rooms button
        if (refreshRoomsBtn) {
            refreshRoomsBtn.addEventListener('click', () => this.handleRefreshRooms());
        }

        // Enter key handlers
        [roomCodeInput, playerNameInput].forEach(input => {
            if (input) {
                input.addEventListener('keypress', (e) => {
                    if (e.key === 'Enter') {
                        if (createRoomBtn && createSection.classList.contains('active')) {
                            createRoomBtn.click();
                        } else if (joinBtn && joinSection.classList.contains('active')) {
                            joinBtn.click();
                        }
                    }
                });
            }
        });

        // Auto-uppercase room code
        if (roomCodeInput) {
            roomCodeInput.addEventListener('input', (e) => {
                e.target.value = e.target.value.toUpperCase();
            });
        }

        // Lobby screen
        const startGameBtn = document.getElementById('start-game-btn');
        if (startGameBtn) {
            startGameBtn.addEventListener('click', () => this.handleStartGame());
        }

        const copyRoomCodeBtn = document.getElementById('copy-room-code');
        if (copyRoomCodeBtn) {
            copyRoomCodeBtn.addEventListener('click', () => this.handleCopyRoomCode());
        }

        const refreshPlayersBtn = document.getElementById('refresh-players-btn');
        if (refreshPlayersBtn) {
            refreshPlayersBtn.addEventListener('click', () => this.handleRefreshPlayers());
        }

        const leaveRoomBtn = document.getElementById('leave-room-btn');
        if (leaveRoomBtn) {
            leaveRoomBtn.addEventListener('click', () => this.handleLeaveRoom());
        }

        const leaveRoomGameBtn = document.getElementById('leave-room-game-btn');
        if (leaveRoomGameBtn) {
            leaveRoomGameBtn.addEventListener('click', () => this.handleLeaveRoom());
        }

        const submitVoteBtn = document.getElementById('submit-vote-btn');
        if (submitVoteBtn) {
            submitVoteBtn.addEventListener('click', () => this.handleSubmitVote());
        }

        // Voting dialog
        const voteDialogConfirmBtn = document.getElementById('vote-dialog-confirm-btn');
        if (voteDialogConfirmBtn) {
            voteDialogConfirmBtn.addEventListener('click', () => this.handleVoteDialogConfirm());
        }

        const voteDialogSkipBtn = document.getElementById('vote-dialog-skip-btn');
        if (voteDialogSkipBtn) {
            voteDialogSkipBtn.addEventListener('click', () => this.handleVoteDialogSkip());
        }

        const finishNightBtn = document.getElementById('finish-night-btn');
        if (finishNightBtn) {
            finishNightBtn.addEventListener('click', () => this.handleFinishNight());
        }

        // Game screen - Chat
        const publicChatInput = document.getElementById('public-chat-input');
        const publicSendBtn = document.getElementById('public-send-btn');
        const mafiaChatInput = document.getElementById('mafia-chat-input');
        const mafiaSendBtn = document.getElementById('mafia-send-btn');

        if (publicSendBtn) {
            publicSendBtn.addEventListener('click', () => this.handleSendChat('public'));
        }
        if (publicChatInput) {
            publicChatInput.addEventListener('keypress', (e) => {
                if (e.key === 'Enter') {
                    this.handleSendChat('public');
                }
            });
        }

        if (mafiaSendBtn) {
            mafiaSendBtn.addEventListener('click', () => this.handleSendChat('mafia'));
        }
        if (mafiaChatInput) {
            mafiaChatInput.addEventListener('keypress', (e) => {
                if (e.key === 'Enter') {
                    this.handleSendChat('mafia');
                }
            });
        }

        // Chat tabs
        const publicChatTab = document.getElementById('public-chat-tab');
        const mafiaChatTab = document.getElementById('mafia-chat-tab');

        if (publicChatTab) {
            publicChatTab.addEventListener('click', () => this.switchChatTab('public'));
        }
        if (mafiaChatTab) {
            mafiaChatTab.addEventListener('click', () => this.switchChatTab('mafia'));
        }

        // Role modal
        const closeRoleModal = document.getElementById('close-role-modal');
        if (closeRoleModal) {
            closeRoleModal.addEventListener('click', () => uiManager.hideRoleCard());
        }

        document.getElementById('show-role-btn')?.addEventListener('click', () => {
            if (gameState.role) uiManager.showRoleCard(gameState.role, gameState.roleImage);
        });
        document.getElementById('vote-dialog-close-btn')?.addEventListener('click', () => uiManager.hideVotingDialog());
        document.querySelectorAll('.nav-btn').forEach(btn => {
            btn.addEventListener('click', () => uiManager.setGameView(btn.dataset.viewTarget));
        });

        // Tapping outside or pressing Escape closes a dialog
        document.getElementById('role-modal')?.addEventListener('click', (e) => {
            if (e.target === e.currentTarget) uiManager.hideRoleCard();
        });
        document.getElementById('vote-dialog-modal')?.addEventListener('click', (e) => {
            if (e.target === e.currentTarget) uiManager.hideVotingDialog();
        });
        document.addEventListener('keydown', (e) => {
            if (e.key !== 'Escape') return;
            uiManager.hideRoleCard();
            uiManager.hideVotingDialog();
        });
        const privateSwitch = document.getElementById('private-room-switch');
        privateSwitch?.setAttribute('aria-checked', String(this.privateRoom));
        privateSwitch?.addEventListener('click', () => {
            this.privateRoom = privateSwitch.getAttribute('aria-checked') !== 'true';
            privateSwitch.setAttribute('aria-checked', String(this.privateRoom));
        });
        document.getElementById('player-name-create')?.addEventListener('keypress', (e) => {
            if (e.key === 'Enter') this.handleCreateRoom();
        });

        // End screen
        const playAgainBtn = document.getElementById('play-again-btn');
        if (playAgainBtn) {
            playAgainBtn.addEventListener('click', () => this.handlePlayAgain());
        }
        document.getElementById('return-lobby-btn')?.addEventListener('click', () => this.handleReturnToLobby());
        document.getElementById('end-leave-btn')?.addEventListener('click', () => this.handleLeaveRoom());

        // Skip round button (host or vote mode)
        document.getElementById('skip-round-btn')?.addEventListener('click', () => {
            if (gameState.roomCode) socketClient.send('skip-round', { roomCode: gameState.roomCode });
        });

        document.getElementById('lang-btn')?.addEventListener('click', () => i18n.set(i18n.lang === 'ar' ? 'en' : 'ar'));

        const help = document.getElementById('help-dialog');
        document.getElementById('help-btn')?.addEventListener('click', () => {
            if (!help) return;
            if (typeof help.showModal === 'function') help.showModal();
            else help.setAttribute('open', '');
        });
        help?.addEventListener('click', (e) => {
            if (e.target === help) {
                if (typeof help.close === 'function') help.close();
                else help.removeAttribute('open');
            }
        });
    }

    /**
     * Setup Socket.io event listeners
     */
    setupSocketListeners() {
        console.log('🔧 Setting up socket event listeners...');
        
        // Ensure socket exists before registering listeners
        if (!socketClient.ws) {
            console.log('⏳ Socket not initialized, will register listeners when socket connects');
            // Listeners will be registered when socket connects via socketClient.on()
        }

        // Connected event - initialize online count and socket ID
        socketClient.on('connected', (data) => {
            console.log('✅ Connected to server:', data);
            socketClient.socketId = data.socketId;
            if (data.onlineCount !== undefined) {
                const onlineCountEl = document.getElementById('online-count');
                if (onlineCountEl) {
                    onlineCountEl.textContent = data.onlineCount;
                }
            }
            // Connection came back mid-game: reclaim our seat
            if (gameState.roomCode && gameState.rejoinToken) {
                socketClient.send('rejoin-room', { roomCode: gameState.roomCode, token: gameState.rejoinToken });
            }
        });

        // Seat reclaimed after a dropped connection or page refresh (room-state follows)
        socketClient.on('rejoined', (data) => {
            socketClient.socketId = data.playerId;
            gameState.playerId = data.playerId;
            gameState.roomCode = data.roomCode;
            if (data.role) gameState.setRole(data.role, data.roleImage, data.mafiaTeammateIds);
            if (data.phase === 'night' || data.phase === 'day') {
                gameState.updatePhase(data.phase, 0);
                if (data.hasActed && !(data.phase === 'night' && data.role === 'mafia')) gameState.markActionSubmitted();
                gameState.nightCanFinish = !!data.nightCanFinish;
                uiManager.toggleMafiaChat(data.phase === 'night' && data.role === 'mafia');
            } else if (data.phase === 'lobby') {
                uiManager.showScreen('lobby');
            }
            uiManager.updateRoomCode(data.roomCode);
            videoCall.reconnect();
            uiManager.toast(t('You are back in the game'));
        });
        
        // Room joined (for the joining player) - FIXED: Only navigate if on landing screen
        socketClient.on('room-joined', (data) => {
            console.log('📥 ===== ROOM-JOINED EVENT RECEIVED =====');
            console.log('📥 Room joined event received:', data);
            console.log('📥 Full data object:', JSON.stringify(data, null, 2));
            
            if (!data) {
                console.error('❌ No data in room-joined event');
                return;
            }
            
            // Ensure uiManager is ready before using it
            if (typeof uiManager === 'undefined' || !uiManager) {
                console.error('❌ uiManager not available in room-joined handler');
                return;
            }
            
            this.isCreator = data.isCreator || false;
            gameState.rejoinToken = data.rejoinToken || null;
            roomSettings.sync({ settings: data.settings, isHost: this.isCreator, playerCount: data.players?.length });
            if (this.isCreator) roomSettings.restoreSaved();
            try {
                if (data.rejoinToken) sessionStorage.setItem('mafia_rejoinToken', data.rejoinToken);
            } catch (e) { /* ignore */ }
            
            // CRITICAL: Only navigate to lobby if we're still on landing screen
            // This prevents navigation if room doesn't exist (error would have been shown)
            const currentScreen = uiManager.currentScreen;
            console.log('🔍 Current screen before join:', currentScreen);
            
            // Persist room for rejoin on refresh (sessionStorage) and pre-fill next visit (localStorage)
            try {
                const rc = data.roomCode || gameState.roomCode || '';
                const pn = gameState.playerName || '';
                if (rc) {
                    sessionStorage.setItem('mafia_roomCode', rc);
                    localStorage.setItem('mafia_roomCode', rc);
                }
                if (pn) {
                    sessionStorage.setItem('mafia_playerName', pn);
                    localStorage.setItem('mafia_playerName', pn);
                }
            } catch (e) { /* ignore */ }

            if (currentScreen === 'landing' || !currentScreen) {
                console.log('✅ Navigating to lobby - room join successful');
                uiManager.updateRoomCode(data.roomCode || gameState.roomCode);
                uiManager.showScreen('lobby');
                // Request room state so rejoin after game start gets phase and can show game screen
                setTimeout(() => {
                    if (gameState.roomCode) socketClient.requestRoomState(gameState.roomCode);
                }, 300);
            } else {
                console.log('⚠️ Not navigating - already on screen:', currentScreen);
            }

            if (data.players && Array.isArray(data.players)) {
                console.log('👥 Valid players array received:', data.players.length, 'players');
                console.log('👥 Players:', data.players);
                uiManager.updatePlayersList(data.players, data.isCreator);

            } else {
                console.error('❌ Invalid players data:', data.players);
                console.error('❌ Data type:', typeof data.players);
                console.warn('⚠️ Invalid players data received:', data);
            }
        });

        // Player joined (for all players)
        socketClient.on('player-joined', (data) => {
            console.log('📥 Player joined event:', data);
            console.log('📥 Full player-joined data:', JSON.stringify(data, null, 2));
            
            // Ensure uiManager is available
            if (typeof uiManager === 'undefined') {
                console.warn('⚠️ uiManager not ready in player-joined handler, skipping update');
                return;
            }
            
            if (data.players && Array.isArray(data.players)) {
                console.log('👥 Updating players list:', data.players.length, 'players');
                console.log('👥 Players array:', data.players);
                uiManager.updatePlayersList(data.players, this.isCreator);

            } else {
                console.error('❌ Invalid players data in player-joined:', data.players);
                console.warn('⚠️ Invalid players data received:', data);
            }
        });

        // Role assigned
        socketClient.on('role-assigned', (data) => {
            if (typeof uiManager === 'undefined') {
                console.warn('⚠️ uiManager not ready in role-assigned handler');
                return;
            }
            gameState.setRole(data.role, data.roleImage, data.mafiaTeammateIds);
            uiManager.showRoleCard(data.role, data.roleImage);
        });

        // Game started
        socketClient.on('game-started', (data) => {
            if (typeof uiManager === 'undefined') {
                console.warn('⚠️ uiManager not ready in game-started handler');
                return;
            }
            gameState.updatePlayers(data.players);
            if (data.investigationResults) gameState.setInvestigationResults(data.investigationResults);
            uiManager.showScreen('game');
            uiManager.renderPlayerCards(data.players, gameState.playerId);
        });

        // Phase updates (include nightNumber for Night 2 = no actions, nightRole for sequential turns)
        socketClient.on('phase-update', (data) => {
            if (typeof uiManager === 'undefined') return;
            const isTick = gameState.phase === data.phase;
            const turnChanged = data.nightRole !== undefined && data.nightRole !== gameState.nightRole;
            gameState.updatePhase(data.phase, data.timeRemaining, data.nightNumber, data.nightRole);
            uiManager.updatePhaseIndicator(data.phase, data.timeRemaining, data.nightNumber);
            if (data.round !== undefined) uiManager.updateRound(data.round);
            // Rebuilding buttons every second would swallow taps in progress
            if (isTick && !turnChanged) return;
            uiManager.updateActionPanel();
            // Refresh player cards to show updated states
            uiManager.renderPlayerCards(gameState.players, gameState.playerId);
        });

        // Night phase
        socketClient.on('night-phase', (data) => {
            if (typeof uiManager === 'undefined') {
                console.warn('⚠️ uiManager not ready in night-phase handler');
                return;
            }
            gameState.updatePhase('night', data.timeRemaining, data.nightNumber, data.nightRole);
            if (data.players) {
                gameState.updatePlayers(data.players);
            }
            uiManager.updatePhaseIndicator('night', data.timeRemaining);
            uiManager.updateActionPanel();
            uiManager.updateSkipRoundButton(data.skipRound);
            uiManager.renderPlayerCards(gameState.players, gameState.playerId);
            
            // Hide voting dialog if it's open
            uiManager.hideVotingDialog();
            
            // Show Mafia chat if player is Mafia
            if (gameState.role === 'mafia') {
                uiManager.toggleMafiaChat(true);
            }
        });

        // Day phase
        socketClient.on('day-phase', (data) => {
            if (typeof uiManager === 'undefined') {
                console.warn('⚠️ uiManager not ready in day-phase handler');
                return;
            }
            gameState.updatePhase('day', data.timeRemaining);
            if (data.players) {
                gameState.updatePlayers(data.players);
            }
            if (data.investigationResults) {
                gameState.setInvestigationResults(data.investigationResults);
            }
            gameState.voteBreakdown = data.voteBreakdown || [];
            uiManager.updatePhaseIndicator('day', data.timeRemaining);
            uiManager.updateActionPanel();
            uiManager.updateSkipRoundButton(data.skipRound);
            uiManager.renderPlayerCards(gameState.players, gameState.playerId);
            uiManager.renderVoteBreakdown(gameState.voteBreakdown);
            
            // Hide Mafia chat
            uiManager.toggleMafiaChat(false);

            // Show voting dialog if player is alive and can vote
            if (gameState.isAlive() && gameState.canPerformAction()) {
                setTimeout(() => {
                    uiManager.showVotingDialog(gameState.players);
                }, 500); // Slight delay for UI update
            }
        });

        // Night action confirmed — disable further actions for this night (mafia can still change kill)
        socketClient.on('night-action-confirmed', (data) => {
            if (typeof uiManager === 'undefined') return;
            console.log('Night action confirmed:', data);
            if (gameState.role !== 'mafia') gameState.markActionSubmitted();
            uiManager.updateActionPanel();
        });

        // All roles have acted — show Finish Night button (don't wait for timer)
        socketClient.on('night-ready', () => {
            if (typeof uiManager === 'undefined') return;
            gameState.nightCanFinish = true;
            uiManager.updateActionPanel();
        });

        // Detective result — save for card borders and show alert
        socketClient.on('detective-result', (data) => {
            if (typeof uiManager === 'undefined') return;
            if (data.targetId != null) {
                gameState.setInvestigationResults({ ...gameState.investigationResults, [data.targetId]: data.isMafia });
                uiManager.updateActionPanel();
                uiManager.renderPlayerCards(gameState.players, gameState.playerId);
            }
            const name = data.targetName;
            uiManager.toast(data.isMafia ? t('{name} is mafia', { name }) : t('{name} is not mafia', { name }), data.isMafia ? 'error' : 'info', 6000);
        });

        // Vote cast (all players see who voted for whom)
        socketClient.on('vote-cast', (data) => {
            if (typeof uiManager === 'undefined') return;
            uiManager.updateVotes(data.votes);
            if (data.voteBreakdown && Array.isArray(data.voteBreakdown)) {
                gameState.voteBreakdown = data.voteBreakdown;
                uiManager.renderVoteBreakdown(data.voteBreakdown);
            }
            
            // Track voting progress
            if (data.playersVoted !== undefined) {
                const alivePlayers = gameState.players.filter(p => p.isAlive).length;
                const remaining = alivePlayers - data.playersVoted;
                if (remaining > 0 && gameState.phase === 'day') {
                    console.log(`📊 Voting progress: ${data.playersVoted}/${alivePlayers} players voted`);
                    uiManager.showVotingWaitingStatus(remaining);
                } else if (remaining <= 0) {
                    console.log('✅ All players have voted!');
                    uiManager.hideVotingDialog();
                }
            }
            
            uiManager.updateActionPanel();
            uiManager.renderPlayerCards(gameState.players, gameState.playerId);
        });

        // Mafia kill votes (mafia only — see each other's kill votes during night)
        socketClient.on('mafia-kill-votes', (data) => {
            if (typeof uiManager === 'undefined') return;
            gameState.mafiaKillVotes = data.votes || [];
            uiManager.renderMafiaKillVotes(gameState.mafiaKillVotes);
        });

        // Chat message
        socketClient.on('chat-message', (data) => {
            if (typeof uiManager === 'undefined') return;
            uiManager.addChatMessage(data.playerId, data.playerName, data.message, data.chatType, data);
        });

        // Moderator message
        socketClient.on('moderator-message', (data) => {
            if (typeof uiManager === 'undefined') return;
            uiManager.showModeratorMessage(data.message);
        });

        // Game ended
        socketClient.on('game-ended', (data) => {
            if (typeof uiManager === 'undefined') return;
            uiManager.showGameEnd(data.winner, data.reason, gameState.role, data.players);
            uiManager.updateEndActions(this.isCreator);
        });

        // Error - FIXED: Handle join errors, show "No room with this code"
        socketClient.on('error', (error) => {
            console.error('❌ Socket error:', error);
            const errorMessage = i18n.server(error.message) || t('An error occurred');
            
            // If uiManager is not ready, just log and return
            if (typeof uiManager === 'undefined') {
                console.warn('⚠️ uiManager not ready in error handler');
                return;
            }
            
            // If we're on landing screen, show error in status display
            const statusEl = document.getElementById('room-status-display');
            if (statusEl && (uiManager.currentScreen === 'landing' || !uiManager.currentScreen)) {
                statusEl.textContent = errorMessage;
                statusEl.className = 'room-status error';
                const createStatus = document.getElementById('create-room-status');
                if (createStatus && createStatus.textContent) {
                    createStatus.textContent = errorMessage;
                    createStatus.className = 'room-status error';
                }
                // CRITICAL: Ensure we stay on landing screen (don't navigate to lobby)
                uiManager.showScreen('landing');
            } else {
                // Otherwise show alert for other errors
                uiManager.toast(errorMessage, 'error');
            }
        });

        // Room status - FIXED with better handling
        socketClient.on('room-status', (data) => {
            console.log('📥 ===== ROOM-STATUS EVENT RECEIVED =====');
            console.log('📥 Room status received:', data);
            const statusEl = document.getElementById('room-status-display');
            if (!statusEl) {
                console.warn('⚠️ Room status display element not found');
                return;
            }

            if (!data || data.exists === false) {
                statusEl.textContent = i18n.server(data?.message) || t('Room does not exist');
                statusEl.className = 'room-status error';
                console.log('❌ Room not found:', data);
            } else {
                if (data.canJoin) {
                    statusEl.textContent = tn('Room found with {n} player. You can join.', 'Room found with {n} players. You can join.', data.playerCount);
                    statusEl.className = 'room-status success';
                    console.log('✅ Room found and can join:', data);
                } else {
                    statusEl.textContent = t('This game has already started.');
                    statusEl.className = 'room-status error';
                    console.log('⚠️ Room found but cannot join:', data);
                }
            }
        });

        // Online count update
        socketClient.on('online-count-update', (data) => {
            console.log('📊 Online count update:', data);
            const onlineCountEl = document.getElementById('online-count');
            if (onlineCountEl) {
                onlineCountEl.textContent = data.onlineCount || 0;
            }
        });

        // Room player count update
        socketClient.on('room-player-count-update', (data) => {
            console.log('📊 Room player count update:', data);
            const roomOnlineCountEl = document.getElementById('room-online-count');
            if (roomOnlineCountEl && data.roomCode === gameState.roomCode) {
                roomOnlineCountEl.textContent = data.playerCount || 0;
            }
        });

        // Rooms list
        socketClient.on('rooms-list', (data) => {
            if (typeof uiManager !== 'undefined' && uiManager) {
                uiManager.displayRoomsList(data.rooms);
            }
        });

        // Room no longer exists (deleted or closed) — notify and return to main page (only if we're in that room)
        socketClient.on('room-deleted', (data) => {
            const deletedRoom = data?.roomCode;
            if (gameState.roomCode && gameState.roomCode === deletedRoom) {
                this.handleRoomDeleted(data);
            }
        });

        // Kicked from room by host — return to main page
        socketClient.on('kicked', (data) => {
            this.handleRoomDeleted({ ...data, message: data.message || 'You were kicked from the room by the host.' });
        });

        socketClient.on('skip-round-update', (data) => {
            uiManager.updateSkipRoundButton(data);
        });

        socketClient.on('call-state', (data) => videoCall.onState(data.members));
        socketClient.on('call-signal', (data) => videoCall.onSignal(data));
        socketClient.on('call-relay', (data) => videoCall.relay.setSending(videoCall.joined && data.on === true));
        socketClient.on('call-frame', (data) => videoCall.onFrame(data));

        socketClient.on('settings-updated', (data) => {
            // The host already shows its own newest change; an echo could undo a quick second tap
            if (!this.isCreator) roomSettings.sync({ settings: data.settings });
        });

        // Host reset the room or began a rematch with the same players
        socketClient.on('room-reset', (data = {}) => {
            this.resetRound();
            if (Array.isArray(data.players)) {
                gameState.updatePlayers(data.players);
                uiManager.updatePlayersList(data.players, this.isCreator);
            }
            uiManager.showScreen('lobby');
        });

        // Someone was kicked — update players list (creator and others in lobby)
        socketClient.on('player-kicked', (data) => {
            if (data.players && Array.isArray(data.players)) {
                gameState.updatePlayers(data.players);
                uiManager.updatePlayersList(data.players, this.isCreator);
            }
        });

        socketClient.on('room-membership-updated', (data) => {
            if (data?.roomCode !== gameState.roomCode || !Array.isArray(data.players)) return;
            const previousById = new Map(gameState.players.filter(player => player.id).map(player => [player.id, player]));
            const previousByName = new Map(gameState.players.map(player => [player.name, player]));
            const players = data.players.map(player => {
                const previous = previousById.get(player.id) || previousByName.get(player.name) || {};
                return { ...previous, ...player, role: player.role ?? previous.role ?? null };
            });

            this.isCreator = data.hostId === gameState.playerId;
            gameState.updatePlayers(players);
            roomSettings.sync({ isHost: this.isCreator, playerCount: players.length });
            uiManager.updateEndActions(this.isCreator);
            uiManager.updatePlayersList(players, this.isCreator);
            if (uiManager.currentScreen === 'game') {
                uiManager.renderPlayerCards(players, gameState.playerId);
            }
        });

        // Room state (fallback/refresh)
        socketClient.on('room-state', (data) => {
            console.log('📥 ===== ROOM STATE RECEIVED =====');
            console.log('📥 Room state received:', data);
            console.log('📥 Full room-state data:', JSON.stringify(data, null, 2));
            console.log('📥 Data type check - players:', typeof data.players, Array.isArray(data.players));
            
            if (data.error) {
                console.error('❌ Room state error:', data.error);
                if (data.error === 'Room not found' || (data.error && data.error.toLowerCase().includes('room not found'))) {
                    this.handleRoomDeleted({ message: data.error, roomCode: data.roomCode });
                } else {
                    uiManager.toast(i18n.server(data.error), 'error');
                }
                return;
            }
            
            if (!data) {
                console.error('❌ No data received in room-state event');
                return;
            }
            
            if (data.players && Array.isArray(data.players)) {
                this.isCreator = data.isCreator || false;
                roomSettings.sync({ settings: data.settings, isHost: this.isCreator });
                uiManager.updateEndActions(this.isCreator);
                console.log('✅ Valid players array received:', data.players.length, 'players');
                console.log('👥 Players array:', data.players);
                uiManager.updatePlayersList(data.players, data.isCreator);
                uiManager.updateBannedList(data.banned || [], this.isCreator);
                // If we're in game phase (e.g. rejoin after refresh), show game screen
                if (data.phase === 'night' || data.phase === 'day') {
                    gameState.updatePhase(data.phase, data.timeRemaining != null ? data.timeRemaining : 0, data.nightNumber);
                    gameState.updatePlayers(data.players);
                    if (data.investigationResults) gameState.setInvestigationResults(data.investigationResults);
                    if (data.phase === 'day' && data.voteBreakdown) gameState.voteBreakdown = data.voteBreakdown;
                    uiManager.showScreen('game');
                    uiManager.renderPlayerCards(data.players, gameState.playerId);
                    uiManager.updatePhaseIndicator(data.phase, data.timeRemaining != null ? data.timeRemaining : 0);
                    uiManager.updateActionPanel();
                    uiManager.updateSkipRoundButton(data.skipRound);
                }
            } else {
                console.error('❌ Invalid players data in room-state:', data.players);
                console.error('❌ Data structure:', data);
                if (data.players === undefined) {
                    console.error('❌ Players property is undefined!');
                } else if (!Array.isArray(data.players)) {
                    console.error('❌ Players is not an array, type:', typeof data.players);
                }
            }
        });
    }

    /**
     * Handle join room
     */
    handleJoinRoom() {
        const roomCode = document.getElementById('room-code-input')?.value.trim().toUpperCase();
        const playerName = document.getElementById('player-name-input')?.value.trim();
        const statusEl = document.getElementById('room-status-display');

        if (!roomCode || roomCode.length !== 6) {
            if (statusEl) {
                statusEl.textContent = t('Please enter a valid 6-character room code');
                statusEl.className = 'room-status error';
            } else {
                alert(t('Please enter a valid 6-character room code'));
            }
            return;
        }

        if (!playerName || playerName.length < 2) {
            if (statusEl) {
                statusEl.textContent = t('Please enter your name (at least 2 characters)');
                statusEl.className = 'room-status error';
            } else {
                alert(t('Please enter your name (at least 2 characters)'));
            }
            return;
        }

        // Ensure socket is connected
        if (!socketClient.connected) {
            console.log('⏳ Waiting for socket connection...');
            if (statusEl) {
                statusEl.textContent = t('Connecting to server...');
                statusEl.className = 'room-status info';
            }
            
            socketClient.on('connect', () => {
                console.log('✅ Socket connected, joining room...');
                this.performJoinRoom(roomCode, playerName, statusEl);
            });
        } else {
            this.performJoinRoom(roomCode, playerName, statusEl);
        }
    }

    /**
     * Perform the actual room join - FIXED: Only join if room exists
     */
    performJoinRoom(roomCode, playerName, statusEl) {
        // Show joining status
        if (statusEl) {
            statusEl.textContent = t('Joining room...');
            statusEl.className = 'room-status info';
        }

        // Ensure socket is connected
        if (!socketClient.connected) {
            console.warn('⚠️ Socket not connected, waiting...');
            socketClient.once('connected', () => {
                this.performJoinRoom(roomCode, playerName, statusEl);
            });
            return;
        }

        const socketId = socketClient.getId();
        console.log('🚪 Joining room:', roomCode, 'as', playerName, 'with socket', socketId);
        
        if (!socketId) {
            console.error('❌ No socket ID available');
            if (statusEl) {
                statusEl.textContent = t('Connection error. Please try again.');
                statusEl.className = 'room-status error';
            }
            return;
        }
        
        // Initialize game state (but don't navigate to lobby yet)
        gameState.init(roomCode, playerName, socketId);
        
        // Flag to prevent duplicate handling
        let joinHandled = false;
        
        // Set up one-time listener for join success/failure
        const joinSuccessHandler = (data) => {
            if (joinHandled) {
                console.log('⚠️ Join already handled, ignoring success');
                return;
            }
            joinHandled = true;
            console.log('✅ Join successful, navigating to lobby');
            uiManager.updateRoomCode(roomCode);
            try {
                if (roomCode) localStorage.setItem('mafia_roomCode', roomCode);
                if (playerName) localStorage.setItem('mafia_playerName', playerName);
            } catch (e) { /* ignore */ }
            uiManager.showScreen('lobby');
            
            // Request room state after a short delay as fallback
            setTimeout(() => {
                console.log('🔄 Requesting room state as fallback...');
                socketClient.requestRoomState(roomCode);
            }, 1000);
        };

        const joinErrorHandler = (error) => {
            if (joinHandled) {
                console.log('⚠️ Join already handled, ignoring error');
                return;
            }
            joinHandled = true;
            console.error('❌ Join failed:', error);
            
            // CRITICAL: Show error and ensure we stay on landing screen
            if (statusEl) {
                statusEl.textContent = i18n.server(error.message) || t('No room with this code');
                statusEl.className = 'room-status error';
            }
            
            // Force stay on landing screen - don't navigate to lobby
            console.log('🚫 Preventing navigation to lobby - room code invalid');
            if (uiManager.currentScreen !== 'landing') {
                uiManager.showScreen('landing');
            }
        };

        // Listen for room-joined (success) or error (failure)
        socketClient.once('room-joined', joinSuccessHandler);
        socketClient.once('error', joinErrorHandler);
        
        // Also set a timeout in case no response
        const timeout = setTimeout(() => {
            if (joinHandled) {
                console.log('⚠️ Join already handled, clearing timeout');
                return;
            }
            joinHandled = true;
            
            socketClient.off('room-joined', joinSuccessHandler);
            socketClient.off('error', joinErrorHandler);
            
            if (statusEl) {
                statusEl.textContent = t('No room with this code');
                statusEl.className = 'room-status error';
            }
            console.error('❌ Join timeout - no response from server');
            
            // CRITICAL: Ensure we stay on landing screen - don't navigate
            console.log('🚫 Timeout - preventing navigation to lobby');
            if (uiManager.currentScreen !== 'landing') {
                uiManager.showScreen('landing');
            }
        }, 5000);
        
        // Clear timeout if join succeeds or fails
        socketClient.once('room-joined', () => {
            clearTimeout(timeout);
        });
        socketClient.once('error', () => {
            clearTimeout(timeout);
        });
        
        // Now attempt to join
        socketClient.joinRoom(roomCode, playerName);
    }

    /**
     * Handle create room
     */
    handleCreateRoom() {
        const playerName = document.getElementById('player-name-create')?.value.trim();
        const statusEl = document.getElementById('create-room-status');
        const isPrivate = document.getElementById('private-room-switch')?.getAttribute('aria-checked') === 'true';
        this.privateRoom = isPrivate;
        
        if (!playerName || playerName.length < 2) {
            if (statusEl) {
                statusEl.textContent = t('Please enter your name (at least 2 characters)');
                statusEl.className = 'room-status error';
            } else {
                alert(t('Please enter your name (at least 2 characters)'));
            }
            return;
        }

        // Generate room code
        const roomCode = this.generateRoomCode();
        
        // Show status
        if (statusEl) {
            statusEl.textContent = t('Creating room {code}...', { code: roomCode });
            statusEl.className = 'room-status info';
        }

        // FIXED: Ensure socket is connected before creating room
        this.ensureConnectedAndCreateRoom(roomCode, playerName, statusEl, isPrivate);
    }

    /**
     * Ensure socket is connected, then create room
     */
    ensureConnectedAndCreateRoom(roomCode, playerName, statusEl, isPrivate = this.privateRoom) {
        // Ensure socket exists
        if (!socketClient.ws) {
            console.log('⏳ Socket not initialized, connecting...');
            socketClient.connect();
        }

        // Get socket ID (might be null if not connected)
        const socketId = socketClient.getId();
        
        // Initialize game state (socketId might be null initially, will be set when connected)
        gameState.init(roomCode, playerName, socketId);

        // Wait for socket to be connected before creating room
        if (!socketClient.connected) {
            console.log('⏳ Waiting for socket connection before creating room...');
            if (statusEl) {
                statusEl.textContent = t('Connecting to server...');
                statusEl.className = 'room-status info';
            }
            
            // Wait for connection
            socketClient.once('connected', () => {
                console.log('✅ Socket connected, now creating room...');
                const connectedSocketId = socketClient.getId();
                gameState.playerId = connectedSocketId; // Update player ID
                
                if (statusEl) {
                    statusEl.textContent = t('Creating room {code}...', { code: roomCode });
                }
                
                // Now create the room
                socketClient.createRoom(roomCode, playerName, isPrivate);
            });
        } else {
            // Socket is already connected, create room immediately
            console.log('✅ Socket already connected, creating room...');
            const connectedSocketId = socketClient.getId();
            gameState.playerId = connectedSocketId; // Update player ID
            
            if (statusEl) {
                statusEl.textContent = t('Creating room {code}...', { code: roomCode });
            }
            
            socketClient.createRoom(roomCode, playerName, isPrivate);
        }
    }

    /**
     * Ensure socket is connected, then join room
     */
    ensureConnectedAndJoin(roomCode, playerName, statusEl) {
        // Ensure socket exists
        if (!socketClient.ws) {
            console.log('⏳ Socket not initialized, connecting...');
            socketClient.connect();
        }

        // Get socket ID (might be null if not connected)
        const socketId = socketClient.getId();
        
        // Initialize game state (socketId might be null initially, will be set when connected)
        gameState.init(roomCode, playerName, socketId);
        uiManager.updateRoomCode(roomCode);
        uiManager.showScreen('lobby');

        // Wait for socket to be connected before joining
        if (!socketClient.connected) {
            console.log('⏳ Waiting for socket connection before joining room...');
            if (statusEl) {
                statusEl.textContent = t('Connecting to server...');
                statusEl.className = 'room-status info';
            }
            
            // Wait for connection
            socketClient.once('connected', () => {
                console.log('✅ Socket connected, now joining room...');
                const connectedSocketId = socketClient.getId();
                gameState.playerId = connectedSocketId; // Update player ID
                
                if (statusEl) {
                    statusEl.textContent = t('Joining room {code}...', { code: roomCode });
                }
                
                // Now join the room
                socketClient.joinRoom(roomCode, playerName);
            });
        } else {
            // Socket is already connected, join immediately
            console.log('✅ Socket already connected, joining room...');
            const connectedSocketId = socketClient.getId();
            gameState.playerId = connectedSocketId; // Update player ID
            
            if (statusEl) {
                statusEl.textContent = t('Joining room {code}...', { code: roomCode });
            }
            
            socketClient.joinRoom(roomCode, playerName);
        }
    }

    /**
     * Try to rejoin room from sessionStorage (after refresh)
     */
    tryRejoinFromStorage(roomCode, playerName, token) {
        if (!roomCode || !playerName || !token) return;
        const statusEl = document.getElementById('room-status-display');
        if (statusEl) {
            statusEl.textContent = t('Rejoining room...');
            statusEl.className = 'room-status info';
        }
        gameState.init(roomCode, playerName, socketClient.getId());
        gameState.rejoinToken = token;
        socketClient.send('rejoin-room', { roomCode, token });
        // If the room is gone the server answers with room-deleted, which resets the page
    }

    /**
     * Switch between create and join tabs
     */
    switchRoomTab(tab) {
        const createTab = document.getElementById('create-tab');
        const joinTab = document.getElementById('join-tab');
        const createSection = document.getElementById('create-room-section');
        const joinSection = document.getElementById('join-room-section');

        if (tab === 'create') {
            createTab?.classList.add('active');
            joinTab?.classList.remove('active');
            createTab?.setAttribute('aria-selected', 'true');
            joinTab?.setAttribute('aria-selected', 'false');
            createSection?.classList.add('active');
            joinSection?.classList.remove('active');
        } else {
            joinTab?.classList.add('active');
            createTab?.classList.remove('active');
            joinTab?.setAttribute('aria-selected', 'true');
            createTab?.setAttribute('aria-selected', 'false');
            joinSection?.classList.add('active');
            createSection?.classList.remove('active');
        }
    }

    /**
     * Handle check room status - FIXED with better error handling
     */
    handleCheckRoom() {
        const roomCodeInput = document.getElementById('room-code-input');
        const roomCode = roomCodeInput?.value.trim().toUpperCase();
        const statusEl = document.getElementById('room-status-display');

        if (!roomCode || roomCode.length !== 6) {
            if (statusEl) {
                statusEl.textContent = t('Please enter a valid 6-character room code');
                statusEl.className = 'room-status error';
            }
            return;
        }

        // Ensure socket is connected
        if (!socketClient.connected) {
            if (statusEl) {
                statusEl.textContent = t('Connecting to server...');
                statusEl.className = 'room-status info';
            }
            
            socketClient.once('connected', () => {
                this.handleCheckRoom();
            });
            return;
        }

        if (statusEl) {
            statusEl.textContent = t('Checking room...');
            statusEl.className = 'room-status info';
        }

        console.log('🔍 Checking room:', roomCode);
        socketClient.checkRoom(roomCode);
    }

    /**
     * Handle refresh rooms list
     */
    handleRefreshRooms() {
        socketClient.getRooms();
    }

    /**
     * Generate room code
     */
    generateRoomCode() {
        const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
        let code = '';
        for (let i = 0; i < 6; i++) {
            code += chars.charAt(Math.floor(Math.random() * chars.length));
        }
        return code;
    }

    /**
     * Handle start game
     */
    handleStartGame() {
        socketClient.startGame(gameState.roomCode);
    }

    /**
     * Handle copy room code
     */
    handleCopyRoomCode() {
        const roomCode = gameState.roomCode;
        if (navigator.clipboard) {
            navigator.clipboard.writeText(roomCode).then(() => {
                uiManager.toast(t('Room code copied'));
            });
        } else {
            // Fallback for older browsers
            const input = document.createElement('input');
            input.value = roomCode;
            document.body.appendChild(input);
            input.select();
            document.execCommand('copy');
            document.body.removeChild(input);
            uiManager.toast(t('Room code copied'));
        }
    }

    /**
     * Handle send chat message
     */
    handleSendChat(chatType) {
        const inputId = chatType === 'mafia' ? 'mafia-chat-input' : 'public-chat-input';
        const input = document.getElementById(inputId);
        const message = input?.value.trim();

        if (!message) return;

        socketClient.sendChatMessage(gameState.roomCode, message, chatType);
        input.value = '';
    }

    /**
     * Switch chat tab
     */
    switchChatTab(tab) {
        const publicTab = document.getElementById('public-chat-tab');
        const mafiaTab = document.getElementById('mafia-chat-tab');
        const publicChat = document.getElementById('public-chat');
        const mafiaChat = document.getElementById('mafia-chat');

        if (tab === 'public') {
            publicTab?.classList.add('active');
            mafiaTab?.classList.remove('active');
            publicChat?.classList.add('active');
            mafiaChat?.classList.remove('active');
            publicTab?.classList.remove('has-unread');
        } else {
            mafiaTab?.classList.remove('has-unread');
            mafiaTab?.classList.add('active');
            publicTab?.classList.remove('active');
            mafiaChat?.classList.add('active');
            publicChat?.classList.remove('active');
        }
    }

    /**
     * Handle refresh players list
     */
    handleRefreshPlayers() {
        const roomCode = gameState.roomCode;
        if (roomCode) {
            console.log('🔄 Manually refreshing players list...');
            socketClient.requestRoomState(roomCode);
        } else {
            console.warn('⚠️ No room code available for refresh');
        }
    }

    /**
     * Handle Submit Vote — send current selection (or skip if none) and end vote for this player
     */
    handleSubmitVote() {
        if (gameState.phase !== 'day') return;
        if (!gameState.canPerformAction()) return;
        if (!gameState.roomCode) {
            console.warn('Submit Vote: no room code');
            return;
        }
        const targetId = gameState.selectedTarget !== undefined && gameState.selectedTarget !== null
            ? gameState.selectedTarget
            : null;
        uiManager.handleVote(targetId);
    }

    /**
     * Handle vote dialog confirm — submit the selected vote
     */
    handleVoteDialogConfirm() {
        if (gameState.phase !== 'day') return;
        if (!gameState.canPerformAction()) return;
        if (!gameState.roomCode) {
            console.warn('Vote Dialog Confirm: no room code');
            return;
        }

        // Get target from dialog selection
        const targetId = gameState.selectedVoteTarget || null;
        
        console.log(`📤 Submitting vote for player:`, targetId);
        
        // Send vote to server
        socketClient.sendVote(gameState.roomCode, targetId);
        
        // Mark as submitted
        gameState.markActionSubmitted();
        
        // Hide dialog
        uiManager.hideVotingDialog();
        
        // Show waiting message
        const alivePlayers = gameState.players.filter(p => p.isAlive).length;
        const aliveVoted = Object.values(gameState.dayHasVoted || {}).filter(v => v).length;
        const remaining = alivePlayers - aliveVoted - 1;
        
        if (remaining > 0) {
            uiManager.showVotingWaitingStatus(remaining);
        }
    }

    /**
     * Handle vote dialog skip — skip voting
     */
    handleVoteDialogSkip() {
        if (gameState.phase !== 'day') return;
        if (!gameState.canPerformAction()) return;
        if (!gameState.roomCode) {
            console.warn('Vote Dialog Skip: no room code');
            return;
        }

        console.log(`📤 Skipping vote`);
        
        // Send null (skip vote) to server
        socketClient.sendVote(gameState.roomCode, null);
        
        // Mark as submitted
        gameState.markActionSubmitted();
        
        // Hide dialog
        uiManager.hideVotingDialog();
        
        // Show waiting message
        const alivePlayers = gameState.players.filter(p => p.isAlive).length;
        const aliveVoted = Object.values(gameState.dayHasVoted || {}).filter(v => v).length;
        const remaining = alivePlayers - aliveVoted - 1;
        
        if (remaining > 0) {
            uiManager.showVotingWaitingStatus(remaining);
        }
    }

    /**
     * Handle voting dialog confirm button
     */
    handleVoteDialogConfirm() {
        if (gameState.phase !== 'day') return;
        if (!gameState.canPerformAction()) return;
        if (!gameState.roomCode) {
            console.warn('Vote dialog confirm: no room code');
            return;
        }

        const targetId = gameState.selectedVoteTarget !== undefined && gameState.selectedVoteTarget !== null
            ? gameState.selectedVoteTarget
            : null;

        if (!targetId) {
            uiManager.toast(t('Choose a player first'), 'error');
            return;
        }

        // Send vote to server
        socketClient.sendVote(gameState.roomCode, targetId);
        gameState.markActionSubmitted();

        // Get count of players still needing to vote
        const alive = gameState.players.filter(p => p.isAlive && p.id !== gameState.playerId);
        uiManager.showVoteSubmittedStatus(alive.length);
        uiManager.updateActionPanel();
        uiManager.renderPlayerCards(gameState.players, gameState.playerId);
        setTimeout(() => uiManager.hideVotingDialog(), 900);
        
        console.log(`✅ Vote submitted for: ${gameState.players.find(p => p.id === targetId)?.name || 'Unknown'}`);
    }

    /**
     * Handle voting dialog skip button
     */
    handleVoteDialogSkip() {
        if (gameState.phase !== 'day') return;
        if (!gameState.canPerformAction()) return;
        if (!gameState.roomCode) {
            console.warn('Vote dialog skip: no room code');
            return;
        }

        // Send skip vote (null) to server
        socketClient.sendVote(gameState.roomCode, null);
        gameState.markActionSubmitted();

        // Get count of players still needing to vote
        const alive = gameState.players.filter(p => p.isAlive && p.id !== gameState.playerId);
        uiManager.showVoteSubmittedStatus(alive.length);
        uiManager.updateActionPanel();
        uiManager.renderPlayerCards(gameState.players, gameState.playerId);
        setTimeout(() => uiManager.hideVotingDialog(), 900);
        
        console.log(`✅ Vote skipped`);
    }

    /**
     * Finish night early (when all roles have acted)
     */
    handleFinishNight() {
        if (gameState.phase !== 'night' || !gameState.roomCode) return;
        socketClient.sendFinishNight(gameState.roomCode);
    }

    /**
     * Handle leave room (lobby or game) — notify server and return to main page
     */
    handleLeaveRoom() {
        const roomCode = gameState.roomCode;
        if (roomCode) {
            socketClient.leaveRoom(roomCode);
        }
        this.returnToMainPage();
    }

    /**
     * Handle play again
     */
    handlePlayAgain() {
        socketClient.send('rematch', { roomCode: gameState.roomCode });
    }

    handleReturnToLobby() {
        socketClient.send('play-again', { roomCode: gameState.roomCode });
    }

    /**
     * Room no longer exists (deleted or closed). Notify player and return to main page.
     * @param {{ message?: string, roomCode?: string }} data - From room-deleted or room-state error
     */
    handleRoomDeleted(data) {
        const message = i18n.server(data?.message) || t('This room no longer exists or was closed.');
        this.returnToMainPage();
        uiManager.toast(message, 'error', 5000);
    }

    /**
     * Forget the finished game but stay in the room
     */
    resetRound() {
        gameState.setRole(null, null, []);
        gameState.updatePhase('lobby', 0, 0);
        gameState.players = [];
        gameState.investigationResults = {};
        uiManager.resetGameView();
    }

    /**
     * Clear state and show landing (main) page.
     */
    returnToMainPage() {
        videoCall.leave();
        gameState.roomCode = null;
        gameState.playerName = null;
        gameState.rejoinToken = null;
        this.resetRound();

        try {
            sessionStorage.removeItem('mafia_roomCode');
            sessionStorage.removeItem('mafia_playerName');
            sessionStorage.removeItem('mafia_rejoinToken');
            localStorage.removeItem('mafia_roomCode');
            localStorage.removeItem('mafia_playerName');
        } catch (e) { /* ignore */ }

        const roomInput = document.getElementById('room-code-input');
        const nameInput = document.getElementById('player-name-input');
        if (roomInput) roomInput.value = '';
        if (nameInput) nameInput.value = '';

        uiManager.showScreen('landing');
    }

    /**
     * Check if current player is room creator
     */
    isRoomCreator() {
        return this.isCreator;
    }
}

// Suppress browser extension async errors (not our code)
window.addEventListener('unhandledrejection', (event) => {
    // Check if it's the common browser extension error
    if (event.reason && event.reason.message && 
        event.reason.message.includes('message channel closed')) {
        event.preventDefault();
        console.log('ℹ️ Suppressed browser extension error');
        return;
    }
});

// Initialize app when DOM is ready
document.addEventListener('DOMContentLoaded', () => {
    const app = new App();

    // Pre-fill room code and player name from last session (localStorage) so user doesn't have to re-type
    try {
        const savedRoom = localStorage.getItem('mafia_roomCode');
        const savedName = localStorage.getItem('mafia_playerName');
        const roomInput = document.getElementById('room-code-input');
        const nameInput = document.getElementById('player-name-input');
        if (roomInput && savedRoom) roomInput.value = savedRoom;
        if (nameInput && savedName) nameInput.value = savedName;
    } catch (e) { /* ignore */ }

    // Connect to server FIRST
    const ws = socketClient.connect();

    if (ws) {
        // Wait for connection, then set up listeners and try auto-rejoin
        socketClient.once('connected', () => {
            console.log('✅ WebSocket connected, setting up listeners...');
            setTimeout(() => {
                socketClient.getRooms();
                // If we have a saved room in session (e.g. after refresh), rejoin automatically
                try {
                    const savedRoom = sessionStorage.getItem('mafia_roomCode');
                    const savedName = sessionStorage.getItem('mafia_playerName');
                    const token = sessionStorage.getItem('mafia_rejoinToken');
                    if (savedRoom && savedName && token) {
                        app.tryRejoinFromStorage(savedRoom, savedName, token);
                    }
                } catch (e) { /* ignore */ }
            }, 100);
        });
    } else {
        console.error('Failed to initialize WebSocket connection');
    }
});
