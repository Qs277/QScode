'use strict';
/*
 * 永动 Agent 运行时（QScode 内置）
 * 结构参考 TRAE：目标 → 规划 → 工具执行 → 观察 → 反思 → 记忆/持久化 → 下一轮
 * 所有任务落盘在 D:\ModelHub\autonomy\tasks\<id>，事件写入 events.jsonl
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..', 'autonomy');
const TASKS_DIR = path.join(ROOT, 'tasks');
const MAX_EVENTS_MEM = 2000;
const MAX_CONCURRENT = 2;
const DEFAULT_API_CAP = 30; // 单任务 API 花费上限（元，估算）

const deps = {
  webSearch: async () => [],
  findProvider: () => null
};

const tasks = new Map();   // id -> task
const runs = new Map();    // id -> { timer, busy, abort, startedAt }
const evMem = new Map();   // id -> events[]

/* ---------------- 基础读写 ---------------- */

function init(d) {
  Object.assign(deps, d || {});
  fs.mkdirSync(TASKS_DIR, { recursive: true });
  loadAll();
  // 进程已重启：上次 running 的任务一律转为 paused，避免“偷偷挂后台”
  for (const t of tasks.values()) {
    if (t.status === 'running' || t.status === 'queued') {
      t.status = 'paused';
      t.updatedAt = Date.now();
      saveTask(t);
      emit(t.id, 'status', { status: 'paused', reason: '服务重启，任务已暂停（窗口关闭即停止）' });
    }
  }
}

function loadAll() {
  let dirs = [];
  try { dirs = fs.readdirSync(TASKS_DIR, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name); } catch (_) {}
  for (const id of dirs) {
    const f = path.join(TASKS_DIR, id, 'task.json');
    try {
      const t = JSON.parse(fs.readFileSync(f, 'utf8'));
      if (t && t.id) tasks.set(t.id, withDefaults(t));
    } catch (_) {}
  }
}

function withDefaults(t) {
  t.status = t.status || 'idle';
  t.cycle = t.cycle || 0;
  t.seq = t.seq || 0;
  t.createdAt = t.createdAt || Date.now();
  t.updatedAt = t.updatedAt || t.createdAt;
  t.budget = Object.assign({ startCny: 0, earnedCny: 0, spentCny: 0, apiCostCny: 0, apiCapCny: DEFAULT_API_CAP }, t.budget || {});
  t.runtime = Object.assign({
    intervalSec: 60,
    maxHours: 24,
    stepsPerCycle: 10,
    scope: 'computer',
    workdir: ''
  }, t.runtime || {});
  t.stats = Object.assign({ cycles: 0, steps: 0, toolCalls: 0, errors: 0, tokensIn: 0, tokensOut: 0, runMs: 0 }, t.stats || {});
  t.memo = Object.assign({ plan: [], facts: [], reflections: [], progress: '', goalDone: false, lastError: '' }, t.memo || {});
  t.ledger = Array.isArray(t.ledger) ? t.ledger : [];
  t.config = Object.assign({ githubToken: '', note: '' }, t.config || {});
  if (!t.runtime.workdir) t.runtime.workdir = path.join(ROOT, 'sandbox', t.id);
  return t;
}

function saveTask(t) {
  try {
    t.updatedAt = Date.now();
    const dir = path.join(TASKS_DIR, t.id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'task.json'), JSON.stringify(t, null, 2), 'utf8');
  } catch (_) {}
}

function evFile(id) { return path.join(TASKS_DIR, id, 'events.jsonl'); }

function ensureEvents(id) {
  if (evMem.has(id)) return evMem.get(id);
  let arr = [];
  try {
    const raw = fs.readFileSync(evFile(id), 'utf8');
    const lines = raw.trim().split(/\r?\n/).slice(-MAX_EVENTS_MEM);
    for (const line of lines) { try { arr.push(JSON.parse(line)); } catch (_) {} }
  } catch (_) {}
  evMem.set(id, arr);
  return arr;
}

function scrub(t, text) {
  let s = String(text == null ? '' : text);
  const prov = t ? deps.findProvider(t.providerId) : null;
  const secrets = [];
  if (prov && prov.apiKey) secrets.push(prov.apiKey);
  if (t && t.config && t.config.githubToken) secrets.push(t.config.githubToken);
  for (const k of secrets) if (k && k.length > 6) s = s.split(k).join('***');
  s = s.replace(/Bearer\s+[A-Za-z0-9._\-]{8,}/g, 'Bearer ***');
  return s;
}

function emit(id, type, data) {
  const t = tasks.get(id);
  if (!t) return null;
  const ev = Object.assign({ seq: ++t.seq, ts: Date.now(), type }, data || {});
  for (const k of Object.keys(ev)) {
    if (typeof ev[k] === 'string' && k !== 'type') ev[k] = scrub(t, ev[k]);
  }
  try {
    fs.mkdirSync(path.join(TASKS_DIR, id), { recursive: true });
    fs.appendFileSync(evFile(id), JSON.stringify(ev) + '\n', 'utf8');
  } catch (_) {}
  const arr = ensureEvents(id);
  arr.push(ev);
  if (arr.length > MAX_EVENTS_MEM) arr.splice(0, arr.length - MAX_EVENTS_MEM);
  saveTask(t);
  return ev;
}

