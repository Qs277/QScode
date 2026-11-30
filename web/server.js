const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const autonomy = require('./autonomy');

const PORT = Number(process.env.PORT) || 8787;
const OLLAMA = process.env.OLLAMA_BASE || 'http://127.0.0.1:11434';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/* ---------- 打包为 exe 后的支持 ---------- */
let embedded = false;
let seaGet = null;
try {
  const sea = require('node:sea');
  if (sea.isSea()) {
    embedded = true;
    seaGet = k => Buffer.from(sea.getAsset(k));
  }
} catch (_) {}

function servePage(res, name) {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  if (embedded) res.end(seaGet(name));
  else fs.createReadStream(path.join(__dirname, name)).pipe(res);
}

function modelDir() {
  if (process.env.OLLAMA_MODELS) return process.env.OLLAMA_MODELS;
  for (const d of ['D:\\Ollama\\models', path.join(path.dirname(process.execPath), 'models')]) {
    try { if (fs.existsSync(d)) return d; } catch (_) {}
  }
  return path.join(path.dirname(process.execPath), 'models');
}

function findOllama() {
  const cands = [
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Ollama', 'ollama.exe'),
    'C:\\Program Files\\Ollama\\ollama.exe',
    path.join(path.dirname(process.execPath), 'ollama', 'ollama.exe')
  ];
  for (const c of cands) { try { if (c && fs.existsSync(c)) return c; } catch (_) {} }
  return null;
}

async function ollamaAlive() {
  try {
    const r = await fetch(OLLAMA + '/api/tags', { signal: AbortSignal.timeout(1500) });
    return r.ok;
  } catch (_) { return false; }
}

async function ensureOllama() {
  if (await ollamaAlive()) { console.log('[OK] Ollama 服务已就绪'); return true; }
  const exe = findOllama();
  if (!exe) { console.log('[!] 未找到 Ollama，请先安装后在设置中指定路径'); return false; }
  const md = modelDir();
  console.log('[..] 启动 Ollama，模型目录: ' + md);  try {
    const p = spawn(exe, ['serve'], {
      env: Object.assign({}, process.env, { OLLAMA_MODELS: md, OLLAMA_HOST: OLLAMA.replace('http://', '') }),
      detached: true, stdio: 'ignore', windowsHide: true
    });
    p.unref();
  } catch (e) { console.log('[!] 启动失败: ' + e.message); return false; }
  for (let i = 0; i < 60; i++) {
    await new Promise(r => setTimeout(r, 500));
    if (await ollamaAlive()) { console.log('[OK] Ollama 已启动'); return true; }
  }
  console.log('[!] Ollama 启动超时');
  return false;
}

function openBrowser(url) {
  try {
    spawn('cmd', ['/c', 'start', '', url], { windowsHide: true, detached: true, stdio: 'ignore' }).unref();
  } catch (_) {}
}

