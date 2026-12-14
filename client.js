window.__ModuleLoader__.load({
  id: 'dsh-mcp-anywhere',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useEffect, useState, useCallback, useRef } = React;

    const BASE = '/gateway-control';
    const KEY_HEADER = 'x-gateway-control';
    const BUNDLE = 'dsh-mcp-anywhere';
    const ROW = 'mcp-anywhere';

    async function call(path, init) {
      const response = await fetch(BASE + path, { cache: 'no-store', ...init });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
      return payload;
    }

    /** One key and one status cache shared by the chip and the panel. */
    const keyRef = { current: null };
    const statusRef = { current: null };
    const listeners = new Set();

    function publish(next) {
      statusRef.current = next;
      for (const fn of listeners) fn(next);
    }

    async function ensureKey() {
      if (keyRef.current) return keyRef.current;
      const { key } = await call('/key');
      keyRef.current = key;
      return key;
    }

    async function refresh() {
      const key = await ensureKey();
      publish(await call('/status', { headers: { [KEY_HEADER]: key } }));
      return statusRef.current;
    }

    async function post(path, body) {
      const key = await ensureKey();
      const result = await call(path, {
        method: 'POST',
        headers: { [KEY_HEADER]: key, 'content-type': 'application/json' },
        body: JSON.stringify(body || {}),
      });
      await refresh();
      return result;
    }

    function useGateway() {
      const [status, setStatus] = useState(statusRef.current);
      const [note, setNote] = useState(null);
      const [busy, setBusy] = useState(false);
      useEffect(() => {
        listeners.add(setStatus);
        let alive = true;
        refresh().then((s) => { if (alive) setStatus(s); }).catch((error) => {
          const where = typeof window !== 'undefined' && window.location ? window.location.origin : '未知来源';
          if (alive) setNote({ tone: 'error', text: '控制通道无法连接：' + where + BASE + '/key — ' + error.message });
        });
        return () => { alive = false; listeners.delete(setStatus); };
      }, []);
      const run = useCallback(async (label, fn) => {
        setBusy(true);
        setNote(null);
        try {
          await fn();
          setNote({ tone: 'ok', text: label + '成功' });
        } catch (error) {
          setNote({ tone: 'error', text: label + '失败：' + error.message });
        } finally {
          setBusy(false);
        }
      }, []);
      return { status, note, busy, run };
    }

    /** Clipboard with a fallback for non-secure contexts, where the API is absent. */
    async function copyText(text) {
      // Prefer the page's own navigator: in a browser frame the bare global can differ.
      const nav = (typeof window !== 'undefined' && window.navigator) || (typeof navigator !== 'undefined' ? navigator : null);
      try {
        if (nav?.clipboard?.writeText) {
          await nav.clipboard.writeText(text);
          return true;
        }
      } catch {}
      try {
        const area = document.createElement('textarea');
        area.value = text;
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(area);
        return ok;
      } catch {
        return false;
      }
    }

    /** A value plus a copy button, used for both the endpoint and the token. */
    function Copyable({ label, value, mono, display }) {
      const [copied, setCopied] = useState(false);
      const onCopy = useCallback(async () => {
        if (!value) return;
        const ok = await copyText(value);
        setCopied(ok);
        setTimeout(() => setCopied(false), 1500);
      }, [value]);
      return h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 } },
        label ? h('span', { style: { fontSize: 12, opacity: 0.75, minWidth: 96 } }, label) : null,
        h('span', { style: mono ? css.meta : { fontFamily: 'ui-monospace, monospace', fontSize: 12, wordBreak: 'break-all' } }, display || value || '—'),
        h('button', {
          type: 'button',
          style: { padding: '2px 8px', borderRadius: 6, cursor: value ? 'pointer' : 'default', font: 'inherit', fontSize: 12,
            border: '1px solid var(--dsh-border, #d0d5dd)', background: 'transparent', color: 'inherit', opacity: value ? 1 : 0.5 },
          disabled: !value,
          onClick: onCopy,
        }, copied ? '已复制' : '复制'),
      );
    }

    const css = {
      root: { display: 'flex', flexDirection: 'column', gap: 14, font: 'inherit', fontSize: 13, minWidth: 0, maxWidth: 720 },
      row: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
      dot: (on) => ({ width: 8, height: 8, borderRadius: '50%', background: on ? '#12b76a' : '#98a2b3', flex: '0 0 auto' }),
      state: { fontWeight: 600 },
      meta: { opacity: 0.7, fontFamily: 'ui-monospace, monospace', fontSize: 12, wordBreak: 'break-all' },
      block: { display: 'flex', flexDirection: 'column', gap: 8 },
      label: { fontSize: 12, opacity: 0.75 },
      field: { display: 'flex', alignItems: 'center', gap: 10 },
      input: { flex: '1 1 220px', minWidth: 0, padding: '6px 10px', borderRadius: 8, font: 'inherit', fontSize: 13,
        border: '1px solid var(--dsh-border, #d0d5dd)', background: 'transparent', color: 'inherit' },
      button: (primary, danger) => ({ padding: '6px 14px', borderRadius: 8, cursor: 'pointer', font: 'inherit', fontSize: 13,
        border: '1px solid ' + (primary ? 'transparent' : 'var(--dsh-border, #d0d5dd)'),
        background: primary ? (danger ? '#d92d20' : '#2563eb') : 'transparent',
        color: primary ? '#fff' : 'inherit' }),
      chip: (on) => ({ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '2px 9px', borderRadius: 999,
        cursor: 'pointer', font: 'inherit', fontSize: 12, lineHeight: '20px',
        border: '1px solid var(--dsh-border, #d0d5dd)', background: 'transparent', color: 'inherit' }),
      popover: { position: 'absolute', right: 0, top: '100%', marginTop: 6, zIndex: 60, width: 420, maxHeight: '70vh', overflowY: 'auto',
        padding: 16, borderRadius: 12, textAlign: 'left',
        border: '1px solid var(--dsh-border, #d0d5dd)', background: 'var(--dsh-surface, #fff)', color: 'inherit',
        boxShadow: '0 12px 32px rgba(0,0,0,.18)' },
      note: (tone) => ({ fontSize: 12, color: tone === 'error' ? '#d92d20' : '#12b76a' }),
      hint: { fontSize: 12, opacity: 0.6, lineHeight: 1.6 },
      divider: { height: 1, background: 'var(--dsh-border, #d0d5dd)', opacity: 0.4 },
    };

    /** Every setting, the token and the endpoints. Rendered inside the popover. */
    function Settings() {
      const { status, note, busy, run } = useGateway();
      const [draftToken, setDraftToken] = useState('');
      const [testResult, setTestResult] = useState(null);
      const [showConn, setShowConn] = useState(false);
      const [showTools, setShowTools] = useState(false);
      const [showHistory, setShowHistory] = useState(false);
      const [showSec, setShowSec] = useState(false);
      const [showLog, setShowLog] = useState(false);
      const [logEntries, setLogEntries] = useState(null);
      const [openClient, setOpenClient] = useState(null);
      const [revealed, setRevealed] = useState('');
      const [edited, setEdited] = useState(null);

      // Fetch the real token once, so it can be read and copied without a second click.
      useEffect(() => {
        if (revealed) return;
        let alive = true;
        post('/reveal', {}).then((result) => { if (alive) setRevealed(result.token || ''); }).catch(() => {});
        return () => { alive = false; };
      }, [revealed]);

      useEffect(() => {
        const timer = setInterval(() => { refresh().catch(() => {}); }, 5000);
        return () => clearInterval(timer);
      }, []);

      if (!status || !status.settings) {
        return h('div', { style: css.root }, h('div', { style: css.hint }, '读取中…'),
          note ? h('div', { style: css.note(note.tone) }, note.text) : null);
      }

      const draft = edited ?? {
        port: String(status.settings.port),
        host: status.settings.host,
        timeoutMs: String(status.settings.timeoutMs),
        maxBytes: String(status.settings.maxBytes),
        publicHost: status.settings.publicHost || '',
        dir: status.settings.dir,
        autostart: Boolean(status.settings.autostart),
        followDshStop: Boolean(status.settings.followDshStop),
        bootAutostart: Boolean(status.settings.bootAutostart),
        browserHeadless: Boolean(status.settings.browserHeadless),
        cursorIndicator: status.settings.cursorIndicator !== false,
        dangerPolicy: status.settings.dangerPolicy || 'allow',
      };
      const setDraft = setEdited;
      const running = Boolean(status.running);
      const endpoints = status.endpoints;
      const conn = status.connections || null;
      const sessionList = (conn && conn.sessions) || [];
      // Group live sessions by IP: one row per IP, however many sessions it holds.
      const connGroups = (() => {
        const byIp = new Map();
        for (const s of sessionList) {
          const ip = s.ip || '-';
          let g = byIp.get(ip);
          if (!g) { g = { id: 'ip:' + ip, ip, ids: [], requests: 0, connectedAt: s.connectedAt, lastSeen: s.lastSeen, lastTool: null, client: null, userAgent: '', ops: [] }; byIp.set(ip, g); }
          g.ids.push(s.id);
          g.requests += s.requests || 0;
          if (s.connectedAt && (!g.connectedAt || s.connectedAt < g.connectedAt)) g.connectedAt = s.connectedAt;
          if (s.lastSeen && (!g.lastSeen || s.lastSeen > g.lastSeen)) { g.lastSeen = s.lastSeen; if (s.lastTool) g.lastTool = s.lastTool; if (s.client && s.client.name) g.client = s.client; if (s.userAgent) g.userAgent = s.userAgent; }
          if (s.ops && s.ops.length) g.ops.push(...s.ops);
        }
        const groups = [...byIp.values()];
        for (const g of groups) g.ops.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
        groups.sort((a, b) => (a.lastSeen < b.lastSeen ? 1 : a.lastSeen > b.lastSeen ? -1 : 0));
        return groups;
      })();
      const toolList = ((conn && conn.tools) || []).filter((t) => t.name !== 'gateway_tools');
      const historyList = (conn && conn.clients) || [];
      const secList = (conn && conn.authFails) || [];
      const fmtBytes = (n) => (n == null ? '' : n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(2) + ' MB');
      const fmtDay = (iso) => { try { return new Date(iso).toLocaleString(); } catch { return ''; } };
      const TOOL_ZH = { sys_info: '系统信息', list_dir: '列出目录', read_text: '读取文件', write_text: '写入文件', stat_path: '查看路径信息', search_text: '搜索文本', move_path: '移动或重命名', copy_path: '复制文件', delete_path: '删除文件', shell: '执行命令', dsh_run: '运行 DSH 任务', dsh_sessions: 'DSH 会话列表', screen_info: '屏幕信息', screenshot: '截屏', mouse_move: '移动鼠标', mouse_click: '点击鼠标', mouse_drag: '拖动鼠标', mouse_scroll: '滚动鼠标', type_text: '输入文字', key_press: '按键', list_windows: '窗口列表', focus_window: '聚焦窗口', open_app: '打开应用', list_processes: '进程列表', kill_process: '结束进程', clipboard_get: '读取剪贴板', clipboard_set: '写入剪贴板', screenshot_window: '窗口截图', find_on_screen: '屏幕找字', window_control: '窗口管理', notify: '弹窗提醒', wait: '等待', find_files: '按名找文件', file_hash: '文件哈希', zip_compress: '压缩', zip_extract: '解压', ui_tree: '界面结构树', browser_launch: '启动浏览器', browser_pages: '浏览器页面', browser_navigate: '页面导航', browser_read: '读取页面', browser_click: '点击元素', browser_fill: '填写表单', browser_keys: '页面按键', browser_eval: '页面执行脚本', browser_screenshot: '页面截图', browser_wait: '等待页面', browser_upload: '上传文件', browser_downloads: '下载管理', browser_pdf: '导出PDF', browser_network: '网络记录', browser_cookies: 'Cookie查看', browser_hover: '悬停元素', browser_drag: '页面拖拽', browser_emulate: '设备模拟', find_color: '屏幕找色', find_image: '屏幕找图', read_file_base64: '读取二进制文件', write_file_base64: '写入二进制文件', download_url: '下载到本机', job_status: '后台任务状态', job_kill: '结束后台任务', gateway_tools: '展开工具入口' };
      const maskToken = (t) => (!t || t.length <= 12 ? t : t.slice(0, 6) + '*'.repeat(t.length - 10) + t.slice(-4));
      const fmtTime = (iso) => { try { return new Date(iso).toLocaleTimeString(); } catch { return ''; } };
      const fmtDur = (sec) => { if (sec == null) return ''; const hh = Math.floor(sec / 3600); const mm = Math.floor((sec % 3600) / 60); const ss = Math.floor(sec % 60); return hh ? hh + '小时' + mm + '分' : mm ? mm + '分' + ss + '秒' : ss + '秒'; };
      const field = (label, key, placeholder) => h('div', { style: css.field },
        h('span', { style: { ...css.label, minWidth: 96 } }, label),
        h('input', { style: css.input, value: draft[key], placeholder, onChange: (e) => setDraft({ ...draft, [key]: e.target.value }) }));

      return h('div', { style: css.root },
        h('div', { style: css.row },
          h('span', { style: css.dot(running) }),
          h('span', { style: css.state }, running ? '运行中' : '已停止'),
          h('span', { style: css.meta }, '端口 ' + status.port),
          status.pid ? h('span', { style: css.meta }, '进程 ' + status.pid) : null,
          conn && conn.version ? h('span', { style: css.meta }, '网关 v' + conn.version) : null,
          conn && conn.toolCount ? h('span', { style: css.meta }, conn.toolCount + ' 个工具') : null,
          conn && conn.uptimeSec != null ? h('span', { style: css.meta }, '已运行 ' + fmtDur(conn.uptimeSec)) : null,
          h('span', { style: css.meta }, status.tokenSet ? 'token ' + status.tokenPreview : '未设 token'),
        ),
        h('div', { style: css.row },
          running
            ? h('button', { style: css.button(true, true), disabled: busy, onClick: () => run('停止', () => post('/stop')) }, '停止网关')
            : h('button', { style: css.button(true, false), disabled: busy, onClick: () => run('启动', () => post('/start')) }, '启动网关'),
          h('button', { style: css.button(false, false), disabled: busy, onClick: () => run('重启', () => post('/restart')) }, '重启网关'),
          h('button', { style: css.button(false, false), disabled: busy, onClick: () => run('刷新', () => refresh()) }, '刷新'),
        ),

        conn && conn.approvals && conn.approvals.length ? h('div', { style: { ...css.block, border: '1px solid #d92d20', borderRadius: 8, padding: 10 } },
          h('div', { style: { fontWeight: 700, color: '#d92d20' } }, '⚠ 高危操作等待批准（' + conn.approvals.length + '）'),
          conn.approvals.map((a) => h('div', { key: a.id, style: css.block },
            h('div', { style: css.row },
              h('span', { style: { fontWeight: 600 } }, (TOOL_ZH[a.tool] || a.tool) + ' · ' + a.tool),
              h('span', { style: css.meta }, fmtTime(a.at)),
            ),
            h('div', { style: { ...css.hint, whiteSpace: 'pre-wrap', wordBreak: 'break-all' } }, a.detail || ''),
            h('div', { style: css.row },
              h('button', { style: css.button(true, false), disabled: busy, onClick: () => run('批准', () => post('/approve', { id: a.id, allow: true })) }, '允许执行'),
              h('button', { style: css.button(true, true), disabled: busy, onClick: () => run('拒绝', () => post('/approve', { id: a.id, allow: false })) }, '拒绝'),
            ),
          )),
          h('div', { style: css.hint }, '批准前调用方会一直等待，最长 90 秒，超时自动拒绝。'),
        ) : null,

        h('div', { style: css.divider }),
        h('div', { style: css.block },
          h('div', { style: css.label }, '对外地址'),
          h(Copyable, { label: '本机地址', value: endpoints ? endpoints.local : '', mono: true }),
          endpoints && endpoints.public
            ? h(Copyable, { label: '外网地址', value: endpoints.public, mono: true })
            : h('div', { style: css.hint }, '未探测到公网地址；可在下方「公网地址」手动填写。'),
          endpoints && endpoints.boundDomain ? h('div', { style: css.hint }, '已自动检测到本机绑定的域名（' + (endpoints.boundSource || '隧道/反代') + '），优先使用域名；IP 直连地址：' + (endpoints.ipUrl || '无')) : null,
          endpoints && endpoints.ipv6 && endpoints.ipv6.length ? endpoints.ipv6.map((u, i) => h(Copyable, { key: u, label: 'IPv6 地址' + (endpoints.ipv6.length > 1 ? ' ' + (i + 1) : ''), value: u, mono: true })) : null,
          endpoints && endpoints.ipv6 && endpoints.ipv6.length ? h('div', { style: css.hint }, 'IPv6 地址由运营商和路由器分配，重新拨号或过一段时间可能会变，连不上时回这里复制最新地址。') : null,
          h('div', { style: css.row },
            h('button', { style: css.button(false, false), disabled: busy, onClick: () => run('外网自检', async () => { setTestResult(await post('/selftest', {})); }) }, '自检外网连通'),
            testResult ? h('span', { style: css.meta }, '本机 ' + (testResult.local && testResult.local.ok ? '通' : '不通') + ' · 外网 ' + (testResult.public ? (testResult.public.ok ? '通 ' + testResult.public.ms + 'ms' : '不通') : '无公网地址')) : null,
          ),
          testResult && testResult.public && !testResult.public.ok ? h('div', { style: css.hint }, '外网不通：多半是公网 IP 变了或路由器转发失效，检查上方外网地址与路由器 8787 转发。') : null,
          h(Copyable, { label: '当前 token', value: revealed || '读取中…', mono: true, display: revealed ? maskToken(revealed) : undefined }),
          h('div', { style: css.row },
            h('button', { style: css.button(false, false), disabled: busy, onClick: () => run('刷新 token', async () => {
              const result = await post('/reveal', {});
              setRevealed(result.token || '');
            }) }, '刷新 token'),
            h('button', { style: css.button(false, false), disabled: !revealed || !endpoints,
              onClick: () => run('复制连接配置', async () => {
                const snippet = JSON.stringify({
                  mcpServers: {
                    'local-dsh': {
                      type: 'http',
                      url: (endpoints && endpoints.public) || (endpoints && endpoints.local) || '',
                      headers: { Authorization: 'Bearer ' + revealed },
                    },
                  },
                }, null, 2);
                const ok = await copyText(snippet);
                if (!ok) throw new Error('剪贴板不可用');
              }) }, '一键复制连接配置'),
          ),
        ),

        h('div', { style: css.divider }),
        h('div', { style: css.block },
          h('div', { style: css.label }, '网关设置'),
          field('端口', 'port', '8787'),
          field('监听地址', 'host', '0.0.0.0 或 127.0.0.1'),
          field('超时(毫秒)', 'timeoutMs', '120000'),
          field('回传上限(字节)', 'maxBytes', '1048576'),
          field('公网地址', 'publicHost', '留空则自动探测'),
          field('网关目录', 'dir', ''),
          h('div', { style: css.field },
            h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' } },
              h('input', { type: 'checkbox', checked: draft.autostart, onChange: (e) => setDraft({ ...draft, autostart: e.target.checked }) }),
              '跟随DSH启动'),
            h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer', marginLeft: 18 } },
              h('input', { type: 'checkbox', checked: draft.followDshStop, onChange: (e) => setDraft({ ...draft, followDshStop: e.target.checked }) }),
              '跟随DSH关闭'),
            h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer', marginLeft: 18 } },
              h('input', { type: 'checkbox', checked: draft.bootAutostart, onChange: (e) => setDraft({ ...draft, bootAutostart: e.target.checked }) }),
              '开机自启'),
          ),
          h('div', { style: css.hint }, '跟随DSH启动：打开 DSH 时自动启动网关；跟随DSH关闭：关闭 DSH 时自动停止网关。两个开关互相独立。'),
          h('div', { style: css.field },
            h('span', { style: { ...css.label, minWidth: 96 } }, '高危操作'),
            [['allow', '全部允许'], ['prompt', '弹窗确认'], ['deny', '全部禁止']].map(([v, label]) => h('label', { key: v, style: { display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer' } },
              h('input', { type: 'radio', name: 'dangerPolicy', checked: draft.dangerPolicy === v, onChange: () => setDraft({ ...draft, dangerPolicy: v }) }),
              label,
            )),
          ),
          h('div', { style: css.hint }, '高危操作指：执行命令、删除/写入/移动文件、结束进程、运行 DSH 任务、页面执行脚本。选「弹窗确认」时这类调用会先弹窗显示具体内容，点允许才执行（90 秒不批自动拒绝）；选「全部禁止」则直接拒绝。当前网关策略：' + (conn && conn.dangerPolicy ? conn.dangerPolicy : '未知') + '。保存后立即对运行中的网关生效，无需重启。'),
          h('div', { style: css.label }, '浏览器设置'),
          h('div', { style: css.field },
            h('span', { style: { ...css.label, minWidth: 96 } }, '无头模式'),
            h('input', { type: 'checkbox', checked: draft.browserHeadless, onChange: (e) => setDraft({ ...draft, browserHeadless: e.target.checked }) }),
          ),
          h('div', { style: css.hint }, '勾选后浏览器不显示窗口'),
          h('div', { style: css.label }, '控制指示'),
          h('div', { style: css.field },
            h('span', { style: { ...css.label, minWidth: 96 } }, '光标标记'),
            h('input', { type: 'checkbox', checked: draft.cursorIndicator, onChange: (e) => setDraft({ ...draft, cursorIndicator: e.target.checked }) }),
          ),
          h('div', { style: css.hint }, '智能体操作鼠标键盘时，光标旁显示圆环和它的名字，一眼看出谁在控制（重启网关后生效）'),
          h('div', { style: css.row },
            h('button', { style: css.button(true, false), disabled: busy, onClick: () => run('保存设置', () => post('/settings', {
              port: Number(draft.port), host: draft.host, timeoutMs: Number(draft.timeoutMs),
              maxBytes: Number(draft.maxBytes), publicHost: draft.publicHost, dir: draft.dir, autostart: draft.autostart, browserHeadless: draft.browserHeadless, dangerPolicy: draft.dangerPolicy, followDshStop: draft.followDshStop, bootAutostart: draft.bootAutostart, cursorIndicator: draft.cursorIndicator,
            })).then(() => setEdited(null)) }, '保存设置'),
          ),
          h('div', { style: css.hint }, '修改端口、监听地址或浏览器设置后需重启网关才会生效；浏览器设置在下一次启动受控浏览器时应用。'),
        ),

        h('div', { style: css.divider }),
        h('div', { style: css.block },
          h('div', { style: css.label }, '访问 token'),
          h('div', { style: css.row },
            h('input', { style: css.input, type: 'text', value: draftToken, placeholder: '输入任意 token（不能为空白）',
              onChange: (e) => setDraftToken(e.target.value) }),
            h('button', { style: css.button(true, false), disabled: busy || draftToken.trim().length === 0,
              onClick: () => run('保存 token', () => post('/token', { token: draftToken.trim() })).then(() => setDraftToken('')) }, '保存'),
            h('button', { style: css.button(false, false), disabled: busy, onClick: () => run('生成新 token', () => post('/token', {})) }, '随机生成'),
          ),
          h('div', { style: css.hint }, '保存后立即生效，无需重启网关。'),
        ),

        h('div', { style: css.divider }),
        h('div', { style: css.block },
          h('div', { style: css.row },
            h('button', { type: 'button', style: css.chip(false), onClick: () => setShowConn((v) => !v) }, (showConn ? '▾ ' : '▸ ') + '连接者' + (connGroups.length ? '（' + connGroups.length + ' 个）' : '')),
            h('button', { type: 'button', style: css.chip(false), disabled: busy, onClick: () => run('清除记录', () => post('/clear-log', {})) }, '清除记录'),
          ),
          showConn ? h('div', { style: css.block },
          connGroups.length
            ? connGroups.map((c) => h('div', { key: c.id, style: { display: 'flex', flexDirection: 'column', gap: 2 } },
                h('div', { style: css.row },
                  h('span', { style: { fontWeight: 600 } }, c.ip || '-'),
                  h('span', { style: css.meta }, '共 ' + c.requests + ' 次请求'),
                  h('button', { style: css.button(false, false), onClick: () => setOpenClient(openClient === c.id ? null : c.id) }, openClient === c.id ? '收起记录' : '操作记录'),
                  h('button', { style: css.button(true, true), disabled: busy, onClick: () => run('踢下线', async () => { for (const sid of c.ids) await post('/kick-session', { id: sid }); }) }, '踢下线'),
                ),
                h('div', { style: css.hint }, '连接于 ' + fmtTime(c.connectedAt) + ' · 最近活跃 ' + fmtTime(c.lastSeen) + (c.lastTool ? ' · 最后调用 ' + c.lastTool : '') + (c.client && c.client.name ? ' · ' + c.client.name + (c.client.version ? ' ' + c.client.version : '') : c.userAgent ? ' · ' + c.userAgent : '') + (c.ids.length > 1 ? ' · ' + c.ids.length + ' 个会话' : '')),
                openClient === c.id ? h('div', { style: css.block },
                  c.ops && c.ops.length
                    ? c.ops.slice(-10).reverse().map((o, j) => h('div', { key: j, style: { display: 'flex', flexDirection: 'column', gap: 1 } },
                        h('div', { style: ['shell', 'delete_path', 'kill_process', 'write_text', 'move_path', 'dsh_run', 'browser_eval', 'write_file_base64', 'download_url'].includes(o.tool) ? { ...css.meta, color: '#d92d20', fontWeight: 600 } : css.meta }, fmtTime(o.at) + '  ' + (o.tool || o.method || '-') + '  ' + o.ms + 'ms'),
                        o.detail ? h('div', { style: { ...css.hint, wordBreak: 'break-all' } }, o.detail) : null,
                        o.result ? h('div', { style: { ...css.hint, wordBreak: 'break-all' } }, '结果：' + o.result) : null,
                      ))
                    : h('div', { style: css.hint }, '暂无操作记录。'),
                  h('div', { style: css.hint }, '面板只显示最近 10 条；完整记录保存在网关状态目录的 calls-full-log.jsonl 里。'),
                ) : null,
              ))
            : h('div', { style: css.hint }, running ? '暂无连接者。有人连上后会显示在这里。' : '网关未运行。'),
          h('div', { style: css.hint }, '踢下线 = 立即断开这个连接者的会话，不是封 IP；对方重新连接后可以再次进来。清除记录只清操作记录，不影响在线连接。'),
          ) : null,
        ),

        h('div', { style: css.divider }),
        h('div', { style: css.block },
          h('div', { style: css.row },
            h('button', { type: 'button', style: css.chip(false), onClick: () => setShowTools((v) => !v) }, (showTools ? '▾ ' : '▸ ') + '工具' + (toolList.length ? '（' + toolList.length + ' 个）' : '')),
          ),
          showTools ? h('div', { style: css.block },
            toolList.length ? toolList.map((t) => h('div', { key: t.name, style: css.row },
              h('span', { style: ['shell', 'delete_path', 'kill_process', 'write_text', 'move_path', 'dsh_run', 'browser_eval', 'write_file_base64', 'download_url'].includes(t.name) ? { ...css.meta, color: '#d92d20', fontWeight: 600 } : css.meta }, t.name),
              h('span', { style: css.hint }, TOOL_ZH[t.name] || ''),
              h('span', { style: css.meta }, t.enabled ? '可用' : '已禁用'),
              h('button', { style: css.button(false, false), disabled: busy, onClick: () => run(t.enabled ? '禁用工具' : '启用工具', () => post('/toggle-tool', { name: t.name, disabled: t.enabled })) }, t.enabled ? '禁用' : '启用'),
            )) : h('div', { style: css.hint }, '网关未运行或暂无工具信息。'),
            h('div', { style: css.hint }, '禁用后，该工具会从连接者的工具列表里消失、也无法调用；重新启用立即恢复。设置会存盘，网关重启后保持。'),
          ) : null,
        ),

        h('div', { style: css.divider }),
        h('div', { style: css.block },
          h('div', { style: css.row },
            h('button', { type: 'button', style: css.chip(false), onClick: () => setShowHistory((v) => !v) }, (showHistory ? '▾ ' : '▸ ') + '连接历史' + (historyList.length ? '（' + historyList.length + '）' : '')),
          ),
          showHistory ? h('div', { style: css.block },
            historyList.length ? historyList.map((c, i) => h('div', { key: i, style: { display: 'flex', flexDirection: 'column', gap: 1 } },
              h('div', { style: css.row },
                h('span', { style: { fontWeight: 600 } }, c.ip || (c.ips && c.ips.length ? c.ips[c.ips.length - 1] : '-')),
                h('span', { style: css.meta }, '共 ' + (c.requests || 0) + ' 次请求'),
                c.lastTool ? h('span', { style: css.meta }, '最后调用 ' + c.lastTool) : null,
              ),
              h('div', { style: css.hint }, '首次 ' + fmtDay(c.firstSeen) + ' · 最近 ' + fmtDay(c.lastSeen) + (c.ipTotal && c.ipTotal > 1 ? ' · 累计 ' + c.ipTotal + ' 个 IP' : '') + (c.client && c.client.name ? ' · ' + c.client.name : '')),
            )) : h('div', { style: css.hint }, '暂无历史记录。'),
            h('div', { style: css.hint }, '断开过的连接者也留在这里；「清除记录」会一并清掉历史。'),
          ) : null,
        ),

        h('div', { style: css.divider }),
        h('div', { style: css.block },
          h('div', { style: css.row },
            h('button', { type: 'button', style: css.chip(false), onClick: () => setShowSec((v) => !v) }, (showSec ? '▾ ' : '▸ ') + '安全日志' + (conn && conn.authFailTotal ? '（' + conn.authFailTotal + ' 次鉴权失败）' : '')),
          ),
          showSec ? h('div', { style: css.block },
            secList.length ? secList.map((f, i) => h('div', { key: i, style: css.row },
              h('span', { style: { ...css.meta, color: '#d92d20', fontWeight: 600 } }, '鉴权失败'),
              h('span', { style: css.meta }, fmtDay(f.at)),
              h('span', { style: css.meta }, f.ip || '-'),
              h('span', { style: css.hint }, (f.method || '') + ' ' + (f.path || '')),
            )) : h('div', { style: css.hint }, '暂无失败记录。'),
            h('div', { style: css.hint }, '用错令牌的访问会记在这里（包括公网扫描器）。最多保留 300 条，面板显示最近 30 条。'),
          ) : null,
        ),

        h('div', { style: css.divider }),
        h('div', { style: css.block },
          h('div', { style: css.row },
            h('span', { style: css.label }, '完整日志'),
            h('span', { style: css.meta }, conn && conn.fullLogBytes != null ? fmtBytes(conn.fullLogBytes) : ''),
            h('button', { style: css.button(false, false), disabled: busy, onClick: () => run('打开完整日志', () => post('/open-full-log', {})) }, '打开'),
            h('button', { style: css.button(false, false), disabled: busy, onClick: () => run('清空完整日志', () => post('/clear-full-log', {})) }, '清空'),
            h('button', { style: css.button(false, false), disabled: busy, onClick: () => { const next = !showLog; setShowLog(next); if (next) post('/full-log-entries', { limit: 150 }).then((r) => setLogEntries(r.entries || [])).catch(() => setLogEntries([])); } }, showLog ? '收起' : '查看'),
          ),
          h('div', { style: css.hint }, 'calls-full-log.jsonl：每次工具调用的完整记录（工具、详情、结果），保存在网关状态目录，面板只显示最近 10 条、这里管全量。'),
          showLog ? h('div', { style: { ...css.block, maxHeight: 340, overflowY: 'auto' } },
            logEntries === null ? h('div', { style: css.hint }, '读取中…')
              : logEntries.length ? logEntries.map((e, i) => h('div', { key: i, style: { display: 'flex', flexDirection: 'column', gap: 1 } },
                  h('div', { style: ['shell', 'delete_path', 'kill_process', 'write_text', 'move_path', 'dsh_run', 'browser_eval', 'write_file_base64', 'download_url'].includes(e.tool) ? { ...css.meta, color: '#d92d20', fontWeight: 600 } : css.meta },
                    fmtDay(e.at) + '  ' + (e.tool ? (TOOL_ZH[e.tool] || e.tool) + '（' + e.tool + '）' : e.method || '-') + (e.ms != null ? '  ' + e.ms + 'ms' : '') + (e.ip ? '  ' + e.ip : '') + (e.caller ? '  ' + e.caller : '')),
                  e.detail ? h('div', { style: { ...css.hint, wordBreak: 'break-all' } }, e.detail) : null,
                  e.result ? h('div', { style: { ...css.hint, wordBreak: 'break-all' } }, '结果：' + e.result) : null,
                ))
              : h('div', { style: css.hint }, '暂无日志。'),
            h('div', { style: css.row },
              h('button', { style: css.button(false, false), disabled: busy, onClick: () => post('/full-log-entries', { limit: 150 }).then((r) => setLogEntries(r.entries || [])).catch(() => {}) }, '刷新列表'),
              h('span', { style: css.hint }, '最近 150 条，新在前。'),
            ),
          ) : null,
        ),

        h('div', { style: css.divider }),
        h('div', { style: css.block },
          h('div', { style: css.row },
            h('span', { style: css.label }, '版本更新'),
            h('span', { style: css.meta }, '当前 v' + (status.update ? status.update.current : '?')),
            status.update && status.update.latest ? h('span', { style: css.meta }, '最新 v' + status.update.latest) : null,
            h('button', { style: css.button(false, false), disabled: busy, onClick: () => run('检查更新', () => post('/check-update', {})) }, '检查更新'),
            status.update && status.update.available ? h('button', { style: css.button(true, false), disabled: busy, onClick: () => run('更新', () => post('/apply-update', {})) }, '更新到 v' + status.update.latest) : null,
          ),
          h('div', { style: css.hint }, status.update && status.update.available
            ? '有新版本。点「更新」后会自动下载、替换文件并重启网关和 DSH，界面会断开一会儿，然后自动回来。'
            : '从 GitHub Releases 检查新版本。' + (status.update && status.update.checkedAt ? '上次检查：' + fmtTime(status.update.checkedAt) + '。' : '')),
        ),

        h('div', { style: css.divider }),
        h('div', { style: { textAlign: 'center', marginBottom: '6px' } },
          h('a', {
            href: 'https://github.com/a1417091141/dsh-mcp-anywhere',
            target: '_blank', rel: 'noreferrer',
            style: { display: 'inline-block', padding: '5px 14px', borderRadius: '999px', border: '1px solid #d0a215', color: '#b8860b', textDecoration: 'none', fontWeight: 600, fontSize: '13px' },
          }, '⭐ 觉得好用？去 GitHub 给个 Star'),
        ),
        note ? h('div', { style: css.note(note.tone) }, note.text) : null,
      );
    }

    /** Session-header entry: a status chip that opens the settings panel. */
    function HeaderEntry() {
      const { status, note } = useGateway();
      const [open, setOpen] = useState(false);
      const running = status ? status.running : null;
      const approvals = (status && status.connections && status.connections.approvals) || [];
      const DANGER_ZH = { shell: '执行命令', delete_path: '删除文件', kill_process: '结束进程', write_text: '写入文件', move_path: '移动或重命名', dsh_run: '运行 DSH 任务', browser_eval: '页面执行脚本', write_file_base64: '写入二进制文件', download_url: '下载到本机' };
      useEffect(() => {
        const timer = setInterval(() => { refresh().catch(() => {}); }, 4000);
        return () => clearInterval(timer);
      }, []);

      useEffect(() => {
        if (!open) return undefined;
        const onKey = (event) => { if (event.key === 'Escape') setOpen(false); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
      }, [open]);

      // Click-away: pressing anywhere outside the chip + popover closes the panel.
      const wrapRef = useRef(null);
      useEffect(() => {
        if (!open) return undefined;
        const onDown = (event) => {
          if (wrapRef.current && !wrapRef.current.contains(event.target)) setOpen(false);
        };
        document.addEventListener('pointerdown', onDown, true);
        return () => document.removeEventListener('pointerdown', onDown, true);
      }, [open]);

      return h('span', { style: { position: 'relative', display: 'inline-flex' }, ref: wrapRef },
        h('button', {
          type: 'button',
          'aria-expanded': open,
          title: 'MCP 网关设置',
          style: css.chip(running),
          onClick: () => setOpen((v) => !v),
        },
          h('span', { style: css.dot(Boolean(running)) }),
          h('span', null, 'MCP'),
          h('span', { style: { opacity: 0.7 } }, status === null ? '…' : running ? '开' : '关'),
        ),
        note && note.tone === 'error' ? h('span', { style: { marginLeft: 6, ...css.note('error') } }, '连接失败') : null,
        approvals.length ? h('div', { style: { position: 'fixed', inset: 0, background: 'rgba(0,0,0,.45)', zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center' } },
          h('div', { style: { background: 'var(--dsh-surface, #fff)', color: 'inherit', borderRadius: 12, padding: 20, width: 520, maxWidth: '92vw', maxHeight: '84vh', overflowY: 'auto', boxShadow: '0 16px 48px rgba(0,0,0,.3)', display: 'flex', flexDirection: 'column', gap: 12, fontSize: 13 } },
            h('div', { style: { fontWeight: 700, fontSize: 15, color: '#d92d20' } }, '⚠ 高危操作等待批准'),
            approvals.map((a) => h('div', { key: a.id, style: { border: '1px solid var(--dsh-border, #d0d5dd)', borderRadius: 8, padding: 12, display: 'flex', flexDirection: 'column', gap: 8 } },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: 10 } },
                h('span', { style: { fontWeight: 600 } }, (DANGER_ZH[a.tool] || a.tool) + '（' + a.tool + '）'),
                h('span', { style: css.meta }, a.at ? new Date(a.at).toLocaleTimeString() : ''),
              ),
              h('div', { style: { fontFamily: 'ui-monospace, monospace', fontSize: 12, whiteSpace: 'pre-wrap', wordBreak: 'break-all', background: 'rgba(127,127,127,.08)', borderRadius: 6, padding: 8 } }, a.detail || '(无详情)'),
              h('div', { style: { display: 'flex', gap: 10 } },
                h('button', { type: 'button', style: css.button(true, false), onClick: () => post('/approve', { id: a.id, allow: true }).catch(() => {}) }, '允许执行'),
                h('button', { type: 'button', style: css.button(true, true), onClick: () => post('/approve', { id: a.id, allow: false }).catch(() => {}) }, '拒绝'),
              ),
            )),
            h('div', { style: css.hint }, '批准前调用方会一直等待，最长 90 秒，超时自动拒绝。不想逐个批准时，可在面板设置里把「高危操作」改为全部允许。'),
          ),
        ) : null,
        open
          ? h('div', { style: css.popover, role: 'dialog', 'aria-label': 'MCP 网关设置' },
              h('div', { style: css.row },
                h('span', { style: { fontWeight: 600, flex: '1 1 auto' } }, 'MCP 网关设置'),
                h('button', { style: css.button(false, false), onClick: () => setOpen(false) }, '关闭'),
              ),
              h(Settings),
            )
          : null,
      );
    }

    function Summary() {
      return h('span', { style: { opacity: 0.7 } }, '启停对外暴露本机的 MCP 网关，并可自行设置 token');
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        // Header: one chip that opens the panel.
        ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
          name: 'conversation.session.header.utilities',
          id: 'mcp-anywhere-chip',
          order: 40,
        }, HeaderEntry));

        // Settings page: the same panel as its own section.
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'mcp-anywhere',
          order: 40,
          label: () => 'MCP 网关',
        }, (props) => h(Settings, props)));


        // Plugin page: the same settings render inline for discoverability.
        ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
          name: 'plugins.row.config',
          key: BUNDLE + '#' + ROW,
          order: 10,
        }, (props) => (props?.view === 'summary' ? h(Summary, props) : h(Settings))));
      },
    };
  },
});
