import { useEffect, useId, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Eye, Loader2, LockKeyhole, Upload } from 'lucide-react';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { useLocale, type ConsoleLocale } from '../../i18n/locale';
import { ApiError, request } from '../../utils/api';
import { gateCopy } from './data/gate-copy';
import {
  accents, buttonColor, defaultBrand, invalidCopy, parseGateSettings, readLogo, validAccent,
  type GateBrand, type GateSettings,
} from './gate-brand';

type Props = { project: string; onDirtyChange: (dirty: boolean) => void };

function Preview({ brand, language, sso }: { brand: GateBrand; language: ConsoleLocale; sso: boolean }) {
  const copy = gateCopy[language];
  const title = language === 'en' ? brand.titleEn : brand.title;
  const subtitle = language === 'en' ? brand.subtitleEn : brand.subtitle;
  const accent = validAccent(brand.accent) ? brand.accent : accents[brand.theme];
  const split = brand.layout === 'split';
  const cat = brand.theme === 'cat';
  const tint = cat ? '#f5f4fe' : '#f6f7f8';
  return <figure aria-label="本地预览" className="min-w-0 overflow-hidden rounded-2xl border border-edge/15">
    <figcaption className="flex flex-wrap items-center justify-between gap-2 border-b border-edge/15 bg-panel px-4 py-3 text-xs">
      <strong>本地预览</strong><span className="text-ink-secondary">仅展示外观，不接收凭据。</span>
    </figcaption>
    <div lang={language} style={{ background: tint }} className="grid min-h-[20rem] place-items-center px-3 py-8 text-left text-sm text-[#202124] sm:px-5">
      <div className="grid w-full min-w-0 overflow-hidden rounded-[20px] border border-black/10 bg-white shadow-sm"
        style={{ maxWidth: split ? 800 : 424, gridTemplateColumns: split ? 'repeat(auto-fit,minmax(min(100%,11rem),1fr))' : 'minmax(0,1fr)' }}>
        <div className={`min-w-0 px-5 pt-6 ${split ? 'pb-6' : ''}`} style={{ background: split ? (cat ? '#eeebff' : '#f9f9fa') : undefined }}>
          {brand.logo ? <img src={brand.logo} className="h-12 w-12 object-contain" alt="自定义图标" /> :
            cat ? <img src={import.meta.env.BASE_URL + 'favicon.svg'} className="h-12 w-12" alt="" /> :
            <span className="grid h-12 w-12 place-items-center rounded-2xl bg-[#f3f4f6]"><LockKeyhole size={22} aria-hidden="true" /></span>}
          <h3 className="mt-4 break-words text-xl font-semibold">{title.trim() || copy.title}</h3>
          <p className="mt-2 break-words text-sm leading-6 text-[#60636b]">{subtitle.trim() || (sso ? copy.ssoHint : copy.subtitle)}</p>
        </div>
        <div className="flex min-w-0 flex-col justify-center gap-4 p-5">
          {!sso && <div><span className="text-xs font-medium">{copy.passcode}</span>
            <div aria-hidden="true" className="mt-2 flex h-11 items-center justify-end rounded-xl border border-black/20 px-3 text-[#60636b]"><Eye size={17} /></div>
          </div>}
          <div className="flex min-h-11 items-center justify-center gap-2 rounded-xl border border-black/10 px-3 py-2 text-center font-medium"
            style={{ backgroundColor: accent, color: buttonColor(accent) }}>
            {sso ? copy.signIn : copy.next} <ArrowRight size={16} aria-hidden="true" className="shrink-0" />
          </div>
        </div>
      </div>
    </div>
  </figure>;
}

function failure(error: unknown, saving = false) {
  if (error instanceof ApiError) {
    if (error.status === 403 || error.status === 401) return '需要管理员权限，请重新登录。';
    if (error.status === 404) return '未找到项目或服务端尚不支持门禁外观。';
    if (error.status === 400 || error.status === 413) return '请检查门禁文案、主题色和 PNG 图标后再保存。';
  }
  return saving ? '无法保存门禁外观，草稿已保留。请稍后重试。' : '门禁外观暂时无法加载，请重试。';
}

export default function GateBrandPanel(props: Props) {
  return <Editor key={props.project} {...props} />;
}