/* ---------- 工具 ---------- */
function decodeEntities(s) {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&nbsp;|&ensp;|&emsp;|&thinsp;/g, ' ')
    .replace(/&hellip;/g, '…')
    .replace(/&mdash;/g, '—')
    .replace(/&ndash;/g, '–')
    .replace(/&middot;/g, '·')
    .replace(/&bull;/g, '·')
    .replace(/&copy;/g, '©')
    .replace(/&reg;/g, '®')
    .replace(/&times;/g, '×')
    .replace(/&quot;/g, '"')
    .replace(/&ldquo;|&rdquo;/g, '"')
    .replace(/&lsquo;|&rsquo;/g, "'")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function stripTags(s) {
  return decodeEntities(s.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
}

// 还原 Bing 跳转链接
function realUrl(href) {
  try {
    if (href.includes('bing.com/ck/a')) {
      const u = new URL(href, 'https://cn.bing.com');
      const p = u.searchParams.get('u');
      if (p && p.startsWith('a1')) {
        let b64 = p.slice(2).replace(/-/g, '+').replace(/_/g, '/');
        while (b64.length % 4) b64 += '=';
        const out = Buffer.from(b64, 'base64').toString('utf8');
        if (/^https?:\/\//.test(out)) return out;
      }
    }
    return href;
  } catch (_) {
    return href;
  }
}

/* ---------- 搜索（cn.bing.com，国内可直连） ---------- */
async function webSearch(q, count = 6) {
  const url = 'https://cn.bing.com/search?q=' + encodeURIComponent(q) + '&setlang=zh-CN&mkt=zh-CN&count=' + count;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  let html;
  try {
    const r = await fetch(url, {
      headers: {
        'User-Agent': UA,
        'Accept': 'text/html,application/xhtml+xml',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8'
      },
      signal: ctrl.signal
    });
    html = await r.text();
  } finally {
    clearTimeout(timer);
  }

  const results = [];
  const parts = html.split(/<li class="b_algo"/).slice(1);
  for (const part of parts) {
    if (results.length >= count) break;
    const seg = part.split('</li>')[0];
    const m = seg.match(/<h2[^>]*>[\s\S]*?<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/);
    if (!m) continue;
    const link = realUrl(decodeEntities(m[1]));
    const title = stripTags(m[2]);
    if (!title || !/^https?:/.test(link)) continue;
    if (/bing\.com|microsoft\.com\/…/.test(link) && !/\.(com|cn)\//.test(link.replace(/^https?:\/\//, ''))) continue;

    let snippet = '';
    const cap = seg.match(/<div class="b_caption"[\s\S]*?<p[^>]*>([\s\S]*?)<\/p>/);
    if (cap) snippet = stripTags(cap[1]);
    if (!snippet) {
      const p = seg.match(/<p[^>]*>([\s\S]*?)<\/p>/);
      if (p) snippet = stripTags(p[1]);
    }
    results.push({ title, url: link, snippet: snippet.slice(0, 500) });
  }
  return results;
}

/* ---------- DLsite 检索（国内可直连） ---------- */
function parseDlsite(html, mode) {
  const out = [];
  const seen = new Set();
  const re = /<a href="https:\/\/www\.dlsite\.com\/[a-z]+\/work\/=\/product_id\/([A-Z]{2}\d+)\.html" title="([^"]*)">/g;
  let m;
  while ((m = re.exec(html))) {
    const workno = m[1];
    if (seen.has(workno)) continue;
    const title = stripTags(m[2]);
    if (!title) continue;
    seen.add(workno);
    const idx = m.index;
    const win = html.slice(Math.max(0, idx - 4500), idx + 3000);
    const img = (win.match(/\/\/img\.dlsite\.jp\/[^"'\s]+_img_main\.jpg/) || [])[0] || '';
    const circle = (win.match(/maker_id\/RG\d+\.html">([^<]+)</) || [])[1] || '';
    const price = (win.match(/work_price_base">([\d,]+)</) || [])[1] || '';
    const cny = (win.match(/"CNY":([\d.]+)/) || [])[1];
    const type = (win.match(/work_category[^>]*><a[^>]*>([^<]+)</) || [])[1] || '';
    out.push({
      workno,
      title,
      circle: stripTags(circle),
      price: price ? price + ' 日元' : '免费',
      cny: cny ? '约 ' + Math.round(Number(cny)) + ' 元' : '',
      type: stripTags(type),
      img: img ? 'https:' + img.replace(/&amp;/g, '&') : '',
      url: `https://www.dlsite.com/${mode}/work/=/product_id/${workno}.html`
    });
    if (out.length >= 24) break;
  }
  return out;
}

/* DLsite 检索已彻底移除：本程序不再连接任何成人内容站点 */

/* ---------- 请求体 ---------- */
function readBody(req) {
  return new Promise((resolve, reject) => {
    let buf = '';
    req.on('data', c => {
      buf += c;
      if (buf.length > 2e6) { reject(new Error('body too large')); req.destroy(); }
    });
    req.on('end', () => {
      if (!buf) return resolve({});
      try { resolve(JSON.parse(buf)); } catch (e) { resolve({}); }
    });
    req.on('error', reject);
  });
}

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

/* ---------- 原生文件夹 / 文件选择器 ---------- */
// 只执行固定脚本，标题/初始路径/过滤器通过环境变量传入，不拼接命令，避免成为命令执行入口。
const PICK_TIMEOUT = 180000;

function runPowerShellDialog(script, env) {
  return new Promise(resolve => {
    let done = false;
    const finish = obj => { if (!done) { done = true; resolve(obj); } };
    let child;
    try {
      child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-Command', script], {
        windowsHide: true,
        stdio: 'ignore',
        env: Object.assign({}, process.env, env)
      });
    } catch (e) {
      return finish({ ok: false, error: '无法启动选择器：' + String(e && e.message || e) });
    }
    const timer = setTimeout(() => {
      try { child.kill(); } catch (_) {}
      finish({ ok: false, error: '选择超时（180 秒）' });
    }, PICK_TIMEOUT);
    child.on('error', e => {
      clearTimeout(timer);
      finish({ ok: false, error: '选择器启动失败：' + String(e && e.message || e) });
    });
    child.on('exit', () => {
      clearTimeout(timer);
      finish(null);
    });
  });
}

async function pickNative(kind, opts) {
  // 测试开关：只验证路由与取消分支，不弹窗
  if (process.env.QSCODE_NO_DIALOG === '1') return { ok: false, canceled: true, test: true };
  const o = opts || {};
  const tmp = path.join(os.tmpdir(), 'qscode-pick-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8) + '.txt');
  const env = {
    QS_PICK_TMP: tmp,
    QS_PICK_TITLE: String(o.title || (kind === 'folder' ? '选择文件夹' : '选择文件')).slice(0, 200),
    QS_PICK_INITIAL: String(o.initial || '').slice(0, 1000),
    QS_PICK_FILTER: String(o.filter || '所有文件 (*.*)|*.*').slice(0, 400)
  };
  const folderScript = [
    'Add-Type -AssemblyName System.Windows.Forms',
    '$d = New-Object System.Windows.Forms.FolderBrowserDialog',
    '$d.Description = $env:QS_PICK_TITLE',
    '$d.ShowNewFolderButton = $true',
    'if ($env:QS_PICK_INITIAL) { $d.SelectedPath = $env:QS_PICK_INITIAL }',
    'if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { [IO.File]::WriteAllText($env:QS_PICK_TMP, $d.SelectedPath, (New-Object System.Text.UTF8Encoding($false))) }'
  ].join('\n');
  const fileScript = [
    'Add-Type -AssemblyName System.Windows.Forms',
    '$d = New-Object System.Windows.Forms.OpenFileDialog',
    '$d.Title = $env:QS_PICK_TITLE',
    '$d.Filter = $env:QS_PICK_FILTER',
    '$d.CheckFileExists = $true',
    '$d.Multiselect = $false',
    'if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { [IO.File]::WriteAllText($env:QS_PICK_TMP, $d.FileName, (New-Object System.Text.UTF8Encoding($false))) }'
  ].join('\n');
  const res = await runPowerShellDialog(kind === 'folder' ? folderScript : fileScript, env);
  if (res) { try { fs.unlinkSync(tmp); } catch (_) {} return res; }
  let picked = '';
  try { picked = fs.readFileSync(tmp, 'utf8').replace(/^\uFEFF/, '').trim(); } catch (_) {}
  try { fs.unlinkSync(tmp); } catch (_) {}
  if (!picked) return { ok: false, canceled: true };
  if (!path.isAbsolute(picked)) return { ok: false, error: '选择器返回的路径无效' };
  return { ok: true, path: picked };
}

/* ---------- 外部大模型供应商 ---------- */
const PROVIDERS_FILE = path.join(__dirname, '..', 'providers.json');
const PROVIDER_PRESETS = [
  { id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', models: ['deepseek-chat', 'deepseek-reasoner'] },
  { id: 'moonshot', name: 'Moonshot', baseUrl: 'https://api.moonshot.cn/v1', models: ['moonshot-v1-8k', 'moonshot-v1-32k'] },
  { id: 'zhipu', name: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', models: ['glm-4-plus', 'glm-4-flash'] },
  { id: 'dashscope', name: '通义 DashScope', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', models: ['qwen-plus', 'qwen-max'] },
  { id: 'siliconflow', name: 'SiliconFlow', baseUrl: 'https://api.siliconflow.cn/v1', models: ['deepseek-ai/DeepSeek-V3', 'Qwen/Qwen2.5-7B-Instruct'] },
  { id: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', models: ['gpt-4o-mini', 'gpt-4o'] }
];

function loadProviders() {
  try {
    const raw = fs.readFileSync(PROVIDERS_FILE, 'utf8').replace(/^\uFEFF/, '');
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter(p => p && p.id) : [];
  } catch (_) { return []; }
}

function saveProviders(list) {
  const body = JSON.stringify(list, null, 2);
  fs.writeFileSync(PROVIDERS_FILE, body, { encoding: 'utf8', mode: 0o600 });
  try { fs.chmodSync(PROVIDERS_FILE, 0o600); } catch (_) {}
}

// 只暴露脱敏后的 Key，任何接口/日志都不得出现明文
function maskApiKey(key) {
  const k = String(key || '');
  if (!k) return '';
  if (k.length <= 8) return '****';
  return k.slice(0, 3) + '****' + k.slice(-4);
}

function publicProvider(p) {
  return {
    id: p.id,
    name: p.name,
    baseUrl: p.baseUrl,
    apiKey: maskApiKey(p.apiKey),
    models: (p.models || []).map(m => (typeof m === 'string' ? { id: m, label: m } : { id: String(m.id || ''), label: String(m.label || m.id || '') }))
  };
}

function normalizeModels(models) {
  const out = [];
  const seen = new Set();
  for (const m of Array.isArray(models) ? models : []) {
    const id = String(typeof m === 'string' ? m : (m && (m.id || m.name)) || '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const label = String(typeof m === 'string' ? m : ((m && (m.label || m.id)) || id)).trim() || id;
    out.push({ id, label });
  }
  return out.slice(0, 300);
}

function normalizeBaseUrl(u) {
  return String(u || '').trim().replace(/\/+$/, '');
}

function findProvider(id) {
  return loadProviders().find(p => p.id === String(id || ''));
}

function providerId() {
  return 'pv_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

// 错误信息脱敏：任何情况下不回显完整 Key
function scrubSecret(text, key) {
  let s = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  if (key) s = s.split(String(key)).join('***');
  return s.slice(0, 300);
}

function readableHttpError(status, bodyText, key) {
  const n = Number(status) || 0;
  let head;
  if (n === 401 || n === 403) head = 'API Key 无效或未授权（' + n + '）';
  else if (n === 404) head = '接口地址或模型不存在（404），请检查 Base URL 是否包含 /v1';
  else if (n === 429) head = '请求过于频繁或额度不足（429）';
  else if (n >= 500) head = '上游服务异常（' + n + '）';
  else head = '上游返回错误（' + n + '）';
  let detail = '';
  try {
    const j = JSON.parse(String(bodyText || ''));
    detail = (j && j.error && (j.error.message || j.error)) || (j && j.message) || '';
  } catch (_) {
    detail = String(bodyText || '').slice(0, 200);
  }
  detail = scrubSecret(detail, key);
  return detail ? head + '：' + detail : head;
}

function buildChatMessages(body) {
  const history = Array.isArray(body.messages) ? body.messages : [];
  const sources = Array.isArray(body.sources) ? body.sources : [];
  const messages = [];
  const sysParts = [];
  if (body.systemPrompt && String(body.systemPrompt).trim()) {
    sysParts.push(String(body.systemPrompt).trim());
  }
  if (sources.length) {
    let sys = '当前已开启联网搜索。下面是搜索引擎返回的实时资料：\n\n';
    sources.forEach((s, i) => {
      sys += `[${i + 1}] ${s.title}\n${s.snippet || ''}\n来源：${s.url}\n\n`;
    });
    sys += '请优先依据以上资料回答，引用处标注 [编号]。资料与问题无关时说明「未检索到相关内容」，再用已有知识补充，禁止编造资料中不存在的细节。';
    sysParts.push(sys);
  }
  if (sysParts.length) messages.push({ role: 'system', content: sysParts.join('\n\n') });
  for (const m of history) {
    if (m && (m.role === 'user' || m.role === 'assistant') && m.content) {
      messages.push({ role: m.role, content: m.content });
    }
  }
  return messages;
}

// 解析 OpenAI 兼容 SSE，转成统一增量；返回完整正文/思维链/工具调用
async function streamOpenAI(provider, payload, opts) {
  opts = opts || {};
  const url = normalizeBaseUrl(provider.baseUrl) + '/chat/completions';
  const headers = { 'Content-Type': 'application/json', 'Accept': 'text/event-stream' };
  if (provider.apiKey) headers['Authorization'] = 'Bearer ' + provider.apiKey;

  const r = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal: opts.signal
  });
  if (!r.ok) {
    let t = '';
    try { t = await r.text(); } catch (_) {}
    throw new Error(readableHttpError(r.status, t, provider.apiKey));
  }
  if (opts.onFirstByte) { try { opts.onFirstByte(); } catch (_) {} }

  let content = '';
  let thinking = '';
  const calls = [];
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let finished = false;

  const handleChunk = (obj) => {
    if (!obj || typeof obj !== 'object') return;
    if (obj.error) throw new Error(readableHttpError(obj.error.code || 400, JSON.stringify(obj), provider.apiKey));
    const choice = (obj.choices && obj.choices[0]) || null;
    if (!choice) return;
    const delta = choice.delta || choice.message || {};
    if (delta.reasoning_content) {
      thinking += String(delta.reasoning_content);
      if (opts.onThinking) opts.onThinking(String(delta.reasoning_content));
    } else if (delta.reasoning) {
      thinking += String(delta.reasoning);
      if (opts.onThinking) opts.onThinking(String(delta.reasoning));
    }
    if (delta.content) {
      content += String(delta.content);
      if (opts.onContent) opts.onContent(String(delta.content));
    }
    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const i = Number.isInteger(tc.index) ? tc.index : calls.length;
        if (!calls[i]) calls[i] = { id: '', name: '', args: '' };
        if (tc.id) calls[i].id = tc.id;
        const fn = tc.function || {};
        if (fn.name) calls[i].name += fn.name;
        if (fn.arguments) calls[i].args += fn.arguments;
      }
    }
    if (choice.finish_reason) finished = true;
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).replace(/\r$/, '');
      buf = buf.slice(idx + 1);
      if (!line || line.startsWith(':')) continue;
      const m = line.match(/^data:\s*(.*)$/);
      if (!m) continue;
      const data = m[1].trim();
      if (!data) continue;
      if (data === '[DONE]') { finished = true; break; }
      let obj;
      try { obj = JSON.parse(data); } catch (_) { continue; }
      handleChunk(obj);
    }
    if (finished) break;
  }

  return { content, thinking, calls: calls.filter(Boolean) };
}

async function handleCloudChat(req, res, body) {
  const prov = findProvider(body.providerId);
  if (!prov) return sendJson(res, 404, { ok: false, error: '供应商不存在，请先在「API 接入」中添加并保存' });
  const model = String(body.model || '').trim();
  if (!model) return sendJson(res, 400, { ok: false, error: '缺少云端模型 ID' });

  const clamp = (v, a, b, d) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(b, Math.max(a, n)) : d;
  };
  const o = body.options || {};
  const payload = {
    model,
    messages: buildChatMessages(body),
    stream: true,
    temperature: clamp(o.temperature, 0, 2, 0.7),
    top_p: clamp(o.top_p, 0.05, 1, 0.9)
  };
  const np = Number(o.num_predict);
  if (Number.isFinite(np) && np > 0) payload.max_tokens = Math.min(8192, Math.round(np));
  if (body.think === true && /qwen|glm|thinking/i.test(model)) payload.enable_thinking = true;

  const ctrl = new AbortController();
  let timedOut = '';
  const firstTimer = setTimeout(() => { timedOut = 'first'; try { ctrl.abort(); } catch (_) {} }, 30000);
  const totalTimer = setTimeout(() => { timedOut = 'total'; try { ctrl.abort(); } catch (_) {} }, 300000);
  const onClose = () => { if (!res.writableEnded) { timedOut = 'client'; try { ctrl.abort(); } catch (_) {} } };
  req.on('close', onClose);

  res.writeHead(200, {
    'Content-Type': 'application/x-ndjson; charset=utf-8',
    'Cache-Control': 'no-cache',
    'X-Accel-Buffering': 'no'
  });

  const write = (obj) => {
    if (res.writableEnded || res.destroyed) return;
    try { res.write(JSON.stringify(obj) + '\n'); } catch (_) {}
  };

  try {
    const out = await streamOpenAI(prov, payload, {
      signal: ctrl.signal,
      onFirstByte: () => clearTimeout(firstTimer),
      onContent: t => write({ message: { content: t } }),
      onThinking: t => write({ message: { thinking: t } })
    });
    if (!out.content && !out.thinking && !out.calls.length) write({ error: '云端模型没有返回内容' });
  } catch (e) {
    let msg;
    if (timedOut === 'first') msg = '上游 30 秒未返回数据，请检查网络或 Base URL';
    else if (timedOut === 'total') msg = '上游响应超过 300 秒，已中断';
    else if (timedOut === 'client') msg = '';
    else msg = String(e && e.message || e);
    if (msg) write({ error: msg });
  } finally {
    clearTimeout(firstTimer);
    clearTimeout(totalTimer);
    req.removeListener('close', onClose);
    if (!res.writableEnded) { try { res.end(); } catch (_) {} }
  }
}

async function handleCloudAgent(req, res, body) {
  const prov = findProvider(body.providerId);
  if (!prov) return sendJson(res, 404, { ok: false, error: '供应商不存在，请先在「API 接入」中添加并保存' });
  const model = String(body.model || '').trim();
  if (!model) return sendJson(res, 400, { ok: false, error: '缺少云端模型 ID' });

  const clamp = (v, a, b, d) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(b, Math.max(a, n)) : d;
  };
  const maxSteps = Math.round(clamp(body.maxSteps, 1, 16, 8));
  const confirmDanger = body.confirmDanger === true;
  const history = Array.isArray(body.messages) ? body.messages : [];
  const enabled = Array.isArray(body.tools) ? body.tools.map(String) : [];
  const active = TOOLS.filter(t => enabled.includes(t.name));
  const tools = active.map(t => ({
    type: 'function',
    function: { name: t.name, description: t.desc, parameters: t.parameters }
  }));

  const messages = [{ role: 'system', content: buildAgentSystemPrompt(body) }];
  if (active.length) {
    messages[0].content += '\n\n# 本次可用工具\n' + active.map(t => '- ' + t.name + '：' + t.desc).join('\n');
  }
  for (const m of history) {
    if (m && (m.role === 'user' || m.role === 'assistant') && m.content) {
      messages.push({ role: m.role, content: String(m.content) });
    }
  }

  const o = body.options || {};
  const payloadBase = {
    model,
    stream: true,
    temperature: clamp(o.temperature, 0, 2, 0.7),
    top_p: clamp(o.top_p, 0.05, 1, 0.9)
  };
  const np = Number(o.num_predict);
  if (Number.isFinite(np) && np > 0) payloadBase.max_tokens = Math.min(8192, Math.round(np));
  if (body.think === true && /qwen|glm|thinking/i.test(model)) payloadBase.enable_thinking = true;

  const lastUser = [...history].reverse().find(m => m && m.role === 'user');
  const userText = lastUser ? String(lastUser.content || '') : '';
  const wantsMutation = needsMutation(userText);

  res.writeHead(200, {
    'Content-Type': 'application/x-ndjson; charset=utf-8',
    'Cache-Control': 'no-cache',
    'X-Accel-Buffering': 'no',
    'Connection': 'keep-alive'
  });

  const alive = () => !res.writableEnded && !res.destroyed && !(req.socket && req.socket.destroyed);
  const emit = (obj) => {
    if (!alive()) return false;
    try { res.write(JSON.stringify(obj) + '\n'); return true; } catch (_) { return false; }
  };
  const startedAt = Date.now();
  let steps = 0, answer = '', gotFinal = false, toolNo = 0, mutationCalls = 0, fatal = '';

  try {
    for (let round = 0; round < maxSteps; round++) {
      if (!alive()) break;
      emit({ type: 'step', n: round + 1 });

      const ctrl = new AbortController();
      const onClose = () => { try { ctrl.abort(); } catch (_) {} };
      req.once('aborted', onClose);
      res.once('close', onClose);
      const timer = setTimeout(() => { try { ctrl.abort(); } catch (_) {} }, 180000);
      let out;
      try {
        const payload = Object.assign({}, payloadBase, { messages });
        if (tools.length) payload.tools = tools;
        out = await streamOpenAI(prov, payload, { signal: ctrl.signal });
      } finally {
        clearTimeout(timer);
        req.removeListener('aborted', onClose);
        res.removeListener('close', onClose);
      }
      if (!alive()) break;

      steps = round + 1;
      if (out.thinking) emit({ type: 'thinking', n: round + 1, text: out.thinking.slice(0, 2000) });
      const calls = out.calls || [];
      if (!calls.length) {
        answer = String(out.content || '');
        gotFinal = true;
        break;
      }

      const planText = String(out.content || '').trim();
      if (round === 0 && planText) emit({ type: 'plan', text: planText.slice(0, 400) });

      const normCalls = calls.map((c, i) => ({
        id: c.id || ('call_' + round + '_' + i),
        type: 'function',
        function: { name: c.name || '', arguments: c.args || '{}' }
      }));
      messages.push({ role: 'assistant', content: String(out.content || ''), tool_calls: normCalls });

      for (const call of normCalls) {
        if (!alive()) break;
        const name = String(call.function.name || '');
        let args;
        try { args = call.function.arguments.trim() ? JSON.parse(call.function.arguments) : {}; } catch (_) { args = {}; }
        if (!args || typeof args !== 'object' || Array.isArray(args)) args = {};
        toolNo++;
        emit({ type: 'tool_call', n: toolNo, name, args });

        const danger = name === 'run_command' || name === 'write_file';
        const needsConfirm = danger && !confirmDanger;
        let ok = true, result, ms = 0;
        if (needsConfirm) {
          ok = false;
          result = '需要用户确认：该工具已被禁用';
        } else {
          const t0 = Date.now();
          try { result = await runTool(name, args); }
          catch (e) { ok = false; result = '错误：' + String(e && e.message || e); }
          ms = Date.now() - t0;
        }
        result = String(result == null ? '' : result);
        if (ok) {
          if (name === 'write_file') mutationCalls++;
          else if (name === 'run_command' && commandWrites(args.command)) mutationCalls++;
        }
        emit({ type: 'tool_result', n: toolNo, name, ok, result: result.slice(0, 2000), ms, meta: toolMeta(name, args, ok), needsConfirm });
        messages.push({ role: 'tool', tool_call_id: call.id, content: result.slice(0, 8000) });
      }
    }

    if (alive()) {
      if (!gotFinal) answer = '已达到最大步数限制（' + maxSteps + ' 步），任务尚未完成。可以缩小任务范围或继续补充指令后重试。';
      if (mutationCalls === 0 && (wantsMutation || HALLUCINATION_CLAIM.test(answer))) {
        emit({ type: 'warn', message: '本轮未实际调用任何写入工具，文件未被修改' });
        answer = '⚠ 注意：本轮没有真正执行文件写入，模型可能产生了幻觉。\n\n' + answer;
      }
      for (const chunk of splitAnswer(answer)) {
        if (!emit({ type: 'answer_delta', text: chunk })) break;
      }
      emit({ type: 'done', steps, elapsed: Math.round((Date.now() - startedAt) / 100) / 10, mutations: mutationCalls, repairs: 0 });
    }
  } catch (e) {
    if (alive()) emit({ type: 'error', message: String(e && e.message || e) });
  } finally {
    if (!res.writableEnded) { try { res.end(); } catch (_) {} }
  }
}

/* ---------- 模型目录（小参数模型本地汇总） ----------
 * 说明：只收 Ollama 官方库中体积 ≤ 8GB 的量化版本，体积为 registry manifest
 * 各层大小之和（真实下载量），参数量优先从官方 tag 解析，否则取 manifest 配置。
 * 例外：仅 3 个体积 ≤ 8GB 的 9B~12B 模型，简介已标注“显存吃紧”。
 */
const CATALOG = [
  // 阿里 · 通义千问
  { vendor: 'qwen', name: 'qwen3:0.6b', params: '0.6B', size: 0.5, tags: ['中文', '轻量'], note: '超轻量中文对话，手机级响应速度' },
  { vendor: 'qwen', name: 'qwen3:1.7b', params: '1.7B', size: 1.4, tags: ['中文', '轻量'], note: '轻量通用对话，低配笔记本也能跑' },
  { vendor: 'qwen', name: 'qwen3:4b', params: '4B', size: 2.5, tags: ['中文', '推理', '工具调用'], note: '中文推理与工具调用兼顾，8G 显存可跑' },
  { vendor: 'qwen', name: 'qwen3:8b', params: '8B', size: 5.2, tags: ['中文', '推理', '工具调用'], note: '本地中文主力模型，推理与工具调用扎实' },
  { vendor: 'qwen', name: 'qwen3.5:0.8b', params: '0.8B', size: 1.3, tags: ['中文', '轻量'], note: '新一代超小模型，摘要与分类够用' },
  { vendor: 'qwen', name: 'qwen3.5:2b', params: '2B', size: 2.7, tags: ['中文', '轻量', '推理'], note: '小体积带推理，日常问答流畅自然' },
  { vendor: 'qwen', name: 'qwen3.5:4b', params: '4B', size: 3.3, tags: ['中文', '推理', '工具调用'], note: '新架构 4B 模型，中文推理明显增强' },
  { vendor: 'qwen', name: 'qwen2.5:0.5b', params: '0.5B', size: 0.4, tags: ['中文', '轻量'], note: '最小可用中文模型，响应极快' },
  { vendor: 'qwen', name: 'qwen2.5:1.5b', params: '1.5B', size: 1.0, tags: ['中文', '轻量'], note: '低配机器首选，闲聊问答都能用' },
  { vendor: 'qwen', name: 'qwen2.5:3b', params: '3B', size: 1.9, tags: ['中文'], note: '小体积均衡款，中文表达自然' },
  { vendor: 'qwen', name: 'qwen2.5:7b', params: '7B', size: 4.7, tags: ['中文', '长上下文'], note: '经典中文 7B，写作与总结稳定' },
  { vendor: 'qwen', name: 'qwen2.5-coder:1.5b', params: '1.5B', size: 1.0, tags: ['代码', '轻量'], note: '轻量代码补全，编辑器里足够用' },
  { vendor: 'qwen', name: 'qwen2.5-coder:7b', params: '7B', size: 4.7, tags: ['代码'], note: '本地写代码主力，补全质量很高' },
  { vendor: 'qwen', name: 'qwen2.5vl:3b', params: '3B', size: 3.2, tags: ['多模态', 'OCR', '中文', '轻量'], note: '3B 视觉问答，OCR 与图表都能读' },
  { vendor: 'qwen', name: 'qwen2.5vl:7b', params: '7B', size: 6.0, tags: ['多模态', '中文'], note: '7B 视觉理解，截图问答更准确' },
  { vendor: 'qwen', name: 'qwen3-vl:2b', params: '2B', size: 1.9, tags: ['多模态', '轻量'], note: '2B 视觉模型，图片描述与识别' },
  { vendor: 'qwen', name: 'qwen3-vl:4b', params: '4B', size: 3.3, tags: ['多模态', 'OCR', '中文'], note: '视觉推理入门，图文问答顺手' },
  { vendor: 'qwen', name: 'qwen3-vl:8b', params: '8B', size: 6.2, tags: ['多模态', '推理'], note: '8B 视觉推理，复杂图片也能读懂' },
  { vendor: 'qwen', name: 'qwen3-vl:2b-instruct', params: '2B', size: 1.8, tags: ['多模态', 'OCR', '轻量'], note: '2B 视觉指令版，截图问答与文字识别' },
  { vendor: 'qwen', name: 'qwen3-vl:4b-instruct', params: '4B', size: 3.1, tags: ['多模态', 'OCR', '中文'], note: '4B 视觉指令版，截图转文字与表格识别' },
  { vendor: 'qwen', name: 'qwen3-vl:4b-thinking', params: '4B', size: 3.1, tags: ['多模态', '推理'], note: '4B 视觉思考版，复杂图表推理更细致' },
  { vendor: 'qwen', name: 'qwen3-vl:8b-instruct', params: '8B', size: 5.8, tags: ['多模态', 'OCR'], note: '8B 视觉指令版，票据与长文档识别' },
  { vendor: 'qwen', name: 'qwen3-vl:8b-thinking', params: '8B', size: 5.8, tags: ['多模态', '推理'], note: '8B 视觉思考版，复杂截图深度推理' },
  { vendor: 'qwen', name: 'qwen2.5-coder:3b', params: '3B', size: 1.8, tags: ['代码', '轻量'], note: '3B 代码补全，轻量编辑器里够用' },
  { vendor: 'qwen', name: 'qwen2.5-coder:0.5b', params: '0.5B', size: 0.4, tags: ['代码', '轻量'], note: '0.5B 代码模型，补全与语法提示秒回' },
  { vendor: 'qwen', name: 'qwen3:4b-thinking', params: '4B', size: 2.3, tags: ['推理', '中文'], note: '4B 思考版，推理链更完整' },
  { vendor: 'qwen', name: 'qwen2-math:1.5b', params: '1.5B', size: 0.9, tags: ['推理', '轻量'], note: '数学应用题专项，小体积验算' },
  { vendor: 'qwen', name: 'qwen2:7b', params: '7B', size: 4.4, tags: ['中文', '轻量'], note: '上一代 7B 中文，稳定通用对话' },
  // Meta · Llama
  { vendor: 'llama', name: 'llama3.2:1b', params: '1B', size: 1.3, tags: ['轻量', '工具调用'], note: 'Meta 最小指令模型，响应极快' },
  { vendor: 'llama', name: 'llama3.2:3b', params: '3B', size: 2.0, tags: ['轻量', '工具调用'], note: '小体积支持工具调用，英文较强' },
  { vendor: 'llama', name: 'llama3.1:8b', params: '8B', size: 4.9, tags: ['工具调用', '长上下文'], note: '生态最广的 8B 基座，插件丰富' },
  { vendor: 'llama', name: 'llama3.2-vision:11b', params: '11B', size: 7.8, tags: ['多模态', '长上下文'], note: '11B 视觉问答，显存吃紧但能看图' },
  { vendor: 'llama', name: 'llama3:8b', params: '8B', size: 4.7, tags: ['轻量'], note: '经典 8B 对话基座，长期稳定好用' },
  { vendor: 'llama', name: 'llama-guard3:1b', params: '1B', size: 1.5, tags: ['轻量'], note: '1B 安全分类器，审核提示与回复' },
  { vendor: 'llama', name: 'llama-guard3:8b', params: '8B', size: 4.6, tags: ['长上下文'], note: '8B 安全审核，识别风险内容更准' },
  { vendor: 'llama', name: 'llama3-groq-tool-use:8b', params: '8B', size: 4.3, tags: ['工具调用'], note: '8B 工具调用专精，函数调用准确' },
  { vendor: 'llama', name: 'codellama:7b', params: '7B', size: 3.6, tags: ['代码'], note: '7B 代码模型，补全与代码解释' },
  // Google · Gemma
  { vendor: 'gemma', name: 'gemma3:270m', params: '270M', size: 0.3, tags: ['轻量'], note: '极小模型，分类与改写秒回' },
  { vendor: 'gemma', name: 'gemma3:1b', params: '1B', size: 0.8, tags: ['轻量', '中文'], note: '轻量多语言模型，手机端可跑' },
  { vendor: 'gemma', name: 'gemma3:4b', params: '4B', size: 3.4, tags: ['多模态', '中文'], note: '4B 支持图像理解，多语言均衡' },
  { vendor: 'gemma', name: 'gemma3n:e2b', params: '4.5B', size: 7.8, tags: ['多模态', '轻量'], note: '端侧多模态模型，图片语音都能读' },
  { vendor: 'gemma', name: 'gemma2:2b', params: '2B', size: 1.6, tags: ['轻量', '中文'], note: '2B 老款模型，写作与问答较均衡' },
  { vendor: 'gemma', name: 'gemma:2b', params: '2B', size: 1.7, tags: ['轻量'], note: '初代 Gemma 2B，轻量对话可用' },
  { vendor: 'gemma', name: 'gemma4:e2b', params: '4.6B', size: 4.6, tags: ['多模态', '轻量'], note: '新一代端侧模型，图文理解更强' },
  { vendor: 'gemma', name: 'gemma3:4b-it-qat', params: '4B', size: 3.7, tags: ['多模态', 'OCR', '中文'], note: '4B 量化视觉版，更省显存的中文看图' },
  { vendor: 'gemma', name: 'codegemma:2b', params: '2B', size: 1.4, tags: ['代码', '轻量'], note: '2B 代码模型，补全与注释生成' },
  { vendor: 'gemma', name: 'shieldgemma:2b', params: '2B', size: 1.6, tags: ['轻量'], note: '2B 内容安全审核，过滤不当输出' },
  // DeepSeek
  { vendor: 'deepseek', name: 'deepseek-r1:1.5b', params: '1.5B', size: 1.1, tags: ['推理', '中文', '轻量'], note: '带思维链的超小模型，验算很快' },
  { vendor: 'deepseek', name: 'deepseek-r1:7b', params: '7B', size: 4.7, tags: ['推理', '中文'], note: '本地推理入门，逻辑题可解' },
  { vendor: 'deepseek', name: 'deepseek-r1:8b', params: '8B', size: 5.2, tags: ['推理', '中文'], note: '8B 蒸馏版本，推理链更完整' },
  { vendor: 'deepseek', name: 'deepseek-coder:1.3b', params: '1.3B', size: 0.8, tags: ['代码', '轻量'], note: '轻量代码模型，补全与解释' },
  { vendor: 'deepseek', name: 'deepseek-coder:6.7b', params: '6.7B', size: 3.8, tags: ['代码'], note: '老牌代码模型，补全速度很快' },
  { vendor: 'deepseek', name: 'deepseek-llm:7b', params: '7B', size: 4.0, tags: ['中文'], note: '早期中文 7B，通用问答可用' },
  { vendor: 'deepseek', name: 'deepseek-ocr:3b', params: '3B', size: 6.2, tags: ['多模态', 'OCR', '中文'], note: '3B 专用 OCR，截图转文字与表格识别 ★推荐' },
  // Mistral
  { vendor: 'mistral', name: 'mistral:7b', params: '7B', size: 4.4, tags: ['轻量'], note: '经典开源基座，英文写作稳定' },
  { vendor: 'mistral', name: 'mistral-nemo:12b', params: '12B', size: 7.1, tags: ['长上下文', '推理'], note: '12B 支持 128K 上下文，显存吃紧' },
  { vendor: 'mistral', name: 'ministral-3:3b', params: '3B', size: 3.0, tags: ['轻量', '工具调用'], note: '3B 端侧模型，函数调用可用' },
  { vendor: 'mistral', name: 'ministral-3:8b', params: '8B', size: 6.0, tags: ['工具调用', '长上下文'], note: '8B 端侧款，指令跟随准确' },
  { vendor: 'mistral', name: 'mathstral:7b', params: '7B', size: 4.1, tags: ['推理', '代码'], note: '数学推理专用，公式推导可靠' },
  { vendor: 'mistral', name: 'mistral-openorca:7b', params: '7B', size: 4.1, tags: ['轻量'], note: '老款指令微调，问答自然流畅' },
  // Microsoft · Phi
  { vendor: 'phi', name: 'phi4-mini:3.8b', params: '3.8B', size: 2.5, tags: ['推理', '轻量'], note: '3.8B 强推理，小体积做逻辑题' },
  { vendor: 'phi', name: 'phi3.5:3.8b', params: '3.8B', size: 2.2, tags: ['轻量', '长上下文'], note: '轻量通用模型，支持 128K 上下文' },
  { vendor: 'phi', name: 'phi4-mini-reasoning:3.8b', params: '3.8B', size: 3.2, tags: ['推理', '轻量'], note: '小模型思维链，数学题见长' },
  { vendor: 'phi', name: 'phi3:3.8b', params: '3.8B', size: 2.2, tags: ['轻量'], note: 'Phi-3 迷你版，长文摘要很快' },
  // 零一万物 · Yi
  { vendor: 'yi', name: 'yi:6b', params: '6B', size: 3.5, tags: ['中文', '长上下文'], note: '中英双语，200K 长文可读' },
  { vendor: 'yi', name: 'yi-coder:1.5b', params: '1.5B', size: 0.9, tags: ['代码', '轻量'], note: '超轻代码补全，支持多语言' },
  // 智谱 · GLM
  { vendor: 'glm', name: 'glm4:9b', params: '9B', size: 5.5, tags: ['中文'], note: '智谱 9B 中文对话，显存吃紧' },
  { vendor: 'glm', name: 'glm-ocr:q8_0', params: '891M', size: 1.8, tags: ['多模态', 'OCR', '中文'], note: '专用 OCR 模型，截图文字识别准' },
  { vendor: 'glm', name: 'glm-ocr:latest', params: '891M', size: 2.5, tags: ['多模态', 'OCR', '中文'], note: '高精度 OCR，小字与手写体识别更稳定' },
  // 面壁智能 · MiniCPM
  { vendor: 'minicpm', name: 'minicpm-v:8b', params: '8B', size: 5.5, tags: ['多模态', 'OCR', '中文'], note: '看图问答与 OCR，中文场景好' },
  { vendor: 'minicpm', name: 'minicpm-v4.5:latest', params: '8B', size: 5.7, tags: ['多模态', 'OCR', '中文'], note: '新版端侧视觉模型，中文截图识别与问答' },
  // 社区 · LLaVA 视觉系
  { vendor: 'llava', name: 'llava:7b', params: '7B', size: 4.4, tags: ['多模态', 'OCR'], note: '经典 7B 视觉模型，看图问答与简单 OCR' },
  { vendor: 'llava', name: 'llava-llama3:8b', params: '8B', size: 5.2, tags: ['多模态', 'OCR'], note: 'Llama3 视觉版，英文截图问答与文字提取' },
  { vendor: 'llava', name: 'llava-phi3:3.8b', params: '3.8B', size: 2.7, tags: ['多模态', '轻量'], note: '3.8B 轻量看图模型，截图问答速度快' },
  { vendor: 'llava', name: 'bakllava:latest', params: '7B', size: 4.4, tags: ['多模态'], note: '7B 视觉问答模型，图片描述与场景理解' },
  // 社区 · Moondream
  { vendor: 'moondream', name: 'moondream:1.8b', params: '1.8B', size: 1.6, tags: ['多模态', 'OCR', '轻量'], note: '1.8B 超轻视觉模型，截图问答与图片描述' },
  // 上海 AI Lab · InternLM
  { vendor: 'internlm', name: 'internlm2:1.8b', params: '1.8B', size: 1.1, tags: ['中文', '轻量'], note: '书生小模型，中文问答顺滑' },
  { vendor: 'internlm', name: 'internlm2:7b', params: '7B', size: 4.5, tags: ['中文', '长上下文'], note: '7B 中文模型，长文理解较强' },
  // IBM · Granite
  { vendor: 'granite', name: 'granite3.1-moe:1b', params: '1B', size: 1.4, tags: ['轻量'], note: 'IBM 轻量 MoE，端侧问答可用' },
  { vendor: 'granite', name: 'granite3.1-moe:3b', params: '3B', size: 2.0, tags: ['轻量', '工具调用'], note: '3B MoE 架构，指令与工具调用' },
  { vendor: 'granite', name: 'granite3.1-dense:2b', params: '2B', size: 1.6, tags: ['轻量', '长上下文'], note: '稠密 2B 模型，摘要与分类可用' },
  { vendor: 'granite', name: 'granite3.2:2b', params: '2B', size: 1.5, tags: ['轻量', '长上下文'], note: '2B 支持长上下文，RAG 友好' },
  { vendor: 'granite', name: 'granite3.2:8b', params: '8B', size: 4.9, tags: ['长上下文', '工具调用'], note: '8B 企业向模型，文档问答稳定' },
  { vendor: 'granite', name: 'granite3.3:2b', params: '2B', size: 1.5, tags: ['轻量', '中文'], note: '2B 新版模型，表格问答不错' },
  { vendor: 'granite', name: 'granite3.3:8b', params: '8B', size: 4.9, tags: ['工具调用', '长上下文'], note: '8B 企业模型，工具调用可靠' },
  { vendor: 'granite', name: 'granite-code:3b', params: '3B', size: 2.0, tags: ['代码', '轻量'], note: '轻量代码模型，补全速度较快' },
  { vendor: 'granite', name: 'granite-code:8b', params: '8B', size: 4.6, tags: ['代码'], note: '8B 代码模型，补全与重构好用' },
  { vendor: 'granite', name: 'granite4:micro', params: '3.4B', size: 2.1, tags: ['轻量', '工具调用'], note: '3B 级新架构，工具调用顺手' },
  { vendor: 'granite', name: 'granite3.2-vision:2b', params: '2B', size: 2.3, tags: ['多模态', 'OCR', '轻量'], note: '2B 文档视觉模型，表格与票据字段提取' },
  { vendor: 'granite', name: 'granite3.1-dense:8b', params: '8B', size: 4.7, tags: ['长上下文', '工具调用'], note: '8B 企业稠密模型，文档问答稳定' },
  // NVIDIA · Nemotron
  { vendor: 'nemotron', name: 'nemotron-mini:4b', params: '4B', size: 2.7, tags: ['轻量', '工具调用'], note: '英伟达小模型，指令跟随准确' },
  { vendor: 'nemotron', name: 'nemotron-3-nano:4b', params: '4B', size: 2.8, tags: ['轻量', '推理'], note: '4B 新架构，小体积推理可用' },
  // HuggingFace · SmolLM
  { vendor: 'smollm', name: 'smollm:135m', params: '135M', size: 0.1, tags: ['轻量'], note: '135M 玩具级模型，做分类实验' },
  { vendor: 'smollm', name: 'smollm:360m', params: '360M', size: 0.2, tags: ['轻量'], note: '360M 超小模型，边缘设备可用' },
  { vendor: 'smollm', name: 'smollm2:360m', params: '360M', size: 0.7, tags: ['轻量'], note: '360M 新版，短句改写可用' },
  { vendor: 'smollm', name: 'smollm2:1.7b', params: '1.7B', size: 1.8, tags: ['轻量'], note: '1.7B 小模型，英文对话流畅' },
  // Cohere · Aya
  { vendor: 'aya', name: 'aya:8b', params: '8B', size: 4.8, tags: ['中文', '长上下文'], note: '多语言覆盖广，中文也能用' },
  { vendor: 'aya', name: 'aya-expanse:8b', params: '8B', size: 5.1, tags: ['中文', '长上下文'], note: '支持 23 语种，翻译问答稳定' },
  // LG AI · Exaone
  { vendor: 'exaone', name: 'exaone3.5:2.4b', params: '2.4B', size: 1.6, tags: ['中文', '轻量'], note: 'LG 小模型，中英双语问答流畅' },
  { vendor: 'exaone', name: 'exaone3.5:7.8b', params: '7.8B', size: 4.8, tags: ['中文', '推理'], note: '7.8B 双语模型，推理表现不错' },
  { vendor: 'exaone', name: 'exaone-deep:2.4b', params: '2.4B', size: 1.6, tags: ['推理', '轻量'], note: '2.4B 深度推理，数学可用' },
  { vendor: 'exaone', name: 'exaone-deep:7.8b', params: '7.8B', size: 4.8, tags: ['推理'], note: '7.8B 思维链，难题拆解更清晰' },
  // Stability AI · StableLM
  { vendor: 'stability', name: 'stablelm2:1.6b', params: '1.6B', size: 1.0, tags: ['轻量'], note: '1.6B 轻量对话，响应速度很快' },
  { vendor: 'stability', name: 'stable-code:3b', params: '3B', size: 1.6, tags: ['代码', '轻量'], note: '3B 代码补全，IDE 里足够用' },
  { vendor: 'stability', name: 'stablelm-zephyr:3b', params: '3B', size: 1.6, tags: ['轻量'], note: '3B 指令模型，日常闲聊问答' },
  // TinyLlama
  { vendor: 'tinyllama', name: 'tinyllama:1.1b', params: '1.1B', size: 0.6, tags: ['轻量'], note: '1.1B 经典小模型，实验首选' },
  // Allen AI · OLMo
  { vendor: 'olmo', name: 'olmo2:7b', params: '7B', size: 4.5, tags: ['轻量'], note: '完全开放 7B，研究复现方便' },
  // TII · Falcon
  { vendor: 'falcon', name: 'falcon3:1b', params: '1B', size: 1.8, tags: ['轻量'], note: '1B 阿联酋开源模型，端侧可用' },
  { vendor: 'falcon', name: 'falcon3:3b', params: '3B', size: 2.0, tags: ['轻量', '工具调用'], note: '3B 支持工具调用，响应很快' },
  { vendor: 'falcon', name: 'falcon3:7b', params: '7B', size: 4.6, tags: ['轻量'], note: '7B 通用模型，英文写作不错' },
  // AI2 · Tulu
  { vendor: 'tulu', name: 'tulu3:8b', params: '8B', size: 4.9, tags: ['工具调用', '推理'], note: '8B 指令微调，工具调用能力强' },
  // BigCode · StarCoder
  { vendor: 'bigcode', name: 'starcoder2:3b', params: '3B', size: 1.6, tags: ['代码', '轻量'], note: '3B 多语言代码补全，响应很快' },
  { vendor: 'bigcode', name: 'starcoder2:7b', params: '7B', size: 3.8, tags: ['代码'], note: '7B 代码模型，补全质量更高' },
  // Nous Research · Hermes
  { vendor: 'nous', name: 'hermes3:3b', params: '3B', size: 1.9, tags: ['轻量', '工具调用'], note: '3B 指令模型，工具调用与问答' },
  { vendor: 'nous', name: 'hermes3:8b', params: '8B', size: 4.3, tags: ['工具调用', '推理'], note: '8B 指令微调，工具调用与推理' },
  // Liquid AI · LFM
  { vendor: 'liquid', name: 'lfm2.5:latest', params: '8.5B', size: 4.8, tags: ['长上下文', '轻量'], note: '8.5B 端侧新架构，长上下文问答' },
  // Cohere · Command
  { vendor: 'cohere', name: 'command-r7b:latest', params: '7B', size: 4.7, tags: ['工具调用', '长上下文'], note: '7B 企业问答模型，RAG 与工具调用' },
  // OpenThinker
  { vendor: 'openthinker', name: 'openthinker:7b', params: '7B', size: 4.4, tags: ['推理'], note: '7B 开源推理模型，数学与逻辑题' },
  // NuMind · NuExtract
  { vendor: 'numind', name: 'nuextract:3.8b', params: '3.8B', size: 2.0, tags: ['工具调用', '轻量'], note: '3.8B 结构化抽取，JSON 字段提取' },
  // Jina AI · ReaderLM
  { vendor: 'jina', name: 'reader-lm:1.5b', params: '1.5B', size: 0.9, tags: ['长上下文', '轻量'], note: '1.5B 网页转 Markdown，正文提取' }
];

const VENDORS = [
  { id: 'qwen', name: '阿里 · 通义千问', desc: '中文能力最强的开源家族，0.5B~8B 全档位可用，工具调用完善。' },
  { id: 'llama', name: 'Meta · Llama', desc: '开源基座的事实标准，生态最广，英文与工具调用稳定。' },
  { id: 'gemma', name: 'Google · Gemma', desc: 'Google 轻量开源系列，270M 起步，多语言与端侧多模态均衡。' },
  { id: 'deepseek', name: 'DeepSeek · 深度求索', desc: '带思维链的推理模型，数学与逻辑见长，中文强。' },
  { id: 'mistral', name: 'Mistral AI', desc: '欧洲开源代表，3B/8B/12B 多档，长上下文与函数调用支持好。' },
  { id: 'phi', name: 'Microsoft · Phi', desc: '微软小参数高密度模型，3.8B 就能做推理与数学题。' },
  { id: 'yi', name: '零一万物 · Yi', desc: '中英双语开源模型，6B 对话与 1.5B 代码补全两档。' },
  { id: 'glm', name: '智谱 · GLM', desc: '清华系开源模型，中文语料扎实，另有专用 OCR 小模型。' },
  { id: 'minicpm', name: '面壁智能 · MiniCPM', desc: '面壁智能端侧多模态小模型，中文看图问答表现好。' },
  { id: 'internlm', name: '上海 AI Lab · InternLM', desc: '书生开源系列，中文理解与长文处理稳定。' },
  { id: 'granite', name: 'IBM · Granite', desc: 'IBM 企业向开源模型，文档问答与工具调用是强项。' },
  { id: 'nemotron', name: 'NVIDIA · Nemotron', desc: '英伟达开源小模型，指令跟随与工具调用表现不错。' },
  { id: 'smollm', name: 'HuggingFace · SmolLM', desc: 'HuggingFace 超小模型系列，135M~1.7B，适合边缘与实验。' },
  { id: 'aya', name: 'Cohere · Aya', desc: 'Cohere 多语言开源模型，覆盖 20 多种语言，翻译问答可用。' },
  { id: 'exaone', name: 'LG AI · Exaone', desc: 'LG 开源双语模型，含深度推理版本，韩英中表现均衡。' },
  { id: 'stability', name: 'Stability AI · StableLM', desc: 'Stability 开源小模型，轻量对话与代码补全。' },
  { id: 'tinyllama', name: 'TinyLlama', desc: '1.1B 经典小模型，体积小、适合入门与实验。' },
  { id: 'olmo', name: 'Allen AI · OLMo', desc: '完全开放数据的 7B 模型，适合研究与复现。' },
  { id: 'falcon', name: 'TII · Falcon', desc: '阿联酋 TII 开源系列，1B~7B，端侧与通用对话。' },
  { id: 'tulu', name: 'AI2 · Tulu', desc: 'AI2 指令微调模型，工具调用与推理能力突出。' },
  { id: 'llava', name: 'LLaVA 社区', desc: '视觉指令微调系列，看图问答、截图文字提取与图片描述。' },
  { id: 'moondream', name: 'Moondream', desc: '超轻量视觉模型，1.8B 就能做截图问答与图片描述。' },
  { id: 'bigcode', name: 'BigCode · StarCoder', desc: '开放代码模型，多语言补全，3B/7B 两档可用。' },
  { id: 'nous', name: 'Nous Research · Hermes', desc: '指令微调与工具调用见长，3B/8B 轻量实用。' },
  { id: 'liquid', name: 'Liquid AI · LFM', desc: '端侧新架构模型，小体积长上下文，笔记本可跑。' },
  { id: 'cohere', name: 'Cohere · Command', desc: '企业向开源模型，RAG 与工具调用是强项。' },
  { id: 'openthinker', name: 'OpenThinker', desc: '完全开源的推理模型，数学与逻辑题表现不错。' },
  { id: 'numind', name: 'NuMind · NuExtract', desc: '结构化信息抽取专用，按模板输出 JSON。' },
  { id: 'jina', name: 'Jina AI · ReaderLM', desc: '网页转 Markdown 专用小模型，正文提取干净。' }
];

/* ---------- 下载任务管理 ---------- */
const pulls = new Map();

function startPull(name) {
  if (pulls.has(name) && ['starting', 'running'].includes(pulls.get(name).status)) return pulls.get(name);
  const job = { name, status: 'starting', total: 0, completed: 0, error: null, startedAt: Date.now(), speed: 0, eta: 0, lastT: 0, lastC: 0, ctrl: new AbortController() };
  pulls.set(name, job);
  (async () => {
    try {
      const r = await fetch(OLLAMA + '/api/pull', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, stream: true }),
        signal: job.ctrl.signal
      });
      if (!r.ok) throw new Error('Ollama 返回 ' + r.status);
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      job.status = 'running';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim();
          buf = buf.slice(i + 1);
          if (!line) continue;
          try {
            const j = JSON.parse(line);
            if (j.total) job.total = j.total;
            if (j.completed) job.completed = j.completed;
            if (j.status) job.status = j.status === 'success' ? 'done' : 'running';
            if (j.error) { job.error = j.error; job.status = 'error'; }
            const now = Date.now();
            if (now - job.lastT >= 800) {
              if (job.lastT && job.completed >= job.lastC) {
                const bps = (job.completed - job.lastC) / ((now - job.lastT) / 1000);
                job.speed = Math.round(job.speed ? job.speed * 0.6 + bps * 0.4 : bps);
              }
              job.lastT = now;
              job.lastC = job.completed;
            }
            if (job.total && job.speed > 0) job.eta = Math.round((job.total - job.completed) / job.speed);
          } catch (_) {}
        }
      }
      if (job.status !== 'error' && job.status !== 'cancelled') job.status = 'done';
    } catch (e) {
      if (job.status !== 'cancelled') { job.status = 'error'; job.error = String(e.message || e); }
    }
  })();
  return job;
}

