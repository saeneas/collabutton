const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const MAX_PARTICIPANTS = 10;
const HOME_PAGE = path.join(__dirname, 'public', 'index.html');
const ID_PATTERN = /^[A-Za-z0-9-]{8,64}$/;

// Ids of browsers whose toggle is currently on.
const active = new Set();
const subscribers = new Set();

function snapshot() {
  return { count: active.size, max: MAX_PARTICIPANTS };
}

function broadcast() {
  const message = `data: ${JSON.stringify(snapshot())}\n\n`;
  for (const res of subscribers) {
    res.write(message);
  }
}

function sendJson(res, status, body) {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(body));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1024) {
        req.destroy();
        reject(new Error('Body too large'));
      }
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(raw || '{}'));
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function serveEvents(req, res, id) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  res.write(`data: ${JSON.stringify(snapshot())}\n\n`);
  subscribers.add(res);

  // Keeps the connection open through proxies that close idle sockets.
  const heartbeat = setInterval(() => res.write(': ping\n\n'), 25000);

  req.on('close', () => {
    clearInterval(heartbeat);
    subscribers.delete(res);
    // A browser that closes or loses connection stops toggling.
    if (id && active.delete(id)) broadcast();
  });
}

async function handleToggle(req, res) {
  let body;
  try {
    body = await readJson(req);
  } catch (err) {
    return sendJson(res, 400, { error: 'Invalid body' });
  }

  const id = body.id;
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
    return sendJson(res, 400, { error: 'Invalid participant id' });
  }

  const on = body.on === true;
  if (on && !active.has(id)) {
    // Toggling on stops once the participant limit is reached.
    if (active.size >= MAX_PARTICIPANTS) {
      return sendJson(res, 409, { ...snapshot(), on: false });
    }
    active.add(id);
    broadcast();
  } else if (!on && active.delete(id)) {
    broadcast();
  }

  sendJson(res, 200, { ...snapshot(), on: active.has(id) });
}

const server = http.createServer((req, res) => {
  const { pathname, searchParams } = new URL(req.url, 'http://localhost');

  if (req.method === 'GET' && pathname === '/') {
    fs.readFile(HOME_PAGE, (err, html) => {
      if (err) {
        res.writeHead(500);
        return res.end('Server error');
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
    });
  } else if (req.method === 'GET' && pathname === '/events') {
    const id = searchParams.get('id');
    serveEvents(req, res, id && ID_PATTERN.test(id) ? id : null);
  } else if (req.method === 'POST' && pathname === '/toggle') {
    handleToggle(req, res).catch(() => sendJson(res, 500, { error: 'Server error' }));
  } else {
    res.writeHead(404);
    res.end('Not found');
  }
});

server.listen(PORT, () => {
  console.log(`Listening on port ${PORT}`);
});
