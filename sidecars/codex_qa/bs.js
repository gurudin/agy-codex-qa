(() => {
let state = null;
let section = 'project'; // 'project' | 'settings'
let activeTab = 'docs';  // 'docs' | 'runs' | 'suggestions'
let selectedProjectId = '';
let selectedDocId = '';
let loadedDoc = null;
let docSearch = '';
const selectedSugIds = new Set();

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

  for (const line of lines) {
    if (line.trim().startsWith('```')) {
      closeLists();
      if (!inCode) { html.push('<pre><code>'); inCode = true; }
      else { html.push('</code></pre>'); inCode = false; }
      continue;
    }
    if (inCode) { html.push(escapeHtml(line) + '\n'); continue; }
    const trimmed = line.trim();
    if (!trimmed) { closeLists(); continue; }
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
    if (trimmed.startsWith('# ')) { closeLists(); html.push(`<h1>${inlineMd(trimmed.slice(2))}</h1>`); }
    else if (trimmed.startsWith('## ')) { closeLists(); html.push(`<h2>${inlineMd(trimmed.slice(3))}</h2>`); }
    else if (trimmed.startsWith('### ')) { closeLists(); html.push(`<h3>${inlineMd(trimmed.slice(4))}</h3>`); }
    else if (trimmed.startsWith('> ')) { closeLists(); html.push(`<blockquote>${inlineMd(trimmed.slice(2))}</blockquote>`); }
    else if (/^[-*]\s+/.test(trimmed) || /^\d+\.\s+/.test(trimmed)) {
      if (!inUl) { html.push('<ul>'); inUl = true; }
      let body = trimmed.replace(/^([-*]|\d+\.)\s+/, '');
      if (body.startsWith('[x] ') || body.startsWith('[X] ')) body = `<span class="md-check">✓</span>${inlineMd(body.slice(4))}`;
      else if (body.startsWith('[ ] ')) body = `<span class="md-check" style="color:var(--qa-faint)">○</span>${inlineMd(body.slice(4))}`;
      else body = inlineMd(body);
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
  clearTimeout(window._bsToast);
  window._bsToast = setTimeout(() => el.classList.add('hidden'), 2400);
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

function currentProject() {
  if (!state || !state.projects.length) return null;
  return state.projects.find((p) => p.id === selectedProjectId) || state.projects[0];
}

async function ensureDocLoaded(projectId, docId) {
  if (!projectId || !docId) { loadedDoc = null; return; }
  if (loadedDoc && loadedDoc.projectId === projectId && loadedDoc.id === docId) return;
  const res = await apiGet(`/api/doc?projectId=${encodeURIComponent(projectId)}&docId=${encodeURIComponent(docId)}`);
  loadedDoc = res.ok && res.doc ? { ...res.doc, projectId } : null;
}

function renderSidebar() {
  const projects = state?.projects || [];
  $('bs-port-tag').textContent = `:${state?.config?.bsPort || 18765}`;
  $('bs-proj-count').textContent = String(projects.length);
  $('bs-hub-path').textContent = state?.hubDir || '~/.codex-qa-hub';

  const dot = $('bs-dot');
  dot.className = 'status-dot ' + (state?.activeTask?.status === 'running' ? 'running' : 'idle');

  $('bs-btn-clear-demo').classList.toggle('hidden', !state?.hasDemoData);
  $('bs-btn-seed-demo').classList.toggle('hidden', Boolean(state?.hasDemoData));

  const listEl = $('bs-proj-list');
  listEl.innerHTML = projects.map((p) => {
    const active = section === 'project' && p.id === selectedProjectId;
    return `
      <div class="bs-proj-item ${active ? 'active' : ''}" data-proj-id="${escapeHtml(p.id)}">
        <div class="bs-proj-left">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="color:var(--qa-muted); flex-shrink:0">
            <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"></path>
          </svg>
          <div class="truncate">
            <div class="bs-proj-name truncate">${escapeHtml(p.name)}</div>
            <div class="bs-proj-sub">${p.docCount} 篇文档 · ${p.pendingSuggestions} 条待看建议</div>
          </div>
        </div>
        <button type="button" class="slim-switch ${p.enabled ? 'on' : ''}" data-toggle-id="${escapeHtml(p.id)}" title="开关项目 QA 门禁">
          <span class="slim-switch-thumb"></span>
        </button>
      </div>
    `;
  }).join('') || '<div class="empty-state" style="padding:16px 8px">暂无项目</div>';

  $('bs-nav-settings').classList.toggle('active', section === 'settings');

  listEl.querySelectorAll('.bs-proj-item').forEach((el) => {
    el.onclick = async () => {
      section = 'project';
      selectedProjectId = el.dataset.projId;
      const proj = currentProject();
      selectedDocId = proj?.docs?.[0]?.id || '';
      loadedDoc = null;
      await ensureDocLoaded(selectedProjectId, selectedDocId);
      render();
    };
  });

  listEl.querySelectorAll('[data-toggle-id]').forEach((btn) => {
    btn.onclick = async (ev) => {
      ev.stopPropagation();
      const pid = btn.dataset.toggleId;
      const proj = state.projects.find((x) => x.id === pid);
      if (!proj) return;
      await apiPost('/api/project/settings', { projectId: pid, enabled: !proj.enabled });
      showToast(`${proj.name} QA 门禁已${!proj.enabled ? '开启' : '暂停'}`);
      await refresh();
    };
  });
}

function renderGlobalSettings() {
  $('bs-tabs').classList.add('hidden');
  $('bs-topbar-head').innerHTML = `
    <div>
      <div style="font-size:16px; font-weight:600">全局规则与测试文件白名单</div>
      <div style="font-size:12px; color:var(--qa-muted); margin-top:2px">仅白名单匹配的测试文件允许被 Codex 修改，业务源码由 Hook 快照物理保护</div>
    </div>
  `;

  const cfg = state.config;
  $('bs-content').innerHTML = `
    <div style="max-width:720px; display:flex; flex-direction:column; gap:20px;">
      <div class="bs-panel-block">
        <div class="field-group">
          <label class="field-label" for="cfg-patterns">主流语言测试文件白名单（每行一条 Glob 规则）</label>
          <textarea id="cfg-patterns" class="flat-input mono" rows="8">${escapeHtml((cfg.testFilePatterns || []).join('\n'))}</textarea>
        </div>
      </div>

      <div class="bs-panel-block" style="display:flex; flex-direction:column; gap:14px;">
        <div style="display:flex; align-items:center; justify-content:space-between; gap:12px;">
          <div>
            <div style="font-weight:500">最大死磕复验轮次</div>
            <div style="font-size:12px; color:var(--qa-muted)">达到轮次上限仍未收敛时强制熔断，交由用户人工裁决</div>
          </div>
          <input id="cfg-max-rounds" type="number" min="1" max="5" value="${cfg.maxRounds}" class="flat-input mono" style="width:72px; text-align:center;" />
        </div>

        <div style="display:flex; align-items:center; justify-content:space-between; gap:12px;">
          <div>
            <div style="font-weight:500">新项目首次触发默认开启门禁</div>
            <div style="font-size:12px; color:var(--qa-muted)">关闭时，新项目自动录入列表但需手动开启门禁</div>
          </div>
          <button id="cfg-new-default" type="button" class="slim-switch ${cfg.newProjectDefaultEnabled ? 'on' : ''}">
            <span class="slim-switch-thumb"></span>
          </button>
        </div>

        <div style="display:flex; align-items:center; justify-content:space-between; gap:12px;">
          <div>
            <div style="font-weight:500">Gemini 向用户提问时自动放行</div>
            <div style="font-size:12px; color:var(--qa-muted)">半成品停下来向你请示确认方案时不拉起 Codex</div>
          </div>
          <button id="cfg-skip-ask" type="button" class="slim-switch ${cfg.skipWhenAskingUser ? 'on' : ''}">
            <span class="slim-switch-thumb"></span>
          </button>
        </div>
      </div>

      <div>
        <button id="cfg-save-btn" type="button" class="primary-btn">保存全局规则</button>
      </div>
    </div>
  `;

  let newDefault = cfg.newProjectDefaultEnabled;
  let skipAsk = cfg.skipWhenAskingUser;

  $('cfg-new-default').onclick = () => {
    newDefault = !newDefault;
    $('cfg-new-default').classList.toggle('on', newDefault);
  };
  $('cfg-skip-ask').onclick = () => {
    skipAsk = !skipAsk;
    $('cfg-skip-ask').classList.toggle('on', skipAsk);
  };
  $('cfg-save-btn').onclick = async () => {
    const patterns = $('cfg-patterns').value.split('\n').map((s) => s.trim()).filter(Boolean);
    const maxRounds = Number($('cfg-max-rounds').value) || 2;
    await apiPost('/api/global/settings', {
      testFilePatterns: patterns,
      maxRounds,
      newProjectDefaultEnabled: newDefault,
      skipWhenAskingUser: skipAsk
    });
    showToast('全局规则已保存');
    await refresh();
  };
}

function renderProjectMain() {
  const proj = currentProject();
  if (!proj) {
    $('bs-tabs').classList.add('hidden');
    $('bs-topbar-head').innerHTML = `<div style="font-size:16px; font-weight:600">暂无项目</div>`;
    $('bs-content').innerHTML = `<div class="empty-state">尚未有 Antigravity 项目记录。你可以点击左下角「载入演示数据」先预览效果。</div>`;
    return;
  }

  $('bs-tabs').classList.remove('hidden');
  document.querySelectorAll('.bs-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === activeTab);
  });

  $('bs-topbar-head').innerHTML = `
    <div>
      <div style="display:flex; align-items:center; gap:10px;">
        <span style="font-size:16px; font-weight:600">${escapeHtml(proj.name)}</span>
        <span class="inline-status ${proj.enabled ? 'passed' : 'escalated'}">
          <span class="inline-status-dot"></span>${proj.enabled ? '门禁运行中' : '门禁已暂停'}
        </span>
      </div>
      <div class="mono" style="font-size:12px; color:var(--qa-muted); margin-top:3px;">
        ${escapeHtml(proj.path || '未设置路径')} · 测试命令：${escapeHtml(proj.testCommand || '自动识别')}
      </div>
    </div>
    <div style="display:flex; align-items:center; gap:8px;">
      <button id="bs-demo-trigger" type="button" class="ghost-btn">演示实时验证</button>
    </div>
  `;

  $('bs-demo-trigger').onclick = async () => {
    await apiPost('/api/demo/run', { projectId: proj.id });
    showToast('已启动演示验证（右侧扩展面板可实时查看进度）');
    await refresh();
  };

  const content = $('bs-content');

  if (activeTab === 'docs') {
    const docs = (proj.docs || []).filter((d) =>
      !docSearch || d.title.toLowerCase().includes(docSearch.toLowerCase()) || (d.summary || '').toLowerCase().includes(docSearch.toLowerCase())
    );
    const activeId = docs.some((d) => d.id === selectedDocId) ? selectedDocId : (docs[0]?.id || '');

    content.innerHTML = `
      <div class="bs-docs-grid">
        <div style="display:flex; flex-direction:column; gap:10px;">
          <input id="bs-doc-search" type="text" class="flat-input" value="${escapeHtml(docSearch)}" placeholder="搜索 ${escapeHtml(proj.name)} 下的文档…" />
          <div class="doc-list">
            ${docs.map((d) => {
              const statusCls = d.status === 'escalated' ? 'escalated' : (d.status === 'failed' ? 'failed' : 'passed');
              return `
                <button type="button" class="doc-row ${d.id === activeId ? 'featured' : ''}" data-bs-doc="${escapeHtml(d.id)}">
                  <div class="doc-row-content">
                    <div class="doc-row-top">
                      <span class="doc-row-title truncate">${escapeHtml(d.title)}</span>
                      <span class="doc-row-time">${escapeHtml(d.updatedAt || '')}</span>
                    </div>
                    <div class="doc-row-meta">
                      <span class="inline-status ${statusCls}"><span class="inline-status-dot"></span>${escapeHtml(d.statusText || '')}</span>
                      <span>·</span>
                      <span class="truncate">${escapeHtml(d.conversationTitle || '')}</span>
                    </div>
                  </div>
                </button>
              `;
            }).join('') || '<div class="empty-state">无匹配文档</div>'}
          </div>
        </div>

        <div class="bs-doc-viewer">
          ${loadedDoc && loadedDoc.id === activeId
            ? `<article class="md-content">${renderMarkdown(loadedDoc.content)}</article>`
            : '<div class="empty-state">选择左侧文档查看完整内容</div>'}
        </div>
      </div>
    `;

    const searchInput = $('bs-doc-search');
    searchInput.oninput = (e) => {
      docSearch = e.target.value;
      renderProjectMain();
      const restored = $('bs-doc-search');
      if (restored) {
        restored.focus();
        restored.setSelectionRange(docSearch.length, docSearch.length);
      }
    };

    content.querySelectorAll('[data-bs-doc]').forEach((btn) => {
      btn.onclick = async () => {
        selectedDocId = btn.dataset.bsDoc;
        await ensureDocLoaded(proj.id, selectedDocId);
        renderProjectMain();
      };
    });
  } else if (activeTab === 'runs') {
    const runs = proj.runs || [];
    content.innerHTML = runs.length ? runs.map((r) => {
      const statusCls = r.status === 'escalated' ? 'escalated' : 'passed';
      const statusLabel = r.status === 'escalated' ? '2 轮熔断 · 待人工裁决' : '验收通过';
      return `
        <div class="bs-panel-block" style="display:flex; flex-direction:column; gap:10px;">
          <div style="display:flex; align-items:center; justify-content:space-between; gap:12px;">
            <div style="display:flex; align-items:center; gap:10px;">
              <span class="mono" style="color:var(--qa-muted)">${escapeHtml(r.id)}</span>
              <span style="font-size:14px; font-weight:500">${escapeHtml(r.conversationTitle)}</span>
            </div>
            <div style="display:flex; align-items:center; gap:12px; font-size:12px;">
              <span class="mono" style="color:var(--qa-muted)">R${r.rounds}/${r.maxRounds}</span>
              <span class="inline-status ${statusCls}"><span class="inline-status-dot"></span>${statusLabel}</span>
            </div>
          </div>

          <div style="font-size:12px; color:var(--qa-muted); display:flex; flex-wrap:wrap; gap:14px;">
            <span>测试文件：${(r.testFiles || []).map((f) => `<code class="mono">${escapeHtml(f)}</code>`).join(' ')}</span>
            <span>源码防护：${escapeHtml(r.sourceGuard || '')}</span>
          </div>

          ${(r.bugs || []).length ? `
            <div style="display:flex; flex-direction:column; gap:6px; padding-top:4px;">
              ${r.bugs.map((b) => `
                <div style="display:flex; justify-content:space-between; gap:12px; padding:8px 10px; border-radius:8px; background:var(--qa-recessed); font-size:12px;">
                  <span><strong>${escapeHtml(b.id)}</strong> · ${escapeHtml(b.title)} <span class="mono" style="color:var(--qa-muted)">(${escapeHtml(b.file)})</span></span>
                  <span class="mono">${escapeHtml(b.r1)} → <strong>${escapeHtml(b.r2)}</strong></span>
                </div>
              `).join('')}
            </div>
          ` : `<div style="font-size:12px; color:var(--qa-muted)">首测 0 Bug 一次通过</div>`}
        </div>
      `;
    }).join('') : '<div class="empty-state">暂无验收记录</div>';
  } else {
    const suggestions = proj.suggestions || [];
    content.innerHTML = `
      <div style="display:flex; align-items:center; justify-content:space-between; gap:12px; padding-bottom:14px; border-bottom:1px solid var(--qa-line);">
        <div style="font-size:12px; color:var(--qa-muted)">非 Bug 优化建议不会触发自动打回，勾选后可一键复制给 Gemini 采纳。</div>
        <button id="bs-copy-sugs" type="button" class="primary-btn">复制已勾选建议 Prompt</button>
      </div>
      <div>
        ${suggestions.map((s) => `
          <div class="sug-row">
            <label style="display:flex; align-items:flex-start; gap:10px; cursor:pointer; flex:1;">
              <input type="checkbox" data-sug-check="${escapeHtml(s.id)}" ${selectedSugIds.has(s.id) ? 'checked' : ''} style="margin-top:3px; accent-color:var(--qa-primary);" />
              <div>
                <div style="font-size:11.5px; color:var(--qa-muted); margin-bottom:3px;">
                  <span class="mono">${escapeHtml(s.taskId)}</span> · ${escapeHtml(s.category)} · ${escapeHtml(s.conversationTitle)}
                </div>
                <div style="font-size:13px; line-height:1.5">${escapeHtml(s.content)}</div>
              </div>
            </label>
            <select data-sug-status="${escapeHtml(s.id)}" class="flat-input" style="width:92px;">
              <option value="pending" ${s.status === 'pending' ? 'selected' : ''}>待决定</option>
              <option value="adopted" ${s.status === 'adopted' ? 'selected' : ''}>已采纳</option>
              <option value="ignored" ${s.status === 'ignored' ? 'selected' : ''}>忽略</option>
            </select>
          </div>
        `).join('') || '<div class="empty-state">暂无建议记录</div>'}
      </div>
    `;

    $('bs-copy-sugs').onclick = () => {
      const picked = suggestions.filter((s) => selectedSugIds.has(s.id));
      if (!picked.length) { showToast('请先勾选至少 1 条建议'); return; }
      const text = '请按以下我采纳的 Codex 优化建议修改代码：\n' + picked.map((s, i) => `${i + 1}. ${s.content}`).join('\n');
      navigator.clipboard?.writeText(text).catch(() => {});
      showToast(`已复制 ${picked.length} 条建议 Prompt，可粘贴给 Gemini`);
    };

    content.querySelectorAll('[data-sug-check]').forEach((cb) => {
      cb.onchange = () => {
        if (cb.checked) selectedSugIds.add(cb.dataset.sugCheck);
        else selectedSugIds.delete(cb.dataset.sugCheck);
      };
    });

    content.querySelectorAll('[data-sug-status]').forEach((sel) => {
      sel.onchange = async () => {
        await apiPost('/api/suggestion/status', {
          projectId: proj.id,
          suggestionId: sel.dataset.sugStatus,
          status: sel.value
        });
        showToast('建议状态已更新');
        await refresh();
      };
    });
  }
}

function render() {
  if (!state) return;
  renderSidebar();
  if (section === 'settings') renderGlobalSettings();
  else renderProjectMain();
}

async function refresh() {
  state = await apiGet(`/api/state?projectId=${encodeURIComponent(selectedProjectId)}`);
  if (!selectedProjectId || !state.projects.some((p) => p.id === selectedProjectId)) {
    selectedProjectId = state.currentProjectId || state.projects[0]?.id || '';
  }
  const proj = currentProject();
  if (proj && (!selectedDocId || !(proj.docs || []).some((d) => d.id === selectedDocId))) {
    selectedDocId = proj.docs?.[0]?.id || '';
  }
  if (proj && selectedDocId) {
    await ensureDocLoaded(proj.id, selectedDocId);
  }
  render();
}

// Parse initial URL query (?project=...&doc=...&tab=...)
const params = new URLSearchParams(location.search);
if (params.get('project')) selectedProjectId = params.get('project');
if (params.get('doc')) selectedDocId = params.get('doc');
if (params.get('tab')) activeTab = params.get('tab');

$('bs-nav-settings').onclick = () => { section = 'settings'; render(); };
document.querySelectorAll('.bs-tab').forEach((btn) => {
  btn.onclick = () => { activeTab = btn.dataset.tab; render(); };
});
$('bs-btn-clear-demo').onclick = async () => {
  await apiPost('/api/demo/clear');
  selectedDocId = '';
  loadedDoc = null;
  showToast('已清空演示数据');
  await refresh();
};
$('bs-btn-seed-demo').onclick = async () => {
  await apiPost('/api/demo/seed');
  showToast('已重新载入演示数据');
  await refresh();
};

refresh();
setInterval(() => {
  if (section === 'project' && document.activeElement?.tagName !== 'INPUT' && document.activeElement?.tagName !== 'TEXTAREA') {
    refresh();
  }
}, 3000);
})();