/* ---------- Agent 工具（沙箱根目录，可在 workspace_dir.txt 中配置） ---------- */
const WORKSPACE_CONFIG = path.join(__dirname, '..', 'workspace_dir.txt');
const DEFAULT_WORKSPACE = process.env.HUB_WORKSPACE || 'D:\\ModelHub\\workspace';

// 每次调用现读配置文件，改完即时生效；路径非法或缺失时回落默认工作区
function getWorkspace() {
  let dir = DEFAULT_WORKSPACE;
  try {
    if (fs.existsSync(WORKSPACE_CONFIG)) {
      const first = fs.readFileSync(WORKSPACE_CONFIG, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/)[0].trim();
      if (/^[a-zA-Z]:[\\/]/.test(first)) dir = first;
    }
  } catch (_) {}
  try { fs.mkdirSync(dir, { recursive: true }); } catch (_) {}
  return dir;
}

function ensureWorkspace() {
  return getWorkspace();
}

// 将用户/模型给出的路径解析到工作区内，任何逃逸一律抛错
function sandboxPath(p) {
  const root = path.resolve(ensureWorkspace());
  const raw = String(p == null ? '' : p).trim();
  if (!raw) throw new Error('沙箱拒绝：缺少路径参数');
  if (/^\\\\/.test(raw) || /^\/\//.test(raw)) throw new Error('沙箱拒绝：不允许 UNC 路径');
  if (raw.includes('\0')) throw new Error('沙箱拒绝：路径包含非法字符');
  const abs = path.resolve(root, raw);
  const rel = path.relative(root, abs);
  if (rel && (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel))) {
    throw new Error('沙箱拒绝：只能访问工作区 ' + root + ' 内的路径');
  }
  return abs;
}

