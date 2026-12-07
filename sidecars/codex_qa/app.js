(() => {
  const POLL_RUNNING_MS = 700;
  const POLL_IDLE_MS = 1500;

  let state = null;
  let selectedProjectId = '';
  let userPickedProject = false;
  let workspaceProjectHints = []; // [{ path, slug }]
  let readingDoc = null; // { id, projectId, ... }
  let settingsOpen = false;
  let pollTimer = null;
  let lastRenderSig = '';
  let lastError = '';

  const $ = (id) => document.getElementById(id);

  // Sync :root[data-theme] with Antigravity host CSS variables from preload.js.
  function syncScheme() {
    const probe = document.createElement('span');
    probe.style.cssText = 'position:absolute;visibility:hidden;color:var(--background, #111113)';
    document.documentElement.appendChild(probe);
    const c = getComputedStyle(probe).color;
    probe.remove();
    const nums = (c.match(/[\d.]+/g) || []).map(Number);
    if (nums.length < 3) return;
    const scale = c.startsWith('color(') ? 1 : 255;
    const [r, g, b] = nums.slice(0, 3).map((v) => v / scale);
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const theme = lum < 0.5 ? 'dark' : 'light';
    if (document.documentElement.dataset.theme !== theme) {
      document.documentElement.dataset.theme = theme;
    }
  }
  syncScheme();
  new MutationObserver(() => syncScheme()).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['style']
  });

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function inlineMd(text) {
    let out = escapeHtml(text);
    out = out.replace(/`([^`]+)`/g, '<code>$1</code>');
    out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    return out;
  }

  function renderMarkdown(md) {
    const lines = String(md || '').split('\n');
    const html = [];
    let inCode = false;
    let inUl = false;
    let inTable = false;

    const closeLists = () => {
      if (inUl) { html.push('</ul>'); inUl = false; }
      if (inTable) { html.push('</tbody></table>'); inTable = false; }
    };

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.trim().startsWith('```')) {
        closeLists();
        if (!inCode) { html.push('<pre><code>'); inCode = true; }
        else { html.push('</code></pre>'); inCode = false; }
        continue;
      }
      if (inCode) {
        html.push(escapeHtml(line) + '\n');
        continue;
      }
      const trimmed = line.trim();
      if (!trimmed) {
        closeLists();
        continue;
      }
      if (trimmed.startsWith('|') && trimmed.endsWith('|')) {
        const cells = trimmed.slice(1, -1).split('|').map((c) => c.trim());
        if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue;
        if (!inTable) {
          if (inUl) { html.push('</ul>'); inUl = false; }
          html.push('<table><thead><tr>' + cells.map((c) => `<th>${inlineMd(c)}</th>`).join('') + '</tr></thead><tbody>');
          inTable = true;
        } else {
          html.push('<tr>' + cells.map((c) => `<td>${inlineMd(c)}</td>`).join('') + '</tr>');
        }
        continue;
      }
      if (inTable) { html.push('</tbody></table>'); inTable = false; }

      if (trimmed.startsWith('# ')) {
        closeLists();
        html.push(`<h1>${inlineMd(trimmed.slice(2))}</h1>`);
      } else if (trimmed.startsWith('## ')) {
        closeLists();
        html.push(`<h2>${inlineMd(trimmed.slice(3))}</h2>`);
      } else if (trimmed.startsWith('### ')) {
        closeLists();
        html.push(`<h3>${inlineMd(trimmed.slice(4))}</h3>`);
      } else if (trimmed.startsWith('> ')) {
        closeLists();
        html.push(`<blockquote>${inlineMd(trimmed.slice(2))}</blockquote>`);
      } else if (/^[-*]\s+/.test(trimmed) || /^\d+\.\s+/.test(trimmed)) {
        if (!inUl) { html.push('<ul>'); inUl = true; }
        let body = trimmed.replace(/^([-*]|\d+\.)\s+/, '');
        if (body.startsWith('[x] ') || body.startsWith('[X] ')) {
          body = `<span class="md-check">✓</span>${inlineMd(body.slice(4))}`;
        } else if (body.startsWith('[ ] ')) {
          body = `<span class="md-check" style="color:var(--qa-faint)">○</span>${inlineMd(body.slice(4))}`;
        } else {
          body = inlineMd(body);
        }
        html.push(`<li>${body}</li>`);
      } else {
        closeLists();
        html.push(`<p>${inlineMd(trimmed)}</p>`);
      }
    }
    closeLists();
    if (inCode) html.push('</code></pre>');
    return html.join('');
  }

  function showToast(msg) {
    const el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(window._qaToast);
    window._qaToast = setTimeout(() => el.classList.add('hidden'), 2400);
  }

  function sidecarFetch(path, options = {}) {
    if (window.sidecar && typeof window.sidecar.fetch === 'function') {
      return window.sidecar.fetch(path, options);
    }
    return fetch(path, options);
  }

  async function apiGet(path) {
    const res = await sidecarFetch(path, { method: 'GET', cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  async function apiPost(path, body = {}) {
    const res = await sidecarFetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  function formatElapsed(startedAt) {
    const sec = Math.max(0, Math.floor((Date.now() - Number(startedAt || Date.now())) / 1000));
    const mm = String(Math.floor(sec / 60)).padStart(2, '0');
    const ss = String(sec % 60).padStart(2, '0');
    return `${mm}:${ss}`;
  }

  function formatAge(updatedAt) {
    if (!updatedAt) return '刚刚';
    const sec = Math.max(0, Math.floor((Date.now() - Number(updatedAt)) / 1000));
    if (sec <= 2) return '刚刚';
    if (sec < 60) return `${sec} 秒前`;
    return `${Math.floor(sec / 60)} 分 ${sec % 60} 秒前`;
  }

  function slugify(name) {
    return String(name || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '');
  }

  function parseWorkspaceHints(uris) {
    return (uris || []).map((uri) => {
      let fsPath = String(uri || '');
      if (fsPath.startsWith('file://')) {
        try {
          fsPath = decodeURIComponent(new URL(fsPath).pathname);
        } catch {
          fsPath = fsPath.replace(/^file:\/\//, '');
        }
      }
      fsPath = fsPath.replace(/\/+$/, '');
      const base = fsPath.split('/').pop() || '';
      return { path: fsPath, slug: slugify(base) };
    }).filter((h) => h.path || h.slug);
  }

  function matchWorkspaceProject(projects) {
    if (!workspaceProjectHints.length || !projects.length) return '';
    for (const hint of workspaceProjectHints) {
      const byPath = projects.find((p) => p.path && p.path.replace(/\/+$/, '') === hint.path);
      if (byPath) return byPath.id;
      const bySlug = projects.find((p) => p.id === hint.slug || slugify(p.name) === hint.slug);
      if (bySlug) return bySlug.id;
    }
    return '';
  }

  function currentProject() {
    if (!state || !state.projects.length) return null;
    return state.projects.find((p) => p.id === selectedProjectId) || state.projects[0];
  }

  function allRunningTasks() {
    if (!state) return [];
    const byProj = new Map();
    for (const t of state.activeTasks || []) {
      if (t && t.status === 'running') byProj.set(t.projectId || '', t);
    }
    for (const p of state.projects || []) {
      if (p.activeTask && p.activeTask.status === 'running') {
        byProj.set(p.activeTask.projectId || p.id, p.activeTask);
      }
    }
    if (state.activeTask && state.activeTask.status === 'running') {
      const key = state.activeTask.projectId || '';
      if (!byProj.has(key)) byProj.set(key, state.activeTask);
    }
    return [...byProj.values()];
  }

  function activeTaskForProject(proj) {
    if (!proj) return null;
    if (proj.activeTask && proj.activeTask.status === 'running') return proj.activeTask;
    const running = allRunningTasks();
    return running.find((t) => !t.projectId || t.projectId === proj.id) || null;
  }

  function otherRunningTasks(proj) {
    const pid = proj?.id || '';
    return allRunningTasks().filter((t) => t.projectId && t.projectId !== pid);
  }

  async function openBs(extra = {}) {
    const proj = currentProject();
    const payload = { projectId: proj?.id || '', ...extra };
    try {
      const res = await apiPost('/api/open-browser', payload);
      if (res?.url) showToast(`已在浏览器打开 ${res.url}`);
    } catch {
      const port = state?.config?.bsPort || 18765;
      const qs = new URLSearchParams();
      if (payload.projectId) qs.set('project', payload.projectId);
      if (payload.docId) qs.set('doc', payload.docId);
      if (payload.tab) qs.set('tab', payload.tab);
      const url = `http://127.0.0.1:${port}/bs${qs.toString() ? `?${qs.toString()}` : ''}`;
      window.open(url, '_blank', 'noopener');
      showToast(`请打开 ${url}`);
    }
  }

  async function openDoc(docId) {
    const proj = currentProject();
    if (!proj) return;
    try {
      const res = await apiGet(`/api/doc?projectId=${encodeURIComponent(proj.id)}&docId=${encodeURIComponent(docId)}`);
      if (res.ok && res.doc) {
        readingDoc = { ...res.doc, projectId: proj.id };
        lastRenderSig = '';
        render();
      } else {
        showToast('无法加载文档');
      }
    } catch {
      showToast('加载文档失败');
    }
  }

  function fileIconSvg() {
    return `<svg class="doc-row-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
      <path d="M14 2v6h6"></path>
    </svg>`;
  }

  function checkIconSvg() {
    return `<svg class="step-check" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
      <path d="M20 6L9 17l-5-5"></path>
    </svg>`;
  }

  function renderConnectionBanner() {
    const bar = $('conn-error-bar');
    if (!bar) return;
    if (!lastError || !state) {
      bar.classList.add('hidden');
      bar.innerHTML = '';
      return;
    }
    bar.classList.remove('hidden');
    bar.innerHTML = `
      <span class="truncate">连接异常（${escapeHtml(lastError)}），正在重试…</span>
      <button id="btn-retry-load" type="button" class="text-link-btn" style="color:var(--qa-fg);flex-shrink:0">重试</button>
    `;
    const btn = $('btn-retry-load');
    if (btn) btn.onclick = () => refresh();
  }

  function renderHeaderAndSubbar() {
    const proj = currentProject();
    const activeTask = activeTaskForProject(proj);
    const dot = $('status-dot');
    const roundLabel = $('round-label');

    dot.className = 'status-dot';
    if (activeTask && activeTask.status === 'running') {
      dot.classList.add('running');
      roundLabel.textContent = `验收中 · R${activeTask.round || 1}/${activeTask.maxRounds || 2}`;
      roundLabel.classList.remove('hidden');
    } else if (proj && !proj.enabled) {
      dot.classList.add('paused');
      roundLabel.classList.add('hidden');
    } else {
      dot.classList.add('idle');
      roundLabel.classList.add('hidden');
    }

    const sel = $('project-select');
    const projects = state?.projects || [];
    const currentOptions = [...sel.options].map((o) => o.value).join('|');
    const nextOptions = projects.map((p) => p.id).join('|');
    if (currentOptions !== nextOptions) {
      sel.innerHTML = projects.length
        ? projects.map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}</option>`).join('')
        : `<option value="">暂无项目</option>`;
    }
    if (proj && sel.value !== proj.id) sel.value = proj.id;

    const sw = $('gate-switch');
    const isOn = Boolean(proj?.enabled);
    sw.classList.toggle('on', isOn);
    sw.setAttribute('aria-checked', String(isOn));

    const cmdInput = $('input-test-cmd');
    if (document.activeElement !== cmdInput) {
      cmdInput.value = proj?.testCommand || '';
    }

    $('footer-port').textContent = `:${state?.config?.bsPort || 18765}`;
    $('btn-demo-run').textContent = activeTask ? '停止演示' : '演示一次任务';
  }

  function renderActiveTask(task) {
    const sig = JSON.stringify({
      mode: 'active',
      id: task.id,
      projectId: task.projectId || '',
      round: task.round,
      progress: task.progress,
      meta: task.meta,
      title: task.title,
      lastActivity: task.lastActivity,
      steps: task.steps,
      logCount: (task.logs || []).length,
      lastLog: (task.logs || [])[(task.logs || []).length - 1] || ''
    });

    const footerHint = $('footer-hint');
    if (footerHint) {
      footerHint.textContent = lastError
        ? '连接异常，正在自动重试…'
        : `Codex 验证中 · 更新于 ${formatAge(task.updatedAt || task.startedAt)}`;
    }

    if (sig === lastRenderSig) {
      updateLiveClocks();
      return;
    }
    lastRenderSig = sig;

    const body = $('aux-body');
    const prevLogBox = $('live-log-box');
    const wasAtBottom = !prevLogBox || (prevLogBox.scrollHeight - prevLogBox.scrollTop - prevLogBox.clientHeight < 28);
    const prevScrollTop = prevLogBox ? prevLogBox.scrollTop : 0;

    const stepsHtml = (task.steps || []).map((step) => {
      const icon = step.status === 'done'
        ? checkIconSvg()
        : step.status === 'active'
          ? '<span class="step-spinner"></span>'
          : '<span class="step-pending-dot"></span>';
      return `
        <div class="step-row ${escapeHtml(step.status || 'pending')}">
          <span class="step-icon">${icon}</span>
          <div class="step-body">
            <div class="step-top">
              <span class="step-label">${escapeHtml(step.label)}</span>
              ${step.rightText ? `<span class="step-right">${escapeHtml(step.rightText)}</span>` : ''}
            </div>
            ${step.detail ? `<div class="step-detail truncate" title="${escapeHtml(step.detail)}">${escapeHtml(step.detail)}</div>` : ''}
          </div>
        </div>
      `;
    }).join('');

    const logsHtml = (task.logs || []).map((line) => `<div class="log-line">${escapeHtml(line)}</div>`).join('');
    const projectBadge = task.projectName ? `${task.projectName} · ` : '';

    body.innerHTML = `
      <section class="task-head">
        <div class="task-head-row">
          <span class="task-title truncate" title="${escapeHtml(task.title || '')}">${escapeHtml(task.title || 'Codex 正在验证')}</span>
          <span class="task-timer" id="live-timer">${formatElapsed(task.startedAt)}</span>
        </div>
        <div class="hairline-progress">
          <div class="hairline-progress-fill" style="width:${Math.min(100, Math.max(4, Number(task.progress || 10)))}%"></div>
        </div>
        <div class="task-meta-line">${escapeHtml(projectBadge + (task.meta || '首测冻结基线 · 源码只读防护'))}</div>
      </section>

      <section class="steps-section">
        <div class="section-bar">
          <span>执行进度</span>
          <span style="display:inline-flex;align-items:center;gap:8px;">
            <span id="live-heartbeat" class="mono">${escapeHtml(formatAge(task.updatedAt || task.startedAt))}</span>
            <button id="btn-clear-active" type="button" class="text-link-btn" title="若任务已被中断导致状态残留，点击清除">清除</button>
          </span>
        </div>
        <div class="step-list">${stepsHtml}</div>
      </section>

      <section class="log-section">
        <div class="section-bar">
          <span>实时输出</span>
          <span class="mono">${(task.logs || []).length} 行</span>
        </div>
        <div class="log-box" id="live-log-box">${logsHtml || '<div class="log-line">Codex 已启动，等待首条输出…</div>'}</div>
      </section>
    `;

    const logBox = $('live-log-box');
    if (logBox) {
      logBox.scrollTop = wasAtBottom ? logBox.scrollHeight : prevScrollTop;
    }

    const clearBtn = $('btn-clear-active');
    if (clearBtn) {
      clearBtn.onclick = async () => {
        try {
          await apiPost('/api/demo/stop', { projectId: task.projectId || currentProject()?.id || '' });
          showToast('已清除当前任务状态');
          lastRenderSig = '';
          await refresh();
        } catch (err) {
          showToast(`清除失败：${err.message}`);
        }
      };
    }
  }

  function renderDocReader(doc) {
    const sig = `doc:${doc.projectId}:${doc.id}:${doc.updatedAt}`;
    if (sig === lastRenderSig) return;
    lastRenderSig = sig;

    const body = $('aux-body');
    $('footer-hint').textContent = '原地文档阅读模式';
    const statusCls = doc.status === 'escalated' ? 'escalated' : (doc.status === 'failed' ? 'failed' : 'passed');

    body.innerHTML = `
      <div class="reader-nav">
        <button id="btn-back-docs" type="button" class="text-link-btn" style="color:var(--qa-fg)">
          ← 返回最近文档
        </button>
        <button id="btn-reader-bs" type="button" class="text-link-btn">
          大屏阅读 ↗
        </button>
      </div>
      <div class="reader-header">
        <div class="doc-row-meta">
          <span class="inline-status ${statusCls}"><span class="inline-status-dot"></span>${escapeHtml(doc.statusText || '验收报告')}</span>
          <span>·</span>
          <span>${escapeHtml(doc.updatedAt || '')}</span>
        </div>
        <h1 class="reader-title">${escapeHtml(doc.title)}</h1>
      </div>
      <article class="md-content">${renderMarkdown(doc.content)}</article>
    `;

    $('btn-back-docs').onclick = () => {
      readingDoc = null;
      lastRenderSig = '';
      render();
    };
    $('btn-reader-bs').onclick = () => openBs({ docId: doc.id, tab: 'docs' });
  }

  function renderRecentDocs(proj, otherTasks = []) {
    const docs = (proj?.docs || []).slice(0, 8);
    const sig = JSON.stringify({
      mode: 'docs',
      proj: proj?.id || '',
      docs: docs.map((d) => [d.id, d.status, d.statusText, d.summary, d.updatedAt]),
      others: otherTasks.map((t) => [t.projectId, t.id, t.round, t.maxRounds])
    });
    if (sig === lastRenderSig) return;
    lastRenderSig = sig;

    const body = $('aux-body');
    $('footer-hint').textContent = lastError ? '连接异常，正在自动重试…' : '点击任意文档原地阅读';

    const otherBannerHtml = otherTasks.map((t) => `
      <button type="button" class="other-task-banner" data-switch-project="${escapeHtml(t.projectId)}">
        <span class="other-task-left">
          <span class="status-dot running"></span>
          <span class="truncate">${escapeHtml(t.projectName || t.projectId)} 验收中 · R${t.round || 1}/${t.maxRounds || 2}</span>
        </span>
        <span style="color:var(--qa-muted);flex-shrink:0">查看 →</span>
      </button>
    `).join('');

    const bindOtherBanners = () => {
      body.querySelectorAll('[data-switch-project]').forEach((btn) => {
        btn.onclick = () => {
          selectedProjectId = btn.dataset.switchProject;
          userPickedProject = true;
          readingDoc = null;
          lastRenderSig = '';
          render();
        };
      });
    };

    if (!proj) {
      body.innerHTML = `${otherBannerHtml}<div class="empty-state">尚未登记项目。<br/>在 Antigravity 项目中触发一次 QA 或点击右上角 ↗ 进入 B/S 管理台。</div>`;
      bindOtherBanners();
      return;
    }

    if (!docs.length) {
      body.innerHTML = `
        ${otherBannerHtml}
        <div class="section-bar">
          <span>最近文档</span>
          <button id="btn-all-docs" type="button" class="text-link-btn">全部 ↗</button>
        </div>
        <div class="empty-state">
          项目 <strong>${escapeHtml(proj.name)}</strong> 暂无验证文档。<br/>
          完成代码修改后，Codex QA 生成的报告会自动出现在这里。
        </div>
      `;
      $('btn-all-docs').onclick = () => openBs({ tab: 'docs' });
      bindOtherBanners();
      return;
    }

    const rowsHtml = docs.map((d, idx) => {
      const statusCls = d.status === 'escalated' ? 'escalated' : (d.status === 'failed' ? 'failed' : 'passed');
      const divider = idx < docs.length - 1 ? '<div class="row-divider"></div>' : '';
      return `
        <button type="button" class="doc-row ${idx === 0 ? 'featured' : ''}" data-doc-id="${escapeHtml(d.id)}">
          ${fileIconSvg()}
          <div class="doc-row-content">
            <div class="doc-row-top">
              <span class="doc-row-title truncate">${escapeHtml(d.title)}</span>
              <span class="doc-row-time">${escapeHtml(d.updatedAt || '')}</span>
            </div>
            <div class="doc-row-meta">
              <span class="inline-status ${statusCls}"><span class="inline-status-dot"></span>${escapeHtml(d.statusText || '')}</span>
              <span>·</span>
              <span class="truncate">${escapeHtml(d.summary || '')}</span>
            </div>
          </div>
        </button>
        ${divider}
      `;
    }).join('');

    body.innerHTML = `
      ${otherBannerHtml}
      <div class="section-bar">
        <span>最近文档</span>
        <button id="btn-all-docs" type="button" class="text-link-btn">全部 ↗</button>
      </div>
      <div class="doc-list">${rowsHtml}</div>
    `;

    $('btn-all-docs').onclick = () => openBs({ tab: 'docs' });
    body.querySelectorAll('.doc-row').forEach((btn) => {
      btn.onclick = () => openDoc(btn.dataset.docId);
    });
    bindOtherBanners();
  }

  function renderError(errMsg) {
    const sig = `err:${errMsg}`;
    if (sig === lastRenderSig) return;
    lastRenderSig = sig;
    const body = $('aux-body');
    $('footer-hint').textContent = '连接异常，正在自动重试…';
    body.innerHTML = `
      <div class="empty-state">
        无法读取 Codex QA 状态（${escapeHtml(errMsg)}）。<br/><br/>
        <button id="btn-retry-load" type="button" class="ghost-btn">立即重试</button>
      </div>
    `;
    const btn = $('btn-retry-load');
    if (btn) btn.onclick = () => refresh();
  }

  function updateLiveClocks() {
    const proj = currentProject();
    const activeTask = activeTaskForProject(proj);
    if (!activeTask || activeTask.status !== 'running') return;
    const timer = $('live-timer');
    if (timer) timer.textContent = formatElapsed(activeTask.startedAt);
    const hb = $('live-heartbeat');
    if (hb) hb.textContent = formatAge(activeTask.updatedAt || activeTask.startedAt);
    const hint = $('footer-hint');
    if (hint && !lastError) {
      hint.textContent = `Codex 验证中 · 更新于 ${formatAge(activeTask.updatedAt || activeTask.startedAt)}`;
    }
  }

  function render() {
    renderConnectionBanner();
    if (!state) {
      if (lastError) renderError(lastError);
      return;
    }
    renderHeaderAndSubbar();

    const proj = currentProject();
    const activeTask = activeTaskForProject(proj);
    if (activeTask && activeTask.status === 'running') {
      readingDoc = null;
      renderActiveTask(activeTask);
      return;
    }

    if (readingDoc && readingDoc.projectId === selectedProjectId) {
      renderDocReader(readingDoc);
      return;
    }

    renderRecentDocs(proj, otherRunningTasks(proj));
  }

  function schedulePoll() {
    clearTimeout(pollTimer);
    const ms = allRunningTasks().length ? POLL_RUNNING_MS : POLL_IDLE_MS;
    pollTimer = setTimeout(refresh, ms);
  }

  async function refresh() {
    clearTimeout(pollTimer);
    try {
      const prevProj = currentProject();
      const prevRunning = Boolean(activeTaskForProject(prevProj));
      const next = await apiGet(`/api/state?projectId=${encodeURIComponent(selectedProjectId)}`);
      lastError = '';
      state = next;

      if (!userPickedProject) {
        const wsMatch = matchWorkspaceProject(state.projects || []);
        if (wsMatch) selectedProjectId = wsMatch;
      }

      if (!selectedProjectId || !state.projects.some((p) => p.id === selectedProjectId)) {
        selectedProjectId = state.currentProjectId || state.projects[0]?.id || '';
      }

      const nextProj = currentProject();
      const nowRunning = Boolean(activeTaskForProject(nextProj));
      if (prevRunning && !nowRunning && prevProj && nextProj && prevProj.id === nextProj.id) {
        showToast('Codex 验证已完成，最新报告已置顶');
      }
      render();
    } catch (err) {
      lastError = err?.message || '网络请求失败';
      if (!state) renderError(lastError);
      else renderConnectionBanner();
      const hint = $('footer-hint');
      if (hint) hint.textContent = '连接异常，正在自动重试…';
    } finally {
      schedulePoll();
    }
  }

  function applyWorkspaceUris(uris) {
    workspaceProjectHints = parseWorkspaceHints(uris);
    if (!userPickedProject && state) {
      const match = matchWorkspaceProject(state.projects || []);
      if (match && match !== selectedProjectId) {
        selectedProjectId = match;
        readingDoc = null;
        lastRenderSig = '';
        render();
      }
    }
  }

  function bindEvents() {
    $('btn-open-bs').onclick = () => openBs();
    $('footer-port').onclick = () => openBs();

    $('btn-settings').onclick = () => {
      settingsOpen = !settingsOpen;
      $('settings-drawer').classList.toggle('hidden', !settingsOpen);
      $('btn-settings').classList.toggle('active', settingsOpen);
    };

    $('project-select').onchange = (e) => {
      selectedProjectId = e.target.value;
      userPickedProject = true;
      readingDoc = null;
      lastRenderSig = '';
      render();
    };

    $('gate-switch').onclick = async () => {
      const proj = currentProject();
      if (!proj) return;
      const nextEnabled = !proj.enabled;
      try {
        await apiPost('/api/project/settings', { projectId: proj.id, enabled: nextEnabled });
        showToast(`${proj.name} QA 门禁已${nextEnabled ? '开启' : '暂停'}`);
        await refresh();
      } catch (err) {
        showToast(`切换门禁失败：${err.message}`);
      }
    };

    $('btn-save-cmd').onclick = async () => {
      const proj = currentProject();
      if (!proj) return;
      const testCommand = $('input-test-cmd').value.trim();
      try {
        await apiPost('/api/project/settings', { projectId: proj.id, testCommand });
        showToast('测试命令已保存');
        settingsOpen = false;
        $('settings-drawer').classList.add('hidden');
        $('btn-settings').classList.remove('active');
        await refresh();
      } catch (err) {
        showToast(`保存失败：${err.message}`);
      }
    };

    $('btn-demo-run').onclick = async () => {
      const proj = currentProject();
      try {
        if (activeTaskForProject(proj)) {
          await apiPost('/api/demo/stop', { projectId: proj?.id || '' });
          showToast('已停止演示任务');
        } else {
          settingsOpen = false;
          $('settings-drawer').classList.add('hidden');
          $('btn-settings').classList.remove('active');
          await apiPost('/api/demo/run', { projectId: proj?.id || '' });
        }
        await refresh();
      } catch (err) {
        showToast(`操作失败：${err.message}`);
      }
    };

    if (window.sidecar) {
      if (typeof window.sidecar.onWorkspaceChange === 'function') {
        window.sidecar.onWorkspaceChange((uris) => applyWorkspaceUris(uris));
      }
      if (typeof window.sidecar.getWorkspaceUris === 'function') {
        window.sidecar.getWorkspaceUris().then((uris) => applyWorkspaceUris(uris)).catch(() => {});
      }
    }
  }

  bindEvents();
  refresh();
  setInterval(updateLiveClocks, 1000);
})();
