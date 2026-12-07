import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';

export const HUB_DIR = process.env.AGY_CODEX_QA_HOME || join(homedir(), '.codex-qa-hub');
const CONFIG_PATH = join(HUB_DIR, 'config.json');
const ACTIVE_TASK_PATH = join(HUB_DIR, 'active_task.json');
const PROJECTS_DIR = join(HUB_DIR, 'projects');

export const DEFAULT_TEST_PATTERNS = [
  'tests/**',
  'test/**',
  'androidTest/**',
  '__tests__/**',
  'spec/**',
  'specs/**',
  '*.test.*',
  '*.spec.*',
  '*_test.go',
  '*_test.py',
  'test_*.py',
  '*Test.java',
  '*Tests.java',
  '*Test.kt',
  '*Tests.kt',
  '*Test.swift',
  '*Tests.swift',
  '*Tests.m',
  '*Tests.cs',
  '*_test.rs',
  '*_spec.rb',
  '*Test.php'
];

export const DEFAULT_CONFIG = {
  bsPort: 18765,
  maxRounds: 2,
  newProjectDefaultEnabled: true,
  skipWhenAskingUser: true,
  testFilePatterns: DEFAULT_TEST_PATTERNS,
  // Codex CLI runtime options used by the Stop hook.
  codexBin: '',
  codexModel: '',
  codexSandbox: 'workspace-write',
  codexTimeoutSec: 1500,
  projects: {}
};

function ensureDir(dir) {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
}

function readJson(filePath, fallback) {
  try {
    return JSON.parse(readFileSync(filePath, 'utf-8'));
  } catch {
    return fallback;
  }
}

function writeJson(filePath, data) {
  ensureDir(join(filePath, '..'));
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
  writeFileSync(tmpPath, JSON.stringify(data, null, 2) + '\n', 'utf-8');
  renameSync(tmpPath, filePath);
}

export function slugifyProject(nameOrPath) {
  const base = basename(String(nameOrPath || 'default')).trim() || 'default';
  return base.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'default';
}

export function initStore() {
  ensureDir(HUB_DIR);
  ensureDir(PROJECTS_DIR);
  if (!existsSync(CONFIG_PATH)) {
    seedDemoData();
  }
}

export function loadConfig() {
  initStore();
  const raw = readJson(CONFIG_PATH, {});
  return {
    ...DEFAULT_CONFIG,
    ...raw,
    testFilePatterns: Array.isArray(raw.testFilePatterns) && raw.testFilePatterns.length
      ? raw.testFilePatterns
      : [...DEFAULT_TEST_PATTERNS],
    projects: raw.projects && typeof raw.projects === 'object' ? raw.projects : {}
  };
}

export function saveConfig(next) {
  ensureDir(HUB_DIR);
  writeJson(CONFIG_PATH, next);
  return next;
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code !== 'ESRCH';
  }
}

function projectActiveTaskPath(projectId) {
  return join(projectDir(projectId), 'active_task.json');
}

const STALE_NO_PID_MS = 15 * 60 * 1000;

function readLiveTaskFile(filePath) {
  if (!existsSync(filePath)) return null;
  const task = readJson(filePath, null);
  if (!task || task.status === 'idle') return null;
  if (Number.isInteger(task.pid) && !isPidAlive(task.pid)) {
    try { rmSync(filePath, { force: true }); } catch { /* ignore */ }
    return null;
  }
  const isDemo = String(task.id || '').startsWith('DEMO-');
  const lastBeat = Number(task.updatedAt || task.startedAt || 0);
  if (!Number.isInteger(task.pid) && !isDemo && lastBeat > 0 && Date.now() - lastBeat > STALE_NO_PID_MS) {
    try { rmSync(filePath, { force: true }); } catch { /* ignore */ }
    return null;
  }
  return task;
}

export function loadProjectActiveTask(projectId) {
  initStore();
  if (!projectId) return null;
  const local = readLiveTaskFile(projectActiveTaskPath(projectId));
  if (local) return local;
  const legacy = readLiveTaskFile(ACTIVE_TASK_PATH);
  if (legacy && legacy.projectId === projectId) return legacy;
  return null;
}