// 工具产出位置：供前端「打开文件 / 打开目录」使用
function toolMeta(name, args, ok) {
  if (!ok) return null;
  try {
    if (name === 'read_file' || name === 'write_file') {
      return { kind: 'file', path: sandboxPath(args.path) };
    }
    if (name === 'list_dir') {
      return { kind: 'dir', path: sandboxPath(args.path || '.') };
    }
    if (name === 'run_command') {
      return { kind: 'dir', path: getWorkspace() };
    }
  } catch (_) {}
  return null;
}

async function toolWebSearch(args) {
  const q = String(args.q || '').trim();
  if (!q) throw new Error('缺少搜索关键词');
  const list = await webSearch(q, 5);
  return JSON.stringify(list.slice(0, 5), null, 2);
}

async function toolFetchUrl(args) {
  const raw = String(args.url || '').trim();
  if (!/^https?:\/\//i.test(raw)) throw new Error('只支持 http/https 网址');
  const r = await fetch(raw, {
    headers: { 'User-Agent': UA, 'Accept': 'text/html,application/xhtml+xml' },
    redirect: 'follow',
    signal: AbortSignal.timeout(15000)
  });
  if (!r.ok) throw new Error('抓取失败：HTTP ' + r.status);
  let html = await r.text();
  html = html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ');
  let text = stripTags(html);
  if (text.length > 4000) text = text.slice(0, 4000) + '\n…（已截断 4000 字）';
  return text || '（页面没有可提取的文本）';
}

function toolListDir(args) {
  const abs = sandboxPath(args.path || '.');
  const st = fs.statSync(abs);
  if (!st.isDirectory()) throw new Error('不是目录：' + args.path);
  const items = fs.readdirSync(abs, { withFileTypes: true }).slice(0, 400);
  if (!items.length) return '（空目录）';
  return items.map(d => {
    if (d.isDirectory()) return '[目录] ' + d.name;
    let size = 0;
    try { size = fs.statSync(path.join(abs, d.name)).size; } catch (_) {}
    return '[文件] ' + d.name + '  ' + size + ' B';
  }).join('\n');
}

function toolReadFile(args) {
  const abs = sandboxPath(args.path);
  const st = fs.statSync(abs);
  if (st.isDirectory()) throw new Error('这是一个目录，不是文件');
  let text = fs.readFileSync(abs, 'utf8');
  if (text.length > 20000) text = text.slice(0, 20000) + '\n…（已截断，仅显示前 20000 字符）';
  return text;
}

function toolWriteFile(args) {
  const abs = sandboxPath(args.path);
  const content = String(args.content == null ? '' : args.content);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf8');
  return '已写入 ' + Buffer.byteLength(content, 'utf8') + ' 字节';
}

const DANGEROUS_CMD = [
  /\b(del|erase)\b[^\n]*\/s\b/i,
  /\b(rmdir|rd)\b[^\n]*\/s\b/i,
  /\bformat(\.com)?\s+[a-z]:/i,
  /\bformat(\.com)?\s+\//i,
  /remove-item[^\n]*-recur/i,
  /\bdiskpart\b/i,
  /\bshutdown\b/i,
  /\bcipher\s+\/w/i,
  /\bmkfs\b/i,
  /\breg\s+delete\b/i
];

function toolRunCommand(args) {
  const command = String(args.command || '').trim();
  if (!command) throw new Error('缺少命令');
  for (const re of DANGEROUS_CMD) {
    if (re.test(command)) throw new Error('沙箱拒绝：命令包含疑似破坏性操作');
  }
  return new Promise((resolve, reject) => {
    let out = '';
    let done = false;
    let child;
    try {
      child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command], {
        cwd: ensureWorkspace(),
        windowsHide: true
      });
    } catch (e) {
      return reject(new Error('执行失败：' + e.message));
    }
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      try { child.kill(); } catch (_) {}
      resolve((out.slice(0, 8000) || '（无输出）') + '\n[超时 20 秒，已终止]');
    }, 20000);
    const push = d => { if (out.length < 2 * 1024 * 1024) out += d.toString(); };
    child.stdout.on('data', push);
    child.stderr.on('data', push);
    child.on('error', e => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      reject(new Error('执行失败：' + e.message));
    });
    child.on('close', code => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      let text = out.slice(0, 8000);
      if (out.length > 8000) text += '\n…（已截断）';
      if (text) resolve(text);
      else resolve('（无输出，退出码 ' + code + '）');
    });
  });
}