function newId() { return 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5); }

function summarize(t) {
  return {
    id: t.id,
    title: t.title,
    goal: t.goal,
    status: t.status,
    cycle: t.cycle,
    providerId: t.providerId,
    model: t.model,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
    balanceCny: round2((t.budget.startCny || 0) + (t.budget.earnedCny || 0) - (t.budget.spentCny || 0)),
    startCny: round2(t.budget.startCny || 0),
    earnedCny: round2(t.budget.earnedCny || 0),
    spentCny: round2(t.budget.spentCny || 0),
    apiCostCny: round4(t.budget.apiCostCny || 0),
    apiCapCny: t.budget.apiCapCny,
    progress: t.memo.progress || '',
    goalDone: !!t.memo.goalDone,
    runtime: t.runtime,
    stats: t.stats
  };
}

function round2(n) { return Math.round((Number(n) || 0) * 100) / 100; }
function round4(n) { return Math.round((Number(n) || 0) * 10000) / 10000; }

/* ---------------- 工具集 ---------------- */

const BLOCK_CMD = [
  /\bformat(\.com)?\s+[a-z]:/i,
  /\bformat(\.com)?\s+\//i,
  /\bdiskpart\b/i,
  /\bshutdown\b/i,
  /\bcipher\s+\/w/i,
  /\bmkfs\b/i,
  /\breg\s+delete\b/i,
  /\bRemove-Item\b[^\n]*-Recurse[^\n]*([A-Z]:\\(Windows|Program Files|Users\\[^\\]+\\AppData))\b/i,
  /\brm\s+-rf\s+\/(\s|$)/i
];

