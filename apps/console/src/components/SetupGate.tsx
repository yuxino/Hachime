import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { saveAdminToken } from '../utils/admin-session';

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || '/api/v1';

type StorageDriverKind = 'local' | 'aliyun-oss' | 'tencent-cos' | 'cloudflare-r2' | 's3';
type DatabaseDriverKind = 'sqlite' | 'mysql';

type StorageProviderPreset = {
  driver: StorageDriverKind;
  label: string;
  summary: string;
  requiresCredentials: boolean;
  defaultRegionPlaceholder: string;
  defaultEndpointTemplate: string;
};

type SetupStatusPayload = {
  initialized: boolean;
  setupRequired: boolean;
  providers?: StorageProviderPreset[];
};

type SetupCompletePayload = {
  initialized: boolean;
  adminToken: string;
  releaseToken: string;
  adminOrigin: string;
  releaseRootDomain: string | null;
  databaseType: DatabaseDriverKind;
  storageDriver: StorageDriverKind;
  publicBaseUrl: string;
};

const FALLBACK_PROVIDERS: StorageProviderPreset[] = [
  {
    driver: 'local',
    label: '本地磁盘（零配置）',
    summary: '直接保存在服务器数据目录，无需云账号',
    requiresCredentials: false,
    defaultRegionPlaceholder: 'local',
    defaultEndpointTemplate: '',
  },
  {
    driver: 'aliyun-oss',
    label: '阿里云 OSS',
    summary: '适合国内备案与阿里云 CDN 加速',
    requiresCredentials: true,
    defaultRegionPlaceholder: 'oss-cn-shenzhen',
    defaultEndpointTemplate: 'https://{region}.aliyuncs.com',
  },
  {
    driver: 'tencent-cos',
    label: '腾讯云 COS',
    summary: 'S3 兼容协议直传，适合腾讯云生态与 EdgeOne',
    requiresCredentials: true,
    defaultRegionPlaceholder: 'ap-guangzhou',
    defaultEndpointTemplate: 'https://cos.{region}.myqcloud.com',
  },
  {
    driver: 'cloudflare-r2',
    label: 'Cloudflare R2',
    summary: '零出口流量费，适合全球与出海项目',
    requiresCredentials: true,
    defaultRegionPlaceholder: 'auto',
    defaultEndpointTemplate: 'https://<account-id>.r2.cloudflarestorage.com',
  },
  {
    driver: 's3',
    label: '自定义 S3（MinIO / AWS / B2）',
    summary: '标准 S3 对象存储，完全自托管',
    requiresCredentials: true,
    defaultRegionPlaceholder: 'us-east-1',
    defaultEndpointTemplate: 'https://s3.example.com',
  },
];