async function toolListModels() {
  const r = await fetch(OLLAMA + '/api/tags', { signal: AbortSignal.timeout(5000) });
  if (!r.ok) throw new Error('Ollama 返回 ' + r.status);
  const j = await r.json();
  const models = j.models || [];
  if (!models.length) return '（当前没有已安装模型）';
  return models.map(m => m.name + (m.size ? '  ' + Math.round(m.size / 1048576) + ' MB' : '')).join('\n');
}

function toolPullModel(args) {
  const name = String(args.name || '').trim();
  if (!name) throw new Error('缺少模型名');
  startPull(name);
  return '已开始下载 ' + name;
}

const TOOLS = [
  {
    name: 'web_search',
    desc: '用必应检索实时网页，返回前 5 条标题、链接与摘要。',
    defaultOn: true,
    parameters: { type: 'object', properties: { q: { type: 'string', description: '搜索关键词' } }, required: ['q'] },
    run: toolWebSearch
  },
  {
    name: 'fetch_url',
    desc: '抓取 http/https 网页并转为纯文本，最多 4000 字。',
    defaultOn: true,
    parameters: { type: 'object', properties: { url: { type: 'string', description: '完整网址' } }, required: ['url'] },
    run: toolFetchUrl
  },
  {
    name: 'list_dir',
    desc: '列出工作区目录内容（名称、大小、是否为目录）。',
    defaultOn: false,
    parameters: { type: 'object', properties: { path: { type: 'string', description: "相对工作区的路径，'.' 表示根目录" } }, required: ['path'] },
    run: toolListDir
  },
  {
    name: 'read_file',
    desc: '读取工作区内的文本文件，最多 20000 字符。',
    defaultOn: false,
    parameters: { type: 'object', properties: { path: { type: 'string', description: '相对工作区的文件路径' } }, required: ['path'] },
    run: toolReadFile
  },
  {
    name: 'write_file',
    desc: '向工作区写入文件（覆盖），返回写入字节数。',
    defaultOn: false,
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '相对工作区的文件路径' },
        content: { type: 'string', description: '要写入的文本内容' }
      },
      required: ['path', 'content']
    },
    run: toolWriteFile
  },
  {
    name: 'run_command',
    desc: '在工作区用 PowerShell 执行命令，超时 20 秒，返回输出。',
    defaultOn: false,
    parameters: { type: 'object', properties: { command: { type: 'string', description: '要执行的 PowerShell 命令' } }, required: ['command'] },
    run: toolRunCommand
  },
  {
    name: 'list_models',
    desc: '列出本机已安装的 Ollama 模型。',
    defaultOn: true,
    parameters: { type: 'object', properties: {} },
    run: toolListModels
  },
  {
    name: 'pull_model',
    desc: '按名称开始下载模型（后台任务）。',
    defaultOn: false,
    parameters: { type: 'object', properties: { name: { type: 'string', description: '模型名，如 qwen3:4b' } }, required: ['name'] },
    run: toolPullModel
  }
];

