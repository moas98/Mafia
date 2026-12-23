import { DurableObject } from "cloudflare:workers";
import {
  DEFAULT_SETTINGS, MAX_PLAYERS, MIN_PLAYERS, ROLE_NAMES, checkSettings, roleCounts, sanitizeSettings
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

  buildRoomState(room, socketId) {
    return {
      roomCode: room.code,
      players: this.roomPlayers(room),
      isCreator: room.players[0]?.id === socketId,
      settings: room.settings,
      phase: room.phase,
      round: room.round,
      nightNumber: room.nightNumber,
      timeRemaining: room.timeRemaining || 0,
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
        timeRemaining: currentRoom.timeRemaining
      });

      if (currentRoom.timeRemaining <= 0) {
        this.clearRoomTimer(currentRoom);
        if (currentRoom.phase === "night") {
          this.finishNight(roomCode);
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
    const rooms = [...this.rooms.entries()].map(([roomCode, room]) => ({
      roomCode,
      phase: room.phase,
      playerCount: room.players.length,
      maxPlayers: MAX_PLAYERS,
      canJoin: room.phase === "lobby"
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
        if (player) player.disconnected = true;
        this.broadcastRoomState(roomCode);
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
    this.broadcastRoomState(code);
    if (room.phase === "ended" && room.result) {
      this.send(ws, "game-ended", { ...room.result, players: this.roomPlayers(room) });
    }
  }

  allRolesActed(room) {
    return room.players
      .filter((p) => p.isAlive && ["mafia", "doctor", "detective"].includes(p.role))
      .every((p) => Boolean(room.nightActions[p.id]));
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
      case "chat-message": this.chatMessage(ws, socketId, data); break;
      case "update-settings": this.updateSettings(ws, socketId, data); break;
      case "play-again": this.playAgain(ws, socketId, data.roomCode); break;
      case "start-game": this.startGame(ws, socketId, data.roomCode); break;
      case "night-action": this.nightAction(ws, socketId, data); break;
      case "finish-night": {
        const room = this.rooms.get(data.roomCode);
        if (room?.players.some((p) => p.id === socketId) && this.allRolesActed(room)) this.finishNight(data.roomCode);
        break;
      }
      case "vote": this.vote(ws, socketId, data); break;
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
      players: [{ id: socketId, token: randomId(), name, role: null, isAlive: true, disconnected: false }],
      nightActions: {},
      votes: {},
      investigationResults: {},
      settings: { ...DEFAULT_SETTINGS }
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
    const room = this.rooms.get(code);
    if (!room) return this.send(ws, "error", { message: "No room with this code" });
    if (room.phase !== "lobby") return this.send(ws, "error", { message: "Could not join room. Game may have already started." });
    if (room.players.length >= MAX_PLAYERS) return this.send(ws, "error", { message: "Room is full" });
    const token = randomId();
    room.players.push({ id: socketId, token, name, role: null, isAlive: true, disconnected: false });
    this.sockets.get(ws).roomCode = code;
    this.send(ws, "room-joined", { isCreator: false, roomCode: code, rejoinToken: token, settings: room.settings, players: this.roomPlayers(room) });
    this.broadcast(code, "player-joined", { playerId: socketId, playerName: name, players: this.roomPlayers(room) });
    this.broadcastRooms();
  }

  checkRoom(ws, roomCode) {
    const code = String(roomCode || "").trim().toUpperCase();
    const room = this.rooms.get(code);
    this.send(ws, "room-status", room
      ? { exists: true, roomCode: code, phase: room.phase, playerCount: room.players.length, canJoin: room.phase === "lobby" }
      : { exists: false, roomCode: code, phase: null, playerCount: 0, canJoin: false });
  }

  leaveRoom(ws, socketId, roomCode) {
    if (!roomCode) return;
    const room = this.rooms.get(roomCode);
    if (!room) return;
    room.players = room.players.filter((player) => player.id !== socketId);
    const meta = this.sockets.get(ws);
    if (meta) meta.roomCode = null;
    this.send(ws, "leave-room-confirmed", { roomCode });
    if (room.players.length === 0) {
      this.clearRoomTimer(room);
      this.rooms.delete(roomCode);
      for (const client of this.sockets.keys()) this.send(client, "room-deleted", { roomCode });
    } else {
      this.broadcastRoomState(roomCode);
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
    this.broadcastRooms();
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
    room.settings = sanitizeSettings(data.settings);
    this.broadcast(data.roomCode, "settings-updated", { settings: room.settings });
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

  startNight(room, message) {
    room.phase = "night";
    room.round += 1;
    room.nightNumber += 1;
    room.nightActions = {};
    room.votes = {};
    this.startPhase(room, room.settings.nightSeconds, message);
  }

  startDay(room, message) {
    room.phase = "day";
    room.votes = {};
    this.startPhase(room, room.settings.daySeconds, message);
  }

  startPhase(room, seconds, message) {
    room.timeRemaining = seconds;
    const phase = {
      phase: room.phase,
      round: room.round,
      nightNumber: room.nightNumber,
      timeRemaining: seconds
    };
    this.broadcast(room.code, "moderator-message", { message });
    this.broadcast(room.code, `${room.phase}-phase`, { ...phase, players: this.roomPlayers(room), voteBreakdown: [] });
    this.broadcast(room.code, "phase-update", phase);
    this.startPhaseTimer(room.code);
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

  revealText(room, player) {
    return room.settings.revealRoles ? ` Their role: ${ROLE_NAMES[player.role]}.` : "";
  }

  nightAction(ws, socketId, data) {
    const room = this.rooms.get(data.roomCode);
    const player = room?.players.find((item) => item.id === socketId);
    if (!room || room.phase !== "night" || !player || !player.isAlive) return;
    if (player.role === "citizen" || player.role !== data.action) return;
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

    if (this.allRolesActed(room)) this.broadcast(room.code, "night-ready", {});
  }

  finishNight(roomCode) {
    const room = this.rooms.get(roomCode);
    if (!room || room.phase !== "night") return;
    this.clearRoomTimer(room);

    const actionsOf = (role) => room.players
      .filter((p) => p.role === role && p.isAlive)
      .map((p) => room.nightActions[p.id]);
    const choice = this.topChoice(actionsOf("mafia"));
    const targetId = choice && !(room.settings.killRule === "unanimous" && choice.split) ? choice.id : null;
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
    if (data.targetId && !room.players.some((p) => p.id === data.targetId && p.isAlive && p.id !== socketId)) return;

    room.votes[socketId] = data.targetId || null;
    const playersVoted = room.players.filter((p) => p.isAlive && p.id in room.votes).length;
    this.broadcast(data.roomCode, "vote-cast", {
      votes: this.roomPlayers(room).map((p) => ({ id: p.id, votes: p.votes })),
      voteBreakdown: this.getVoteBreakdown(room),
      playersVoted
    });

    if (playersVoted >= room.players.filter((p) => p.isAlive).length) {
      this.clearRoomTimer(room);
      const { round } = room;
      setTimeout(() => {
        if (room.round === round) this.finishDay(data.roomCode);
      }, 1500);
    }
  }

  finishDay(roomCode) {
    const room = this.rooms.get(roomCode);
    if (!room || room.phase !== "day") return;
    this.clearRoomTimer(room);

    const aliveCount = room.players.filter((p) => p.isAlive).length;
    const choice = this.topChoice(Object.values(room.votes));
    const enough = choice && (room.settings.voteRule !== "majority" || choice.votes * 2 > aliveCount);
    const eliminated = enough ? room.players.find((p) => p.id === choice.id && p.isAlive) : null;
    if (eliminated) eliminated.isAlive = false;

    let message = "The vote was tied or empty. No one was eliminated.";
    if (eliminated) message = `${eliminated.name} was voted out.${this.revealText(room, eliminated)}`;
    else if (choice) message = "No one got more than half the votes. No one was eliminated.";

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
      const id = env.MAFIA_DO.idFromName("global");
      return env.MAFIA_DO.get(id).fetch(request);
    }
    if (url.pathname === "/health") {
      return Response.json({ status: "ok", websocketPath: "/ws" });
    }
    return env.ASSETS.fetch(request);
  }
};