export function loadActiveTasks() {
  initStore();
  const byProject = new Map();
  const cfg = readJson(CONFIG_PATH, {});
  const projectIds = new Set(Object.keys(cfg.projects || {}));
  try {
    for (const entry of readdirSync(PROJECTS_DIR)) projectIds.add(entry);
  } catch { /* ignore */ }
  for (const id of projectIds) {
    const t = readLiveTaskFile(projectActiveTaskPath(id));
    if (t) byProject.set(t.projectId || id, t);
  }
  const legacy = readLiveTaskFile(ACTIVE_TASK_PATH);
  if (legacy && !byProject.has(legacy.projectId || '')) {
    byProject.set(legacy.projectId || '', legacy);
  }
  return [...byProject.values()];
}

export function loadActiveTask(projectId = '') {
  initStore();
  if (projectId) return loadProjectActiveTask(projectId);
  const legacy = readLiveTaskFile(ACTIVE_TASK_PATH);
  if (legacy) return legacy;
  return loadActiveTasks()[0] || null;
}

export function saveActiveTask(task, projectId = '') {
  initStore();
  if (!task) {
    const pid = String(projectId || '').trim();
    if (pid) {
      const pFile = projectActiveTaskPath(pid);
      if (existsSync(pFile)) rmSync(pFile, { force: true });
      const legacy = readJson(ACTIVE_TASK_PATH, null);
      if (!legacy || !legacy.projectId || legacy.projectId === pid || (Number.isInteger(legacy.pid) && !isPidAlive(legacy.pid))) {
        if (existsSync(ACTIVE_TASK_PATH)) rmSync(ACTIVE_TASK_PATH, { force: true });
      }
      return null;
    }
    if (existsSync(ACTIVE_TASK_PATH)) rmSync(ACTIVE_TASK_PATH, { force: true });
    try {
      for (const entry of readdirSync(PROJECTS_DIR)) {
        const pFile = projectActiveTaskPath(entry);
        if (existsSync(pFile)) rmSync(pFile, { force: true });
      }
    } catch { /* ignore */ }
    return null;
  }
  const targetProjectId = String(projectId || task.projectId || '').trim();
  if (targetProjectId) {
    writeJson(projectActiveTaskPath(targetProjectId), task);
  }
  writeJson(ACTIVE_TASK_PATH, task);
  return task;
}

function projectDir(projectId) {
  return join(PROJECTS_DIR, projectId);
}

export function listProjectDocs(projectId) {
  const idxPath = join(projectDir(projectId), 'docs.json');
  const docs = readJson(idxPath, []);
  return Array.isArray(docs) ? docs : [];
}

export function getProjectDoc(projectId, docId) {
  const docs = listProjectDocs(projectId);
  const meta = docs.find((d) => d.id === docId);
  if (!meta) return null;
  const mdPath = join(projectDir(projectId), 'docs', `${docId}.md`);
  const content = existsSync(mdPath) ? readFileSync(mdPath, 'utf-8') : (meta.content || '');
  return { ...meta, content };
}

export function addProjectDoc(projectId, docMeta, markdownContent) {
  const pDir = projectDir(projectId);
  const docsDir = join(pDir, 'docs');
  ensureDir(docsDir);
  writeFileSync(join(docsDir, `${docMeta.id}.md`), markdownContent, 'utf-8');
  const docs = listProjectDocs(projectId).filter((d) => d.id !== docMeta.id);
  docs.unshift(docMeta);
  writeJson(join(pDir, 'docs.json'), docs);
  return docMeta;
}

export function listProjectRuns(projectId) {
  const runsPath = join(projectDir(projectId), 'runs.json');
  const runs = readJson(runsPath, []);
  return Array.isArray(runs) ? runs : [];
}

export function upsertProjectRun(projectId, run) {
  const runs = listProjectRuns(projectId).filter((r) => r.id !== run.id);
  runs.unshift(run);
  writeJson(join(projectDir(projectId), 'runs.json'), runs);
  return run;
}

export function addProjectSuggestions(projectId, items = []) {
  if (!items.length) return [];
  const list = listProjectSuggestions(projectId);
  const known = new Set(list.map((s) => s.id));
  const fresh = items.filter((s) => !known.has(s.id));
  writeJson(join(projectDir(projectId), 'suggestions.json'), [...fresh, ...list]);
  return fresh;
}