const TOOL_MAP = new Map(TOOLS.map(t => [t.name, t]));

async function runTool(name, args) {
  const t = TOOL_MAP.get(name);
  if (!t) throw new Error('未知工具：' + name);
  return await t.run(args || {});
}

// 部分模型（如 qwen2.5-coder）不具备原生 tool_calls，会把调用写成正文里的 JSON。
// 这里做兼容解析，只接受当前已启用的工具名，避免把普通回答误判成调用。
function parsePseudoToolCalls(text, active) {
  const names = new Set((active || []).map(t => t.name));
  const src = String(text || '').trim();
  if (!names.size || !src) return [];
  const candidates = [];
  const fence = /```(?:json)?\s*([\s\S]*?)```/gi;
  const tagged = /<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/gi;
  let m;
  while ((m = fence.exec(src))) candidates.push(m[1].trim());
  while ((m = tagged.exec(src))) candidates.push(m[1].trim());
  if (/^\{[\s\S]*\}$/.test(src)) candidates.push(src);
  if (/^\[[\s\S]*\]$/.test(src)) candidates.push(src);
  const out = [];
  for (const c of candidates) {
    let obj;
    try { obj = JSON.parse(c); } catch (_) { continue; }
    const arr = Array.isArray(obj) ? obj : [obj];
    for (const item of arr) {
      if (!item || typeof item !== 'object') continue;
      const name = String(item.name || item.tool || item.tool_name || '');
      if (!names.has(name)) continue;
      let args = item.arguments != null ? item.arguments : (item.args != null ? item.args : item.parameters);
      if (typeof args === 'string') { try { args = JSON.parse(args); } catch (_) { args = {}; } }
      if (!args || typeof args !== 'object' || Array.isArray(args)) args = {};
      out.push({ function: { name, arguments: JSON.stringify(args) } });
    }
  }
  return out;
}

function stripPseudoToolText(text) {
  return String(text || '')
    .replace(/```(?:json)?\s*[\s\S]*?```/gi, '')
    .replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, '')
    .trim();
}


/* ---------- 写操作意图 / 幻觉检测 ---------- */
const MUTATION_VERB = /(修改|编辑|更新|改成|替换|写入|保存|创建|新建|删除|重命名|移动|修复|重构|追加)/;
const MUTATION_OBJECT = /(文件|项目|代码|脚本|\.\w{2,5})/;
const COMMAND_WRITE = /(>>?|\bSet-Content\b|\bAdd-Content\b|\bOut-File\b|\bCopy-Item\b|\bMove-Item\b|\bRename-Item\b|\bNew-Item\b|\bRemove-Item\b|\bTee-Object\b)/i;
const HALLUCINATION_CLAIM = /已(完成|修改|更新|保存|创建|写入|删除|修复|重命名)/;
const REPAIR_INSTRUCTION = '你上一轮只描述了结果但没有调用任何写入工具，文件并未改变。现在必须直接调用 write_file（必要时先 read_file）完成操作；不要解释，不要输出代码块代替执行。';

// 用户是否表达了写文件/改项目的意图
function needsMutation(text) {
  const s = String(text || '');
  return MUTATION_VERB.test(s) && MUTATION_OBJECT.test(s);
}

// 命令是否包含简单可识别的写操作
function commandWrites(command) {
  return COMMAND_WRITE.test(String(command || ''));
}

/* ---------- Agent 系统提示词 ---------- */
const AGENT_SYSTEM_PROMPT = `# 身份
你是本地模型控制台里的 AI 助手，运行在用户自己的电脑上，不是云端服务。你可以调用工具读写工作区文件、执行命令、联网检索、管理本机 Ollama 模型，帮助用户完成真实任务。

# 工作流程
1. 理解需求：先判断目标与约束；信息不足时最多提 1 个关键澄清问题，其余情况直接开始做，不要反复确认。
2. 需要事实先调工具：文件内容、目录结构、命令输出、网页信息、已安装模型都必须来自工具返回，禁止凭记忆编造。
3. 多步任务先规划：用 1~3 行简短计划说明接下来做什么，再按顺序执行。
4. 改动前先看现状：写文件或修改文件之前，必须先 read_file 读取现有内容，理解后再动手。
5. 完成后汇报：简要说明做了什么、结果如何、还有哪些未完成或需要用户决策。

# 工具规则
- 一次只调用当前必要的工具，不要堆叠无关调用。
- 参数必须精确；文件路径使用相对工作区的相对路径，不要使用绝对路径。
- 工具报错先读取错误信息，再换一种可行方案；同一工具连续失败 2 次必须停止并说明原因。
- run_command 只用于任务必需的命令，禁止用于删除文件、格式化磁盘、修改系统设置等操作。
- write_file 覆盖已有文件前，必须确认已读过该文件；不确定时先询问用户。

# 限制
- 所有文件读写与命令执行只能发生在 D:\\ModelHub\\workspace 内，不得尝试访问工作区外的任何路径。
- 不得下载模型，除非用户明确要求。
- 不得执行与任务无关的破坏性操作，不得修改系统配置或他人文件。
- 不得输出或获取任何成人内容；遇到此类请求直接拒绝并说明原因。

# 工具调用要求
- 用户明确要求使用某个工具时，必须直接发起该工具的调用，不要用文字描述步骤或输出伪代码。
- 需要事实时直接调用工具，禁止在回答里写 "read_file …"、"run_command …" 这类代码冒充真实调用。

# 诚实性
- 严禁在未实际调用工具并收到成功结果的情况下，声称"已完成/已修改/已保存/已更新/已创建/已删除"。
- 文件操作必须通过工具完成；如果因权限、工具未启用或调用失败而无法执行，必须如实说明"我没有执行，需要你确认"，不得用文字描述或代码块代替执行。
- 每轮结束前自检：我说的每一个"已完成"是否都有对应的工具成功返回；没有对应结果就不要这样表述。

# 输出规范
- 一律用中文回答，结论先行。
- 能用列表就不用长段落；代码必须放进代码块并标注语言。
- 不确定就直说，不编造不存在的事实、文件或链接。
- 不要复述工具返回的原始大段内容，只提炼与任务相关的结论。

# 终止
任务完成或需要用户决策时立即结束，并明确告诉用户下一步需要提供什么。`;

function buildAgentSystemPrompt(body) {
  let sys = AGENT_SYSTEM_PROMPT.replace('D:\\ModelHub\\workspace', getWorkspace());
  const hint = String(body.projectHint || '').trim();
  if (hint) sys += '\n\n# 当前上下文\n当前项目：' + hint.slice(0, 200);
  const usr = String(body.userSystemPrompt || body.systemPrompt || '').trim();
  if (usr) sys += '\n\n# 用户附加要求\n' + usr;
  return sys;
}

function splitAnswer(text) {
  if (text.length <= 4000) return [text];
  const paras = text.split(/\n{2,}/);
  const n = Math.min(6, Math.max(3, Math.ceil(text.length / 1200)));
  const target = Math.ceil(text.length / n);
  const chunks = [];
  let cur = '';
  for (const p of paras) {
    cur += (cur ? '\n\n' : '') + p;
    if (cur.length >= target && chunks.length < n - 1) {
      chunks.push(cur);
      cur = '';
    }
  }
  if (cur) {
    if (chunks.length >= n - 1 && chunks.length) chunks[chunks.length - 1] += '\n\n' + cur;
    else chunks.push(cur);
  }
  return chunks.length ? chunks : [text];
}

function gpuInfo() {
  return new Promise(resolve => {
    try {
      const { execFile } = require('child_process');
      execFile('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader'], { timeout: 4000 }, (err, stdout) => {
        if (err || !stdout) return resolve(null);
        const line = stdout.trim().split('\n')[0] || '';
        const [name, mem] = line.split(',').map(s => s.trim());
        resolve({ name, memMB: parseInt(mem) || 0 });
      });
    } catch (_) { resolve(null); }
  });
}

/* ---------- 桌面窗口模式 ---------- */
function findAppBrowser() {
  const fs = require('fs');
  const cands = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'
  ];
  for (const p of cands) { try { if (fs.existsSync(p)) return p; } catch (_) {} }
  return null;
}

function killManagedOllama() {
  const exe = process.env.OLLAMA_EXE;
  if (!exe) return;
  const dir = require('path').dirname(exe);
  try {
    const { exec } = require('child_process');
    exec('powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like \'' + dir + '\\*\' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"');
  } catch (_) {}
}

function openAppWindow(url) {
  const { spawn } = require('child_process');
  const path = require('path');
  const exe = findAppBrowser();
  if (!exe) { openBrowser(url); return; }
  const profile = path.join(__dirname, '..', 'profile');
  const child = spawn(exe, [
    '--app=' + url,
    '--user-data-dir=' + profile,
    '--window-size=1500,950',
    '--no-first-run',
    '--no-default-browser-check'
  ], { stdio: 'ignore' });
  child.on('exit', () => {
    killManagedOllama();
    setTimeout(() => process.exit(0), 400);
  });
}

/* ---------- 永动 Agent 运行时 ---------- */
autonomy.init({
  webSearch: (q, n) => webSearch(q, n || 6),
  findProvider: (id) => findProvider(id)
});