function toolDefs(t) {
  const scope = t.runtime.scope;
  const workdir = t.runtime.workdir;
  const resolve = (p) => {
    const raw = String(p == null ? '' : p).trim() || '.';
    if (/^\\\\|^\/\//.test(raw)) throw new Error('不允许 UNC 路径');
    const abs = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(workdir, raw);
    if (scope !== 'computer') {
      const rel = path.relative(workdir, abs);
      if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
        throw new Error('沙箱拒绝：只能访问 ' + workdir);
      }
    }
    return abs;
  };

  const defs = [
    {
      name: 'list_dir',
      desc: '列出目录内容（名称/大小/类型）。',
      args: '{"path":"相对或绝对路径"}',
      flags: '',
      run: async (a) => {
        const abs = resolve(a.path || '.');
        const st = fs.statSync(abs);
        if (!st.isDirectory()) throw new Error('不是目录：' + abs);
        const items = fs.readdirSync(abs, { withFileTypes: true }).slice(0, 300);
        if (!items.length) return '（空目录）';
        return items.map(d => {
          if (d.isDirectory()) return '[目录] ' + d.name;
          let sz = 0;
          try { sz = fs.statSync(path.join(abs, d.name)).size; } catch (_) {}
          return '[文件] ' + d.name + '  ' + sz + 'B';
        }).join('\n');
      }
    },
    {
      name: 'read_file',
      desc: '读取文本文件，可指定起始行与行数。',
      args: '{"path":"...","offset":0,"limit":400}',
      run: async (a) => {
        const abs = resolve(a.path);
        const st = fs.statSync(abs);
        if (st.isDirectory()) throw new Error('这是目录，请用 list_dir');
        if (st.size > 8 * 1024 * 1024) throw new Error('文件超过 8MB，请用 run_command 分段读取');
        const txt = fs.readFileSync(abs, 'utf8');
        const lines = txt.split(/\r?\n/);
        const off = Math.max(0, Number(a.offset) || 0);
        const lim = Math.min(800, Math.max(1, Number(a.limit) || 400));
        let out = lines.slice(off, off + lim).map((l, i) => (off + i + 1) + '|' + l).join('\n');
        if (lines.length > off + lim) out += '\n…（共 ' + lines.length + ' 行，已截断）';
        return out.slice(0, 20000);
      }
    },
    {
      name: 'write_file',
      desc: '写入文本文件（覆盖），自动创建目录。',
      args: '{"path":"...","content":"..."}',
      run: async (a) => {
        const abs = resolve(a.path);
        const content = String(a.content == null ? '' : a.content);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, content, 'utf8');
        return '已写入 ' + abs + '（' + Buffer.byteLength(content, 'utf8') + ' 字节）';
      }
    },
    {
      name: 'append_file',
      desc: '在文件末尾追加文本，自动创建文件。',
      args: '{"path":"...","content":"..."}',
      run: async (a) => {
        const abs = resolve(a.path);
        const content = String(a.content == null ? '' : a.content);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.appendFileSync(abs, content, 'utf8');
        return '已追加 ' + abs;
      }
    },
    {
      name: 'run_command',
      desc: '在当前任务工作目录执行 PowerShell 命令，返回输出。可运行 git / python / npm 等。',
      args: '{"command":"...","timeout_sec":120}',
      run: async (a) => {
        const cmd = String(a.command || '').trim();
        if (!cmd) throw new Error('缺少 command');
        for (const re of BLOCK_CMD) if (re.test(cmd)) throw new Error('拒绝执行：命令包含破坏性操作');
        const timeout = Math.min(600, Math.max(5, Number(a.timeout_sec) || 120)) * 1000;
        return await new Promise((resolveCmd, reject) => {
          let out = '', done = false;
          let child;
          try {
            child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', cmd], {
              cwd: workdir,
              windowsHide: true,
              env: Object.assign({}, process.env, t.config.githubToken ? { GITHUB_TOKEN: t.config.githubToken, GH_TOKEN: t.config.githubToken } : {})
            });
          } catch (e) { return reject(new Error('启动失败：' + e.message)); }
          const timer = setTimeout(() => {
            if (done) return;
            done = true;
            try { child.kill(); } catch (_) {}
            resolveCmd((out.slice(0, 12000) || '（无输出）') + '\n[超时 ' + (timeout / 1000) + ' 秒，已终止]');
          }, timeout);
          const push = d => { if (out.length < 2 * 1024 * 1024) out += d.toString(); };
          child.stdout.on('data', push);
          child.stderr.on('data', push);
          child.on('error', e => { if (done) return; done = true; clearTimeout(timer); reject(new Error(e.message)); });
          child.on('close', code => {
            if (done) return; done = true; clearTimeout(timer);
            let text = out.slice(0, 12000);
            if (out.length > 12000) text += '\n…（已截断）';
            resolveCmd(text || '（无输出，退出码 ' + code + '）');
          });
        });
      }
    },
    {
      name: 'web_search',
      desc: '联网搜索，返回标题/链接/摘要。',
      args: '{"q":"关键词"}',
      run: async (a) => {
        const q = String(a.q || '').trim();
        if (!q) throw new Error('缺少 q');
        const list = await deps.webSearch(q, 6);
        return JSON.stringify(list.slice(0, 6), null, 2);
      }
    },
    {
      name: 'fetch_url',
      desc: '抓取网页并转纯文本（最多 8000 字）。',
      args: '{"url":"https://..."}',
      run: async (a) => {
        const u = String(a.url || '').trim();
        if (!/^https?:\/\//i.test(u)) throw new Error('只支持 http/https');
        const r = await fetch(u, {
          headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0 Safari/537.36' },
          redirect: 'follow',
          signal: AbortSignal.timeout(20000)
        });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        let html = await r.text();
        html = html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ');
        let txt = html.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();
        if (txt.length > 8000) txt = txt.slice(0, 8000) + '\n…（已截断）';
        return txt || '（页面无文本）';
      }
    },
    {
      name: 'http_json',
      desc: '发起 HTTP 请求（GET/POST/PUT/PATCH/DELETE），返回状态码与响应体（最多 8000 字）。',
      args: '{"method":"GET","url":"https://...","headers":{},"body":"..."}',
      run: async (a) => {
        const u = String(a.url || '').trim();
        if (!/^https?:\/\//i.test(u)) throw new Error('只支持 http/https');
        const method = String(a.method || 'GET').toUpperCase();
        const headers = Object.assign({}, a.headers && typeof a.headers === 'object' ? a.headers : {});
        let body;
        if (a.body != null) {
          body = typeof a.body === 'string' ? a.body : JSON.stringify(a.body);
          if (!Object.keys(headers).some(k => k.toLowerCase() === 'content-type')) headers['Content-Type'] = 'application/json';
        }
        const r = await fetch(u, { method, headers, body, redirect: 'follow', signal: AbortSignal.timeout(30000) });
        let txt = '';
        try { txt = await r.text(); } catch (_) {}
        return 'HTTP ' + r.status + '\n' + txt.slice(0, 8000);
      }
    },
    {
      name: 'record_money',
      desc: '记账：记录一笔真实收入(in)或支出(out)。必须给出可核验的来源与凭证链接。',
      args: '{"direction":"in|out","amount":1.23,"currency":"CNY","source":"...","evidence":"https://..."}',
      run: async (a) => {
        const dir = String(a.direction || '').toLowerCase() === 'in' ? 'in' : 'out';
        const amount = round2(Math.max(0, Number(a.amount) || 0));
        if (!(amount > 0)) throw new Error('金额必须大于 0');
        const entry = {
          ts: Date.now(),
          direction: dir,
          amount,
          currency: String(a.currency || 'CNY').toUpperCase().slice(0, 6),
          source: String(a.source || '').slice(0, 200),
          evidence: String(a.evidence || '').slice(0, 500)
        };
        t.ledger.push(entry);
        if (entry.currency === 'CNY') {
          if (dir === 'in') t.budget.earnedCny = round2(t.budget.earnedCny + amount);
          else t.budget.spentCny = round2(t.budget.spentCny + amount);
        }
        emit(t.id, 'ledger', entry);
        return '已记账：' + (dir === 'in' ? '收入 ' : '支出 ') + amount + ' ' + entry.currency +
          '，当前余额 ' + round2(t.budget.startCny + t.budget.earnedCny - t.budget.spentCny) + ' CNY';
      }
    },
    {
      name: 'set_progress',
      desc: '更新目标进度；done=true 时任务完成并停止。',
      args: '{"progress":"一句话进度","done":false,"summary":"完成说明"}',
      run: async (a) => {
        t.memo.progress = String(a.progress || '').slice(0, 500);
        if (a.done === true) {
          t.memo.goalDone = true;
          t.memo.doneSummary = String(a.summary || a.progress || '').slice(0, 1000);
          emit(t.id, 'goal', { done: true, summary: t.memo.doneSummary });
          finishTask(t, '目标完成');
        } else {
          emit(t.id, 'progress', { progress: t.memo.progress });
        }
        saveTask(t);
        return '进度已更新';
      }
    },
    {
      name: 'finish',
      desc: '结束本任务，给出最终总结。',
      args: '{"summary":"..."}',
      run: async (a) => {
        t.memo.doneSummary = String(a.summary || '').slice(0, 2000);
        emit(t.id, 'goal', { done: true, summary: t.memo.doneSummary });
        finishTask(t, '主动结束');
        return '任务已结束';
      }
    }
  ];
  return defs.filter(d => !t.disabledTools || !t.disabledTools.includes(d.name));
}

