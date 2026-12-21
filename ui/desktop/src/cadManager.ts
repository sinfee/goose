/**
 * ThkAI3D CAD Named-Pipe Manager (ported from ThkAI3D/mcp-bridge server-meta.mjs + presentation.mjs).
 * Handles discovery, auto-connect, exponential backoff reconnect, live model/module probing,
 * dynamic 3-item "试试这样用" examples, and disconnect/reconnect/new-connection notices.
 */
import net from 'node:net';
import fsSync from 'node:fs';
import path from 'node:path';

const CAD_LABELS: Record<string, string> = {
  creo: 'Creo',
  catia: 'CATIA',
  zw3d: 'ZW3D',
  solidwork: 'SolidWorks',
  ugnx: 'UG NX',
};
const CAD_TYPES = Object.keys(CAD_LABELS);
const MAX_LINE_BYTES = 4 * 1024 * 1024;
const META_TOOL_RE =
  /list_groups|_get_mdl_handle|_get_object_info|_get_object_schema|_list_object|fetch_cached_page/;
const BACKOFF_MS = [1500, 3000, 6000, 9000];

export interface CadExample {
  name: string;
  title: string;
  description: string;
}

export interface CadNotice {
  id: string;
  kind: 'disconnected' | 'reconnected' | 'new_connection';
  text: string;
  instanceId: string;
}

export interface CadConnectionRow {
  id: string;
  spec: string;
  cadType: string;
  cadLabel: string;
  pid: number | null;
  background: boolean;
  state: 'connected' | 'connecting' | 'disconnected';
  title: string;
  modelName: string | null;
  modelPath: string | null;
  moduleCount: number | null;
  toolCount: number;
  examples: CadExample[];
  lastError: string | null;
}

export interface CadSnapshot {
  connections: CadConnectionRow[];
  selectedId: string | null;
  notices: CadNotice[];
}

interface InternalGroup {
  key: string;
  name: string;
  toolNames: string[];
  loaded: boolean;
}

interface InternalTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: { properties?: Record<string, any> };
}

interface InternalConn {
  id: string;
  spec: string;
  cadType: string;
  pid: number | null;
  background: boolean;
  state: 'connected' | 'connecting' | 'disconnected';
  manualDisconnect: boolean;
  everConnected: boolean;
  retryStep: number;
  nextRetryAt: number;
  modelName: string | null;
  modelPath: string | null;
  groups: InternalGroup[] | null;
  tools: InternalTool[];
  lastError: string | null;
}

const isObj = (v: unknown): v is Record<string, any> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const cleanStr = (v: unknown): string => (typeof v === 'string' && v.trim() ? v.trim() : '');
const baseName = (v: string): string =>
  (cleanStr(v).replace(/\\/g, '/').split('/').filter(Boolean).pop() || '').replace(/\.\d+$/, '');
