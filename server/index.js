const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const path = require('path');
const SocketHandlers = require('./socket/socketHandlers');

const app = express();
const server = http.createServer(app);

// Serve static files
app.disable('x-powered-by');
app.use((req, res, next) => {
  if (req.path === '/' || req.path.endsWith('.html') || req.path.endsWith('.js')) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  }
  next();
});
app.use(express.static(path.join(__dirname, '../public'), {
  etag: true,
  cacheControl: false
}));

app.get('/health', (req, res) => {
  res.status(200).json({
    status: 'ok',
    websocketPath: '/ws',
    uptimeSeconds: Math.floor(process.uptime())
  });
});

// Create WebSocket server
const wss = new WebSocket.Server({ 
  noServer: true,
  perMessageDeflate: false,
  clientTracking: true
});

server.on('upgrade', (req, socket, head) => {
  const requestUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (requestUrl.pathname !== '/ws') {
    socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
    socket.destroy();
    return;
  }

  wss.handleUpgrade(req, socket, head, (ws) => {
    wss.emit('connection', ws, req);
  });
});

// Setup WebSocket handlers
const socketHandlers = new SocketHandlers(wss);
socketHandlers.setupHandlers();

const PORT = process.env.PORT || 3000;

if (require.main === module) {
  server.listen(PORT, () => {
    console.log(`Mafia Web Application running on http://localhost:${PORT}`);
    console.log(`WebSocket server initialized`);
    console.log(`WebSocket transport enabled`);
  });
}

// Handle server errors
server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`❌ Port ${PORT} is already in use. Please use a different port.`);
  } else {
    console.error('❌ Server error:', error);
  }
  process.exit(1);
});

module.exports = { app, server, wss };