function toolCatalogText(defs) {
  return defs.map(d => '- ' + d.name + '(' + d.args + ')：' + d.desc).join('\n');
}

async function execTool(t, name, args) {
  const defs = toolDefs(t);
  const d = defs.find(x => x.name === name);
  if (!d) throw new Error('未知工具：' + name);
  t.stats.toolCalls++;
  return await d.run(args && typeof args === 'object' ? args : {});
}

/* ---------------- 模型调用 ---------------- */

function parseJsonLoose(text) {
  if (!text) return null;
  let s = String(text).trim();
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  try { return JSON.parse(s); } catch (_) {}
  const scan = (str, start) => {
    let depth = 0, inStr = false, esc = false;
    for (let i = start; i < str.length; i++) {
      const c = str[i];
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
      } else {
        if (c === '"') inStr = true;
        else if (c === '{') depth++;
        else if (c === '}') { depth--; if (depth === 0) return str.slice(start, i + 1); }
      }
    }
    return '';
  };
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '{') {
      const frag = scan(s, i);
      if (frag) { try { return JSON.parse(frag); } catch (_) {} }
    }
  }
  return null;
}

async function llm(t, prov, messages, opts) {
  opts = opts || {};
  const budgetCap = Number(t.budget.apiCapCny) || DEFAULT_API_CAP;
  if (t.budget.apiCostCny >= budgetCap) {
    throw new Error('API 费用已达上限 ' + budgetCap + ' 元，任务暂停');
  }
  const url = String(prov.baseUrl || '').replace(/\/+$/, '') + '/chat/completions';
  const payload = {
    model: t.model,
    messages,
    stream: false,
    temperature: opts.temperature == null ? 0.4 : opts.temperature
  };
  if (opts.maxTokens) payload.max_tokens = opts.maxTokens;
  const ctrl = new AbortController();
  const run = runs.get(t.id);
  if (run) run.abort = ctrl;
  const timer = setTimeout(() => { try { ctrl.abort(); } catch (_) {} }, opts.timeoutMs || 120000);
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json', Accept: 'application/json' }, prov.apiKey ? { Authorization: 'Bearer ' + prov.apiKey } : {}),
      body: JSON.stringify(payload),
      signal: ctrl.signal
    });
    const raw = await r.text();
    if (!r.ok) {
      let detail = raw.slice(0, 300);
      try { const j = JSON.parse(raw); detail = (j.error && (j.error.message || j.error)) || detail; } catch (_) {}
      throw new Error('模型接口 ' + r.status + '：' + scrub(t, detail));
    }
    let j;
    try { j = JSON.parse(raw); } catch (_) { throw new Error('模型返回不是 JSON'); }
    const choice = (j.choices && j.choices[0]) || {};
    const msg = choice.message || {};
    const content = String(msg.content || '');
    const usage = j.usage || {};
    const tin = Number(usage.prompt_tokens) || 0;
    const tout = Number(usage.completion_tokens) || 0;
    t.stats.tokensIn += tin;
    t.stats.tokensOut += tout;
    // 费用估算：输入 1 元/百万，输出 4 元/百万；累加保留精度，展示时再取整
    t.budget.apiCostCny = t.budget.apiCostCny + (tin / 1e6) * 1 + (tout / 1e6) * 4;
    return { content, usage };
  } finally {
    clearTimeout(timer);
    const rr = runs.get(t.id);
    if (rr && rr.abort === ctrl) rr.abort = null;
  }
}

/* ---------------- 提示词 ---------------- */