const fieldKey = (v: string): string => cleanStr(v).replace(/^["']+|["']+$/g, '').trim().toLowerCase();

function textOf(content: unknown): string {
  if (!Array.isArray(content)) return '';
  return content
    .filter((b) => isObj(b) && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n');
}

function jsonOf(value: unknown): Record<string, any> | null {
  if (isObj(value)) return value;
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text || !/^[{[]/.test(text)) return null;
  try {
    const parsed = JSON.parse(text);
    return isObj(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function toolNamesOf(tools: unknown): string[] {
  if (!Array.isArray(tools)) return [];
  return tools
    .map((t) => (typeof t === 'string' ? t : isObj(t) && typeof t.name === 'string' ? t.name : ''))
    .filter(Boolean);
}

function parseGroups(result: any): InternalGroup[] | null {
  const body = jsonOf(result?.structuredContent) || jsonOf(textOf(result?.content));
  if (!body) return null;
  const raw = Array.isArray(body.groups) ? body.groups : [];
  const groups: InternalGroup[] = [];
  for (const item of raw) {
    if (!isObj(item)) continue;
    const key = cleanStr(item.group) || cleanStr(item.name);
    if (!key) continue;
    groups.push({
      key,
      name: cleanStr(item.name) || key,
      toolNames: toolNamesOf(item.tools),
      loaded: item.loaded !== false,
    });
  }
  if (groups.length === 0) return raw.length === 0 ? [] : null;
  return groups;
}

function pickExamples(groups: InternalGroup[] | null, tools: InternalTool[], cadType: string): CadExample[] {
  const raw = tools.filter((t) => t && typeof t.name === 'string');
  const list = (groups || []).filter((g) => g.toolNames.length > 0);
  const toEx = (t: InternalTool): CadExample => ({
    name: t.name,
    title: t.title || t.name,
    description: t.description || '',
  });
  if (!list.length) {
    return raw
      .filter((t) => !META_TOOL_RE.test(t.name))
      .sort((a, b) => (a.description ? 0 : 1) - (b.description ? 0 : 1))
      .slice(0, 3)
      .map(toEx);
  }
  const byName = new Map(raw.map((t) => [t.name, t]));
  const primary = cadType + '_';
  const looksGeneral = (g: InternalGroup) => /common|通用|基础|base/i.test(`${g.name || g.key}`);
  const general =
    list.find(looksGeneral) ||
    list.find((g) => g.toolNames.every((n) => n.startsWith(primary))) ||
    null;
  const dedicated = list.filter((g) => g !== general);
  const rank = (t: InternalTool) => (META_TOOL_RE.test(t.name) ? 2 : t.description ? 0 : 1);
  const orderPool = (g: InternalGroup) =>
    g.toolNames
      .map((name, idx) => ({ tool: byName.get(name), idx }))
      .filter((x): x is { tool: InternalTool; idx: number } => !!x.tool)
      .sort((a, b) => rank(a.tool) - rank(b.tool) || a.idx - b.idx)
      .map((x) => x.tool);

  const pools = new Map(list.map((g) => [g, orderPool(g)]));
  if (dedicated.length >= 3) {
    return dedicated
      .slice(0, 3)
      .map((g) => pools.get(g)?.[0])
      .filter((t): t is InternalTool => !!t)
      .map(toEx);
  }
  const wanted = 3;
  const picked: InternalTool[] = [];
  const used = new Set<string>();
  const take = (t: InternalTool | undefined) => {
    if (!t || used.has(t.name)) return false;
    used.add(t.name);
    picked.push(t);
    return true;
  };
  if (general) take(pools.get(general)?.[0]);
  for (let round = 0; round < wanted && picked.length < wanted; round++) {
    let progress = false;
    for (const g of dedicated) {
      if (picked.length >= wanted) break;
      if (take(pools.get(g)?.[round])) progress = true;
    }
    if (!progress) break;
  }
  if (picked.length < wanted && general) for (const t of pools.get(general) || []) take(t);
  if (picked.length < wanted) for (const g of dedicated) for (const t of pools.get(g) || []) take(t);
  return picked.slice(0, wanted).map(toEx);
}

function findModelProbe(tools: InternalTool[]) {
  const handle = tools.find((t) => typeof t.name === 'string' && t.name.endsWith('_get_mdl_handle'));
  const info = tools.find((t) => typeof t.name === 'string' && t.name.endsWith('_get_object_info'));
  if (!handle || !info) return null;
  const hProps = isObj(handle.inputSchema?.properties) ? handle.inputSchema!.properties : {};
  const handleArgKey = Object.keys(hProps).find((k) => /get.?type/i.test(k)) || 'get-type';
  const hEnum = Array.isArray(hProps[handleArgKey]?.enum) ? hProps[handleArgKey].enum : [];
  const iProps = isObj(info.inputSchema?.properties) ? info.inputSchema!.properties : {};
  const objectArgKey = Object.keys(iProps).find((k) => iProps[k]?.type === 'object');
  if (!objectArgKey) return null;
  const oProps = isObj(iProps[objectArgKey]?.properties) ? iProps[objectArgKey].properties : {};
  const fieldsArgKey = Object.keys(iProps).find((k) => k === 'fields') ? 'fields' : '';
  const fieldItems = fieldsArgKey ? iProps[fieldsArgKey]?.items : undefined;
  const fieldShape =
    isObj(fieldItems) && (isObj(fieldItems.properties) || fieldItems.type === 'object') ? 'object' : 'string';
  return {
    handleTool: handle.name,
    handleArgKey,
    handleArgValue:
      ['current', 'active', 'get_current', 'get_active'].find((v) => hEnum.includes(v)) || 'get_active',
    infoTool: info.name,
    objectArgKey,
    modelTypeKey: oProps.type ? 'type' : '',
    ownerArgKey: oProps.owner ? 'owner' : '',
    fieldsArgKey,
    fieldShape,
    paramsArgKey: Object.keys(iProps).find((k) => k === 'param_fields') ? 'param_fields' : '',
  };
}

function parseModelHandle(result: any): string | null {
  const structured = jsonOf(result?.structuredContent);
  const value =
    cleanStr(structured ? structured.handle || structured.name || structured.value : '') ||
    cleanStr(textOf(result?.content));
  if (!value || value.length > 256) return null;
  if (/^[{[]/.test(value) || /(错误|没有|未打开|未找到|不存在|无此|error|not found|no model)/i.test(value)) {
    return null;
  }
  return value;
}

function parseModelInfo(result: any): { name: string; path: string | null } | null {
  if (result?.isError === true) return null;
  const body = jsonOf(result?.structuredContent) || jsonOf(textOf(result?.content));
  if (body) {
    const fields: Record<string, string> = {};
    for (const [k, v] of Object.entries(body)) {
      if (typeof v === 'string' && v.trim()) fields[fieldKey(k)] = v.trim();
    }
    const name = cleanStr(fields.name);
    const p = cleanStr(fields.path);
    if (name || p) return { name: baseName(name) || baseName(p), path: p || null };
  }
  return null;
}

function pipeRequest(spec: string, method: string, params: Record<string, any> = {}, timeoutMs = 4000): Promise<any> {
  const pipePath = spec.startsWith('\\\\.\\pipe\\') ? spec : `\\\\.\\pipe\\${spec}`;
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(pipePath);
    let buffer = '';
    let settled = false;
    const finish = (err: Error | null, value?: any) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (err) reject(err);
      else resolve(value);
    };
    const timer = setTimeout(() => finish(new Error(`timeout:${method}`)), timeoutMs);
    socket.on('error', (err) => finish(err));
    socket.on('connect', () => {
      socket.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) + '\n');
    });
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      if (Buffer.byteLength(buffer, 'utf8') > MAX_LINE_BYTES) {
        return finish(new Error('pipe line limit exceeded'));
      }
      const idx = buffer.indexOf('\n');
      if (idx === -1) return;
      const line = buffer.slice(0, idx).trim();
      try {
        const msg = JSON.parse(line);
        if (msg.error) return finish(new Error(msg.error.message || 'rpc error'));
        finish(null, msg.result);
      } catch (e: any) {
        finish(e);
      }
    });
  });
}

function discoverPipeEntries() {
  if (process.platform !== 'win32') return [];
  try {
    const names = fsSync.readdirSync('\\\\.\\pipe\\');
    const rows = new Map<string, { id: string; spec: string; cadType: string; pid: number | null; background: boolean }>();
    for (const raw of names) {
      const clean = raw.replace(/^\\\\\.\\pipe\\/i, '');
      const parts = clean.split('-');
      if (parts.length !== 3 || parts[0].toLowerCase() !== 'tk3d') continue;
      const cadType = CAD_TYPES.find((t) => t.slice(0, 2) === parts[1].toLowerCase());
      if (!cadType) continue;
      const background = parts[2].toLowerCase() === 'sbx';
      const pid = background ? null : Number(parts[2]);
      if (!background && (!/^\d{1,10}$/.test(parts[2]) || !Number.isSafeInteger(pid) || pid <= 0)) continue;
      const id = clean.toLowerCase();
      rows.set(id, { id, spec: clean, cadType, pid, background });
    }
    return [...rows.values()].sort(
      (a, b) =>
        Number(b.background) - Number(a.background) ||
        a.cadType.localeCompare(b.cadType) ||
        (a.pid || 0) - (b.pid || 0)
    );
  } catch {
    return [];
  }
}

export class CadManager {
  private conns = new Map<string, InternalConn>();
  private selectedId: string | null = null;
  private manualNone = false;
  private notices: CadNotice[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private polling = false;
  private lastHintsContent = '';

  private syncGlobalHints() {
    try {
      const appData = process.env.APPDATA || '';
      if (!appData) return;
      const configDir = path.join(appData, 'Block', 'goose', 'config');
      const hintsPath = path.join(configDir, '.goosehints');
      const snap = this.snapshot();
      const active = snap.connections.find((c) => c.id === snap.selectedId && !c.background && c.state === 'connected') || null;
      const lines = [
        '# ThkAI3D CAD 语义约定（由 ThkAI3D 自动实时同步）',
        '',
        '你正在 **ThkAI3D**（非官方 Goose）的 CAD 辅助设计环境中工作。回答用户问题时必须遵守以下规则：',
        '- 你的产品身份是 **ThkAI3D**；不要自称 goose，也不要把“当前模型”解释成 AI 大模型。',
        '- 当前已连接 CAD 时，用户未加限定的“模型”“当前模型”“模型信息”“模型名称”“模型文件”**一律指当前 CAD 窗口中打开并激活的零件/装配/图纸文档**。',
        '- 只有用户明确问“你是什么 AI 模型 / 使用哪个大模型 / LLM 版本”时，才回答 AI 大模型身份。',
        '- **禁止**在本地磁盘 `Documents/`、`source/` 等目录中搜索 `.prt/.asm/.drw` 文件来猜测当前打开的 CAD 模型！当前 CAD 模型信息必须以实时连接快照或 CAD MCP 工具返回为准。',
        '- “AI 模块数量”指服务端 `list_groups` 返回的模块组数量，不是 MCP 工具条数。',
        '',
        '## 当前 CAD 连接实时快照',
      ];
      if (active) {
        lines.push(`- **连接状态**: 已连接`);
        lines.push(`- **CAD 类型**: ${active.cadLabel} (PID: ${active.pid ?? 'unknown'})`);
        lines.push(`- **命名管道**: \\\\.\\pipe\\${active.spec}`);
        lines.push(`- **当前激活模型名**: ${active.modelName ? active.modelName : '空模型（当前窗口未打开任何模型）'}`);
        if (active.modelPath) {
          lines.push(`- **当前模型完整路径**: ${active.modelPath}`);
        }
        lines.push(`- **当前启用的 AI 模块数量**: ${active.moduleCount ?? '未知'}`);
        lines.push(`- **远端 MCP 工具数**: ${active.toolCount}`);
        lines.push('');
        lines.push('提示：用户询问“当前模型信息/名称”“当前打开了什么模型”“已加载哪些 AI 模块”时，请直接基于上方实时快照（及已连接的 CAD MCP 工具）给出明确回答。');
      } else {
        lines.push('- **连接状态**: 当前无已选中的在线前台 CAD 连接。');
        lines.push('- 如用户询问 CAD 模型信息或要求操作 CAD，请明确提示当前未连接 CAD，请到左侧“连接”页连接后重试；不要编造模型信息，也不要在磁盘中搜索猜模型。');
      }
      const next = lines.join('\n') + '\n';
      if (next === this.lastHintsContent) return;
      fsSync.mkdirSync(configDir, { recursive: true });
      const tmp = `${hintsPath}.tmp`;
      fsSync.writeFileSync(tmp, next, 'utf8');
      fsSync.renameSync(tmp, hintsPath);
      this.lastHintsContent = next;
    } catch {
      // Best-effort sync; never break CAD polling
    }
  }

  private ensureCadMcpRegistered() {
    try {
      const appData = process.env.APPDATA || '';
      const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath || '';
      if (!appData || !resourcesPath) return;
      const mcpScript = path.join(resourcesPath, 'plugins', 'thkai3d-cad-mcp', 'src', 'mcp-server.mjs');
      if (!fsSync.existsSync(mcpScript)) return;

      const configDir = path.join(appData, 'Block', 'goose', 'config');
      const configPath = path.join(configDir, 'config.yaml');
      fsSync.mkdirSync(configDir, { recursive: true });

      const cmdEscaped = process.execPath.replace(/\\/g, '/');
      const scriptEscaped = mcpScript.replace(/\\/g, '/');
      const block = [
        '  thkai3d-cad:',
        '    enabled: true',
        '    type: stdio',
        '    name: thkai3d-cad',
        '    description: ThkAI3D CAD named-pipe MCP bridge',
        `    cmd: "${cmdEscaped}"`,
        '    args:',
        `    - "${scriptEscaped}"`,
        '    envs:',
        '      ELECTRON_RUN_AS_NODE: "1"',
        '    timeout: 60',
      ].join('\n');

      if (!fsSync.existsSync(configPath)) {
        fsSync.writeFileSync(configPath, `extensions:\n${block}\n`, 'utf8');
        return;
      }
      const existing = fsSync.readFileSync(configPath, 'utf8');
      if (/^\s*thkai3d-cad\s*:/m.test(existing)) {
        return;
      }
      if (/^extensions:\s*$/m.test(existing)) {
        const updated = existing.replace(/^extensions:\s*$/m, `extensions:\n${block}`);
        fsSync.writeFileSync(configPath, updated, 'utf8');
      } else {
        fsSync.writeFileSync(configPath, `${existing.trimEnd()}\nextensions:\n${block}\n`, 'utf8');
      }
    } catch {
      // Best-effort registration; never block startup
    }
  }

  start() {
    if (this.timer) return;
    this.ensureCadMcpRegistered();
    void this.poll();
    this.timer = setInterval(() => void this.poll(), 1500);
  }

  private addNotice(notice: CadNotice) {
    this.notices = [notice, ...this.notices.filter((n) => n.instanceId !== notice.instanceId || n.kind !== notice.kind)].slice(0, 3);
  }

  private async probeConn(conn: InternalConn, fetchToolsAndGroups: boolean) {
    if (fetchToolsAndGroups) {
      const toolsRes = await pipeRequest(conn.spec, 'tools/list', {}, 5000);
      conn.tools = Array.isArray(toolsRes?.tools) ? toolsRes.tools : [];
      if (conn.tools.some((t) => t.name === 'list_groups')) {
        try {
          const grpRes = await pipeRequest(conn.spec, 'tools/call', { name: 'list_groups', arguments: {} }, 8000);
          conn.groups = parseGroups(grpRes);
        } catch {
          conn.groups = null;
        }
      } else {
        conn.groups = null;
      }
    }
    const probe = findModelProbe(conn.tools);
    if (probe) {
      try {
        const hRes = await pipeRequest(
          conn.spec,
          'tools/call',
          { name: probe.handleTool, arguments: { [probe.handleArgKey]: probe.handleArgValue } },
          3500
        );
        const handle = parseModelHandle(hRes);
        if (handle) {
          const args: Record<string, any> = {};
          const obj: Record<string, any> = {};
          if (probe.modelTypeKey) obj[probe.modelTypeKey] = 'MDL';
          if (probe.ownerArgKey) obj[probe.ownerArgKey] = handle;
          args[probe.objectArgKey] = obj;
          if (probe.fieldsArgKey) {
            args[probe.fieldsArgKey] =
              probe.fieldShape === 'object' ? [{ name: 'name' }, { name: 'path' }] : ['name', 'path'];
          }
          if (probe.paramsArgKey) args[probe.paramsArgKey] = [];
          const iRes = await pipeRequest(conn.spec, 'tools/call', { name: probe.infoTool, arguments: args }, 3500);
          const info = parseModelInfo(iRes);
          conn.modelName = info?.name || null;
          conn.modelPath = info?.path || null;
        } else {
          conn.modelName = null;
          conn.modelPath = null;
        }
      } catch {
        // Keep last model state on transient read failure
      }
    }
  }

  private async connectInternal(conn: InternalConn) {
    conn.state = 'connecting';
    try {
      await this.probeConn(conn, true);
      const wasEverConnected = conn.everConnected;
      conn.state = 'connected';
      conn.everConnected = true;
      conn.retryStep = 0;
      conn.lastError = null;
      const label = `${CAD_LABELS[conn.cadType] || conn.cadType} · 进程 ${conn.pid ?? 'sbx'}`;
      if (wasEverConnected && !conn.background) {
        this.notices = this.notices.filter((n) => !(n.instanceId === conn.id && n.kind === 'disconnected'));
        this.addNotice({
          id: `reconn-${conn.id}-${Date.now()}`,
          kind: 'reconnected',
          text: `CAD 连接已重新连接：${label}`,
          instanceId: conn.id,
        });
      } else if (!conn.background && this.selectedId && this.selectedId !== conn.id) {
        this.addNotice({
          id: `new-${conn.id}-${Date.now()}`,
          kind: 'new_connection',
          text: `检测到新 CAD 连接：${label}`,
          instanceId: conn.id,
        });
      }
      if (!conn.background && !this.selectedId && !this.manualNone) {
        this.selectedId = conn.id;
      }
    } catch (err: any) {
      conn.state = 'disconnected';
      conn.lastError = err?.message || '连接失败';
      const delay = BACKOFF_MS[Math.min(conn.retryStep, BACKOFF_MS.length - 1)];
      conn.retryStep += 1;
      conn.nextRetryAt = Date.now() + delay;
    }
  }

  async poll(force = false) {
    if (this.polling) return;
    this.polling = true;
    try {
      const entries = discoverPipeEntries();
      const liveIds = new Set(entries.map((e) => e.id));

      // Detect vanished pipes
      for (const [id, conn] of this.conns.entries()) {
        if (!liveIds.has(id)) {
          if (conn.state === 'connected' && !conn.background && this.selectedId === id) {
            const label = `${CAD_LABELS[conn.cadType] || conn.cadType} · 进程 ${conn.pid ?? 'sbx'}`;
            this.selectedId = null;
            this.notices = this.notices.filter((n) => !(n.instanceId === id && n.kind !== 'disconnected'));
            this.addNotice({
              id: `disc-${id}-${Date.now()}`,
              kind: 'disconnected',
              text: `连接 ${label} 已断开，本窗口现为无连接。`,
              instanceId: id,
            });
          }
          this.conns.delete(id);
        }
      }

      const now = Date.now();
      for (const entry of entries) {
        let conn = this.conns.get(entry.id);
        if (!conn) {
          conn = {
            ...entry,
            state: 'disconnected',
            manualDisconnect: false,
            everConnected: false,
            retryStep: 0,
            nextRetryAt: 0,
            modelName: null,
            modelPath: null,
            groups: null,
            tools: [],
            lastError: null,
          };
          this.conns.set(entry.id, conn);
        }
        if (conn.state === 'connected') {
          try {
            await this.probeConn(conn, force || conn.groups === null);
          } catch (err: any) {
            conn.state = 'disconnected';
            conn.lastError = err?.message || '连接中断';
            conn.nextRetryAt = now + BACKOFF_MS[0];
            if (!conn.background && this.selectedId === conn.id) {
              const label = `${CAD_LABELS[conn.cadType] || conn.cadType} · 进程 ${conn.pid ?? 'sbx'}`;
              this.selectedId = null;
              this.addNotice({
                id: `disc-${conn.id}-${Date.now()}`,
                kind: 'disconnected',
                text: `连接 ${label} 已断开，本窗口现为无连接。`,
                instanceId: conn.id,
              });
            }
          }
        } else if (!conn.manualDisconnect && (force || now >= conn.nextRetryAt)) {
          await this.connectInternal(conn);
        }
      }
    } finally {
      this.polling = false;
      this.syncGlobalHints();
    }
  }

  async connect(id: string): Promise<CadSnapshot> {
    const conn = this.conns.get(id);
    if (conn) {
      conn.manualDisconnect = false;
      conn.retryStep = 0;
      await this.connectInternal(conn);
      if (conn.state === 'connected' && !conn.background) {
        this.manualNone = false;
        this.selectedId = conn.id;
      }
    }
    this.syncGlobalHints();
    return this.snapshot();
  }

  disconnect(id: string): CadSnapshot {
    const conn = this.conns.get(id);
    if (conn) {
      conn.manualDisconnect = true;
      conn.state = 'disconnected';
      if (this.selectedId === id) {
        this.selectedId = null;
      }
    }
    this.syncGlobalHints();
    return this.snapshot();
  }

  select(id: string | null): CadSnapshot {
    if (id === null) {
      this.manualNone = true;
      this.selectedId = null;
    } else {
      const conn = this.conns.get(id);
      if (conn && !conn.background && conn.state === 'connected') {
        this.manualNone = false;
        this.selectedId = conn.id;
      }
    }
    this.syncGlobalHints();
    return this.snapshot();
  }

  dismissNotice(id: string): CadSnapshot {
    this.notices = this.notices.filter((n) => n.id !== id);
    return this.snapshot();
  }

  snapshot(): CadSnapshot {
    const rows = [...this.conns.values()].map((conn) => {
      const identity = conn.pid ?? (conn.background ? 'sbx' : conn.id);
      const model = cleanStr(conn.modelName);
      const title = model || `空模型[${identity}]`;
      const regSet = new Set(conn.tools.map((t) => t.name));
      const moduleCount =
        conn.state === 'connected' && Array.isArray(conn.groups)
          ? conn.groups.filter((g) => g.toolNames.some((n) => regSet.has(n))).length
          : null;
      return {
        id: conn.id,
        spec: conn.spec,
        cadType: conn.cadType,
        cadLabel: CAD_LABELS[conn.cadType] || conn.cadType,
        pid: conn.pid,
        background: conn.background,
        state: conn.state,
        title,
        modelName: model || null,
        modelPath: conn.modelPath,
        moduleCount,
        toolCount: conn.tools.length,
        examples: conn.state === 'connected' ? pickExamples(conn.groups, conn.tools, conn.cadType) : [],
        lastError: conn.lastError,
      };
    });
    return {
      connections: rows,
      selectedId: this.selectedId,
      notices: this.notices,
    };
  }
}
