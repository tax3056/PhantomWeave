#!/usr/bin/env node
// BreachWeave 认证服务 — 轻量 JWT 登录验证
const http = require('http');
const crypto = require('crypto');

const SECRET = process.env.AUTH_SECRET || crypto.randomBytes(32).toString('hex');
const PASSWORD = process.env.AUTH_PASSWORD || 'BreachWeave@2024';
const PORT = process.env.AUTH_PORT || 3002;

function base64url(str) {
  return Buffer.from(str).toString('base64url');
}
function decodeBase64url(str) {
  return Buffer.from(str, 'base64url').toString();
}
function sign(payload) {
  const header = base64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = base64url(JSON.stringify(payload));
  const sig = crypto.createHmac('sha256', SECRET).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${sig}`;
}
function verify(token) {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [header, body, sig] = parts;
    const expected = crypto.createHmac('sha256', SECRET).update(`${header}.${body}`).digest('base64url');
    if (sig !== expected) return null;
    return JSON.parse(decodeBase64url(body));
  } catch { return null; }
}
function parseCookies(req) {
  const cookie = req.headers.cookie || '';
  const o = {};
  cookie.split(';').forEach(c => { const [k, ...v] = c.trim().split('='); if (k) o[k] = v.join('='); });
  return o;
}

const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }

  const url = new URL(req.url, 'http://localhost');

  // POST /auth/login
  if (req.method === 'POST' && url.pathname === '/auth/login') {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', () => {
      try {
        const { password } = JSON.parse(body);
        if (password === PASSWORD) {
          const token = sign({ sub: 'admin', iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 86400 * 7 });
          res.setHeader('Set-Cookie', `auth_token=${token}; HttpOnly; Path=/; Max-Age=${86400 * 7}; SameSite=Lax`);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ ok: true, redirect: '/' }));
        }
      } catch {}
      res.writeHead(401, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: '密码错误' }));
    });
    return;
  }

  // GET /auth/verify
  if (url.pathname === '/auth/verify') {
    console.log('[auth] verify headers:', JSON.stringify(req.headers));
    const cookies = parseCookies(req);
    const token = cookies.auth_token || (req.headers.authorization || '').replace('Bearer ', '');
    const payload = verify(token);
    if (payload && payload.exp > Math.floor(Date.now() / 1000)) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, user: payload.sub }));
    }
    res.writeHead(401, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ error: '未登录或登录已过期' }));
  }

  res.writeHead(404);
  res.end('Not found');
});

server.listen(Number(PORT), '127.0.0.1', () => {
  console.log(`[auth] 认证服务运行在 http://127.0.0.1:${PORT}`);
  console.log(`[auth] 密码: ${PASSWORD}`);
});
