const test = require('node:test');
const assert = require('node:assert/strict');
const WebSocket = require('ws');
const GameState = require('../server/game/GameState');

test('rematch reset preserves connected players and clears prior game state', () => {
  const game = new GameState('ABC123');
  game.addPlayer('host', 'Host');
  game.addPlayer('player-2', 'Player 2');
  game.addPlayer('player-3', 'Player 3');
  assert.equal(game.startGame(), true);

  game.players[0].isAlive = false;
  game.players[0].votes = 2;
  game.investigationResults = { 'player-2': true };
  game.winner = 'citizens';
  game.phase = 'ended';
  game.resetForLobby();

  assert.equal(game.phase, 'lobby');
  assert.equal(game.players.length, 3);
  assert.ok(game.players.every((player) => player.isAlive && player.role === null && player.votes === 0));
  assert.deepEqual(game.investigationResults, {});
  assert.equal(game.winner, null);
  assert.equal(game.startGame(), true);
  assert.equal(game.phase, 'night');
});

test('host promotion moves the first connected player to the front', () => {
  const GameManager = require('../server/game/GameManager');
  const manager = new GameManager();
  const game = new GameState('ABC123');
  game.addPlayer('host', 'Host');
  game.addPlayer('player-2', 'Player 2');
  game.addPlayer('player-3', 'Player 3');
  game.players[0].id = null;
  game.players[0].disconnected = true;
  manager.rooms.set(game.roomCode, game);

  assert.equal(manager.isRoomCreator('player-2', game.roomCode), false);
  assert.equal(game.promoteConnectedHost().id, 'player-2');
  assert.equal(manager.isRoomCreator('player-2', game.roomCode), true);
});

test('room player limit is optional and private rooms are not listed', () => {
  const GameManager = require('../server/game/GameManager');
  const manager = new GameManager();
  const openRoom = manager.createRoom('OPEN');
  for (let index = 0; index < 12; index++) {
    assert.ok(manager.joinRoom(`open-${index}`, 'OPEN', `Open ${index}`));
  }
  assert.equal(openRoom.players.length, 12);
  assert.equal(manager.getAvailableRooms()[0].maxPlayers, null);

  openRoom.settings.maxPlayers = 12;
  assert.equal(manager.joinRoom('open-12', 'OPEN', 'Open 12'), null);
  assert.equal(manager.getAvailableRooms()[0].canJoin, false);

  manager.createRoom('PRIVATE', { isPrivate: true });
  assert.deepEqual(manager.getAvailableRooms().map(room => room.roomCode), ['OPEN']);
});

test('health endpoint and /ws handshake are available', async (t) => {
  const { server } = require('../server/index');
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const address = server.address();
  const response = await fetch(`http://127.0.0.1:${address.port}/health`);
  assert.equal(response.status, 200);
  const health = await response.json();
  assert.equal(health.status, 'ok');
  assert.equal(health.websocketPath, '/ws');

  await new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${address.port}/ws`);
    ws.once('open', () => {
      ws.close();
      resolve();
    });
    ws.once('error', reject);
  });
});