function goalContext(t) {
  const bal = round2(t.budget.startCny + t.budget.earnedCny - t.budget.spentCny);
  const recentNotes = (t.memo.reflections || []).slice(-5).map((r, i) => (i + 1) + '. ' + r).join('\n') || '（暂无）';
  const recentMoney = t.ledger.slice(-8).map(e => new Date(e.ts).toLocaleString('zh-CN') + ' ' + (e.direction === 'in' ? '+' : '-') + e.amount + ' ' + e.currency + ' ' + (e.source || '')).join('\n') || '（暂无）';
  const stagnantNote = (t.memo.stagnant || 0) > 0
    ? '\n# 停滞警告\n最近 ' + t.memo.stagnant + ' 轮没有产生任何实际改动（没有写入、命令、请求或记账）。本轮必须直接执行能改变现状的动作，不要只做读取和确认。\n'
    : '';
  return [
    '# 长期目标',
    t.goal,
    '',
    '# 运行环境',
    '- 运行平台：Windows，当前进程拥有用户级完整权限。',
    '- 任务工作目录：' + t.runtime.workdir,
    '- 权限范围：' + (t.runtime.scope === 'computer' ? '整台电脑可读写执行' : '仅任务工作目录'),
    '- 当前轮次：第 ' + t.cycle + ' 轮，已累计运行 ' + Math.round(t.stats.runMs / 60000) + ' 分钟。',
    '',
    '# 资金',
    '- 初始余额：' + t.budget.startCny + ' CNY',
    '- 累计收入：' + t.budget.earnedCny + ' CNY，累计支出：' + t.budget.spentCny + ' CNY',
    '- 当前余额：' + bal + ' CNY',
    '- API 已花费（估算）：' + t.budget.apiCostCny + ' CNY，上限 ' + t.budget.apiCapCny + ' CNY',
    '',
    '# 最近账目',
    recentMoney,
    '',
    '# 最近反思',
    recentNotes,
    '',
    '# 进度',
    t.memo.progress || '（尚未设定）',
    stagnantNote
  ].join('\n');
}

const PLANNER_SYSTEM = `你是长期自主运行的执行体「永动」，在用户自己的 Windows 电脑上连续工作，推进一个长期目标。
你的产出会被程序解析，必须严格遵守：
1. 只输出一个 JSON 对象，不要 markdown 代码块，不要任何解释文字。
2. JSON 结构：{"assessment":"现状判断","plan":["步骤1","步骤2","步骤3"],"focus":"本轮最重要的一件事"}
3. plan 必须具体、可执行、能在本轮工具调用中落地，2~5 条。
4. 一切事实必须来自工具，禁止编造收入、用户数据、外部反馈。
5. 禁止：违法、欺诈、刷量刷星、购买假流量、盗号、绕过平台风控、侵犯他人权利、向他人索取账号密码。遇到这类目标只能做合规替代方案。
6. 涉及真实花钱时必须谨慎：单笔超过余额 20% 的支出先写进 plan 说明理由。`;

const EXEC_SYSTEM = `你是「永动」的执行器。你每一轮只能做一件事：调用一个工具，或宣布本轮结束。
严格只输出一个 JSON 对象：
- 调工具：{"thought":"为什么做这一步","tool":"工具名","args":{...}}
- 结束本轮：{"thought":"本轮小结","final":"本轮完成情况，1~3 句"}
规则：
1. 不要输出代码块或多余文字，JSON 必须可解析。
2. 参数必须符合工具签名；路径用工作目录相对路径或绝对路径。
3. 每次只调一个工具；先观察工具返回，再决定下一步。
4. 工具报错时换一种方式，不要重复同一个失败调用。
5. 禁止破坏性系统操作（格式化、删系统目录、关机等）。
6. 不要虚构结果；没有工具证据就不能声称完成。
7. 目标达成时调用 finish 或 set_progress(done=true)。`;

const REFLECT_SYSTEM = `你是「永动」的复盘模块。根据本轮执行情况输出一个 JSON 对象：
{"outcome":"本轮实际发生了什么","progress":"当前目标进度一句话","learned":["可复用的经验或事实"],"money":{"direction":"none|in|out","amount":0,"currency":"CNY","source":"","evidence":""},"goal_done":false,"next_hint":"下一轮建议"}
规则：
1. 只输出 JSON，不要代码块。
2. money 仅在工具返回中有真实凭证时才填；没有就 direction 填 none。
3. 不得编造收入或外部反馈。
4. goal_done 只有目标确实达成才为 true。`;

async function planCycle(t, prov) {
  const defs = toolDefs(t);
  const messages = [
    { role: 'system', content: PLANNER_SYSTEM },
    { role: 'user', content: goalContext(t) + '\n\n# 可用工具\n' + toolCatalogText(defs) + '\n\n请给出本轮计划。' }
  ];
  const out = await llm(t, prov, messages, { temperature: 0.3, maxTokens: 1600 });
  let j = parseJsonLoose(out.content);
  if (!j) {
    const lines = String(out.content || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean).slice(0, 6);
    j = { assessment: lines[0] || '继续推进目标', plan: lines.slice(1, 5), focus: lines[1] || '继续' };
  }
  const plan = Array.isArray(j.plan) ? j.plan.map(String).slice(0, 6) : [];
  return {
    assessment: String(j.assessment || ''),
    plan,
    focus: String(j.focus || (plan[0] || '继续推进'))
  };
}

async function execStep(t, prov, plan, hist) {
  const defs = toolDefs(t);
  const messages = [
    { role: 'system', content: EXEC_SYSTEM },
    {
      role: 'user',
      content: goalContext(t) +
        '\n\n# 本轮计划\n' + plan.plan.map((s, i) => (i + 1) + '. ' + s).join('\n') +
        '\n\n# 本轮重点\n' + plan.focus +
        '\n\n# 可用工具\n' + toolCatalogText(defs) +
        '\n\n只输出一个 JSON 对象。'
    }
  ];
  for (const h of hist.slice(-12)) messages.push(h);
  const out = await llm(t, prov, messages, { temperature: 0.3, maxTokens: 1200 });
  const j = parseJsonLoose(out.content) || {};
  return {
    thought: String(j.thought || ''),
    tool: String(j.tool || ''),
    args: j.args && typeof j.args === 'object' ? j.args : {},
    final: j.final == null ? '' : String(j.final)
  };
}

