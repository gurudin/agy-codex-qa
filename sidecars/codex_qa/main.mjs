import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  addProjectDoc,
  buildFullState,
  clearDemoData,
  getProjectDoc,
  initStore,
  loadActiveTask,
  loadConfig,
  registerProject,
  saveActiveTask,
  seedDemoData,
  updateGlobalSettings,
  updateProjectSettings,
  updateSuggestionStatus
} from './store.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
initStore();

const STATIC_FILES = {
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'application/javascript; charset=utf-8'],
  '/bs.js': ['bs.js', 'application/javascript; charset=utf-8']
};

let demoTimer = null;

function nowTimeStr() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function stopDemoTimer() {
  if (demoTimer) {
    clearInterval(demoTimer);
    demoTimer = null;
  }
}

function triggerDemoRun(projectId) {
  stopDemoTimer();
  const state = buildFullState(projectId);
  const pid = state.currentProjectId || 'termlo';
  const proj = state.projects.find((p) => p.id === pid) || { id: pid, name: pid, testCommand: 'npm test' };
  const cmd = proj.testCommand || 'npm test';
  const startedAt = Date.now();

  const task = {
    id: `DEMO-${Date.now().toString().slice(-4)}`,
    projectId: proj.id,
    projectName: proj.name,
    title: '终端分屏与快捷键重绑',
    round: 1,
    maxRounds: state.config.maxRounds || 2,
    status: 'running',
    progress: 18,
    startedAt,
    meta: '首测冻结基线 · 源码只读防护',
    steps: [
      { key: 'snapshot', label: '锁定业务源码快照', rightText: '6 文件', status: 'done' },
      { key: 'baseline', label: '冻结测试基线', rightText: '规划中…', status: 'active' },
      { key: 'codex', label: 'Codex 编写并运行测试', rightText: '', detail: '', status: 'pending' },
      { key: 'archive', label: '越界校验与文档归档', rightText: '', status: 'pending' }
    ],
    logs: [
      `${nowTimeStr()}  snapshot saved (6 files)`
    ]
  };
  saveActiveTask(task, proj.id);

  const script = [
    () => {
      task.progress = 45;
      task.updatedAt = Date.now();
      task.steps[1].status = 'done';
      task.steps[1].rightText = 'TC-01~04';
      task.steps[2].status = 'active';
      task.steps[2].detail = `${cmd} -- split-pane.test.ts`;
      task.logs.push(`${nowTimeStr()}  baseline locked: TC-01..TC-04`);
    },
    () => {
      task.progress = 68;
      task.updatedAt = Date.now();
      task.logs.push(`${nowTimeStr()}  write tests/split-pane.test.ts`);
    },
    () => {
      task.progress = 82;
      task.updatedAt = Date.now();
      task.logs.push(`${nowTimeStr()}  run ${cmd} ...`);
    },
    () => {
      task.progress = 94;
      task.updatedAt = Date.now();
      task.steps[2].status = 'done';
      task.steps[2].detail = '';
      task.steps[2].rightText = '10/10 通过';
      task.steps[3].status = 'active';
      task.logs.push(`${nowTimeStr()}  source guard: 0 unexpected edits`);
    },
    () => {
      stopDemoTimer();
      const docId = `doc-demo-${Date.now()}`;
      addProjectDoc(proj.id, {
        id: docId,
        title: `实时演示验证 · 验收报告 (${nowTimeStr()})`,
        status: 'passed',
        statusText: '通过 R1',
        summary: '演示任务完成 · 0 Bug · 源码零污染',
        conversationTitle: '演示验证任务',
        updatedAt: '刚刚',
        type: '验收报告'
      }, `# 实时演示验证 · 验收报告\n\n> 项目：\`${proj.name}\` · 时间：${nowTimeStr()} · 状态：**0 Bug 通过（R1/2）**\n\n## 冻结基线执行\n- [x] TC-01 核心逻辑主路径验证\n- [x] TC-02 空值与异常边界保护\n- [x] TC-03 回归测试全绿\n\n## 源码边界校验\n- 校验 6 个业务源码文件，**0 次越界修改**。\n`);
      saveActiveTask(null, proj.id);
    }
  ];

  let tick = 0;
  demoTimer = setInterval(() => {
    const fn = script[tick++];
    if (!fn) {
      stopDemoTimer();
      return;
    }
    fn();
    if (loadActiveTask(proj.id)) saveActiveTask(task, proj.id);
  }, 1700);

  return task;
}

function openInSystemBrowser(url) {
  const cmd = process.platform === 'darwin'
    ? ['open', [url]]
    : process.platform === 'win32'
      ? ['cmd', ['/c', 'start', '', url]]
      : ['xdg-open', [url]];
  execFile(cmd[0], cmd[1], () => {});
}

