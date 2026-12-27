import { DurableObject } from "cloudflare:workers";

// About 30 seconds of speech, base64 encoded, with headroom
const MAX_AUDIO_CHARS = 700000;
const AUDIO_PATTERN = /^data:audio\/(mp4|webm|ogg|aac|mpeg|wav|3gpp|x-m4a)(;[^;,]+)*;base64,[A-Za-z0-9+/]+={0,2}$/;
// Connection details for one video link; far above what browsers produce
const MAX_SIGNAL_CHARS = 30000;
// One small picture or a fraction of a second of sound, base64 encoded
const MAX_FRAME_CHARS = 60000;
const FRAME_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
const DISCONNECT_GRACE_MS = 30000;
import {
  DEFAULT_SETTINGS, MIN_PLAYERS, ROLE_NAMES, checkSettings, roleCounts, sanitizeSettings
} from "../public/js/rules.js";

function randomId() {
  return crypto.randomUUID();
}

function assignRoles(settings, count) {
  const roles = Object.entries(roleCounts(settings, count)).flatMap(([role, amount]) => Array(amount).fill(role));
  for (let i = roles.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [roles[i], roles[j]] = [roles[j], roles[i]];
  }
  return roles;
}

function getRoleImage(role) {
  const imageMap = {
    citizen: "/images/citizen.jpg",
    mafia: "/images/mafia.jpg",
    detective: "/images/officer.jpg",
    doctor: "/images/doctor.jpg"
  };
  return imageMap[role] || "/images/citizen.jpg";
}

function checkWinCondition(players) {
  const alivePlayers = players.filter((p) => p.isAlive);
  if (alivePlayers.length === 0) {
    return { winner: "draw", reason: "All players have been eliminated." };
  }
  const aliveMafia = alivePlayers.filter((p) => p.role === "mafia");
  const aliveCitizens = alivePlayers.filter(
    (p) => p.role === "citizen" || p.role === "detective" || p.role === "doctor"
  );

  if (aliveMafia.length >= aliveCitizens.length && aliveCitizens.length > 0) {
    return {
      winner: "mafia",
      reason: "Mafia outnumber the citizens!"
    };
  }

  if (aliveMafia.length === 0 && aliveCitizens.length > 0) {
    return {
      winner: "citizens",
      reason: "All Mafia members have been eliminated!"
    };
  }

  return null;
}