async function reflectCycle(t, prov, plan, finalText, log) {
  const lines = log.map((l, i) => (i + 1) + '. ' + l).join('\n') || '（本轮没有工具调用）';
  const messages = [
    { role: 'system', content: REFLECT_SYSTEM },
    {
      role: 'user',
      content: goalContext(t) +
        '\n\n# 本轮计划\n' + plan.plan.map((s, i) => (i + 1) + '. ' + s).join('\n') +
        '\n\n# 工具执行记录\n' + lines.slice(0, 8000) +
        '\n\n# 执行器小结\n' + (finalText || '（无）') +
        '\n\n请复盘。'
    }
  ];
  const out = await llm(t, prov, messages, { temperature: 0.2, maxTokens: 1000 });
  return parseJsonLoose(out.content) || {};
}

/* ---------------- 循环调度 ---------------- */

function emitPhase(t, phase) { emit(t.id, 'phase', { phase, cycle: t.cycle }); }

function schedule(id, delaySec) {
  const r = runs.get(id);
  if (!r) return;
  if (r.timer) clearTimeout(r.timer);
  r.timer = setTimeout(() => { runCycle(id); }, Math.max(1, delaySec) * 1000);
}

async function runCycle(id) {
  const t = tasks.get(id);
  if (!t || t.status !== 'running') return;
  let r = runs.get(id);
  if (!r) { r = { timer: null, busy: false, abort: null }; runs.set(id, r); }
  if (r.busy) return;
  r.busy = true;
  const t0 = Date.now();
  try {
    if (t.stats.runMs / 3600000 >= Number(t.runtime.maxHours || 24)) {
      emit(t.id, 'status', { status: 'done', reason: '达到最大运行时长 ' + t.runtime.maxHours + ' 小时' });
      finishTask(t, '达到最大运行时长');
      return;
    }
    const prov = deps.findProvider(t.providerId);
    if (!prov || !prov.apiKey) throw new Error('供应商不存在或缺少 API Key');
    t.cycle++;
    t.stats.cycles++;
    emitPhase(t, 'planning');
    const plan = await planCycle(t, prov);
    t.memo.plan = plan.plan;
    emit(t.id, 'plan', { cycle: t.cycle, assessment: plan.assessment, steps: plan.plan, focus: plan.focus });

    emitPhase(t, 'executing');
    const hist = [];
    const log = [];
    let finalText = '';
    let mutations = 0;
    let badOutputs = 0;
    for (let s = 0; s < Number(t.runtime.stepsPerCycle || 10); s++) {
      if (t.status !== 'running') break;
      const step = await execStep(t, prov, plan, hist);
      if (step.thought) emit(t.id, 'thought', { text: step.thought.slice(0, 1500) });
      if (step.final) {
        finalText = step.final;
        break;
      }
      if (!step.tool) {
        // 模型输出既没有工具也没有小结：纠正一次，避免整轮空转
        badOutputs++;
        if (badOutputs > 2) { finalText = step.thought || '本轮无有效动作'; break; }
        hist.push({ role: 'assistant', content: JSON.stringify(step) });
        hist.push({ role: 'user', content: '你上一条输出缺少 tool 字段。请严格按 JSON 重新输出：{"thought":"...","tool":"工具名","args":{...}} 或 {"thought":"...","final":"小结"}。' });
        continue;
      }
      t.stats.steps++;
      const argsPreview = JSON.stringify(step.args || {});
      emit(t.id, 'tool_call', { name: step.tool, args: argsPreview.slice(0, 1200) });
      const st = Date.now();
      let ok = true, result = '';
      try { result = await execTool(t, step.tool, step.args); }
      catch (e) { ok = false; result = '错误：' + String(e && e.message || e); }
      const ms = Date.now() - st;
      result = String(result == null ? '' : result);
      emit(t.id, 'tool_result', { name: step.tool, ok, ms, result: result.slice(0, 2500) });
      log.push(step.tool + ' ' + (ok ? '成功' : '失败') + '：' + result.slice(0, 300).replace(/\s+/g, ' '));
      if (ok && /^(write_file|append_file|record_money|set_progress|finish)$/.test(step.tool)) mutations++;
      else if (ok && step.tool === 'run_command') mutations++;
      else if (ok && step.tool === 'http_json' && !/^GET$/i.test(String((step.args || {}).method || 'GET'))) mutations++;
      hist.push({ role: 'assistant', content: JSON.stringify({ thought: step.thought, tool: step.tool, args: step.args }) });
      hist.push({ role: 'user', content: '工具 ' + step.tool + ' 返回：\n' + result.slice(0, 6000) });
      if (!ok) t.stats.errors++;
      if (t.status !== 'running') break;
    }
    t.memo.stagnant = mutations > 0 ? 0 : (t.memo.stagnant || 0) + 1;

    emitPhase(t, 'reflecting');
    const refl = await reflectCycle(t, prov, plan, finalText, log);
    const learned = Array.isArray(refl.learned) ? refl.learned.map(String).slice(0, 6) : [];
    if (learned.length) {
      t.memo.facts = (t.memo.facts || []).concat(learned).slice(-40);
    }
    if (refl.progress) t.memo.progress = String(refl.progress).slice(0, 500);
    if (refl.next_hint) t.memo.reflections = (t.memo.reflections || []).concat('第' + t.cycle + '轮：' + String(refl.next_hint).slice(0, 300)).slice(-20);
    const money = refl.money || {};
    if (money && money.direction && money.direction !== 'none') {
      const amount = round2(Number(money.amount) || 0);
      if (amount > 0) {
        const entry = {
          ts: Date.now(), direction: money.direction === 'in' ? 'in' : 'out', amount,
          currency: String(money.currency || 'CNY').toUpperCase().slice(0, 6),
          source: String(money.source || '复盘记录').slice(0, 200),
          evidence: String(money.evidence || '').slice(0, 500)
        };
        t.ledger.push(entry);
        if (entry.currency === 'CNY') {
          if (entry.direction === 'in') t.budget.earnedCny = round2(t.budget.earnedCny + amount);
          else t.budget.spentCny = round2(t.budget.spentCny + amount);
        }
        emit(t.id, 'ledger', entry);
      }
    }
    emit(t.id, 'reflection', {
      outcome: String(refl.outcome || finalText || '').slice(0, 1500),
      progress: t.memo.progress,
      learned,
      next: String(refl.next_hint || '').slice(0, 800)
    });
    if (refl.goal_done === true) {
      emit(t.id, 'goal', { done: true, summary: t.memo.progress || '目标达成' });
      finishTask(t, '目标完成');
      return;
    }
    t.stats.errors = 0;
    emitPhase(t, 'waiting');
  } catch (e) {
    const msg = String(e && e.message || e);
    t.stats.errors++;
    t.memo.lastError = msg;
    emit(t.id, 'error', { message: msg.slice(0, 1200) });
    if (t.stats.errors >= 5 || /API 费用已达上限/.test(msg)) {
      t.status = 'paused';
      emit(t.id, 'status', { status: 'paused', reason: '连续失败 ' + t.stats.errors + ' 次，已自动暂停' });
      saveTask(t);
      return;
    }
  } finally {
    t.stats.runMs += Date.now() - t0;
    r.busy = false;
    saveTask(t);
    if (t.status === 'running') {
      const backoff = t.stats.errors > 0 ? Math.min(600, Number(t.runtime.intervalSec || 60) * Math.pow(2, t.stats.errors)) : Number(t.runtime.intervalSec || 60);
      schedule(id, backoff);
    } else if (r.timer) {
      clearTimeout(r.timer);
      r.timer = null;
    }
  }
}