export function projectDataDir(projectId) {
  return projectDir(projectId);
}

export function listProjectSuggestions(projectId) {
  const sugPath = join(projectDir(projectId), 'suggestions.json');
  const list = readJson(sugPath, []);
  return Array.isArray(list) ? list : [];
}

export function updateSuggestionStatus(projectId, suggestionId, status) {
  const allowed = new Set(['pending', 'adopted', 'ignored']);
  if (!allowed.has(status)) return null;
  const list = listProjectSuggestions(projectId);
  const target = list.find((s) => s.id === suggestionId);
  if (!target) return null;
  target.status = status;
  writeJson(join(projectDir(projectId), 'suggestions.json'), list);
  return target;
}

export function updateProjectSettings(projectId, patch = {}) {
  const cfg = loadConfig();
  const existing = cfg.projects[projectId];
  if (!existing) return null;
  if (typeof patch.enabled === 'boolean') existing.enabled = patch.enabled;
  if (typeof patch.testCommand === 'string') existing.testCommand = patch.testCommand.trim();
  if (typeof patch.path === 'string' && patch.path.trim()) existing.path = patch.path.trim();
  if (typeof patch.name === 'string' && patch.name.trim()) existing.name = patch.name.trim();
  cfg.projects[projectId] = existing;
  saveConfig(cfg);
  return existing;
}

export function updateGlobalSettings(patch = {}) {
  const cfg = loadConfig();
  if (Number.isInteger(patch.maxRounds) && patch.maxRounds >= 1 && patch.maxRounds <= 5) {
    cfg.maxRounds = patch.maxRounds;
  }
  if (typeof patch.newProjectDefaultEnabled === 'boolean') {
    cfg.newProjectDefaultEnabled = patch.newProjectDefaultEnabled;
  }
  if (typeof patch.skipWhenAskingUser === 'boolean') {
    cfg.skipWhenAskingUser = patch.skipWhenAskingUser;
  }
  if (Array.isArray(patch.testFilePatterns)) {
    const cleaned = patch.testFilePatterns.map((s) => String(s).trim()).filter(Boolean);
    if (cleaned.length) cfg.testFilePatterns = cleaned;
  }
  saveConfig(cfg);
  return cfg;
}

export function registerProject(name, projectPath = '') {
  const cfg = loadConfig();
  const id = slugifyProject(name || projectPath);
  const existing = cfg.projects[id];
  if (!existing) {
    cfg.projects[id] = {
      id,
      name: name || basename(projectPath) || id,
      path: projectPath || '',
      enabled: cfg.newProjectDefaultEnabled,
      testCommand: '',
      createdAt: new Date().toISOString()
    };
    saveConfig(cfg);
    ensureDir(join(projectDir(id), 'docs'));
  } else if (projectPath && (existing.isDemo || !existing.path)) {
    const wasDemo = Boolean(existing.isDemo);
    existing.path = projectPath;
    if (name) existing.name = name;
    if (wasDemo) {
      delete existing.isDemo;
      existing.testCommand = '';
    }
    cfg.projects[id] = existing;
    saveConfig(cfg);
    ensureDir(join(projectDir(id), 'docs'));
  }
  return cfg.projects[id];
}

export function buildFullState(requestedProjectId = '') {
  const cfg = loadConfig();
  const activeTasks = loadActiveTasks();
  const activeByProject = new Map(activeTasks.map((t) => [t.projectId || '', t]));

  const projects = Object.values(cfg.projects).map((p) => {
    const docs = listProjectDocs(p.id);
    const runs = listProjectRuns(p.id);
    const suggestions = listProjectSuggestions(p.id);
    return {
      ...p,
      docCount: docs.length,
      pendingSuggestions: suggestions.filter((s) => s.status === 'pending').length,
      activeTask: activeByProject.get(p.id) || null,
      docs,
      runs,
      suggestions
    };
  });

  let currentProjectId = requestedProjectId;
  if (!currentProjectId || !cfg.projects[currentProjectId]) {
    const firstActive = activeTasks.find((t) => cfg.projects[t.projectId]);
    currentProjectId = firstActive?.projectId || projects[0]?.id || '';
  }

  const activeTask = activeByProject.get(currentProjectId) || activeTasks[0] || null;

  return {
    config: {
      bsPort: cfg.bsPort,
      maxRounds: cfg.maxRounds,
      newProjectDefaultEnabled: cfg.newProjectDefaultEnabled,
      skipWhenAskingUser: cfg.skipWhenAskingUser,
      testFilePatterns: cfg.testFilePatterns
    },
    hubDir: HUB_DIR,
    currentProjectId,
    projects,
    activeTask,
    activeTasks,
    hasDemoData: projects.some((p) => p.isDemo)
  };
}