export class MafiaRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.rooms = new Map();
    this.sockets = new Map();
    this.disconnectTimers = new Map();
  }

  send(ws, event, data = {}) {
    if (ws.readyState === 1) ws.send(JSON.stringify({ event, data }));
  }

  broadcast(roomCode, event, data = {}) {
    for (const [ws, metadata] of this.sockets) {
      if (metadata.roomCode === roomCode) this.send(ws, event, data);
    }
  }

  roomPlayers(room) {
    const voteCounts = {};
    if (room.votes) {
      for (const targetId of Object.values(room.votes)) {
        if (targetId) voteCounts[targetId] = (voteCounts[targetId] || 0) + 1;
      }
    }
    return room.players.map((player) => ({
      id: player.id,
      name: player.name,
      role: room.phase === "ended" || (room.settings.revealRoles && !player.isAlive) ? player.role : null,
      isAlive: player.isAlive,
      disconnected: player.disconnected,
      votes: voteCounts[player.id] || 0
    }));
  }

  getVoteBreakdown(room) {
    if (!room.votes || room.settings.hiddenVotes) return [];
    const breakdown = [];
    for (const [voterId, targetId] of Object.entries(room.votes)) {
      if (!targetId) continue;
      const voter = room.players.find((p) => p.id === voterId);
      const target = room.players.find((p) => p.id === targetId);
      if (voter && target) {
        breakdown.push({
          voterId: voter.id,
          voterName: voter.name,
          targetId: target.id,
          targetName: target.name
        });
      }
    }
    return breakdown;
  }

  // Offline players do not count, or a room could never reach the total
  getSkipState(room) {
    const present = room.players.filter((p) => p.isAlive && !p.disconnected);
    return {
      mode: room.settings.skipRound,
      voters: present.filter((p) => room.skipVotes.has(p.id)).map((p) => p.id),
      needed: Math.floor(present.length / 2) + 1
    };
  }

  // Video call: media goes directly between browsers. The server keeps the list of who
  // is in the call and passes connection details between two members. Only when two
  // browsers cannot reach each other does it carry their pictures and sound (relayFrame).
  sendCallState(room) {
    this.broadcast(room.code, "call-state", {
      members: room.players.filter((p) => p.call).map((p) => ({ id: p.id, name: p.name, ...p.call }))
    });
  }

  leaveCall(room, player) {
    if (!player?.call) return;
    player.call = null;
    player.viewers = null;
    this.sendCallState(room);
  }

  // Same rules as the public chat, enforced here so a modified page cannot get around them
  maySpeak(room, player) {
    if (room.phase !== "night" && room.phase !== "day") return true;
    if (!player.isAlive && !room.settings.deadChat) return false;
    return room.phase === "day" || room.settings.nightChat;
  }

  // Pass one picture or piece of sound to the members who cannot connect directly
  relayFrame(room, player, data) {
    if (!["video", "audio"].includes(data.kind) || typeof data.data !== "string") return;
    if (data.data.length > MAX_FRAME_CHARS || !FRAME_PATTERN.test(data.data)) return;
    const second = Math.floor(Date.now() / 1000);
    if (player.frameSecond !== second) Object.assign(player, { frameSecond: second, frameCount: 0 });
    if (++player.frameCount > 25 || !this.maySpeak(room, player)) return;

    for (const [id, viewer] of player.viewers || []) {
      const target = room.players.find((p) => p.id === id);
      if (target?.call?.callId !== viewer.callId) {
        player.viewers.delete(id);
        continue;
      }
      // This viewer's connection is behind: skip pictures, keep the sound
      if (data.kind === "video" && viewer.sent - viewer.got > 30) continue;
      viewer.sent++;
      this.sendToPlayer(id, "call-frame", { from: player.id, fromCall: player.call.callId, kind: data.kind, data: data.data });
    }
    if (!player.viewers?.size) this.sendToPlayer(player.id, "call-relay", { on: false });
  }

  callEvent(ws, socketId, eventName, data) {
    const room = this.rooms.get(data.roomCode);
    const player = room?.players.find((p) => p.id === socketId);
    if (!player) return;
    if (eventName === "call-leave") return this.leaveCall(room, player);
    if (!room.settings.video) return this.send(ws, "error", { message: "The host turned off the video call" });

    if (eventName === "call-join") {
      // A new id per join, so others can tell a fresh connection from the old one
      player.call = { callId: randomId(), mic: data.mic === true, cam: data.cam === true };
      player.viewers = new Map();
      this.sendCallState(room);
    } else if (eventName === "call-media" && player.call) {
      player.call.mic = data.mic === true;
      player.call.cam = data.cam === true;
      this.sendCallState(room);
    } else if (eventName === "call-signal" && player.call) {
      const target = room.players.find((p) => p.id === data.to && p.call?.callId === data.toCall);
      if (!target || target === player || typeof data.signal !== "string" || data.signal.length > MAX_SIGNAL_CHARS) return;
      this.sendToPlayer(target.id, "call-signal", { from: player.id, fromCall: player.call.callId, signal: data.signal });
    } else if (eventName === "call-relay" && player.call) {
      const target = room.players.find((p) => p.id === data.to && p.call?.callId === data.toCall);
      if (!target || target === player) return;
      if (data.on === true) target.viewers.set(player.id, { callId: player.call.callId, sent: 0, got: 0 });
      else target.viewers.delete(player.id);
      this.sendToPlayer(target.id, "call-relay", { on: target.viewers.size > 0 });
    } else if (eventName === "call-got" && player.call) {
      const viewer = room.players.find((p) => p.id === data.to)?.viewers?.get(player.id);
      if (viewer && Number.isFinite(data.count)) viewer.got = data.count;
    } else if (eventName === "call-frame" && player.call) {
      this.relayFrame(room, player, data);
    }
  }

  buildRoomState(room, socketId) {
    const isCreator = room.players[0]?.id === socketId;
    return {
      roomCode: room.code,
      players: this.roomPlayers(room),
      banned: isCreator ? (room.banned || []).map(({ id, name }) => ({ id, name })) : [],
      isCreator,
      settings: room.settings,
      phase: room.phase,
      round: room.round,
      nightNumber: room.nightNumber,
      timeRemaining: room.timeRemaining || 0,
      noTimer: !!room.settings.noTimer,
      skipRound: this.getSkipState(room),
      voteBreakdown: this.getVoteBreakdown(room),
      investigationResults: room.investigationResults?.[socketId] || {}
    };
  }

  broadcastRoomState(roomCode) {
    const room = this.rooms.get(roomCode);
    if (!room) return;
    for (const [ws, metadata] of this.sockets) {
      if (metadata.roomCode === roomCode) {
        this.send(ws, "room-state", this.buildRoomState(room, metadata.socketId));
      }
    }
  }

  promoteConnectedHost(room) {
    const hostIndex = room.players.findIndex((player) => !player.disconnected);
    if (hostIndex > 0) room.players.unshift(...room.players.splice(hostIndex, 1));
  }

  broadcastRoomMembership(room) {
    const host = room.players[0];
    this.broadcast(room.code, "room-membership-updated", {
      roomCode: room.code,
      hostId: host && !host.disconnected ? host.id : null,
      players: this.roomPlayers(room)
    });
  }

  clearDisconnectTimer(player) {
    const timer = this.disconnectTimers.get(player.token);
    if (timer) clearTimeout(timer);
    this.disconnectTimers.delete(player.token);
  }

  scheduleDisconnectExpiry(room, player) {
    this.clearDisconnectTimer(player);
    const timer = setTimeout(() => {
      if (this.disconnectTimers.get(player.token) !== timer) return;
      this.disconnectTimers.delete(player.token);
      if (this.rooms.get(room.code) !== room || !player.disconnected) return;

      room.players = room.players.filter((member) => member !== player);
      if (!room.players.length) {
        this.clearRoomTimer(room);
        this.rooms.delete(room.code);
        this.broadcastRooms();
        return;
      }

      this.promoteConnectedHost(room);
      this.broadcastRoomMembership(room);
      this.broadcastRoomState(room.code);
      this.sendCallState(room);
      this.finishIfReady(room);
      this.broadcastRooms();
    }, DISCONNECT_GRACE_MS);
    this.disconnectTimers.set(player.token, timer);
  }

  clearRoomTimer(room) {
    if (room && room.timer) {
      clearInterval(room.timer);
      room.timer = null;
    }
  }

  startPhaseTimer(roomCode) {
    const room = this.rooms.get(roomCode);
    if (!room) return;
    this.clearRoomTimer(room);

    room.timer = setInterval(() => {
      const currentRoom = this.rooms.get(roomCode);
      if (!currentRoom || (currentRoom.phase !== "night" && currentRoom.phase !== "day")) {
        this.clearRoomTimer(currentRoom || room);
        return;
      }

      currentRoom.timeRemaining = Math.max(0, (currentRoom.timeRemaining || 0) - 1);
      this.broadcast(roomCode, "phase-update", {
        phase: currentRoom.phase,
        round: currentRoom.round,
        nightNumber: currentRoom.nightNumber,
        nightRole: currentRoom.nightRole || null,
        timeRemaining: currentRoom.timeRemaining
      });

      if (currentRoom.timeRemaining <= 0) {
        this.clearRoomTimer(currentRoom);
        if (currentRoom.phase === "night") {
          if (currentRoom.settings.sequentialNight && currentRoom.nightRole) this.advanceNightRole(currentRoom);
          else this.finishNight(roomCode);
        } else if (currentRoom.phase === "day") {
          this.finishDay(roomCode);
        }
      }
    }, 1000);
  }

  broadcastOnlineCount() {
    for (const ws of this.sockets.keys()) this.send(ws, "online-count-update", { onlineCount: this.sockets.size });
  }

  broadcastRooms() {
    const rooms = [...this.rooms.entries()].filter(([, room]) => !room.settings.isPrivate).map(([roomCode, room]) => ({
      roomCode,
      phase: room.phase,
      playerCount: room.players.length,
      maxPlayers: room.settings.maxPlayers || null,
      canJoin: room.phase === "lobby" && (!room.settings.maxPlayers || room.players.length < room.settings.maxPlayers)
    }));
    for (const ws of this.sockets.keys()) this.send(ws, "rooms-list", { rooms });
  }

  async fetch(request) {
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("Expected a WebSocket upgrade", { status: 426 });
    }
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    const socketId = randomId();
    this.sockets.set(server, { socketId, roomCode: null });
    server.accept();
    this.broadcastOnlineCount();

    this.send(server, "connected", {
      message: "Connected to Mafia server",
      socketId,
      onlineCount: this.sockets.size
    });
    this.broadcastRooms();

    server.addEventListener("message", (event) => {
      const raw = typeof event.data === "string" ? event.data : String(event.data);
      const index = raw.indexOf("@@@");
      const eventName = (index >= 0 ? raw.slice(0, index) : raw).trim();
      let data = {};
      if (index >= 0) {
        try { data = JSON.parse(raw.slice(index + 3)) || {}; } catch {}
      }
      // Read the id each time: rejoining gives this socket its earlier player id
      this.handleMessage(server, this.sockets.get(server)?.socketId || socketId, eventName, data);
    });
    server.addEventListener("close", () => {
      this.handleDisconnect(server, this.sockets.get(server)?.socketId || socketId);
    });

    return new Response(null, { status: 101, webSocket: client });
  }

  handleDisconnect(ws, socketId) {
    const metadata = this.sockets.get(ws);
    const roomCode = metadata?.roomCode;
    this.sockets.delete(ws);
    this.broadcastOnlineCount();
    if (roomCode) {
      const room = this.rooms.get(roomCode);
      if (room) {
        const player = room.players.find((item) => item.id === socketId);
        if (player) {
          player.disconnected = true;
          this.scheduleDisconnectExpiry(room, player);
          this.broadcastRoomMembership(room);
        }
        this.leaveCall(room, player);
        this.broadcastRoomState(roomCode);
        // Without a timer nothing else would move the game on; allow a moment to reconnect
        setTimeout(() => this.finishIfReady(room), 20000);
        if (room.players.every((item) => item.disconnected)) this.removeRoomIfAbandoned(room);
      }
    }
  }

  // Everyone dropped: allow two minutes to come back, then free the room
  removeRoomIfAbandoned(room) {
    setTimeout(() => {
      if (this.rooms.get(room.code) !== room || !room.players.every((item) => item.disconnected)) return;
      this.clearRoomTimer(room);
      this.rooms.delete(room.code);
      this.broadcastRooms();
    }, 120000);
  }

  // The token is only ever sent to its owner; player ids are visible to the whole room
  rejoinRoom(ws, data) {
    const code = String(data.roomCode || "").trim().toUpperCase();
    const room = this.rooms.get(code);
    const player = data.token ? room?.players.find((item) => item.token === data.token) : null;
    if (!player) {
      return this.send(ws, "room-deleted", { roomCode: code, message: "That game is no longer available." });
    }
    for (const [client, metadata] of this.sockets) {
      if (client !== ws && metadata.socketId === player.id) metadata.roomCode = null;
    }
    const metadata = this.sockets.get(ws);
    metadata.socketId = player.id;
    metadata.roomCode = code;
    this.clearDisconnectTimer(player);
    player.disconnected = false;

    const started = room.phase !== "lobby";
    this.send(ws, "rejoined", {
      roomCode: code,
      playerId: player.id,
      phase: room.phase,
      role: started ? player.role : null,
      roleImage: started ? getRoleImage(player.role) : null,
      mafiaTeammateIds: started && player.role === "mafia"
        ? room.players.filter((p) => p.role === "mafia" && p.id !== player.id).map((p) => p.id)
        : [],
      hasActed: room.phase === "day" ? player.id in room.votes : Boolean(room.nightActions[player.id]),
      nightCanFinish: room.phase === "night" && this.allRolesActed(room)
    });
    player.call = null;
    player.viewers = null;
    this.broadcastRoomMembership(room);
    this.broadcastRoomState(code);
    this.sendCallState(room);
    if (room.phase === "ended" && room.result) {
      this.send(ws, "game-ended", { ...room.result, players: this.roomPlayers(room) });
    }
  }

  // Living players the round waits for. With no timer, nobody waits for someone who is offline
  activePlayers(room) {
    return room.players.filter((p) => p.isAlive && !(room.settings.noTimer && p.disconnected));
  }

  allRolesActed(room) {
    const actors = this.activePlayers(room).filter((p) => p.role !== "citizen");
    return actors.length > 0 && actors.every((p) => Boolean(room.nightActions[p.id]));
  }

  // The mafia still need to agree, so a night without a timer stays open for them
  mafiaSplit(room) {
    const targets = room.players.filter((p) => p.role === "mafia" && p.isAlive).map((p) => room.nightActions[p.id]).filter(Boolean);
    return room.settings.killRule === "unanimous" && new Set(targets).size > 1;
  }

  // End the round once everyone it waits for is done
  finishIfReady(room) {
    if (this.rooms.get(room.code) !== room) return;
    const { round, phase } = room;
    const current = () => this.rooms.get(room.code) === room && room.round === round && room.phase === phase;

    if (phase === "day") {
      const voters = this.activePlayers(room);
      if (!voters.length || !voters.every((p) => p.id in room.votes)) return;
      this.clearRoomTimer(room);
      setTimeout(() => { if (current()) this.finishDay(room.code); }, 1500);
    } else if (phase === "night" && room.settings.noTimer) {
      const ready = () => this.allRolesActed(room) && !this.mafiaSplit(room);
      if (ready()) setTimeout(() => { if (current() && ready()) this.finishNight(room.code); }, 2500);
    }
  }

  handleMessage(ws, socketId, eventName, data) {
    switch (eventName) {
      case "create-room": this.createRoom(ws, socketId, data); break;
      case "join-room": this.joinRoom(ws, socketId, data); break;
      case "rejoin-room": this.rejoinRoom(ws, data); break;
      case "get-rooms": this.broadcastRooms(); break;
      case "check-room": this.checkRoom(ws, data.roomCode); break;
      case "leave-room": this.leaveRoom(ws, socketId, data.roomCode); break;
      case "kick-player": this.kickPlayer(ws, socketId, data); break;
      case "ban-player": this.banPlayer(ws, socketId, data); break;
      case "unban-player": this.unbanPlayer(ws, socketId, data); break;
      case "chat-message": this.chatMessage(ws, socketId, data); break;
      case "update-settings": this.updateSettings(ws, socketId, data); break;
      case "play-again": this.playAgain(ws, socketId, data.roomCode); break;
      case "rematch": this.rematch(ws, socketId, data.roomCode); break;
      case "start-game": this.startGame(ws, socketId, data.roomCode); break;
      case "night-action": this.nightAction(ws, socketId, data); break;
      case "finish-night": {
        const room = this.rooms.get(data.roomCode);
        if (room?.players.some((p) => p.id === socketId) && this.allRolesActed(room)) this.finishNight(data.roomCode);
        break;
      }
      case "vote": this.vote(ws, socketId, data); break;
      case "skip-round": this.skipRound(ws, socketId, data); break;
      case "call-join":
      case "call-leave":
      case "call-media":
      case "call-relay":
      case "call-got":
      case "call-frame":
      case "call-signal": this.callEvent(ws, socketId, eventName, data); break;
      case "request-room-state": this.requestRoomState(ws, socketId, data.roomCode); break;
      default: this.send(ws, "error", { message: `Unknown event: ${eventName}` });
    }
  }

  createRoom(ws, socketId, data) {
    const code = String(data.roomCode || "").trim().toUpperCase();
    const name = String(data.playerName || "").trim();
    if (!code || !name) return this.send(ws, "error", { message: "Room code and player name required" });
    if (this.rooms.has(code)) return this.send(ws, "error", { message: "Room code already exists" });
    const room = {
      code,
      phase: "lobby",
      round: 0,
      nightNumber: 0,
      timeRemaining: 0,
      timer: null,
      players: [{ id: socketId, token: randomId(), clientId: String(data.clientId || "").slice(0, 80) || null, name, role: null, isAlive: true, disconnected: false }],
      banned: [],
      nightActions: {},
      votes: {},
      skipVotes: new Set(),
      investigationResults: {},
      settings: { ...DEFAULT_SETTINGS, isPrivate: data.isPrivate === true }
    };
    this.rooms.set(code, room);
    this.sockets.get(ws).roomCode = code;
    this.send(ws, "room-joined", { isCreator: true, roomCode: code, rejoinToken: room.players[0].token, settings: room.settings, players: this.roomPlayers(room) });
    this.broadcast(code, "player-joined", { playerId: socketId, playerName: name, players: this.roomPlayers(room) });
    this.broadcastRooms();
  }

  joinRoom(ws, socketId, data) {
    const code = String(data.roomCode || "").trim().toUpperCase();
    const name = String(data.playerName || "").trim();
    const clientId = String(data.clientId || "").slice(0, 80) || null;
    const room = this.rooms.get(code);
    if (!room) return this.send(ws, "error", { message: "No room with this code" });
    if (!name) return this.send(ws, "error", { message: "Player name is required" });
    const nameKey = name.toLowerCase();
    if ((room.banned || []).some((b) => (clientId && b.clientId === clientId) || b.key === nameKey)) {
      return this.send(ws, "error", { message: "You are banned from this room" });
    }
    if (room.phase !== "lobby") return this.send(ws, "error", { message: "Could not join room. Game may have already started." });
    if (room.settings.maxPlayers && room.players.length >= room.settings.maxPlayers) {
      return this.send(ws, "error", { message: "Room is full" });
    }
    if (room.players.some((p) => p.name.trim().toLowerCase() === nameKey)) {
      return this.send(ws, "error", { message: "That name is already taken in this room. Choose another name." });
    }
    const token = randomId();
    room.players.push({ id: socketId, token, clientId, name, role: null, isAlive: true, disconnected: false });
    this.sockets.get(ws).roomCode = code;
    this.send(ws, "room-joined", { isCreator: false, roomCode: code, rejoinToken: token, settings: room.settings, players: this.roomPlayers(room) });
    this.sendCallState(room);
    this.broadcast(code, "player-joined", { playerId: socketId, playerName: name, players: this.roomPlayers(room) });
    this.broadcastRooms();
  }

  checkRoom(ws, roomCode) {
    const code = String(roomCode || "").trim().toUpperCase();
    const room = this.rooms.get(code);
    this.send(ws, "room-status", room
      ? {
        exists: true,
        roomCode: code,
        phase: room.phase,
        playerCount: room.players.length,
        canJoin: room.phase === "lobby" && (!room.settings.maxPlayers || room.players.length < room.settings.maxPlayers)
      }
      : { exists: false, roomCode: code, phase: null, playerCount: 0, canJoin: false });
  }

  leaveRoom(ws, socketId, roomCode) {
    if (!roomCode) return;
    const room = this.rooms.get(roomCode);
    if (!room) return;
    const leavingPlayer = room.players.find((player) => player.id === socketId);
    if (leavingPlayer) this.clearDisconnectTimer(leavingPlayer);
    room.players = room.players.filter((player) => player.id !== socketId);
    this.promoteConnectedHost(room);
    const meta = this.sockets.get(ws);
    if (meta) meta.roomCode = null;
    this.send(ws, "leave-room-confirmed", { roomCode });
    if (room.players.length === 0) {
      this.clearRoomTimer(room);
      this.rooms.delete(roomCode);
      for (const client of this.sockets.keys()) this.send(client, "room-deleted", { roomCode });
    } else {
      this.broadcastRoomMembership(room);
      this.broadcastRoomState(roomCode);
      this.sendCallState(room);
      this.finishIfReady(room);
    }
    this.broadcastRooms();
  }

  kickPlayer(ws, socketId, data) {
    const room = this.rooms.get(data.roomCode);
    if (!room) return;
    if (room.players[0]?.id !== socketId) {
      return this.send(ws, "error", { message: "Only room creator can kick players" });
    }
    const targetId = data.targetPlayerId;
    if (!targetId || targetId === socketId) return;
    const target = room.players.find((p) => p.id === targetId);
    if (!target) return;

    this.clearDisconnectTimer(target);
    room.players = room.players.filter((p) => p.id !== targetId);
    for (const [client, meta] of this.sockets) {
      if (meta.socketId === targetId) {
        meta.roomCode = null;
        this.send(client, "kicked", { roomCode: data.roomCode, message: "You were kicked from the room" });
      }
    }
    this.broadcast(data.roomCode, "player-kicked", {
      playerId: targetId,
      playerName: target.name,
      players: this.roomPlayers(room)
    });
    this.broadcastRoomState(data.roomCode);
    this.sendCallState(room);
    this.finishIfReady(room);
    this.broadcastRooms();
  }

  banPlayer(ws, socketId, data) {
    const room = this.rooms.get(data.roomCode);
    if (!room) return;
    if (room.players[0]?.id !== socketId) {
      return this.send(ws, "error", { message: "Only room creator can ban players" });
    }
    const targetId = data.targetPlayerId;
    if (!targetId || targetId === socketId) return;
    const target = room.players.find((p) => p.id === targetId);
    if (!target) return;

    this.clearDisconnectTimer(target);
    room.banned = room.banned || [];
    const key = target.name.trim().toLowerCase();
    if (!room.banned.some((b) => (target.clientId && b.clientId === target.clientId) || b.key === key)) {
      room.banned.push({ id: randomId(), name: target.name, key, clientId: target.clientId || null });
    }

    room.players = room.players.filter((p) => p.id !== targetId);
    for (const [client, meta] of this.sockets) {
      if (meta.socketId === targetId) {
        meta.roomCode = null;
        this.send(client, "kicked", { roomCode: data.roomCode, message: "You were banned from this room" });
      }
    }
    this.broadcast(data.roomCode, "player-kicked", {
      playerId: targetId,
      playerName: target.name,
      players: this.roomPlayers(room)
    });
    this.broadcastRoomState(data.roomCode);
    this.sendCallState(room);
    this.finishIfReady(room);
    this.broadcastRooms();
  }

  unbanPlayer(ws, socketId, data) {
    const room = this.rooms.get(data.roomCode);
    if (!room) return;
    if (room.players[0]?.id !== socketId) {
      return this.send(ws, "error", { message: "Only room creator can unban players" });
    }
    const banId = data.banId;
    if (!banId || !room.banned) return;
    room.banned = room.banned.filter((b) => b.id !== banId);
    this.broadcastRoomState(data.roomCode);
  }

  chatMessage(ws, socketId, data) {
    const room = this.rooms.get(data.roomCode);
    const player = room?.players.find((item) => item.id === socketId);
    if (!player) return;
    const chatType = data.chatType === "mafia" ? "mafia" : "public";
    const inGame = room.phase === "night" || room.phase === "day";
    if (inGame && !player.isAlive && !room.settings.deadChat) return;
    if (chatType === "mafia" && !(room.phase === "night" && player.isAlive)) return;
    if (chatType === "public" && room.phase === "night" && !room.settings.nightChat) return;
    const payload = {
      playerId: socketId,
      playerName: player.name,
      message: String(data.message || "").slice(0, 500),
      chatType
    };
    if (data.audio !== undefined) {
      if (!room.settings.voice) return;
      if (typeof data.audio !== "string" || data.audio.length > MAX_AUDIO_CHARS || !AUDIO_PATTERN.test(data.audio)) {
        return this.send(ws, "error", { message: "That voice message could not be sent" });
      }
      const now = Date.now();
      if (now - (player.lastVoiceAt || 0) < 2000) {
        return this.send(ws, "error", { message: "Wait a moment before sending another voice message" });
      }
      player.lastVoiceAt = now;
      payload.message = "";
      payload.audio = data.audio;
      payload.duration = Math.min(30, Math.max(1, Number(data.duration) || 1));
    } else if (!payload.message.trim()) return;

    if (chatType === "mafia") {
      if (player.role !== "mafia") return;
      for (const [client, metadata] of this.sockets) {
        if (metadata.roomCode === data.roomCode) {
          const recipient = room.players.find((p) => p.id === metadata.socketId);
          if (recipient && recipient.role === "mafia") {
            this.send(client, "chat-message", payload);
          }
        }
      }
    } else {
      this.broadcast(data.roomCode, "chat-message", payload);
    }
  }

  updateSettings(ws, socketId, data) {
    const room = this.rooms.get(data.roomCode);
    if (!room) return;
    if (room.players[0]?.id !== socketId) return this.send(ws, "error", { message: "Only the host can change settings" });
    if (room.phase !== "lobby") return this.send(ws, "error", { message: "Settings can only change in the waiting room" });
    const wasPrivate = room.settings.isPrivate;
    const oldMaxPlayers = room.settings.maxPlayers;
    room.settings = sanitizeSettings(data.settings);
    this.broadcast(data.roomCode, "settings-updated", { settings: room.settings });
    if (room.settings.isPrivate !== wasPrivate || room.settings.maxPlayers !== oldMaxPlayers) this.broadcastRooms();
    if (!room.settings.video && room.players.some((p) => p.call)) {
      room.players.forEach((p) => { p.call = null; p.viewers = null; });
      this.sendCallState(room);
    }
  }

  // Same room, same players, same settings: back to the lobby
  playAgain(ws, socketId, roomCode) {
    const room = this.rooms.get(roomCode);
    if (!room) return this.send(ws, "room-deleted", { roomCode });
    if (room.phase !== "ended") return;
    if (room.players[0]?.id !== socketId) return this.send(ws, "error", { message: "Only the host can start another game" });
    this.clearRoomTimer(room);
    room.players = room.players.filter((player) => !player.disconnected);
    room.players.forEach((player) => { player.role = null; player.isAlive = true; });
    Object.assign(room, {
      phase: "lobby", round: 0, nightNumber: 0, timeRemaining: 0,
      nightActions: {}, votes: {}, investigationResults: {}, result: null
    });
    this.broadcast(roomCode, "room-reset", { roomCode });
    this.broadcastRoomState(roomCode);
    this.broadcastRooms();
  }

  rematch(ws, socketId, roomCode) {
    const room = this.rooms.get(roomCode);
    if (!room) return this.send(ws, "room-deleted", { roomCode });
    if (room.phase !== "ended") return;
    if (room.players[0]?.id !== socketId) return this.send(ws, "error", { message: "Only the host can start a rematch" });

    const players = room.players.filter((player) => !player.disconnected);
    if (players.length < MIN_PLAYERS) {
      return this.send(ws, "error", { message: `At least ${MIN_PLAYERS} connected players are required to rematch` });
    }
    const { errors } = checkSettings(room.settings, players.length);
    if (errors.length) return this.send(ws, "error", { message: errors[0] });

    this.clearRoomTimer(room);
    room.players = players;
    room.players.forEach((player) => { player.role = null; player.isAlive = true; });
    Object.assign(room, {
      phase: "lobby", round: 0, nightNumber: 0, timeRemaining: 0,
      nightActions: {}, votes: {}, skipVotes: new Set(), investigationResults: {}, result: null
    });
    this.broadcast(roomCode, "room-reset", { roomCode, players: this.roomPlayers(room) });
    this.startGame(ws, socketId, roomCode);
  }

  startGame(ws, socketId, roomCode) {
    const room = this.rooms.get(roomCode);
    if (!room) return this.send(ws, "room-deleted", { roomCode });
    if (room.players[0]?.id !== socketId) return this.send(ws, "error", { message: "Only the host can start the game" });
    if (room.phase !== "lobby") return;
    if (room.players.length < MIN_PLAYERS) {
      return this.send(ws, "error", { message: `At least ${MIN_PLAYERS} players are required` });
    }
    const { errors } = checkSettings(room.settings, room.players.length);
    if (errors.length) return this.send(ws, "error", { message: errors[0] });

    const roles = assignRoles(room.settings, room.players.length);
    room.players.forEach((player, index) => {
      player.role = roles[index];
      player.isAlive = true;
    });
    room.round = 0;
    room.nightNumber = 0;
    room.investigationResults = {};

    this.broadcast(roomCode, "game-started", { players: this.roomPlayers(room) });
    for (const player of room.players) {
      const mafiaTeammateIds = player.role === "mafia"
        ? room.players.filter((p) => p.role === "mafia" && p.id !== player.id).map((p) => p.id)
        : [];
      this.sendToPlayer(player.id, "role-assigned", {
        role: player.role,
        roleImage: getRoleImage(player.role),
        mafiaTeammateIds
      });
    }
    this.startNight(room, "Night 1. Special roles, make your move.");
    this.broadcastRooms();
  }

  sendToPlayer(playerId, event, data) {
    for (const [client, metadata] of this.sockets) {
      if (metadata.socketId === playerId) this.send(client, event, data);
    }
  }

  nightRolesFor(room) {
    return ["mafia", "doctor", "detective"].filter((r) => this.activePlayers(room).some((p) => p.role === r));
  }

  currentNightRoleDone(room) {
    if (!room.nightRole) return false;
    const actors = this.activePlayers(room).filter((p) => p.role === room.nightRole);
    if (!actors.length || !actors.every((p) => Boolean(room.nightActions[p.id]))) return false;
    return room.nightRole !== "mafia" || !this.mafiaSplit(room);
  }

  advanceNightRole(room) {
    if (this.rooms.get(room.code) !== room || room.phase !== "night") return;
    const order = this.nightRolesFor(room);
    const idx = order.indexOf(room.nightRole);
    const next = idx >= 0 ? order[idx + 1] : null;
    if (!next) {
      room.nightRole = null;
      this.finishNight(room.code);
      return;
    }
    room.nightRole = next;
    room.timeRemaining = room.settings.noTimer ? 0 : room.settings.nightSeconds;
    const phase = {
      phase: room.phase,
      round: room.round,
      nightNumber: room.nightNumber,
      nightRole: room.nightRole,
      timeRemaining: room.timeRemaining,
      noTimer: !!room.settings.noTimer,
      skipRound: this.getSkipState(room)
    };
    this.broadcast(room.code, "moderator-message", { message: `${ROLE_NAMES[next]}'s turn.` });
    this.broadcast(room.code, "phase-update", phase);
    if (room.settings.noTimer) this.clearRoomTimer(room);
    else this.startPhaseTimer(room.code);
  }

  startNight(room, message) {
    room.phase = "night";
    room.round += 1;
    room.nightNumber += 1;
    room.nightActions = {};
    room.votes = {};
    room.skipVotes = new Set();
    room.nightRole = room.settings.sequentialNight ? (this.nightRolesFor(room)[0] || null) : null;
    const msg = room.nightRole ? `${message} ${ROLE_NAMES[room.nightRole]}'s turn.` : message;
    this.startPhase(room, room.settings.noTimer ? 0 : room.settings.nightSeconds, msg);
  }

  startDay(room, message) {
    room.phase = "day";
    room.nightRole = null;
    room.votes = {};
    room.skipVotes = new Set();
    this.startPhase(room, room.settings.noTimer ? 0 : room.settings.daySeconds, message);
  }

  startPhase(room, seconds, message) {
    room.timeRemaining = seconds;
    const phase = {
      phase: room.phase,
      round: room.round,
      nightNumber: room.nightNumber,
      nightRole: room.nightRole || null,
      timeRemaining: seconds,
      noTimer: !!room.settings.noTimer,
      skipRound: this.getSkipState(room)
    };
    this.broadcast(room.code, "moderator-message", { message });
    this.broadcast(room.code, `${room.phase}-phase`, { ...phase, players: this.roomPlayers(room), voteBreakdown: [] });
    this.broadcast(room.code, "phase-update", phase);
    if (room.settings.noTimer) this.clearRoomTimer(room);
    else this.startPhaseTimer(room.code);
  }

  skipRound(ws, socketId, data) {
    const room = this.rooms.get(data.roomCode);
    if (!room || (room.phase !== "night" && room.phase !== "day")) return;
    const mode = room.settings.skipRound;
    if (mode === "off") return this.send(ws, "error", { message: "Skip round is disabled in room settings" });

    if (mode === "host") {
      if (room.players[0]?.id !== socketId) return this.send(ws, "error", { message: "Only the host can skip the round" });
      this.broadcast(room.code, "moderator-message", { message: "The host skipped the round." });
      if (room.phase === "night") this.finishNight(room.code);
      else this.finishDay(room.code);
      return;
    }

    const player = room.players.find((p) => p.id === socketId && p.isAlive);
    if (!player) return this.send(ws, "error", { message: "Only living players can vote to skip" });
    if (room.skipVotes.has(socketId)) room.skipVotes.delete(socketId);
    else room.skipVotes.add(socketId);

    const state = this.getSkipState(room);
    this.broadcast(room.code, "skip-round-update", state);

    if (state.voters.length >= state.needed) {
      this.broadcast(room.code, "moderator-message", { message: "Players voted to skip the round." });
      if (room.phase === "night") this.finishNight(room.code);
      else this.finishDay(room.code);
    }
  }

  // Ends the game if someone has won
  endIfWon(room, message) {
    const result = checkWinCondition(room.players);
    if (!result) return false;
    this.clearRoomTimer(room);
    room.phase = "ended";
    room.result = result;
    this.broadcast(room.code, "moderator-message", { message: `${message} ${result.reason}` });
    this.broadcast(room.code, "game-ended", { ...result, players: this.roomPlayers(room) });
    this.broadcastRooms();
    return true;
  }

  // The single most-chosen id, or null when there is none or a tie
  topChoice(targetIds) {
    const tally = {};
    for (const id of targetIds) if (id) tally[id] = (tally[id] || 0) + 1;
    const ranked = Object.entries(tally).sort((a, b) => b[1] - a[1]);
    if (!ranked.length || ranked[1]?.[1] === ranked[0][1]) return null;
    return { id: ranked[0][0], votes: ranked[0][1], split: ranked.length > 1 };
  }

  // Always pick one id: highest tally, random among tied leaders, or random from fallbackPool
  pickTopOrRandom(targetIds, fallbackPool) {
    const tally = {};
    for (const id of targetIds) if (id) tally[id] = (tally[id] || 0) + 1;
    const ranked = Object.entries(tally).sort((a, b) => b[1] - a[1]);
    if (ranked.length) {
      const topVotes = ranked[0][1];
      const leaders = ranked.filter(([, count]) => count === topVotes).map(([id]) => id);
      const id = leaders[Math.floor(Math.random() * leaders.length)];
      return { id, votes: topVotes, tied: leaders.length > 1, random: false };
    }
    if (!fallbackPool.length) return null;
    const id = fallbackPool[Math.floor(Math.random() * fallbackPool.length)];
    return { id, votes: 0, tied: false, random: true };
  }

  revealText(room, player) {
    return room.settings.revealRoles ? ` Their role: ${ROLE_NAMES[player.role]}.` : "";
  }

  nightAction(ws, socketId, data) {
    const room = this.rooms.get(data.roomCode);
    const player = room?.players.find((item) => item.id === socketId);
    if (!room || room.phase !== "night" || !player || !player.isAlive) return;
    if (player.role === "citizen" || player.role !== data.action) return;
    if (room.settings.sequentialNight && room.nightRole && player.role !== room.nightRole) return;
    const target = room.players.find((p) => p.id === data.target && p.isAlive);
    if (!target) return;
    // Mafia may change their mind; everyone else acts once
    if (player.role !== "mafia" && room.nightActions[socketId]) return;
    if (player.role === "mafia" && target.role === "mafia") return;
    if (player.role === "detective" && target.id === socketId) return;
    if (player.role === "doctor" && target.id === socketId && !room.settings.doctorSelf) return;

    room.nightActions[socketId] = target.id;
    this.send(ws, "night-action-confirmed", { action: data.action, target: target.id });

    if (player.role === "detective") {
      const isMafia = target.role === "mafia";
      (room.investigationResults[socketId] ||= {})[target.id] = isMafia;
      this.send(ws, "detective-result", { targetId: target.id, targetName: target.name, isMafia });
    }

    if (player.role === "mafia") {
      const mafia = room.players.filter((p) => p.role === "mafia");
      const votes = mafia.filter((p) => p.isAlive && room.nightActions[p.id]).map((p) => {
        const choice = room.players.find((t) => t.id === room.nightActions[p.id]);
        return { voterId: p.id, voterName: p.name, targetId: choice?.id, targetName: choice?.name };
      });
      mafia.forEach((p) => this.sendToPlayer(p.id, "mafia-kill-votes", { votes }));
    }

    if (room.settings.sequentialNight && room.nightRole) {
      if (this.currentNightRoleDone(room)) {
        const { round, nightRole } = room;
        setTimeout(() => {
          if (this.rooms.get(room.code) === room && room.phase === "night" && room.round === round && room.nightRole === nightRole && this.currentNightRoleDone(room)) {
            this.advanceNightRole(room);
          }
        }, 1200);
      }
    } else {
      if (this.allRolesActed(room)) this.broadcast(room.code, "night-ready", {});
      this.finishIfReady(room);
    }
  }

  finishNight(roomCode) {
    const room = this.rooms.get(roomCode);
    if (!room || room.phase !== "night") return;
    this.clearRoomTimer(room);

    const actionsOf = (role) => room.players
      .filter((p) => p.role === role && p.isAlive)
      .map((p) => room.nightActions[p.id]);
    let targetId = null;
    if (room.settings.mustEliminate) {
      const nonMafia = room.players.filter((p) => p.isAlive && p.role !== "mafia").map((p) => p.id);
      const picked = this.pickTopOrRandom(actionsOf("mafia"), nonMafia);
      targetId = picked?.id || null;
    } else {
      const choice = this.topChoice(actionsOf("mafia"));
      targetId = choice && !(room.settings.killRule === "unanimous" && choice.split) ? choice.id : null;
    }
    const saved = Boolean(targetId) && actionsOf("doctor").includes(targetId);
    const victim = targetId && !saved ? room.players.find((p) => p.id === targetId && p.isAlive) : null;
    if (victim) victim.isAlive = false;

    let message = "No one died last night.";
    if (victim) message = `${victim.name} was killed last night.${this.revealText(room, victim)}`;
    else if (saved) message = "The doctor saved someone last night. No one died.";

    if (this.endIfWon(room, message)) return;
    this.startDay(room, `Day ${room.round}. ${message}`);
  }

  vote(ws, socketId, data) {
    const room = this.rooms.get(data.roomCode);
    if (!room || room.phase !== "day") return;
    const voter = room.players.find((p) => p.id === socketId);
    if (!voter || !voter.isAlive) return;
    if (room.settings.mustEliminate && !data.targetId) {
      return this.send(ws, "error", { message: "You must vote for a player" });
    }
    if (data.targetId && !room.players.some((p) => p.id === data.targetId && p.isAlive && p.id !== socketId)) return;

    room.votes[socketId] = data.targetId || null;
    const playersVoted = room.players.filter((p) => p.isAlive && p.id in room.votes).length;
    this.broadcast(data.roomCode, "vote-cast", {
      votes: this.roomPlayers(room).map((p) => ({ id: p.id, votes: p.votes })),
      voteBreakdown: this.getVoteBreakdown(room),
      playersVoted
    });

    this.finishIfReady(room);
  }

  finishDay(roomCode) {
    const room = this.rooms.get(roomCode);
    if (!room || room.phase !== "day") return;
    this.clearRoomTimer(room);

    const alivePlayers = room.players.filter((p) => p.isAlive);
    const aliveCount = alivePlayers.length;
    let eliminated = null;
    let message = "The vote was tied or empty. No one was eliminated.";

    if (room.settings.mustEliminate) {
      const picked = this.pickTopOrRandom(Object.values(room.votes), alivePlayers.map((p) => p.id));
      eliminated = picked ? room.players.find((p) => p.id === picked.id && p.isAlive) : null;
      if (eliminated) {
        eliminated.isAlive = false;
        if (picked.random) message = `No votes were cast. ${eliminated.name} was randomly eliminated.${this.revealText(room, eliminated)}`;
        else if (picked.tied) message = `Tie broken randomly: ${eliminated.name} was voted out.${this.revealText(room, eliminated)}`;
        else message = `${eliminated.name} was voted out.${this.revealText(room, eliminated)}`;
      }
    } else {
      const choice = this.topChoice(Object.values(room.votes));
      const enough = choice && (room.settings.voteRule !== "majority" || choice.votes * 2 > aliveCount);
      eliminated = enough ? room.players.find((p) => p.id === choice.id && p.isAlive) : null;
      if (eliminated) {
        eliminated.isAlive = false;
        message = `${eliminated.name} was voted out.${this.revealText(room, eliminated)}`;
      } else if (choice) {
        message = "No one got more than half the votes. No one was eliminated.";
      }
    }

    if (this.endIfWon(room, message)) return;
    this.startNight(room, `${message} Night falls.`);
  }

  requestRoomState(ws, socketId, roomCode) {
    const room = this.rooms.get(roomCode);
    if (!room) return this.send(ws, "room-deleted", { roomCode });
    this.send(ws, "room-state", this.buildRoomState(room, socketId));
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/ws") {
      // One room server per deployed version. A running one can keep its old code for minutes
      // after a deploy, and would then reject messages from the new page.
      const id = env.MAFIA_DO.idFromName(`global-${env.VERSION?.id || "dev"}`);
      return env.MAFIA_DO.get(id).fetch(request);
    }
    if (url.pathname === "/health") {
      return Response.json({ status: "ok", websocketPath: "/ws" });
    }
    return env.ASSETS.fetch(request);
  }
};
