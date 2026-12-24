import { LanguageToggle } from '../i18n/LanguageToggle';
import { useLocale, formError } from '../i18n/locale';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowRight, Check, ChevronDown, Database, HardDrive, KeyRound, Loader2, Terminal } from 'lucide-react';
import { canSendAccessKey, saveAdminToken } from '../utils/admin-session';
import ConsoleLoading from './ConsoleLoading';
import { CopyValue } from './ui/CopyValue';
import { ThemeToggle } from './ui/ThemeToggle';

const API = import.meta.env.VITE_API_BASE_URL || '/api/v1';

type Provider = {
  driver: 'local' | 'aliyun-oss' | 'tencent-cos' | 'cloudflare-r2' | 's3';
  label: string;
  requiresCredentials: boolean;
  defaultRegionPlaceholder: string;
  defaultEndpointTemplate: string;
};
type Status = { setupRequired: boolean; providers: Provider[]; releaseRootDomain?: string | null };
type Credentials = {
  adminToken: string;
  releaseToken: string;
  adminOrigin: string;
  databaseType: string;
  storageDriver: string;
};

async function readStatus(signal: AbortSignal, allowLegacy = false): Promise<Status> {
  const res = await fetch(API + '/setup/status', { signal, cache: 'no-store' });
  signal.throwIfAborted();
  if (allowLegacy && res.status === 404) return { setupRequired: false, providers: [] }; // Legacy server
  const payload = await res.json();
  signal.throwIfAborted();
  const data: Status = payload.data;
  if (!res.ok || payload.code !== 0 || typeof data?.setupRequired !== 'boolean' ||
    (data.setupRequired && !data.providers?.some(item => item.driver === 'local'))) {
    throw new Error('无法读取实例配置');
  }
  return data;
}

export default function SetupGate({ children }: { children: ReactNode }) {
  useLocale();
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<Status | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(() => {
      controller.abort();
      setFailed(true);
    }, 15_000);
    // Avoid issuing a duplicate status probe during a StrictMode remount.
    void Promise.resolve().then(async () => {
      if (signal.aborted) return;
      try {
        const data = await readStatus(signal, true);
        if (!signal.aborted) setStatus(data);
      } catch {
        if (!signal.aborted) setFailed(true);
      } finally {
        window.clearTimeout(timer);
      }
    });
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [attempt]);

  if (status && !status.setupRequired) return <>{children}</>;
  if (!status && !failed) return <ConsoleLoading>正在检查实例状态…</ConsoleLoading>;
  if (!status) return <main className="mofu-shell grid min-h-svh place-content-center gap-4 px-4 text-center text-sm text-ink-secondary">
      <LanguageToggle className="fixed right-4 top-4" />
      <p role="alert">无法获取实例状态，请检查网络或服务是否已启动。</p>
      <button type="button" className="mofu-btn-ghost mx-auto min-h-11 px-4" onClick={() => { setFailed(false); setAttempt(attempt + 1); }}>重新连接</button>
  </main>;

  return <SetupForm status={status} onDone={() => setStatus({ ...status, setupRequired: false })} />;
}

const labelClass = 'mb-1.5 block text-[13px] font-medium text-ink';
const inputClass = 'mofu-input min-h-11 min-w-0 !rounded-lg !text-[16px] sm:!text-sm';

function Field({ name, label, placeholder, type = 'text', optional, initial }: {
  name: string; label: string; placeholder?: string; type?: string; optional?: boolean; initial?: string;
}) {
  return <label className="block min-w-0">
    <span className={labelClass}>{label}</span>
    <input name={name} className={inputClass} type={type} placeholder={placeholder} defaultValue={initial}
      min={type === 'number' ? 1 : undefined} max={type === 'number' ? 65535 : undefined}
      minLength={name === 'adminToken' ? 10 : undefined} required={!optional} spellCheck={false}
      autoComplete={type === 'password' ? 'new-password' : 'off'} />
  </label>;
}

