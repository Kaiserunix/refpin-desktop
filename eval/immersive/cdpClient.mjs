import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import { join } from 'node:path';

/**
 * Auto-discover a locally installed Chromium-based browser (Edge / Chrome) on Windows, macOS, or Linux.
 * Zero external dependencies.
 */
export function findBrowserBinary() {
  const envOverride = process.env.REFPIN_CDP_BROWSER || process.env.CHROME_PATH || process.env.EDGE_PATH;
  if (envOverride && existsSync(envOverride)) {
    const kind = /msedge/i.test(envOverride) ? 'msedge' : /chrome/i.test(envOverride) ? 'chrome' : 'custom';
    return { executablePath: envOverride, kind };
  }

  const candidates = [];
  if (process.platform === 'win32') {
    const localApp = process.env.LOCALAPPDATA || '';
    candidates.push(
      { path: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', kind: 'msedge' },
      { path: 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe', kind: 'msedge' },
      { path: join(localApp, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), kind: 'msedge' },
      { path: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', kind: 'chrome' },
      { path: 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe', kind: 'chrome' },
      { path: join(localApp, 'Google', 'Chrome', 'Application', 'chrome.exe'), kind: 'chrome' },
    );
  } else if (process.platform === 'darwin') {
    candidates.push(
      { path: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', kind: 'msedge' },
      { path: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', kind: 'chrome' },
    );
  } else {
    candidates.push(
      { path: '/usr/bin/microsoft-edge', kind: 'msedge' },
      { path: '/usr/bin/google-chrome', kind: 'chrome' },
      { path: '/usr/bin/chromium', kind: 'chrome' },
      { path: '/usr/bin/chromium-browser', kind: 'chrome' },
    );
  }

  for (const c of candidates) {
    if (c.path && existsSync(c.path)) {
      return { executablePath: c.path, kind: c.kind };
    }
  }
  return null;
}

function getFreePort() {
  return new Promise((resolvePort, rejectPort) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', rejectPort);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 9222;
      srv.close(() => resolvePort(port));
    });
  });
}

async function waitForPageTarget(port, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (res.ok) {
        const list = await res.json();
        const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        if (page) return page;
      }
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(
    `Timed out waiting for headless browser CDP target on port ${port}${lastErr ? ` (${lastErr.message})` : ''}`,
  );
}

/**
 * Lightweight zero-dependency Chrome DevTools Protocol client built on Node 22+ native `WebSocket`.
 */
export class CdpClient {
  constructor(ws) {
    this._ws = ws;
    this._nextId = 1;
    this._pending = new Map();
    this._listeners = new Map();

    ws.addEventListener('message', (event) => {
      const raw = typeof event.data === 'string' ? event.data : Buffer.from(event.data).toString('utf8');
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }
      if (typeof msg.id === 'number') {
        const entry = this._pending.get(msg.id);
        if (entry) {
          this._pending.delete(msg.id);
          clearTimeout(entry.timer);
          if (msg.error) {
            entry.reject(new Error(`CDP ${entry.method} failed: ${msg.error.message || JSON.stringify(msg.error)}`));
          } else {
            entry.resolve(msg.result ?? {});
          }
        }
      } else if (msg.method) {
        const set = this._listeners.get(msg.method);
        if (set) {
          for (const fn of [...set]) fn(msg.params ?? {});
        }
      }
    });

    ws.addEventListener('close', () => {
      for (const [, entry] of this._pending) {
        clearTimeout(entry.timer);
        entry.reject(new Error(`CDP connection closed while awaiting ${entry.method}`));
      }
      this._pending.clear();
    });
  }

  static async connect(wsUrl, timeoutMs = 10_000) {
    if (typeof globalThis.WebSocket !== 'function') {
      throw new Error('Global WebSocket is unavailable; Node 22+ is required for zero-dep CDP.');
    }
    const ws = new globalThis.WebSocket(wsUrl);
    await new Promise((resolveOpen, rejectOpen) => {
      const timer = setTimeout(() => rejectOpen(new Error(`WebSocket connect timed out: ${wsUrl}`)), timeoutMs);
      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolveOpen();
      });
      ws.addEventListener('error', (err) => {
        clearTimeout(timer);
        rejectOpen(new Error(`WebSocket connect error: ${err?.message || wsUrl}`));
      });
    });
    return new CdpClient(ws);
  }

  send(method, params = {}, timeoutMs = 30_000) {
    const id = this._nextId++;
    return new Promise((resolveCmd, rejectCmd) => {
      const timer = setTimeout(() => {
        this._pending.delete(id);
        rejectCmd(new Error(`CDP command timed out after ${timeoutMs}ms: ${method}`));
      }, timeoutMs);
      this._pending.set(id, { method, resolve: resolveCmd, reject: rejectCmd, timer });
      this._ws.send(JSON.stringify({ id, method, params }));
    });
  }

  on(eventMethod, handler) {
    let set = this._listeners.get(eventMethod);
    if (!set) {
      set = new Set();
      this._listeners.set(eventMethod, set);
    }
    set.add(handler);
    return () => set.delete(handler);
  }

  once(eventMethod, timeoutMs = 20_000) {
    return new Promise((resolveEvt, rejectEvt) => {
      const timer = setTimeout(() => {
        off();
        rejectEvt(new Error(`Timed out waiting for CDP event ${eventMethod}`));
      }, timeoutMs);
      const off = this.on(eventMethod, (params) => {
        clearTimeout(timer);
        off();
        resolveEvt(params);
      });
    });
  }

  async setViewport(width, height, deviceScaleFactor = 1) {
    await this.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor,
      mobile: false,
    });
  }

  async navigate(url, timeoutMs = 25_000) {
    const loadPromise = this.once('Page.loadEventFired', timeoutMs);
    await this.send('Page.navigate', { url });
    await loadPromise;
  }

  async evaluate(expression, timeoutMs = 25_000) {
    const res = await this.send(
      'Runtime.evaluate',
      {
        expression,
        awaitPromise: true,
        returnByValue: true,
      },
      timeoutMs,
    );
    if (res.exceptionDetails) {
      const msg =
        res.exceptionDetails.exception?.description ||
        res.exceptionDetails.text ||
        'Runtime.evaluate threw an exception';
      throw new Error(msg);
    }
    return res.result?.value;
  }

  async captureScreenshot({ clip, format = 'png', captureBeyondViewport = true } = {}) {
    const params = { format, captureBeyondViewport };
    if (clip) params.clip = clip;
    const res = await this.send('Page.captureScreenshot', params, 30_000);
    if (!res.data) throw new Error('Page.captureScreenshot returned empty data');
    return Buffer.from(res.data, 'base64');
  }

  close() {
    try {
      this._ws.close();
    } catch {
      // Ignore close errors
    }
  }
}