function startTask(t) {
  if (!t) throw new Error('任务不存在');
  if (t.status === 'running') return t;
  if (!t.runtime.workdir) t.runtime.workdir = path.join(ROOT, 'sandbox', t.id);
  try { fs.mkdirSync(t.runtime.workdir, { recursive: true }); } catch (_) {}
  t.status = 'running';
  if (!t.startedAt) t.startedAt = Date.now();
  runs.set(t.id, { timer: null, busy: false, abort: null });
  saveTask(t);
  emit(t.id, 'status', { status: 'running', reason: '任务启动' });
  schedule(t.id, 1);
  return t;
}

function pauseTask(t, reason) {
  if (!t) return;
  t.status = 'paused';
  const r = runs.get(t.id);
  if (r) {
    if (r.timer) clearTimeout(r.timer);
    r.timer = null;
    if (r.abort) { try { r.abort.abort(); } catch (_) {} }
  }
  saveTask(t);
  emit(t.id, 'status', { status: 'paused', reason: reason || '手动暂停' });
}

function finishTask(t, reason) {
  t.status = 'done';
  t.memo.goalDone = true;
  const r = runs.get(t.id);
  if (r) {
    if (r.timer) clearTimeout(r.timer);
    r.timer = null;
    if (r.abort) { try { r.abort.abort(); } catch (_) {} }
  }
  saveTask(t);
  emit(t.id, 'status', { status: 'done', reason: reason || '完成' });
}

function stopTask(t) {
  if (!t) return;
  t.status = 'stopped';
  const r = runs.get(t.id);
  if (r) {
    if (r.timer) clearTimeout(r.timer);
    r.timer = null;
    if (r.abort) { try { r.abort.abort(); } catch (_) {} }
    runs.delete(t.id);
  }
  saveTask(t);
  emit(t.id, 'status', { status: 'stopped', reason: '已停止' });
}

/* ---------------- HTTP 路由 ---------------- */

function readBody(req) {
  return new Promise((resolve, reject) => {
    let buf = '';
    let size = 0;
    req.on('data', d => {
      size += d.length;
      if (size > 4 * 1024 * 1024) { reject(new Error('请求体过大')); try { req.destroy(); } catch (_) {} return; }
      buf += d.toString('utf8');
    });
    req.on('end', () => {
      if (!buf.trim()) return resolve({});
      try { resolve(JSON.parse(buf)); } catch (e) { reject(new Error('JSON 解析失败')); }
    });
    req.on('error', reject);
  });
}

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