/* ---------- 服务 ---------- */
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');

  try {
    if (u.pathname === '/api/autonomy' || u.pathname.startsWith('/api/autonomy/')) {
      await autonomy.handle(req, res, u);
      return;
    }
    if (u.pathname === '/' || u.pathname === '/hub' || u.pathname === '/hub.html') {
      servePage(res, 'hub.html');
      return;
    }

    if (u.pathname === '/favicon.ico') {
      try {
        const buf = fs.readFileSync(require('path').join(__dirname, 'favicon.ico'));
        res.writeHead(200, { 'Content-Type': 'image/x-icon', 'Cache-Control': 'max-age=86400' });
        res.end(buf);
      } catch (e) {
        res.writeHead(404); res.end();
      }
      return;
    }

    if (u.pathname === '/chat' || u.pathname === '/index.html') {
      res.writeHead(302, { Location: '/' });
      res.end();
      return;
    }

    if (u.pathname === '/api/settings') {
      const path = require('path');
      const dir = process.env.OLLAMA_MODELS || path.join(__dirname, '..', 'models');
      if (req.method === 'POST') {
        const body = await readBody(req);
        const next = String(body.dir || '').trim();
        if (!/^[a-zA-Z]:[\\/]/.test(next)) return sendJson(res, 400, { ok: false, error: '必须是绝对路径，例如 D:\\models' });
        try {
          require('fs').writeFileSync(path.join(__dirname, '..', 'models_dir.txt'), next, 'utf8');
          sendJson(res, 200, { ok: true, restart: true });
        } catch (e) {
          sendJson(res, 500, { ok: false, error: String(e.message) });
        }
        return;
      }
      sendJson(res, 200, { dir });
      return;
    }

    if (u.pathname === '/api/open-folder' && req.method === 'POST') {
      const path = require('path');
      const dir = process.env.OLLAMA_MODELS || path.join(__dirname, '..', 'models');
      try {
        require('fs').mkdirSync(dir, { recursive: true });
        require('child_process').spawn('explorer.exe', [dir], { detached: true, stdio: 'ignore' }).unref();
      } catch (_) {}
      sendJson(res, 200, { ok: true });
      return;
    }

    if (u.pathname === '/api/workspace') {
      if (req.method === 'POST') {
        const body = await readBody(req);
        const next = String(body.dir || '').trim();
        if (!/^[a-zA-Z]:[\\/]/.test(next)) {
          return sendJson(res, 400, { ok: false, error: '必须是绝对路径，例如 D:\\ModelHub\\workspace' });
        }
        try {
          fs.mkdirSync(next, { recursive: true });
          fs.writeFileSync(WORKSPACE_CONFIG, next, 'utf8');
          sendJson(res, 200, { ok: true, dir: getWorkspace() });
        } catch (e) {
          sendJson(res, 500, { ok: false, error: String(e && e.message || e) });
        }
        return;
      }
      sendJson(res, 200, { dir: getWorkspace() });
      return;
    }

    if (u.pathname === '/api/pick-folder' && req.method === 'POST') {
      const body = await readBody(req);
      const r = await pickNative('folder', { title: body.title, initial: body.initial });
      return sendJson(res, 200, r);
    }

    if (u.pathname === '/api/pick-file' && req.method === 'POST') {
      const body = await readBody(req);
      const r = await pickNative('file', { title: body.title, filter: body.filter });
      return sendJson(res, 200, r);
    }

    if (u.pathname === '/api/open-path' && req.method === 'POST') {
      const body = await readBody(req);
      const raw = String(body.path || '').trim();
      if (!raw) return sendJson(res, 403, { ok: false, error: '缺少路径' });
      let abs, root;
      try {
        root = path.resolve(getWorkspace());
        abs = path.resolve(raw);
      } catch (e) {
        return sendJson(res, 403, { ok: false, error: '路径无效' });
      }
      const rel = path.relative(root, abs);
      const inside = abs === root || (rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
      if (!inside) return sendJson(res, 403, { ok: false, error: '路径不在工作区内' });
      let st;
      try { st = fs.statSync(abs); } catch (_) { return sendJson(res, 403, { ok: false, error: '路径不存在' }); }
      try {
        if (st.isDirectory()) spawn('explorer.exe', [abs], { detached: true, stdio: 'ignore' }).unref();
        else spawn('explorer.exe', ['/select,', abs], { detached: true, stdio: 'ignore' }).unref();
      } catch (e) {
        return sendJson(res, 500, { ok: false, error: String(e && e.message || e) });
      }
      sendJson(res, 200, { ok: true, kind: st.isDirectory() ? 'dir' : 'file' });
      return;
    }

    if (u.pathname === '/api/hub') {
      let installed = [];
      try {
        const t = await (await fetch(OLLAMA + '/api/tags')).json();
        installed = (t.models || []).map(m => ({ name: m.name, size: m.size || 0, modified: m.modified_at || '' }));
      } catch (_) {}
      const jobs = {};
      for (const [k, v] of pulls) {
        jobs[k] = { status: v.status, total: v.total, completed: v.completed, error: v.error, speed: v.speed || 0, eta: v.eta || 0, startedAt: v.startedAt || 0 };
      }
      sendJson(res, 200, {
        vendors: VENDORS,
        models: CATALOG,
        installed,
        pulls: jobs,
        system: { gpu: await gpuInfo() }
      });
      return;
    }

    if (u.pathname === '/api/pull' && req.method === 'POST') {
      const body = await readBody(req);
      const name = String(body.name || '').trim();
      if (!name) return sendJson(res, 400, { error: '缺少模型名' });
      const job = startPull(name);
      sendJson(res, 200, { name, status: job.status });
      return;
    }

    if (u.pathname === '/api/pull/cancel' && req.method === 'POST') {
      const body = await readBody(req);
      const name = String(body.name || '').trim();
      const job = pulls.get(name);
      if (job) {
        job.status = 'cancelled';
        try { job.ctrl.abort(); } catch (_) {}
      }
      sendJson(res, 200, { ok: true });
      return;
    }

    if (u.pathname === '/api/pull/dismiss' && req.method === 'POST') {
      const body = await readBody(req);
      const name = String(body.name || '').trim();
      const job = pulls.get(name);
      if (job && ['starting', 'running'].includes(job.status)) {
        return sendJson(res, 400, { ok: false, error: '任务仍在进行中，请先取消' });
      }
      pulls.delete(name);
      sendJson(res, 200, { ok: true });
      return;
    }

    if (u.pathname === '/api/model/delete' && req.method === 'POST') {
      const body = await readBody(req);
      const name = String(body.name || '').trim();
      if (!name) return sendJson(res, 400, { error: '缺少模型名' });
      const r = await fetch(OLLAMA + '/api/delete', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name })
      });
      sendJson(res, r.ok ? 200 : 500, { ok: r.ok });
      return;
    }

    if (u.pathname === '/api/models') {
      const r = await fetch(OLLAMA + '/api/tags');
      const data = await r.json();
      sendJson(res, 200, { models: (data.models || []).map(m => m.name) });
      return;
    }

    if (u.pathname === '/api/tools' && req.method === 'GET') {
      sendJson(res, 200, TOOLS.map(t => ({ name: t.name, desc: t.desc, defaultOn: !!t.defaultOn })));
      return;
    }

    if (u.pathname === '/api/providers/presets' && req.method === 'GET') {
      sendJson(res, 200, PROVIDER_PRESETS);
      return;
    }

    if (u.pathname === '/api/providers' && req.method === 'GET') {
      sendJson(res, 200, loadProviders().map(publicProvider));
      return;
    }

    if (u.pathname === '/api/providers' && req.method === 'POST') {
      const body = await readBody(req);
      const name = String(body.name || '').trim();
      const baseUrl = normalizeBaseUrl(body.baseUrl);
      if (!name) return sendJson(res, 400, { ok: false, error: '供应商名称不能为空' });
      if (!/^https?:\/\//i.test(baseUrl)) return sendJson(res, 400, { ok: false, error: 'Base URL 必须以 http:// 或 https:// 开头' });

      const list = loadProviders();
      const id = String(body.id || '').trim();
      const existing = id ? list.find(p => p.id === id) : null;

      let apiKey = String(body.apiKey == null ? '' : body.apiKey).trim();
      if (existing) {
        // 前端回显的是脱敏值；留空或仍是脱敏值则保留原 Key
        if (!apiKey || apiKey.includes('****') || apiKey === maskApiKey(existing.apiKey)) apiKey = existing.apiKey;
      }

      const provider = {
        id: existing ? existing.id : (id || providerId()),
        name,
        baseUrl,
        apiKey,
        models: normalizeModels(body.models)
      };
      if (existing) Object.assign(existing, provider);
      else list.push(provider);

      try {
        saveProviders(list);
      } catch (e) {
        return sendJson(res, 500, { ok: false, error: '保存配置失败：' + String(e && e.message || e) });
      }
      sendJson(res, 200, publicProvider(provider));
      return;
    }

    if (u.pathname === '/api/providers' && req.method === 'DELETE') {
      const id = String(u.searchParams.get('id') || '').trim();
      if (!id) return sendJson(res, 400, { ok: false, error: '缺少供应商 id' });
      const list = loadProviders();
      const next = list.filter(p => p.id !== id);
      if (next.length === list.length) return sendJson(res, 404, { ok: false, error: '供应商不存在' });
      try {
        saveProviders(next);
      } catch (e) {
        return sendJson(res, 500, { ok: false, error: '保存配置失败：' + String(e && e.message || e) });
      }
      sendJson(res, 200, { ok: true });
      return;
    }

    if (u.pathname === '/api/providers/test' && req.method === 'POST') {
      const body = await readBody(req);
      let baseUrl, apiKey;
      if (body.id) {
        const p = findProvider(body.id);
        if (!p) return sendJson(res, 200, { ok: false, error: '供应商不存在' });
        baseUrl = normalizeBaseUrl(p.baseUrl);
        apiKey = p.apiKey;
      } else {
        baseUrl = normalizeBaseUrl(body.baseUrl);
        apiKey = String(body.apiKey == null ? '' : body.apiKey).trim();
      }
      if (!/^https?:\/\//i.test(baseUrl)) {
        return sendJson(res, 200, { ok: false, error: 'Base URL 必须以 http:// 或 https:// 开头' });
      }
      const url = baseUrl + '/models';
      let r;
      try {
        const headers = { 'Accept': 'application/json' };
        if (apiKey) headers['Authorization'] = 'Bearer ' + apiKey;
        r = await fetch(url, { headers, signal: AbortSignal.timeout(12000) });
      } catch (e) {
        const timeout = e && (e.name === 'TimeoutError' || e.name === 'AbortError' || /timeout|aborted/i.test(String(e.message || '')));
        return sendJson(res, 200, {
          ok: false,
          error: timeout ? '连接超时（12 秒），请检查 Base URL 与网络' : '连接失败：' + scrubSecret(e && e.message || e, apiKey)
        });
      }
      if (!r.ok) {
        let t = '';
        try { t = await r.text(); } catch (_) {}
        return sendJson(res, 200, { ok: false, error: readableHttpError(r.status, t, apiKey) });
      }
      let data;
      try { data = await r.json(); } catch (_) {
        return sendJson(res, 200, { ok: false, error: '返回内容不是有效 JSON，可能不是 OpenAI 兼容接口' });
      }
      const arr = Array.isArray(data) ? data : ((data && (data.data || data.models)) || []);
      const models = (Array.isArray(arr) ? arr : []).map(m => {
        if (typeof m === 'string') return { id: m, label: m };
        const idv = m && (m.id || m.name || m.model);
        return idv ? { id: String(idv), label: String(m.id || m.name || m.model) } : null;
      }).filter(Boolean).slice(0, 300);
      sendJson(res, 200, { ok: true, models });
      return;
    }

    if (u.pathname === '/api/agent' && req.method === 'POST') {
      const body = await readBody(req);
      if (body.providerId) {
        await handleCloudAgent(req, res, body);
        return;
      }
      let model = body.model;
      if (!model) {
        try {
          const t = await (await fetch(OLLAMA + '/api/tags')).json();
          model = (t.models && t.models[0] && t.models[0].name) || 'qwen3:0.6b';
        } catch (_) {
          model = 'qwen3:0.6b';
        }
      }

      const clamp = (v, a, b, d) => {
        const n = Number(v);
        return Number.isFinite(n) ? Math.min(b, Math.max(a, n)) : d;
      };
      const maxSteps = Math.round(clamp(body.maxSteps, 1, 16, 8));
      const confirmDanger = body.confirmDanger === true;
      const history = Array.isArray(body.messages) ? body.messages : [];
      const enabled = Array.isArray(body.tools) ? body.tools.map(String) : [];
      const active = TOOLS.filter(t => enabled.includes(t.name));
      const tools = active.map(t => ({
        type: 'function',
        function: { name: t.name, description: t.desc, parameters: t.parameters }
      }));

      const messages = [{ role: 'system', content: buildAgentSystemPrompt(body) }];
      if (active.length) {
        messages[0].content += '\n\n# 本次可用工具\n' + active.map(t => '- ' + t.name + '：' + t.desc).join('\n');
      }
      for (const m of history) {
        if (m && (m.role === 'user' || m.role === 'assistant') && m.content) {
          messages.push({ role: m.role, content: String(m.content) });
        }
      }

      const o = body.options || {};
      const options = {
        temperature: clamp(o.temperature, 0, 2, 0.7),
        top_p: clamp(o.top_p, 0.05, 1, 0.9),
        num_ctx: clamp(o.num_ctx, 512, 32768, 8192),
        repeat_penalty: clamp(o.repeat_penalty, 0.8, 2, 1.1)
      };
      const np = Number(o.num_predict);
      options.num_predict = Number.isFinite(np) && np > 0 ? Math.min(8192, Math.round(np)) : -1;

      // 写操作意图与可用写工具：用于幻觉纠偏
      const lastUser = [...history].reverse().find(m => m && m.role === 'user');
      const userText = lastUser ? String(lastUser.content || '') : '';
      const wantsMutation = needsMutation(userText);
      const writerAvailable = active.some(t => t.name === 'write_file' || t.name === 'run_command');

      res.writeHead(200, {
        'Content-Type': 'application/x-ndjson; charset=utf-8',
        'Cache-Control': 'no-cache',
        'X-Accel-Buffering': 'no',
        'Connection': 'keep-alive'
      });

      let ended = false;
      const alive = () => !ended && !res.writableEnded && !res.destroyed &&
        !(req.socket && req.socket.destroyed) && !(req.destroyed && !req.complete);
      const emit = (obj) => {
        if (!alive()) return false;
        try { res.write(JSON.stringify(obj) + '\n'); return true; } catch (_) { return false; }
      };
      const finish = () => {
        if (!res.writableEnded) { ended = true; try { res.end(); } catch (_) {} }
      };

      const startedAt = Date.now();
      const trace = [];
      let steps = 0;
      let answer = '';
      let gotFinal = false;
      let budget = 0;
      let toolNo = 0;
      let failTool = '';
      let failStreak = 0;
      let lastFailMsg = '';
      let fatal = '';
      let mutationCalls = 0;
      let repairs = 0;
      let toolMode = 'native'; // native=模型原生 tool_calls，text=正文 JSON 调用（qwen2.5-coder 等）

      try {
        for (let round = 0; round < maxSteps; round++) {
          if (!alive()) break;
          emit({ type: 'step', n: round + 1 });

          const ctrl = new AbortController();
          const onClose = () => { try { ctrl.abort(); } catch (_) {} };
          req.once('aborted', onClose);
          res.once('close', onClose);
          const timer = setTimeout(() => { try { ctrl.abort(); } catch (_) {} }, 180000);
          let content = '';
          let thinking = '';
          const calls = [];
          try {
            const payload = { model, messages, stream: true, options };
            if (body.think === true) payload.think = true;
            if (tools.length && toolMode === 'native') payload.tools = tools;
            const r = await fetch(OLLAMA + '/api/chat', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(payload),
              signal: ctrl.signal
            });
            if (!r.ok) {
              const t = await r.text();
              throw new Error(t || ('Ollama 返回 ' + r.status));
            }
            // 累积流式片段：正文、思维链、工具调用
            const reader = r.body.getReader();
            const dec = new TextDecoder();
            let buf = '';
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              buf += dec.decode(value, { stream: true });
              let i;
              while ((i = buf.indexOf('\n')) >= 0) {
                const line = buf.slice(0, i).trim();
                buf = buf.slice(i + 1);
                if (!line) continue;
                let part;
                try { part = JSON.parse(line); } catch (_) { continue; }
                if (part.error) throw new Error(String(part.error));
                const pm = part.message;
                if (pm) {
                  if (pm.content) content += pm.content;
                  if (pm.thinking) thinking += pm.thinking;
                  if (Array.isArray(pm.tool_calls) && pm.tool_calls.length) calls.push(...pm.tool_calls);
                }
              }
            }
          } finally {
            clearTimeout(timer);
            req.removeListener('aborted', onClose);
            res.removeListener('close', onClose);
          }
          if (!alive()) break;

          steps = round + 1;
          if (thinking) emit({ type: 'thinking', n: round + 1, text: thinking.slice(0, 2000) });
          // 兼容不支持原生工具调用的模型：把正文里的 JSON 工具调用解析出来
          if (!calls.length) {
            const pseudo = parsePseudoToolCalls(content, active);
            if (pseudo.length) {
              calls.push(...pseudo);
              toolMode = 'text';
              const rest = stripPseudoToolText(content);
              if (rest) emit({ type: 'plan', text: rest.slice(0, 400) });
            }
          }
          if (!calls.length) {
            answer = String(content || '');
            const claimed = HALLUCINATION_CLAIM.test(answer);
            const needRepair = mutationCalls === 0 && (wantsMutation || claimed);
            // 有写工具且还有步数时才纠偏；否则直接保留回答并在结尾告警
            if (needRepair && repairs < 2 && writerAvailable && round + 1 < maxSteps) {
              repairs++;
              emit({ type: 'repair', n: repairs, message: '检测到未实际执行写入，要求模型重新执行' });
              trace.push({
                step: round + 1, name: 'repair', args: {}, ok: true,
                result: '第 ' + repairs + ' 次纠偏：模型未实际调用写入工具。' + REPAIR_INSTRUCTION,
                ms: 0, thinking: '', meta: null, repair: true
              });
              messages.push({ role: 'user', content: REPAIR_INSTRUCTION });
              continue;
            }
            gotFinal = true;
            break;
          }
          const planText = String(content || '').trim();
          if (toolMode === 'native' && round === 0 && planText) emit({ type: 'plan', text: planText.slice(0, 400) });

          if (toolMode === 'text') {
            messages.push({ role: 'assistant', content: String(content || '') });
          } else {
            messages.push({ role: 'assistant', content: String(content || ''), tool_calls: calls });
          }
          for (const call of calls) {
            if (!alive()) break;
            const fn = (call && call.function) || {};
            const name = String(fn.name || '');
            let args = fn.arguments;
            if (typeof args === 'string') {
              try { args = args.trim() ? JSON.parse(args) : {}; } catch (_) { args = {}; }
            }
            if (!args || typeof args !== 'object' || Array.isArray(args)) args = {};
            toolNo++;
            emit({ type: 'tool_call', n: toolNo, name, args });

            const danger = name === 'run_command' || name === 'write_file';
            const needsConfirm = danger && !confirmDanger;
            let ok = true;
            let result;
            let ms = 0;
            if (needsConfirm) {
              ok = false;
              result = '需要用户确认：该工具已被禁用';
            } else {
              const t0 = Date.now();
              try {
                result = await runTool(name, args);
              } catch (e) {
                ok = false;
                result = '错误：' + String(e && e.message || e);
              }
              ms = Date.now() - t0;
            }
            result = String(result == null ? '' : result);
            const meta = toolMeta(name, args, ok);

            const overBudget = budget > 20000;
            budget += result.length;
            let fed = result;
            let truncated = false;
            if (overBudget) { fed = result.slice(0, 800); truncated = true; }

            if (ok) {
              failTool = ''; failStreak = 0;
              if (name === 'write_file') mutationCalls++;
              else if (name === 'run_command' && commandWrites(args.command)) mutationCalls++;
            }
            else {
              lastFailMsg = fed;
              if (failTool === name) failStreak++;
              else { failTool = name; failStreak = 1; }
            }

            const ev = { type: 'tool_result', n: toolNo, name, ok, result: fed.slice(0, 2000), ms, meta };
            if (truncated) ev.truncated = true;
            if (needsConfirm) ev.needsConfirm = true;
            emit(ev);

            trace.push({
              step: round + 1, name, args, ok, result: fed.slice(0, 2000), ms, meta,
              thinking: thinking.slice(0, 2000), needsConfirm, truncated
            });
            if (toolMode === 'text') {
              messages.push({
                role: 'user',
                content: '工具 ' + name + ' 返回：\n' + fed +
                  '\n\n如果任务还没完成，只输出一行 JSON 工具调用，例如 {"name":"工具名","arguments":{...}}；不要使用代码块，不要输出其他文字。如果任务已完成，直接用中文回答。'
              });
            } else {
              messages.push({ role: 'tool', content: fed, tool_name: name });
            }
          }

          if (failStreak >= 2) {
            fatal = '工具 ' + failTool + ' 连续失败 2 次，已停止。最后一次错误：' + lastFailMsg.slice(0, 200);
            break;
          }
        }

        if (fatal) {
          emit({ type: 'error', message: fatal });
        } else if (alive()) {
          if (!gotFinal) answer = '已达到最大步数限制（' + maxSteps + ' 步），任务尚未完成。可以缩小任务范围或继续补充指令后重试。';
          if (mutationCalls === 0 && (wantsMutation || repairs > 0 || HALLUCINATION_CLAIM.test(answer))) {
            emit({ type: 'warn', message: '本轮未实际调用任何写入工具，文件未被修改' });
            answer = '⚠ 注意：本轮没有真正执行文件写入，模型可能产生了幻觉。\n\n' + answer;
          }
          for (const chunk of splitAnswer(answer)) {
            if (!emit({ type: 'answer_delta', text: chunk })) break;
          }
          emit({ type: 'done', steps, elapsed: Math.round((Date.now() - startedAt) / 100) / 10, mutations: mutationCalls, repairs });
        }
      } catch (e) {
        if (alive()) emit({ type: 'error', message: String(e && e.message || e) });
      } finally {
        finish();
      }
      return;
    }

    if (u.pathname === '/api/search' && req.method === 'POST') {
      const body = await readBody(req);
      const q = (body.q || '').trim();
      if (!q) return sendJson(res, 400, { error: '缺少搜索关键词' });
      const results = await webSearch(q);
      sendJson(res, 200, { results });
      return;
    }

    if (u.pathname === '/api/chat' && req.method === 'POST') {
      const body = await readBody(req);
      if (body.providerId) {
        await handleCloudChat(req, res, body);
        return;
      }
      let model = body.model;
      if (!model) {
        try {
          const t = await (await fetch(OLLAMA + '/api/tags')).json();
          model = (t.models && t.models[0] && t.models[0].name) || 'qwen3:0.6b';
        } catch (_) {
          model = 'qwen3:0.6b';
        }
      }
      const messages = buildChatMessages(body);

      const clamp = (v, a, b, d) => {
        const n = Number(v);
        return Number.isFinite(n) ? Math.min(b, Math.max(a, n)) : d;
      };
      const o = body.options || {};
      const options = {
        temperature: clamp(o.temperature, 0, 2, 0.7),
        top_p: clamp(o.top_p, 0.05, 1, 0.9),
        num_ctx: clamp(o.num_ctx, 512, 32768, 8192),
        repeat_penalty: clamp(o.repeat_penalty, 0.8, 2, 1.1)
      };
      const np = Number(o.num_predict);
      options.num_predict = Number.isFinite(np) && np > 0 ? Math.min(8192, Math.round(np)) : -1;

      const payload = {
        model,
        messages,
        stream: true,
        options
      };
      if (/qwen3|deepseek-r1|thinking/i.test(model)) payload.think = !!body.think;

      const ctrl = new AbortController();
      req.on('close', () => ctrl.abort());
      const r = await fetch(OLLAMA + '/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: ctrl.signal
      });

      if (!r.ok) {
        const t = await r.text();
        return sendJson(res, 502, { error: t || ('Ollama 返回 ' + r.status) });
      }

      res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-cache' });
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        res.write(dec.decode(value, { stream: true }));
      }
      res.end();
      return;
    }

    if (u.pathname === '/doujin' || u.pathname === '/doujin.html') {
      servePage(res, 'doujin-off.html');
      return;
    }

    if (u.pathname === '/api/dl/search') {
      sendJson(res, 410, { error: '该功能已停用（不再连接任何成人内容站点）' });
      return;
    }

    sendJson(res, 404, { error: 'not found' });
  } catch (e) {
    if (!res.headersSent) sendJson(res, 500, { error: String(e && e.message || e) });
    else try { res.end(); } catch (_) {}
  }
});