export default function SetupGate({ children }: { children: ReactNode }) {
  const [checking, setChecking] = useState(true);
  const [setupRequired, setSetupRequired] = useState(false);
  const [providers, setProviders] = useState<StorageProviderPreset[]>(FALLBACK_PROVIDERS);

  const [setupToken, setSetupToken] = useState('');
  const [dbType, setDbType] = useState<DatabaseDriverKind>('sqlite');
  const [dbHost, setDbHost] = useState('127.0.0.1');
  const [dbPort, setDbPort] = useState('3306');
  const [dbUser, setDbUser] = useState('root');
  const [dbPassword, setDbPassword] = useState('');
  const [dbName, setDbName] = useState('hachime');

  const [driver, setDriver] = useState<StorageDriverKind>('local');
  const [region, setRegion] = useState('');
  const [bucket, setBucket] = useState('');
  const [accessKeyId, setAccessKeyId] = useState('');
  const [accessKeySecret, setAccessKeySecret] = useState('');
  const [endpoint, setEndpoint] = useState('');
  const [publicBaseUrl, setPublicBaseUrl] = useState('');

  const [releaseRootDomain, setReleaseRootDomain] = useState('');
  const [adminTokenInput, setAdminTokenInput] = useState('');
  const [authGatePassword, setAuthGatePassword] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [completed, setCompleted] = useState<SetupCompletePayload | null>(null);

  useEffect(() => {
    let active = true;
    fetch(`${API_BASE_URL}/setup/status`, { cache: 'no-store' })
      .then(async (res) => {
        if (!res.ok) return null;
        const json = (await res.json().catch(() => null)) as {
          code?: number;
          data?: SetupStatusPayload;
        } | null;
        return json?.code === 0 ? json.data ?? null : null;
      })
      .then((data) => {
        if (!active) return;
        if (data?.setupRequired) {
          setSetupRequired(true);
          if (Array.isArray(data.providers) && data.providers.length > 0) {
            setProviders(data.providers);
          }
        }
      })
      .catch(() => {
        // Older backend without setup endpoint: continue directly to normal auth gate
      })
      .finally(() => {
        if (active) setChecking(false);
      });
    return () => {
      active = false;
    };
  }, []);

  if (checking) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-canvas text-xs text-ink-tertiary">
        正在检查实例状态...
      </div>
    );
  }

  if (!setupRequired) {
    return <>{children}</>;
  }

  const activePreset = providers.find((item) => item.driver === driver) || FALLBACK_PROVIDERS[0];

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    if (!setupToken.trim()) {
      setError('请填写服务启动日志中打印的一次性 Setup Token');
      return;
    }

    setSubmitting(true);
    try {
      const response = await fetch(`${API_BASE_URL}/setup/complete`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Setup-Token': setupToken.trim(),
        },
        body: JSON.stringify({
          adminOrigin: window.location.origin,
          releaseRootDomain: releaseRootDomain.trim() || null,
          adminToken: adminTokenInput.trim() || undefined,
          authGatePassword: authGatePassword.trim() || undefined,
          database:
            dbType === 'mysql'
              ? {
                  type: 'mysql',
                  host: dbHost.trim(),
                  port: Number(dbPort || 3306),
                  username: dbUser.trim(),
                  password: dbPassword,
                  name: dbName.trim(),
                }
              : { type: 'sqlite' },
          storage:
            driver === 'local'
              ? { driver: 'local' }
              : {
                  driver,
                  region: region.trim(),
                  bucket: bucket.trim(),
                  accessKeyId: accessKeyId.trim(),
                  accessKeySecret: accessKeySecret.trim(),
                  endpoint: endpoint.trim() || null,
                  publicBaseUrl: publicBaseUrl.trim(),
                },
        }),
      });

      const payload = (await response.json().catch(() => null)) as {
        code?: number;
        message?: string;
        data?: SetupCompletePayload;
      } | null;

      if (!response.ok || !payload || payload.code !== 0 || !payload.data) {
        throw new Error(payload?.message || `初始化失败 (${response.status})`);
      }

      setCompleted(payload.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : '初始化失败');
    } finally {
      setSubmitting(false);
    }
  };

  if (completed) {
    const cliCmd = `hachime login --api ${completed.adminOrigin}/api/v1 --release-token ${completed.releaseToken} --admin-token ${completed.adminToken}`;
    return (
      <div className="min-h-screen bg-canvas px-4 py-12 text-ink">
        <div className="mx-auto max-w-xl rounded-2xl border border-edge/15 bg-panel p-8">
          <p className="font-mono text-[11px] uppercase tracking-widest text-ink-tertiary">
            Setup Complete
          </p>
          <h1 className="mt-2 text-2xl font-semibold tracking-tight">实例初始化完成</h1>
          <p className="mt-2 text-sm text-ink-secondary">
            请立即保存以下两个令牌（关闭本页后不再明文展示）。当前数据库为{' '}
            <code className="font-mono text-ink">{completed.databaseType}</code>，存储驱动为{' '}
            <code className="font-mono text-ink">{completed.storageDriver}</code>。
          </p>

          <div className="mt-6 space-y-4">
            <div className="rounded-xl border border-edge/15 bg-canvas p-3.5">
              <div className="text-xs font-medium text-ink-secondary">MOFU_ADMIN_TOKEN（控制台与管理命令）</div>
              <pre className="mt-1.5 overflow-x-auto font-mono text-xs text-ink">{completed.adminToken}</pre>
            </div>
            <div className="rounded-xl border border-edge/15 bg-canvas p-3.5">
              <div className="text-xs font-medium text-ink-secondary">MOFU_RELEASE_TOKEN（CI 与 CLI 发布）</div>
              <pre className="mt-1.5 overflow-x-auto font-mono text-xs text-ink">{completed.releaseToken}</pre>
            </div>
            <div className="rounded-xl border border-edge/15 bg-canvas p-3.5">
              <div className="text-xs font-medium text-ink-secondary">本机 CLI 一键登录命令</div>
              <pre className="mt-1.5 overflow-x-auto font-mono text-xs text-ink">{cliCmd}</pre>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              saveAdminToken(completed.adminToken);
              setSetupRequired(false);
            }}
            className="mt-6 w-full rounded-xl bg-ink px-4 py-2.5 text-sm font-medium text-panel transition hover:bg-ink/90"
          >
            进入控制台
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-canvas px-4 py-10 text-ink">
      <div className="mx-auto max-w-2xl rounded-2xl border border-edge/15 bg-panel p-8">
        <p className="font-mono text-[11px] uppercase tracking-widest text-ink-tertiary">
          First-Time Setup
        </p>
        <h1 className="mt-1.5 text-2xl font-semibold tracking-tight">初始化你的 Hachime 发布网关</h1>
        <p className="mt-2 text-sm text-ink-secondary">
          支持 SQLite 零配置启动，自由选择本地存储或阿里云 OSS / 腾讯云 COS / Cloudflare R2 / S3。
        </p>

        <form onSubmit={handleSubmit} className="mt-6 space-y-6">
          <div>
            <label className="block text-xs font-medium text-ink-secondary">
              一次性 Setup Token（从容器 / 终端启动日志复制）
            </label>
            <input
              type="password"
              value={setupToken}
              onChange={(e) => setSetupToken(e.target.value)}
              placeholder="粘贴启动日志中的 Setup Token"
              className="mt-1.5 w-full rounded-xl border border-edge/20 bg-canvas px-3.5 py-2.5 font-mono text-sm text-ink outline-none focus:border-ink"
              required
            />
          </div>

          <div>
            <div className="text-xs font-medium text-ink-secondary">1. 选择数据库</div>
            <div className="mt-2 grid grid-cols-2 gap-2.5">
              {([
                { id: 'sqlite', title: 'SQLite（推荐）', desc: '单文件零配置，极低内存占用' },
                { id: 'mysql', title: '外部 MySQL 8', desc: '适合已有数据库与分析模块' },
              ] as const).map((item) => (
                <button
                  type="button"
                  key={item.id}
                  onClick={() => setDbType(item.id)}
                  className={`rounded-xl border p-3 text-left transition ${
                    dbType === item.id
                      ? 'border-ink bg-ink text-panel'
                      : 'border-edge/15 bg-canvas text-ink hover:border-edge/35'
                  }`}
                >
                  <div className="text-sm font-medium">{item.title}</div>
                  <div className={`mt-0.5 text-xs ${dbType === item.id ? 'text-panel/75' : 'text-ink-tertiary'}`}>
                    {item.desc}
                  </div>
                </button>
              ))}
            </div>
            {dbType === 'mysql' ? (
              <div className="mt-3 grid grid-cols-2 gap-2.5">
                <input
                  value={dbHost}
                  onChange={(e) => setDbHost(e.target.value)}
                  placeholder="DB Host (127.0.0.1)"
                  className="rounded-lg border border-edge/20 bg-canvas px-3 py-2 text-xs"
                  required
                />
                <input
                  value={dbPort}
                  onChange={(e) => setDbPort(e.target.value)}
                  placeholder="Port (3306)"
                  className="rounded-lg border border-edge/20 bg-canvas px-3 py-2 text-xs"
                  required
                />
                <input
                  value={dbUser}
                  onChange={(e) => setDbUser(e.target.value)}
                  placeholder="用户名"
                  className="rounded-lg border border-edge/20 bg-canvas px-3 py-2 text-xs"
                  required
                />
                <input
                  type="password"
                  value={dbPassword}
                  onChange={(e) => setDbPassword(e.target.value)}
                  placeholder="密码"
                  className="rounded-lg border border-edge/20 bg-canvas px-3 py-2 text-xs"
                  required
                />
                <input
                  value={dbName}
                  onChange={(e) => setDbName(e.target.value)}
                  placeholder="数据库名 (hachime)"
                  className="col-span-2 rounded-lg border border-edge/20 bg-canvas px-3 py-2 text-xs"
                  required
                />
              </div>
            ) : null}
          </div>

          <div>
            <div className="text-xs font-medium text-ink-secondary">2. 选择构建产物存储</div>
            <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
              {providers.map((preset) => (
                <button
                  type="button"
                  key={preset.driver}
                  onClick={() => setDriver(preset.driver)}
                  className={`rounded-xl border p-3 text-left transition ${
                    driver === preset.driver
                      ? 'border-ink bg-ink text-panel'
                      : 'border-edge/15 bg-canvas text-ink hover:border-edge/35'
                  }`}
                >
                  <div className="text-sm font-medium">{preset.label}</div>
                  <div
                    className={`mt-0.5 text-xs ${
                      driver === preset.driver ? 'text-panel/75' : 'text-ink-tertiary'
                    }`}
                  >
                    {preset.summary}
                  </div>
                </button>
              ))}
            </div>

            {activePreset.requiresCredentials ? (
              <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <input
                  value={region}
                  onChange={(e) => setRegion(e.target.value)}
                  placeholder={`Region (如 ${activePreset.defaultRegionPlaceholder})`}
                  className="rounded-lg border border-edge/20 bg-canvas px-3 py-2 text-xs"
                  required
                />
                <input
                  value={bucket}
                  onChange={(e) => setBucket(e.target.value)}
                  placeholder="Bucket 名称"
                  className="rounded-lg border border-edge/20 bg-canvas px-3 py-2 text-xs"
                  required
                />
                <input
                  value={accessKeyId}
                  onChange={(e) => setAccessKeyId(e.target.value)}
                  placeholder="AccessKey ID / SecretId"
                  className="rounded-lg border border-edge/20 bg-canvas px-3 py-2 font-mono text-xs"
                  required
                />
                <input
                  type="password"
                  value={accessKeySecret}
                  onChange={(e) => setAccessKeySecret(e.target.value)}
                  placeholder="AccessKey Secret / SecretKey"
                  className="rounded-lg border border-edge/20 bg-canvas px-3 py-2 font-mono text-xs"
                  required
                />
                <input
                  value={endpoint}
                  onChange={(e) => setEndpoint(e.target.value)}
                  placeholder={`Endpoint 可选 (${activePreset.defaultEndpointTemplate || '默认'})`}
                  className="rounded-lg border border-edge/20 bg-canvas px-3 py-2 font-mono text-xs"
                />
                <input
                  value={publicBaseUrl}
                  onChange={(e) => setPublicBaseUrl(e.target.value)}
                  placeholder="公网访问/CDN 基础地址 (https://cdn.example.com)"
                  className="rounded-lg border border-edge/20 bg-canvas px-3 py-2 font-mono text-xs"
                  required
                />
              </div>
            ) : null}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-ink-secondary">
                泛域名根域（可选，如 example.com）
              </label>
              <input
                value={releaseRootDomain}
                onChange={(e) => setReleaseRootDomain(e.target.value)}
                placeholder="example.com"
                className="mt-1.5 w-full rounded-lg border border-edge/20 bg-canvas px-3 py-2 font-mono text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-ink-secondary">
                自定义管理员令牌（留空自动生成）
              </label>
              <input
                type="password"
                value={adminTokenInput}
                onChange={(e) => setAdminTokenInput(e.target.value)}
                placeholder="至少 10 个字符"
                className="mt-1.5 w-full rounded-lg border border-edge/20 bg-canvas px-3 py-2 font-mono text-xs"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-ink-secondary">
                站点口令门禁密码（可选，留空默认关闭）
              </label>
              <input
                type="password"
                value={authGatePassword}
                onChange={(e) => setAuthGatePassword(e.target.value)}
                placeholder="启用后可在后台一键将任意站点设为口令访问"
                className="mt-1.5 w-full rounded-lg border border-edge/20 bg-canvas px-3 py-2 text-xs"
              />
            </div>
          </div>

          {error ? (
            <div
              role="alert"
              className="rounded-xl border border-danger/30 bg-danger/5 px-3.5 py-2.5 text-xs text-danger-text"
            >
              {error}
            </div>
          ) : null}

          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-xl bg-ink px-4 py-2.5 text-sm font-medium text-panel transition hover:bg-ink/90 disabled:opacity-50"
          >
            {submitting ? '正在初始化...' : '完成初始化并启动'}
          </button>
        </form>
      </div>
    </div>
  );
}