async function handle(req, res, u) {
  const p = u.pathname;
  try {
    if (p === '/api/autonomy/tasks' && req.method === 'GET') {
      const list = [...tasks.values()].sort((a, b) => b.createdAt - a.createdAt).map(summarize);
      return sendJson(res, 200, { ok: true, tasks: list });
    }

    if (p === '/api/autonomy/create' && req.method === 'POST') {
      const body = await readBody(req);
      const goal = String(body.goal || '').trim();
      if (!goal) return sendJson(res, 400, { ok: false, error: '缺少目标' });
      if (goal.length < 6) return sendJson(res, 400, { ok: false, error: '目标太短，请写清楚要完成什么' });
      const provId = String(body.providerId || '').trim();
      const prov = deps.findProvider(provId);
      if (!prov) return sendJson(res, 400, { ok: false, error: '请选择已配置的 API 供应商' });
      const model = String(body.model || '').trim() || (prov.models && prov.models[0] && (prov.models[0].id || prov.models[0].name)) || 'deepseek-flash';
      const id = newId();
      const now = Date.now();
      const t = withDefaults({
        id,
        title: String(body.title || '').trim().slice(0, 60) || goal.slice(0, 40),
        goal,
        status: 'idle',
        providerId: provId,
        model,
        createdAt: now,
        updatedAt: now,
        budget: {
          startCny: Math.max(0, Number(body.startCny) || 0),
          earnedCny: 0,
          spentCny: 0,
          apiCostCny: 0,
          apiCapCny: Math.max(1, Number(body.apiCapCny) || DEFAULT_API_CAP)
        },
        runtime: {
          intervalSec: Math.min(3600, Math.max(5, Number(body.intervalSec) || 60)),
          maxHours: Math.min(720, Math.max(0.1, Number(body.maxHours) || 24)),
          stepsPerCycle: Math.min(30, Math.max(1, Number(body.stepsPerCycle) || 10)),
          scope: body.scope === 'workspace' ? 'workspace' : 'computer',
          workdir: String(body.workdir || '').trim() || path.join(ROOT, 'sandbox', id)
        },
        config: {
          githubToken: String(body.githubToken || '').trim(),
          note: String(body.note || '').slice(0, 500)
        }
      });
      tasks.set(id, t);
      try { fs.mkdirSync(t.runtime.workdir, { recursive: true }); } catch (_) {}
      fs.mkdirSync(path.join(TASKS_DIR, id), { recursive: true });
      saveTask(t);
      evMem.set(id, []);
      emit(id, 'status', { status: 'idle', reason: '任务已创建' });
      emit(id, 'goal_set', { goal, model, provider: prov.name });
      if (body.autoStart !== false) startTask(t);
      return sendJson(res, 200, { ok: true, task: summarize(t) });
    }

    if (p === '/api/autonomy/action' && req.method === 'POST') {
      const body = await readBody(req);
      const t = tasks.get(String(body.id || ''));
      if (!t) return sendJson(res, 404, { ok: false, error: '任务不存在' });
      const action = String(body.action || '');
      if (action === 'start' || action === 'resume') startTask(t);
      else if (action === 'pause') pauseTask(t, '手动暂停');
      else if (action === 'stop') stopTask(t);
      else if (action === 'delete') {
        stopTask(t);
        tasks.delete(t.id);
        try { fs.rmSync(path.join(TASKS_DIR, t.id), { recursive: true, force: true }); } catch (_) {}
        evMem.delete(t.id);
        return sendJson(res, 200, { ok: true });
      } else return sendJson(res, 400, { ok: false, error: '未知操作' });
      return sendJson(res, 200, { ok: true, task: summarize(t) });
    }

    if (p === '/api/autonomy/task' && req.method === 'GET') {
      const id = String(u.searchParams.get('id') || '');
      const t = tasks.get(id);
      if (!t) return sendJson(res, 404, { ok: false, error: '任务不存在' });
      const from = Number(u.searchParams.get('from') || 0);
      const evs = ensureEvents(id).filter(e => !from || e.seq > from).slice(-300);
      return sendJson(res, 200, { ok: true, task: summarize(t), events: evs, plan: t.memo.plan, facts: (t.memo.facts || []).slice(-20), ledger: t.ledger.slice(-50), lastError: t.memo.lastError });
    }

    if (p === '/api/autonomy/update' && req.method === 'POST') {
      const body = await readBody(req);
      const t = tasks.get(String(body.id || ''));
      if (!t) return sendJson(res, 404, { ok: false, error: '任务不存在' });
      if (body.apiCapCny != null) t.budget.apiCapCny = Math.max(0.1, Number(body.apiCapCny) || DEFAULT_API_CAP);
      if (body.intervalSec != null) t.runtime.intervalSec = Math.min(3600, Math.max(5, Number(body.intervalSec) || 60));
      if (body.maxHours != null) t.runtime.maxHours = Math.min(720, Math.max(0.1, Number(body.maxHours) || 24));
      if (body.stepsPerCycle != null) t.runtime.stepsPerCycle = Math.min(30, Math.max(1, Number(body.stepsPerCycle) || 10));
      saveTask(t);
      return sendJson(res, 200, { ok: true, task: summarize(t) });
    }

    return sendJson(res, 404, { ok: false, error: '未知接口' });
  } catch (e) {
    return sendJson(res, 500, { ok: false, error: String(e && e.message || e) });
  }
}

module.exports = { init, handle, summarize, toolDefs, execTool };