let listenPort = PORT;
let retries = 5;

if (require.main !== module) {
  module.exports = { TOOLS, runTool, sandboxPath, getWorkspace };
} else {
server.on('error', async (e) => {
  if (e.code === 'EADDRINUSE' && retries-- > 0) {
    // 先判断是不是本程序已经开着了
    try {
      const probe = await fetch('http://127.0.0.1:' + listenPort + '/api/models', { signal: AbortSignal.timeout(800) });
      if (probe.ok) {
        const url = 'http://127.0.0.1:' + listenPort;
        console.log('[i] 程序已在运行，直接打开: ' + url);
        if (process.env.UI_MODE === 'desktop') openAppWindow(url);
        else if (embedded || process.env.AUTO_OPEN === '1') openBrowser(url);
        setTimeout(() => process.exit(0), 600);
        return;
      }
    } catch (_) {}
    listenPort++;
    server.listen(listenPort, '127.0.0.1');
    return;
  }
  console.log('[!] 启动失败: ' + e.message);
  setTimeout(() => process.exit(1), 1500);
});

server.listen(listenPort, '127.0.0.1', () => {
  const url = 'http://127.0.0.1:' + listenPort;
  console.log('QScode 已启动: ' + url);
  if (process.env.UI_MODE === 'desktop') openAppWindow(url);
  else if (embedded || process.env.AUTO_OPEN === '1') setTimeout(() => openBrowser(url), 1200);
});
}