/**
 * Launch a clean isolated headless Edge/Chrome process and return an initialized CDP session.
 */
export async function launchHeadlessCdp({
  executablePath,
  width = 1440,
  height = 1280,
  headlessArg = '--headless=new',
} = {}) {
  const browser = executablePath ? { executablePath, kind: 'custom' } : findBrowserBinary();
  if (!browser) {
    throw new Error(
      'No local Edge or Chrome binary found. Install Microsoft Edge/Chrome or set REFPIN_CDP_BROWSER.',
    );
  }

  const port = await getFreePort();
  const userDataDir = await mkdtemp(join(os.tmpdir(), `refpin-cdp-${randomBytes(4).toString('hex')}-`));

  const args = [
    headlessArg,
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-background-networking',
    '--disable-sync',
    '--disable-component-update',
    '--metrics-recording-only',
    '--hide-scrollbars',
    '--force-device-scale-factor=1',
    `--window-size=${width},${height}`,
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDataDir}`,
    'about:blank',
  ];

  const child = spawn(browser.executablePath, args, {
    stdio: ['ignore', 'ignore', 'pipe'],
    windowsHide: true,
  });

  let stderrTail = '';
  child.stderr?.on('data', (chunk) => {
    stderrTail = (stderrTail + chunk.toString('utf8')).slice(-2000);
  });

  const cleanupProcess = async () => {
    if (child.exitCode === null && !child.killed) {
      try {
        child.kill('SIGTERM');
      } catch {
        // Ignore
      }
      await new Promise((r) => setTimeout(r, 300));
      if (child.exitCode === null && process.platform === 'win32' && child.pid) {
        try {
          execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
        } catch {
          // Process already exited
        }
      }
    }
    await rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  };

  try {
    const target = await waitForPageTarget(port, 15_000);
    const client = await CdpClient.connect(target.webSocketDebuggerUrl);
    await client.send('Page.enable');
    await client.send('Runtime.enable');
    await client.setViewport(width, height, 1);

    return {
      browser,
      port,
      client,
      async close() {
        try {
          await client.send('Browser.close', {}, 2000).catch(() => {});
        } finally {
          client.close();
          await cleanupProcess();
        }
      },
    };
  } catch (err) {
    await cleanupProcess();
    throw new Error(`${err.message}${stderrTail ? `\nBrowser stderr: ${stderrTail}` : ''}`);
  }
}