// Shared route handlers for both SidecarApp and standalone HTTP B/S server.
const apiHandlers = {
  'GET /api/state': (data) => buildFullState(data.projectId || ''),
  'GET /api/doc': (data) => {
    const doc = getProjectDoc(data.projectId || '', data.docId || '');
    return doc ? { ok: true, doc } : { ok: false, error: 'Document not found' };
  },
  'POST /api/project/settings': (data) => {
    const updated = updateProjectSettings(data.projectId, data);
    return updated ? { ok: true, project: updated } : { ok: false, error: 'Project not found' };
  },
  'POST /api/project/register': (data) => {
    const proj = registerProject(data.name, data.path || '');
    return { ok: true, project: proj };
  },
  'POST /api/global/settings': (data) => {
    const cfg = updateGlobalSettings(data);
    return { ok: true, config: cfg };
  },
  'POST /api/suggestion/status': (data) => {
    const updated = updateSuggestionStatus(data.projectId, data.suggestionId, data.status);
    return updated ? { ok: true, suggestion: updated } : { ok: false, error: 'Suggestion not found' };
  },
  'POST /api/open-browser': (data) => {
    const cfg = loadConfig();
    const qs = new URLSearchParams();
    if (data.projectId) qs.set('project', data.projectId);
    if (data.docId) qs.set('doc', data.docId);
    if (data.tab) qs.set('tab', data.tab);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    const url = `http://127.0.0.1:${cfg.bsPort}/bs${suffix}`;
    openInSystemBrowser(url);
    return { ok: true, url };
  },
  'POST /api/demo/run': (data) => {
    const task = triggerDemoRun(data.projectId || '');
    return { ok: true, activeTask: task };
  },
  'POST /api/demo/stop': (data) => {
    stopDemoTimer();
    saveActiveTask(null, data?.projectId || '');
    return { ok: true };
  },
  'POST /api/demo/clear': () => {
    stopDemoTimer();
    return { ok: true, state: clearDemoData() };
  },
  'POST /api/demo/seed': () => {
    stopDemoTimer();
    seedDemoData();
    return { ok: true, state: buildFullState() };
  }
};

// 1. Standalone loopback HTTP server for local B/S Dashboard (127.0.0.1:18765)
function startBsServer() {
  const cfg = loadConfig();
  const port = Number(process.env.AGY_CODEX_QA_PORT || cfg.bsPort || 18765);

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://127.0.0.1:${port}`);
      const pathname = url.pathname;
      const method = (req.method || 'GET').toUpperCase();

      if (pathname === '/' && method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(readFileSync(join(__dirname, 'index.html'), 'utf-8'));
        return;
      }
      if ((pathname === '/bs' || pathname === '/bs/') && method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(readFileSync(join(__dirname, 'bs.html'), 'utf-8'));
        return;
      }
      if (pathname === '/preload.js' && method === 'GET') {
        // Standalone fallback no-op when opened outside Antigravity webview.
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end('document.documentElement.setAttribute("data-theme", "dark");\n');
        return;
      }
      if (STATIC_FILES[pathname] && method === 'GET') {
        const [file, contentType] = STATIC_FILES[pathname];
        res.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': 'no-store' });
        res.end(readFileSync(join(__dirname, file), 'utf-8'));
        return;
      }

      const key = `${method} ${pathname}`;
      const handler = apiHandlers[key];
      if (handler) {
        let data = Object.fromEntries(url.searchParams.entries());
        if (method === 'POST') {
          const chunks = [];
          for await (const chunk of req) chunks.push(chunk);
          const raw = Buffer.concat(chunks).toString('utf-8').trim();
          if (raw) {
            try {
              data = { ...data, ...JSON.parse(raw) };
            } catch {
              res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
              res.end(JSON.stringify({ ok: false, error: 'Invalid JSON body' }));
              return;
            }
          }
        }
        const out = await handler(data);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(out));
        return;
      }

      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: String(err?.message || err) }));
    }
  });

  server.on('error', (err) => {
    if (err?.code !== 'EADDRINUSE') {
      console.error('[agy-codex-qa] B/S server error:', err.message);
    }
  });

  server.listen(port, '127.0.0.1', () => {
    console.error(`[agy-codex-qa] Local B/S dashboard listening at http://127.0.0.1:${port}/bs`);
  });
}

// 2. Antigravity SidecarApp integration (runs when spawned by Antigravity)
async function startSidecarIfAvailable() {
  let sdk = null;
  try {
    sdk = await import('sidecar_sdk');
  } catch {
    return false;
  }

  const { SidecarApp, Response } = sdk;
  const app = new SidecarApp();

  app.page('/', () => readFileSync(join(__dirname, 'index.html'), 'utf-8'));
  app.page('/bs', () => readFileSync(join(__dirname, 'bs.html'), 'utf-8'));

  for (const [route, [file, contentType]] of Object.entries(STATIC_FILES)) {
    app.api(
      route,
      () => new Response(readFileSync(join(__dirname, file), 'utf-8'), {
        contentType,
        headers: { 'Cache-Control': 'no-store' }
      }),
      'GET'
    );
  }

  for (const [key, handler] of Object.entries(apiHandlers)) {
    const [method, route] = key.split(' ');
    app.api(route, (data) => handler(data || {}), method);
  }

  app.run();
  return true;
}

startBsServer();
await startSidecarIfAvailable();