function SetupForm({ status, onDone }: { status: Status; onDone: () => void }) {
  const [db, setDb] = useState('sqlite');
  const [driver, setDriver] = useState('local');
  const [advanced, setAdvanced] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [uncertain, setUncertain] = useState(false);
  const [alreadySetUp, setAlreadySetUp] = useState(false);
  const [completed, setCompleted] = useState<Credentials | null>(null);
  const language = useLocale();
  const providerLabel = (item: Provider) => {
    if (item.driver === 'local') return '本地磁盘';
    if (language !== 'en') return item.label;
    return { 'aliyun-oss': 'Alibaba Cloud OSS', 'tencent-cos': 'Tencent Cloud COS', 'cloudflare-r2': 'Cloudflare R2', s3: 'Custom S3 (MinIO / AWS / B2)' }[item.driver] ?? item.label;
  };

  const preset = status.providers.find(item => item.driver === driver)!;

  async function recheck() {
    if (pending) return;
    setPending(true);
    try {
      const state = await readStatus(AbortSignal.timeout(15_000));
      if (!state.setupRequired) {
        setAlreadySetUp(true);
      } else {
        setUncertain(false);
        setError('实例尚未初始化。请核对配置，确认没有其他请求正在处理后再提交。');
      }
    } catch {
      setError('仍无法读取实例状态。请检查服务连接后再次核对，当前配置会保留。');
    } finally {
      setPending(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || uncertain) return;
    const form = new FormData(event.currentTarget);
    const value = (name: string) => String(form.get(name) || '').trim();
    const token = value('setupToken');
    if (!token) { setError('请粘贴启动日志中的 Setup Token。'); return; }
    if (!canSendAccessKey(token) || !canSendAccessKey(value('adminToken'))) {
      setError('密钥含有浏览器无法发送的字符，请检查后重新输入。');
      return;
    }
    setPending(true);
    setError('');
    try {
      const response = await fetch(API + '/setup/complete', {
        method: 'POST',
        signal: AbortSignal.timeout(60_000),
        headers: { 'Content-Type': 'application/json', 'X-Setup-Token': token },
        body: JSON.stringify({
          adminOrigin: window.location.origin,
          releaseRootDomain: value('root') || null,
          adminToken: value('adminToken') || undefined,
          authGatePassword: value('passcode') || undefined,
          database: db === 'mysql' ? {
            type: db, host: value('host'), port: Number(value('port')),
            username: value('user'), password: form.get('password'), name: value('database'),
          } : { type: db },
          storage: !preset.requiresCredentials ? { driver } : {
            driver, region: value('region'), bucket: value('bucket'), accessKeyId: value('keyId'),
            accessKeySecret: value('keySecret'), endpoint: value('endpoint') || null, publicBaseUrl: value('base'),
          },
        }),
      });
      const json = await response.json().catch(() => null);
      if (response.status >= 400 && response.status < 500 && ![408, 409].includes(response.status)) {
        setError(typeof json?.message === 'string' ? json.message : '初始化失败，请检查配置并重试。');
        return;
      }
      if (!response.ok || json?.code !== 0 || !json.data?.adminToken || !json.data?.releaseToken) {
        throw new Error('未收到有效的初始化结果');
      }
      setCompleted(json.data);
    } catch {
      setUncertain(true);
      setError('暂时无法确认初始化结果。请先核对实例状态，避免重复提交。');
    } finally {
      setPending(false);
    }
  }

  return <main className="mofu-shell flex min-h-svh items-center justify-center px-4 py-6 text-ink sm:py-14">
    <div className="w-full max-w-[880px]">
      <header className="mb-5 flex items-center justify-between px-1">
        <div className="flex items-center gap-2.5">
          <img src={import.meta.env.BASE_URL + 'favicon.svg'} alt="" className="h-10 w-10 object-contain" />
          <span className="text-[23px] font-bold tracking-[-.05em]">hachime<span className="text-ink-tertiary">.</span></span>
          <span className="ml-2 hidden border-l border-edge/15 pl-4 font-mono text-xs text-ink-secondary sm:block">{window.location.host}</span>
        </div>
        <div className="flex items-center gap-1"><LanguageToggle /><ThemeToggle variant="icon" /></div>
      </header>
      <div className="grid overflow-hidden rounded-[22px] border border-edge/10 bg-panel shadow-[var(--sheet-shadow)] md:grid-cols-[292px_minmax(0,1fr)]">
        <aside className="flex flex-col justify-between gap-5 border-b border-edge/10 bg-canvas p-6 sm:p-8 md:border-b-0 md:border-r">
          <div>
            <div className="mb-4 flex items-center gap-2 font-mono text-[11px] font-medium tracking-[.12em] text-ink-tertiary">
              <span className="h-1.5 w-1.5 rounded-full bg-success" />{completed || alreadySetUp ? '02 / 02' : '01 / 02'}
            </div>
            <h1 className="text-[25px] font-semibold leading-tight tracking-tight">{alreadySetUp ? '连接控制台' : completed ? '保存访问密钥' : '初始化发布网关'}</h1>
            <p className="mt-3 text-[13px] leading-[1.8] text-ink-secondary">
              {alreadySetUp ? '本次核对只读取了实例状态，没有再次提交配置。' : completed ? '实例已就绪。两枚密钥仅在本页展示一次，请分别存入密码管理器。' :
                '使用默认配置，只需一枚启动令牌就能在这台机器上发布静态站点。'}
            </p>
          </div>
          {!alreadySetUp && <div className="hidden space-y-3 text-[13px] md:block">
            <div className="flex items-center gap-2 text-ink-secondary"><Database size={15} />{db === 'sqlite' ? 'SQLite' : 'MySQL 8'}</div>
            <div className="flex items-center gap-2 text-ink-secondary"><HardDrive size={15} />{providerLabel(preset)}</div>
            <div className="border-t border-edge/10 pt-3 text-xs leading-5 text-ink-tertiary">{db === 'sqlite' ? '访问统计需配置 MySQL 8。' : '请提前导入 MySQL 表结构。'}</div>
          </div>}
        </aside>
        <div className="min-w-0 p-5 sm:p-8">
          {alreadySetUp ? <div className="space-y-4">
            <h2 role="status" className="text-lg font-semibold">实例已初始化，未收到密钥</h2>
            <p className="text-sm leading-6 text-ink-secondary">请使用已保存的管理员密钥登录。如果还没有密钥，请联系服务器管理员检查数据目录中的实例配置文件。请勿删除数据目录或重新初始化。</p>
            <button type="button" className="mofu-btn-primary h-11 w-full" onClick={onDone}>前往登录 <ArrowRight size={16} /></button>
          </div> : completed ? <SetupComplete result={completed} onDone={onDone} /> :
            <form onSubmit={submit}>
              <fieldset disabled={pending || uncertain} className="min-w-0 space-y-5">
                <label className="block">
                  <span className={labelClass}>一次性 Setup Token</span>
                  <span className="relative block">
                    <KeyRound className="absolute left-3.5 top-3.5 text-ink-tertiary" size={16} />
                    <input name="setupToken" type="password" placeholder="粘贴启动令牌" required autoComplete="off" className={inputClass + ' !pl-10'} />
                  </span>
                </label>
                <p className="!mt-2 flex items-center gap-1.5 text-xs leading-5 text-ink-secondary"><Terminal size={14} />查看启动终端或运行 <code>docker logs hachime</code></p>
                <div className="grid gap-4 sm:grid-cols-[2fr_3fr]">
                  <label><span className={labelClass}>数据库</span>
                    <select className={inputClass} value={db} onChange={e => setDb(e.target.value)}>
                      <option value="sqlite">SQLite</option><option value="mysql">MySQL 8</option>
                    </select>
                  </label>
                  <label className="min-w-0"><span className={labelClass}>文件存储</span>
                    <select className={inputClass} value={driver} onChange={e => setDriver(e.target.value)}>
                      {status.providers.map(item => <option key={item.driver} value={item.driver}>{providerLabel(item)}</option>)}
                    </select>
                  </label>
                </div>
                {db === 'mysql' && <div className="grid gap-3 sm:grid-cols-2">
                  <Field name="host" label="主机" initial="127.0.0.1" /><Field name="port" label="端口" type="number" initial="3306" />
                  <Field name="user" label="用户名" /><Field name="password" type="password" label="数据库密码" />
                  <Field name="database" label="数据库名" initial="hachime" />
                  <p className="self-end text-xs leading-5 text-ink-secondary">请先导入表结构。Docker Compose 中主机名通常为 mysql。</p>
                </div>}
                {preset.requiresCredentials && <div key={driver} className="grid gap-3 sm:grid-cols-2">
                  <Field name="region" label="区域" initial={driver === 'cloudflare-r2' ? 'auto' : ''} placeholder={preset.defaultRegionPlaceholder} />
                  <Field name="bucket" label="存储桶" />
                  <Field name="keyId" label="Access Key ID" />
                  <Field name="keySecret" label="Access Key Secret" type="password" />
                  <div className="sm:col-span-2"><Field name="endpoint" label={driver === 'cloudflare-r2' ? 'Endpoint' : 'Endpoint（可选）'} type="url" placeholder={preset.defaultEndpointTemplate} optional={driver !== 'cloudflare-r2'} /></div>
                  <div className="sm:col-span-2"><Field name="base" type="url" label="公开访问地址" placeholder="https://cdn.example.com" /></div>
                </div>}
                <div>
                  <Field name="root" label="站点根域名（可选）" placeholder="example.com" initial={status.releaseRootDomain || ''} optional />
                  <p className="mt-2 text-xs leading-5 text-ink-secondary">{['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) && location.protocol === 'http:'
                    ? '留空即可通过项目子域名在本机预览，无需配置 DNS。' : '留空后，可在项目设置中绑定自定义域名。'}</p>
                </div>
                <details className="group border-t border-edge/10 pt-4" open={advanced} onToggle={event => setAdvanced(event.currentTarget.open)}>
                  <summary className="flex cursor-pointer list-none items-center justify-between text-[13px] font-medium text-ink-secondary">管理员密钥与站点口令<ChevronDown size={15} className="group-open:rotate-180" /></summary>
                  <div className="mt-4 grid gap-3">
                    <Field name="adminToken" type="password" label="自定义管理员密钥" placeholder="留空自动生成，或输入至少 10 个字符" optional />
                    <Field name="passcode" type="password" label="受保护站点共享口令" placeholder="留空关闭口令门禁" optional />
                  </div>
                </details>
              </fieldset>
              {error && <p role="alert" className="mt-4 text-sm leading-6 text-danger-text">{formError(error)}</p>}
              {uncertain
                ? <button type="button" disabled={pending} className="mofu-btn-primary mt-5 h-11 w-full" onClick={() => void recheck()}>{pending ? '正在核对…' : '核对初始化状态'}</button>
                : <button type="submit" disabled={pending} className="mofu-btn-primary mt-5 h-11 w-full">{pending ? <><Loader2 size={16} className="animate-spin" />正在初始化…</> : <>初始化并生成密钥 <ArrowRight size={16} /></>}</button>}
            </form>}
        </div>
      </div>
    </div>
  </main>;
}

function SetupComplete({ result, onDone }: { result: Credentials; onDone: () => void }) {
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (saved) return;
    function protectKeys(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener('beforeunload', protectKeys);
    return () => window.removeEventListener('beforeunload', protectKeys);
  }, [saved]);

  return <div className="space-y-5">
    <CopyValue label="管理员密钥" value={result.adminToken} secret />
    <CopyValue label="发布密钥" value={result.releaseToken} secret />
    <div className="border-t border-edge/10 pt-5">
      <CopyValue label="CLI 登录命令（可选）" value={'hachime login --api ' + result.adminOrigin + '/api/v1'} />
      <p className="mt-2 text-xs leading-5 text-ink-secondary">也可直接在控制台上传目录。发布需要发布密钥，管理项目和回滚需要管理员密钥。</p>
    </div>
    <label className="flex cursor-pointer items-center gap-2 text-[13px] text-ink-secondary">
      <input type="checkbox" checked={saved} className="h-4 w-4 accent-ink" onChange={e => setSaved(e.target.checked)} />我已保存两枚密钥
    </label>
    {error && <p role="alert" className="text-sm text-danger-text">无法保存当前会话，请允许浏览器使用会话存储后重试。</p>}
    <button type="button" disabled={!saved} className="mofu-btn-primary h-11 w-full" onClick={() => {
      if (saveAdminToken(result.adminToken)) onDone(); else setError(true);
    }}><Check size={16} />进入控制台</button>
  </div>;
}
