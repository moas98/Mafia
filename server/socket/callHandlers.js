/**
 * Video call for the Node server. Follows the same protocol as the Worker (src/index.js):
 * media goes directly between browsers, and only pairs that cannot reach each other have
 * their pictures and sound passed on here.
 */
const { v4: uuidv4 } = require('uuid');

const MAX_SIGNAL_CHARS = 30000;
const MAX_FRAME_CHARS = 60000;
const FRAME_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

class CallHandlers {
  constructor(sockets) {
    this.sockets = sockets;
  }

  sendTo(playerId, event, data) {
    const ws = this.sockets.findSocketById(playerId);
    if (ws) this.sockets.send(ws, event, data);
  }

  sendState(game) {
    this.sockets.broadcastToRoom(game.roomCode, 'call-state', {
      members: game.players.filter(p => p.call).map(p => ({ id: p.id, name: p.name, ...p.call }))
    });
  }

  leave(game, player) {
    if (!game || !player?.call) return;
    player.call = null;
    player.viewers = null;
    this.sendState(game);
  }

  end(game) {
    if (!game.players.some(p => p.call)) return;
    game.players.forEach(p => { p.call = null; p.viewers = null; });
    this.sendState(game);
  }

  /** Same rules as the public chat, so a face or voice never gives the night away */
  maySpeak(game, player) {
    if (game.phase !== 'night' && game.phase !== 'day') return true;
    if (!player.isAlive && !game.settings.deadChat) return false;
    return game.phase === 'day' || !!game.settings.nightChat;
  }

  relayFrame(game, player, { kind, data }) {
    if (!['video', 'audio'].includes(kind) || typeof data !== 'string') return;
    if (data.length > MAX_FRAME_CHARS || !FRAME_PATTERN.test(data)) return;
    const second = Math.floor(Date.now() / 1000);
    if (player.frameSecond !== second) Object.assign(player, { frameSecond: second, frameCount: 0 });
    if (++player.frameCount > 25 || !this.maySpeak(game, player)) return;

    for (const [id, viewer] of player.viewers) {
      const target = game.players.find(p => p.id === id);
      if (target?.call?.callId !== viewer.callId) {
        player.viewers.delete(id);
        continue;
      }
      // This viewer's connection is behind: skip pictures, keep the sound
      if (kind === 'video' && viewer.sent - viewer.got > 30) continue;
      viewer.sent++;
      this.sendTo(id, 'call-frame', { from: player.id, fromCall: player.call.callId, kind, data });
    }
    if (!player.viewers.size) this.sendTo(player.id, 'call-relay', { on: false });
  }

  handle(ws, socketId, event, data) {
    const game = this.sockets.gameManager.getRoom(data.roomCode);
    const player = game?.players.find(p => p.id === socketId);
    if (!player) return;
    if (event === 'call-leave') return this.leave(game, player);
    if (game.settings.video === false) {
      return this.sockets.send(ws, 'error', { message: 'The host turned off the video call' });
    }
    if (event === 'call-join') {
      // A new id per join, so others can tell a fresh connection from the old one
      player.call = { callId: uuidv4(), mic: data.mic === true, cam: data.cam === true };
      player.viewers = new Map();
      return this.sendState(game);
    }
    if (!player.call) return;

    const target = game.players.find(p => p !== player && p.id === data.to && p.call);
    const current = target?.call.callId === data.toCall ? target : null;
    switch (event) {
      case 'call-media':
        player.call.mic = data.mic === true;
        player.call.cam = data.cam === true;
        this.sendState(game);
        break;
      case 'call-signal':
        if (!current || typeof data.signal !== 'string' || data.signal.length > MAX_SIGNAL_CHARS) return;
        this.sendTo(current.id, 'call-signal', { from: player.id, fromCall: player.call.callId, signal: data.signal });
        break;
      case 'call-relay':
        if (!current) return;
        if (data.on === true) current.viewers.set(player.id, { callId: player.call.callId, sent: 0, got: 0 });
        else current.viewers.delete(player.id);
        this.sendTo(current.id, 'call-relay', { on: current.viewers.size > 0 });
        break;
      case 'call-got': {
        const viewer = target?.viewers.get(player.id);
        if (viewer && Number.isFinite(data.count)) viewer.got = data.count;
        break;
      }
      case 'call-frame':
        this.relayFrame(game, player, data);
        break;
    }
  }
}

module.exports = CallHandlers;