function Editor({ project, onDirtyChange }: Props) {
  const locale = useLocale();
  const client = useQueryClient();
  const queryKey = ['gate-brand', project];
  const endpoint = '/releases/projects/' + encodeURIComponent(project) + '/gate-brand';
  const query = useQuery({
    queryKey, retry: false, gcTime: 0, refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => parseGateSettings(await request<GateSettings>(endpoint, { signal, redirect: 'error' })),
  });
  // undefined follows the current response. null explicitly restores server defaults.
  const [draft, setDraft] = useState<GateBrand | null>();
  const [language, setLanguage] = useState<ConsoleLocale | null>(null);
  const [step, setStep] = useState<'sso' | 'passcode'>('sso');
  const [logoError, setLogoError] = useState(false);
  const [reading, setReading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState<unknown>();
  const [uncertain, setUncertain] = useState(false);
  const requestRef = useRef<AbortController | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const copyHint = useId();
  const current = draft === undefined ? query.data?.brand : draft;
  const brand = current ?? defaultBrand;
  const dirty = draft !== undefined && JSON.stringify(draft) !== JSON.stringify(query.data?.brand);
  const busy = saving || reading;
  const validColor = validAccent(brand.accent);
  const activeLanguage = language ?? locale;
  const english = activeLanguage === 'en';
  const titleKey = english ? 'titleEn' : 'title';
  const subtitleKey = english ? 'subtitleEn' : 'subtitle';
  const invalidZh = invalidCopy(brand.title, 48) || invalidCopy(brand.subtitle, 140);
  const invalidEn = invalidCopy(brand.titleEn, 48) || invalidCopy(brand.subtitleEn, 140);
  const blocked = !dirty || busy || uncertain || !validColor || invalidZh || invalidEn || query.isFetching || !!query.error;
  const sso = query.data?.sso === 'required';

  useEffect(() => () => requestRef.current?.abort(), []);
  useEffect(() => {
    onDirtyChange(dirty);
    return () => onDirtyChange(false);
  }, [dirty, onDirtyChange]);

  function stage(next: GateBrand | null | undefined) {
    setDraft(next);
    setLogoError(false);
    setSaved(false);
    setSaveError(undefined);
  }

  async function chooseLogo(file?: File) {
    if (!file) return;
    setReading(true);
    setLogoError(false);
    setSaved(false);
    try { stage({ ...brand, logo: await readLogo(file) }); }
    catch { setLogoError(true); }
    finally { setReading(false); }
  }

  async function save() {
    if (blocked || requestRef.current || draft === undefined) return;
    const controller = new AbortController();
    requestRef.current = controller;
    setSaving(true);
    setSaveError(undefined);
    setSaved(false);
    try {
      const response = await request<GateSettings>(endpoint, {
        method: 'PUT', body: JSON.stringify({ brand: draft }), signal: controller.signal, redirect: 'error',
      });
      const result = parseGateSettings(response);
      if ((draft === null) !== (result.brand === null)) throw new Error();
      await client.cancelQueries({ queryKey });
      if (controller.signal.aborted) return;
      client.setQueryData(queryKey, { ...result, sso: result.sso ?? query.data?.sso });
      stage(undefined);
      setSaved(true);
    } catch (error) {
      if (controller.signal.aborted) return;
      if (!(error instanceof ApiError) || error.outcomeUnknown) setUncertain(true);
      else setSaveError(error);
    } finally {
      requestRef.current = null;
      setSaving(false);
    }
  }

  const reload = <button type="button" disabled={query.isFetching || busy} className="mofu-btn-ghost min-h-10 px-3" onClick={async () => {
    const result = await query.refetch();
    if (result.isSuccess) setUncertain(false);
  }}>{uncertain ? '重新读取外观' : '重试'}</button>;

  return <section className="min-w-0 space-y-5">
    <header>
      <h2 className="text-xl font-semibold">门禁外观</h2>
      <p className="mt-2 text-sm leading-6 text-ink-secondary">仅修改访客看到的验证页面。访问方式请在“访问与运行”中设置。</p>
      {sso && <p className="mt-2 text-sm leading-6 text-ink-secondary">组织登录由服务器管理。启用口令时，访客还需验证口令。</p>}
    </header>
    {query.isPending && <p role="status" className="text-sm text-ink-secondary">正在加载门禁外观…</p>}
    {(query.error || uncertain) && <div className="flex flex-wrap items-center gap-2 text-sm">
      <p role="alert" className="text-danger-text">{uncertain ? '保存结果尚未确认。请重新读取外观，核对后再决定是否保存。' : failure(query.error)}</p>{reload}
    </div>}
    {query.data && <form onSubmit={event => { event.preventDefault(); void save(); }} className="min-w-0 space-y-6">
      <div className="grid min-w-0 items-start gap-6 lg:grid-cols-[minmax(18rem,0.9fr)_minmax(0,1.1fr)]">
        <fieldset disabled={busy} className="min-w-0 space-y-5 text-sm">
          <div className="flex flex-wrap gap-x-5 gap-y-4">
            <div className="space-y-2"><p className="font-medium">主题</p>
              <SegmentedControl<GateBrand['theme']> aria-label="门禁主题" value={brand.theme}
                items={[{ value: 'plain', label: '简洁' }, { value: 'cat', label: '小猫' }]}
                onChange={theme => stage({ ...brand, theme, accent: brand.accent === accents[brand.theme] ? accents[theme] : brand.accent })} />
            </div>
            <div className="space-y-2"><p className="font-medium">布局</p>
              <SegmentedControl<GateBrand['layout']> aria-label="门禁布局" value={brand.layout}
                items={[{ value: 'card', label: '卡片' }, { value: 'split', label: '分栏' }]}
                onChange={layout => stage({ ...brand, layout })} />
            </div>
          </div>
          <div>
            <p className="font-medium">主题色</p>
            <div className="mt-2 flex items-center gap-2">
              <input type="color" aria-label="选择主题色" value={validColor ? brand.accent : accents[brand.theme]}
                className="h-11 w-12 cursor-pointer rounded-lg border border-edge/20 bg-panel p-1"
                onChange={event => stage({ ...brand, accent: event.target.value })} />
              <input className="mofu-field max-w-44 font-mono" aria-label="主题色" aria-invalid={!validColor}
                spellCheck={false} value={brand.accent} onChange={event => stage({ ...brand, accent: event.target.value })} />
            </div>
            {!validColor && <p role="alert" className="mt-2 text-xs text-danger-text">请输入六位十六进制颜色，例如 #202124。</p>}
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <input type="file" accept="image/png" hidden ref={picker} aria-label="上传 PNG 图标" onChange={event => {
                void chooseLogo(event.target.files?.[0]);
                event.target.value = '';
              }} />
              <button type="button" className="mofu-btn-ghost min-h-11 px-3" onClick={() => picker.current?.click()}>
                <Upload size={15} aria-hidden="true" />{brand.logo ? '更换图标' : '上传图标'}
              </button>
              {brand.logo && <button type="button" className="mofu-btn-ghost min-h-11 px-3" onClick={() => stage({ ...brand, logo: '' })}>移除图标</button>}
            </div>
            <p className="mt-2 text-xs leading-5 text-ink-secondary">静态 PNG，最大 32 KiB，宽高各不超过 512 像素。</p>
            {logoError && <p role="alert" className="mt-1 text-xs text-danger-text">无法使用此图标，请检查 PNG 格式、大小和尺寸。</p>}
          </div>
          <div className="space-y-3 border-t border-edge/15 pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2"><p className="font-medium">页面文案</p>
              <SegmentedControl<ConsoleLocale> aria-label="文案与预览语言" value={activeLanguage} onChange={setLanguage}
                items={[{ value: 'zh-CN', label: '中文' }, { value: 'en', label: 'English' }]} />
            </div>
            <label className="block">
              <span className="flex items-center justify-between gap-1"><span>{english ? '英文标题' : '中文标题'}</span>
                <small aria-hidden="true" className="tabular-nums text-ink-secondary">{Array.from(brand[titleKey]).length}/48</small></span>
              <input className="mofu-field mt-2" lang={activeLanguage} aria-describedby={copyHint} aria-invalid={invalidCopy(brand[titleKey], 48)}
                placeholder={gateCopy[activeLanguage].title} value={brand[titleKey]} onChange={event => stage({ ...brand, [titleKey]: event.target.value })} />
            </label>
            <label className="block">
              <span className="flex items-center justify-between gap-1"><span>{english ? '英文说明' : '中文说明'}</span>
                <small aria-hidden="true" className="tabular-nums text-ink-secondary">{Array.from(brand[subtitleKey]).length}/140</small></span>
              <textarea className="mofu-field mt-2" lang={activeLanguage} rows={3} aria-describedby={copyHint} aria-invalid={invalidCopy(brand[subtitleKey], 140)}
                placeholder={sso && step === 'sso' ? gateCopy[activeLanguage].ssoHint : gateCopy[activeLanguage].subtitle}
                value={brand[subtitleKey]} onChange={event => stage({ ...brand, [subtitleKey]: event.target.value })} />
            </label>
            <p id={copyHint} className="text-xs leading-5 text-ink-secondary">留空时使用对应语言的默认文案。</p>
            {(invalidZh || invalidEn) && <p role="alert" className="text-xs leading-5 text-danger-text">
              {invalidZh ? '请检查中文文案。' : '请检查英文文案。'}标题限 48 字，说明限 140 字，仅支持单行纯文本。
            </p>}
          </div>
        </fieldset>
        <div className="min-w-0 space-y-3 lg:sticky lg:top-5">
          {sso && <SegmentedControl<'sso' | 'passcode'> aria-label="预览步骤" value={step}
            items={[{ value: 'sso', label: '组织登录' }, { value: 'passcode', label: '访问口令' }]} onChange={setStep} />}
          <Preview brand={brand} language={activeLanguage} sso={sso && step === 'sso'} />
        </div>
      </div>
      {saveError != null && <p role="alert" className="text-sm text-danger-text">{failure(saveError, true)}</p>}
      <footer className="mofu-save-bar flex-wrap">
        <p role="status" className="min-w-28 flex-1 text-xs leading-5 text-ink-secondary">{dirty
          ? draft === null ? '保存后恢复默认外观。' : '有未保存的修改'
          : saved ? '门禁外观已保存。' : current ? '已与当前设置同步' : '正在使用默认外观。'}</p>
        <button type="button" className="mofu-btn-ghost" disabled={busy || current === null} onClick={() => stage(null)}>恢复默认</button>
        <button type="button" className="mofu-btn-ghost" disabled={busy || !dirty} onClick={() => stage(undefined)}>取消</button>
        <button type="submit" className="mofu-btn-primary" disabled={blocked}>
          {saving && <Loader2 size={16} className="animate-spin" aria-hidden="true" />}保存外观
        </button>
      </footer>
    </form>}
  </section>;
}