export function clearDemoData() {
  const cfg = loadConfig();
  for (const [id, proj] of Object.entries(cfg.projects)) {
    if (proj.isDemo) {
      delete cfg.projects[id];
      const pDir = projectDir(id);
      if (existsSync(pDir)) rmSync(pDir, { recursive: true, force: true });
    }
  }
  saveConfig(cfg);
  saveActiveTask(null);
  return buildFullState();
}

export function seedDemoData() {
  ensureDir(HUB_DIR);
  ensureDir(PROJECTS_DIR);

  const cfg = {
    ...DEFAULT_CONFIG,
    projects: {
      termlo: {
        id: 'termlo',
        name: 'termlo',
        path: '/Users/gaox/code/termlo',
        enabled: true,
        testCommand: 'npm test',
        isDemo: true,
        createdAt: '2026-12-05T10:00:00Z'
      },
      'ai-live': {
        id: 'ai-live',
        name: 'ai-live',
        path: '/Users/gaox/code/ai-live',
        enabled: true,
        testCommand: 'pytest -q',
        isDemo: true,
        createdAt: '2026-11-19T08:30:00Z'
      }
    }
  };
  saveConfig(cfg);

  // termlo docs
  const termloDir = projectDir('termlo');
  ensureDir(join(termloDir, 'docs'));

  const termloDocs = [
    {
      id: 'doc-termlo-012',
      title: '终端分屏与快捷键重绑 · 验收报告',
      status: 'passed',
      statusText: '通过 R2',
      summary: '2 Bug 已修复 · 2 条建议',
      conversationTitle: '终端分屏与快捷键重绑',
      updatedAt: '12分钟前',
      type: '验收报告'
    },
    {
      id: 'doc-termlo-009',
      title: 'SSH 自动重连 · 2 轮争议单',
      status: 'escalated',
      statusText: '待裁决',
      summary: '认证错误码分歧待确认',
      conversationTitle: 'SSH 会话断线自动重连',
      updatedAt: '昨天',
      type: '争议裁决单'
    },
    {
      id: 'doc-termlo-007',
      title: '多标签页持久化 · 测试报告',
      status: 'passed',
      statusText: '通过 R1',
      summary: '首测通过 · 新增 5 条用例',
      conversationTitle: '多标签页会话持久化',
      updatedAt: '3天前',
      type: '测试报告'
    },
    {
      id: 'doc-termlo-005',
      title: '快捷键冲突检测 · 测试计划',
      status: 'passed',
      statusText: '通过 R1',
      summary: '冻结基线 4 条用例',
      conversationTitle: '全局快捷键注册表重构',
      updatedAt: '5天前',
      type: '测试计划'
    }
  ];
  writeJson(join(termloDir, 'docs.json'), termloDocs);

  writeFileSync(join(termloDir, 'docs', 'doc-termlo-012.md'), `# 终端分屏与快捷键重绑 · 验收报告

> 所属项目：\`termlo\` · 会话：终端分屏与快捷键重绑 · 结论：**0 Bug 通过（R2/2）**

## 1. 首测冻结基线（严禁复验扩散）
- [x] **TC-01** 横向 / 纵向分屏状态同步与父子容器映射
- [x] **TC-02** 连续关闭多个分屏后焦点不指向已销毁 paneId
- [x] **TC-03** 空快捷键绑定拦截与冲突键位自动回退
- [x] **TC-04** 窗口缩放时各子 PTY 尺寸同步重算

## 2. Codex 新增 / 维护测试文件
- \`tests/split-pane.test.ts\`（新增 6 条边界用例）
- \`tests/keymap.test.ts\`（新增 4 条校验用例）
- 业务源码只读校验：**已核验 6 个业务文件，0 次越界修改**

## 3. Bug 修复程度跟踪
| 编号 | 位置 | 问题描述 | R1 初测 | R2 复验 |
| :--- | :--- | :--- | :---: | :---: |
| BUG-1 | \`src/pane/manager.ts:142\` | 连续关闭两个分屏后焦点空指针崩溃 | unfixed | **fixed（彻底修复）** |
| BUG-2 | \`src/keymap/registry.ts:67\` | 绑定空字符串快捷键未拦截导致输入失效 | unfixed | **fixed（彻底修复）** |

## 4. 非 Bug 优化建议（仅供用户决定是否采纳）
1. \`src/pane/manager.ts\` 中的 \`splitTree\` 递归查找超过 60 行，可拆为独立 \`tree-utils.ts\`。
2. 窗口 \`resize\` 事件建议增加 50ms 防抖，减少高频向 PTY 发送 \`SIGWINCH\`。
`, 'utf-8');

  writeFileSync(join(termloDir, 'docs', 'doc-termlo-009.md'), `# SSH 自动重连 · 2 轮熔断争议单

> 所属项目：\`termlo\` · 状态：**已达 2 轮死磕上限，停止自动打回，等待人工裁决**

## 争议焦点：\`BUG-1\` 认证失败停止重试判定
- **Gemini（开发方异议）**：底层 \`ssh2\` 库认证失败仅抛出 \`Error("All configured authentication methods failed")\`，对象上不存在 HTTP \`401\` 状态码。
- **Codex（测试方断言）**：\`tests/ssh-reconnect.test.ts\` 按内部封装异常 \`{ code: 401 }\` 进行 Mock 断言。

## 安全防护记录
- R1 中检测到 Codex 误修改 \`src/ssh/client.ts\`，Hook 已自动将其精准恢复为 Gemini 原版快照。

## 需要你拍板
确认统一按 \`ssh2\` 原生消息匹配，还是先补一层内部错误码封装，回复后即可继续。
`, 'utf-8');

  writeFileSync(join(termloDir, 'docs', 'doc-termlo-007.md'), `# 多标签页持久化 · 测试报告

> 结论：**R1 首测一次性通过（0 Bug）**

## 覆盖用例（\`tests/session-persist.test.ts\`）
- [x] 正常退出并重启后完整恢复标签顺序与激活态
- [x] 持久化 JSON 文件损坏时安全降级为空工作台
- [x] 高频连续写入不产生半截文件（原子重命名验证）
- [x] 超过 30 个标签页时滚动索引不越界
- [x] 含中文目录路径的会话正确序列化与恢复
`, 'utf-8');

  writeFileSync(join(termloDir, 'docs', 'doc-termlo-005.md'), `# 快捷键冲突检测 · 测试计划

> 结论：**R1 首测一次性通过（0 Bug）**

## 冻结基线
- [x] TC-01 默认键位表无重复冲突
- [x] TC-02 用户自定义键位覆盖时弹出冲突提示
- [x] TC-03 取消覆盖保持原有绑定不变
- [x] TC-04 macOS \`Cmd\` 与 Linux \`Ctrl\` 修饰键归一化
`, 'utf-8');

  writeJson(join(termloDir, 'runs.json'), [
    {
      id: 'TASK-012',
      conversationTitle: '终端分屏与快捷键重绑',
      status: 'passed',
      rounds: 2,
      maxRounds: 2,
      updatedAt: '12分钟前',
      docId: 'doc-termlo-012',
      frozenBaseline: ['TC-01 分屏状态同步', 'TC-02 连续关闭分屏不崩溃', 'TC-03 空键位拦截与冲突回退', 'TC-04 窗口缩放 PTY 重算'],
      testFiles: ['tests/split-pane.test.ts', 'tests/keymap.test.ts'],
      sourceGuard: '已校验 6 个业务文件，0 次越界',
      bugs: [
        { id: 'BUG-1', file: 'src/pane/manager.ts:142', title: '连续关闭两个分屏后焦点空指针', r1: 'unfixed', r2: 'fixed' },
        { id: 'BUG-2', file: 'src/keymap/registry.ts:67', title: '空快捷键未拦截导致输入失效', r1: 'unfixed', r2: 'fixed' }
      ]
    },
    {
      id: 'TASK-009',
      conversationTitle: 'SSH 会话断线自动重连',
      status: 'escalated',
      rounds: 2,
      maxRounds: 2,
      updatedAt: '昨天',
      docId: 'doc-termlo-009',
      frozenBaseline: ['TC-01 指数退避重连', 'TC-02 认证失败停止重试', 'TC-03 手动断开不自动重连'],
      testFiles: ['tests/ssh-reconnect.test.ts'],
      sourceGuard: '拦截并回滚 1 个越界业务文件 (src/ssh/client.ts)',
      bugs: [
        { id: 'BUG-1', file: 'src/ssh/reconnect.ts:88', title: '认证失败错误码判定分歧（Gemini 提出异议）', r1: 'unfixed', r2: 'partial' }
      ]
    }
  ]);

  writeJson(join(termloDir, 'suggestions.json'), [
    {
      id: 'SUG-1',
      taskId: 'TASK-012',
      conversationTitle: '终端分屏与快捷键重绑',
      category: '可维护性',
      content: 'src/pane/manager.ts 中的 splitTree 递归查找超过 60 行，可考虑拆为独立的 tree-utils.ts，便于后续扩展拖拽换位。',
      status: 'pending'
    },
    {
      id: 'SUG-2',
      taskId: 'TASK-012',
      conversationTitle: '终端分屏与快捷键重绑',
      category: '性能优化',
      content: 'resize 事件建议增加 50ms debounce，避免快速拖拉窗口时高频向 PTY 发送 SIGWINCH。',
      status: 'pending'
    }
  ]);

  // ai-live docs
  const aiLiveDir = projectDir('ai-live');
  ensureDir(join(aiLiveDir, 'docs'));

  writeJson(join(aiLiveDir, 'docs.json'), [
    {
      id: 'doc-ailive-004',
      title: 'Live Glasses 音视频流同步 · 验收报告',
      status: 'passed',
      statusText: '通过 R1',
      summary: '首测通过 · 音视频时间戳校验全绿',
      conversationTitle: 'Live Glasses Connection',
      updatedAt: '18天前',
      type: '验收报告'
    }
  ]);

  writeFileSync(join(aiLiveDir, 'docs', 'doc-ailive-004.md'), `# Live Glasses 音视频流同步 · 验收报告

> 所属项目：\`ai-live\` · 会话：Live Glasses Connection · 结论：**0 Bug 通过（R1/2）**

## 冻结用例执行结果（\`tests/test_stream_sync.py\`）
- [x] **TC-01** 蓝牙断链重连时音频环形缓冲不溢出
- [x] **TC-02** 视频帧与音频采样时间戳保持单调递增
- [x] **TC-03** 弱网丢包超过 30% 时优雅降级不卡死主循环

## 建议（非 Bug）
- \`audio_buffer.py\` 中的采样率常量 \`48000\` / \`16000\` 建议抽到模块顶部配置。
`, 'utf-8');

  writeJson(join(aiLiveDir, 'runs.json'), [
    {
      id: 'TASK-004',
      conversationTitle: 'Live Glasses Connection',
      status: 'passed',
      rounds: 1,
      maxRounds: 2,
      updatedAt: '18天前',
      docId: 'doc-ailive-004',
      frozenBaseline: ['TC-01 蓝牙断链缓冲不溢出', 'TC-02 帧时间戳单调递增', 'TC-03 弱网降级不卡死'],
      testFiles: ['tests/test_stream_sync.py'],
      sourceGuard: '已校验 4 个业务文件，0 次越界',
      bugs: []
    }
  ]);

  writeJson(join(aiLiveDir, 'suggestions.json'), [
    {
      id: 'SUG-3',
      taskId: 'TASK-004',
      conversationTitle: 'Live Glasses Connection',
      category: '可读性',
      content: 'audio_buffer.py 中的魔数 48000 / 16000 建议抽成顶部常量，便于后续切换采样率。',
      status: 'adopted'
    }
  ]);
}
