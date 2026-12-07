let state = null;
let selectedProjectId = '';
let readingDoc = null; // { id, projectId, ... }
let settingsOpen = false;
let pollTimer = null;

const $ = (id) => document.getElementById(id);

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
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(window._qaToast);
  window._qaToast = setTimeout(() => el.classList.add('hidden'), 2200);
}

async function apiGet(path) {
  const res = await fetch(path);
  return res.json();
}

async function apiPost(path, body = {}) {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  return res.json();
}

function formatElapsed(startedAt) {
  const sec = Math.max(0, Math.floor((Date.now() - Number(startedAt || Date.now())) / 1000));
  const mm = String(Math.floor(sec / 60)).padStart(2, '0');
  const ss = String(sec % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

function currentProject() {
  if (!state || !state.projects.length) return null;
  return state.projects.find((p) => p.id === selectedProjectId) || state.projects[0];
}

async function openBs(extra = {}) {
  const proj = currentProject();
  const payload = { projectId: proj?.id || '', ...extra };
  const res = await apiPost('/api/open-browser', payload);
  if (res?.url) {
    showToast(`已在浏览器打开 ${res.url}`);
  }
}

async function openDoc(docId) {
  const proj = currentProject();
  if (!proj) return;
  const res = await apiGet(`/api/doc?projectId=${encodeURIComponent(proj.id)}&docId=${encodeURIComponent(docId)}`);
  if (res.ok && res.doc) {
    readingDoc = { ...res.doc, projectId: proj.id };
    render();
  } else {
    showToast('无法加载文档');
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

function renderHeaderAndSubbar() {
  const proj = currentProject();
  const activeTask = state?.activeTask;
  const dot = $('status-dot');
  const roundLabel = $('round-label');

  dot.className = 'status-dot';
  if (activeTask && activeTask.status === 'running') {
    dot.classList.add('running');
    roundLabel.textContent = `R${activeTask.round || 1}/${activeTask.maxRounds || 2}`;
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
  const body = $('aux-body');
  $('footer-hint').textContent = 'Codex 验证执行中 · 自动同步';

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
          ${step.detail ? `<div class="step-detail truncate">${escapeHtml(step.detail)}</div>` : ''}
        </div>
      </div>
    `;
  }).join('');

  const logsHtml = (task.logs || []).map((line) => `<div class="log-line">${escapeHtml(line)}</div>`).join('');

  body.innerHTML = `
    <section class="task-head">
      <div class="task-head-row">
        <span class="task-title truncate">${escapeHtml(task.title || 'Codex 正在验证')}</span>
        <span class="task-timer" id="live-timer">${formatElapsed(task.startedAt)}</span>
      </div>
      <div class="hairline-progress">
        <div class="hairline-progress-fill" style="width:${Math.min(100, Math.max(4, Number(task.progress || 10)))}%"></div>
      </div>
      <div class="task-meta-line">${escapeHtml(task.meta || '首测冻结基线 · 源码只读防护')}</div>
    </section>

    <section class="steps-section">
      <div class="section-bar"><span>执行进度</span></div>
      <div class="step-list">${stepsHtml}</div>
    </section>

    <section class="log-section">
      <div class="section-bar"><span>实时输出</span></div>
      <div class="log-box" id="live-log-box">${logsHtml || '<div class="log-line">等待 Codex 输出…</div>'}</div>
    </section>
  `;

  const logBox = $('live-log-box');
  if (logBox) logBox.scrollTop = logBox.scrollHeight;
}

function renderDocReader(doc) {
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
    render();
  };
  $('btn-reader-bs').onclick = () => openBs({ docId: doc.id, tab: 'docs' });
}

function renderRecentDocs(proj) {
  const body = $('aux-body');
  $('footer-hint').textContent = '点击任意文档原地阅读';

  if (!proj) {
    body.innerHTML = `<div class="empty-state">尚未登记项目。<br/>在 Antigravity 项目中触发一次 QA 或点击右上角 ↗ 进入 B/S 管理台。</div>`;
    return;
  }

  const docs = (proj.docs || []).slice(0, 6);
  if (!docs.length) {
    body.innerHTML = `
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
}

function render() {
  if (!state) return;
  renderHeaderAndSubbar();

  const activeTask = state.activeTask;
  if (activeTask && activeTask.status === 'running') {
    readingDoc = null;
    renderActiveTask(activeTask);
    return;
  }

  if (readingDoc && readingDoc.projectId === selectedProjectId) {
    renderDocReader(readingDoc);
    return;
  }

  renderRecentDocs(currentProject());
}

async function refresh() {
  try {
    const prevRunning = Boolean(state?.activeTask?.status === 'running');
    const next = await apiGet(`/api/state?projectId=${encodeURIComponent(selectedProjectId)}`);
    state = next;
    if (!selectedProjectId || !state.projects.some((p) => p.id === selectedProjectId)) {
      selectedProjectId = state.currentProjectId || state.projects[0]?.id || '';
    }
    const nowRunning = Boolean(state?.activeTask?.status === 'running');
    if (prevRunning && !nowRunning) {
      showToast('Codex 验证已完成，最新报告已置顶');
    }
    render();
  } catch {
    // Ignore transient poll errors.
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
    readingDoc = null;
    render();
  };

  $('gate-switch').onclick = async () => {
    const proj = currentProject();
    if (!proj) return;
    const nextEnabled = !proj.enabled;
    await apiPost('/api/project/settings', { projectId: proj.id, enabled: nextEnabled });
    showToast(`${proj.name} QA 门禁已${nextEnabled ? '开启' : '暂停'}`);
    await refresh();
  };

  $('btn-save-cmd').onclick = async () => {
    const proj = currentProject();
    if (!proj) return;
    const testCommand = $('input-test-cmd').value.trim();
    await apiPost('/api/project/settings', { projectId: proj.id, testCommand });
    showToast('测试命令已保存');
    settingsOpen = false;
    $('settings-drawer').classList.add('hidden');
    $('btn-settings').classList.remove('active');
    await refresh();
  };

  $('btn-demo-run').onclick = async () => {
    const proj = currentProject();
    if (state?.activeTask?.status === 'running') {
      await apiPost('/api/demo/stop');
      showToast('已停止演示任务');
    } else {
      settingsOpen = false;
      $('settings-drawer').classList.add('hidden');
      $('btn-settings').classList.remove('active');
      await apiPost('/api/demo/run', { projectId: proj?.id || '' });
    }
    await refresh();
  };
}

bindEvents();
refresh();
pollTimer = setInterval(refresh, 1200);
