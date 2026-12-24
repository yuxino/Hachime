import { format } from 'node:util';

const MAX_CONTENT_CHARS = 20 * 1024;
const DEFAULT_DEBOUNCE_MS = 750;
const REPOSITORY_PATTERN = /^[a-z0-9_.-]{1,100}\/([a-z0-9_.-]{1,100})$/i;
const RUN_ID_PATTERN = /^\d{1,32}$/;
const SECRET_NAME_PATTERN = /(TOKEN|SECRET|PASSWORD|ACCESS_KEY|PRIVATE_KEY)/i;

type ConsoleTarget = Pick<Console, 'log' | 'warn' | 'error'>;

type LiveLogReporterOptions = {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  consoleTarget?: ConsoleTarget;
  debounceMs?: number;
};

export function createLiveLogReporter(options: LiveLogReporterOptions = {}) {
  const env = options.env || process.env;
  const fetchImpl = options.fetchImpl || fetch;
  const consoleTarget = options.consoleTarget || console;
  const debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  const repository = env.GITHUB_REPOSITORY?.trim() || '';
  const workflowRunId = env.GITHUB_RUN_ID?.trim() || '';
  const streamId = `${env.GITHUB_RUN_ATTEMPT?.trim() || '1'}:${env.GITHUB_JOB?.trim() || 'job'}`;
  const releaseToken = env.HACHIME_RELEASE_TOKEN?.trim() || env.MOFU_RELEASE_TOKEN?.trim() || '';
  const apiBaseUrl = (
    env.HACHIME_API_URL?.trim() ||
    env.HACHIME_API_BASE_URL?.trim() ||
    env.MOFU_API_URL?.trim() ||
    env.MOFU_API_BASE_URL?.trim() ||
    env.RELEASE_API_BASE_URL?.trim() ||
    ''
  ).replace(/\/$/, '');
  const enabled = Boolean(
    env.GITLAB_CI !== 'true' &&
    REPOSITORY_PATTERN.test(repository) &&
    RUN_ID_PATTERN.test(workflowRunId) &&
    BigInt(workflowRunId || '0') > 0n &&
    releaseToken &&
    /^https:\/\//i.test(apiBaseUrl),
  );
  const secrets = Object.entries(env)
    .filter(([name, value]) => SECRET_NAME_PATTERN.test(name) && typeof value === 'string' && value.length >= 8)
    .map(([, value]) => value as string)
    .sort((left, right) => right.length - left.length);
  const originals = {
    log: consoleTarget.log.bind(consoleTarget),
    warn: consoleTarget.warn.bind(consoleTarget),
    error: consoleTarget.error.bind(consoleTarget),
  };
  let installed = false;
  let content = '';
  let truncated = false;
  let sequence = 0;
  let sentSequence = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let sendTail: Promise<void> = Promise.resolve();

  const scrub = (value: string) => secrets.reduce(
    (result, secret) => result.split(secret).join('***'),
    value,
  );

  const append = (args: unknown[]) => {
    if (!enabled) return;
    content += `${scrub(format(...args))}\n`;
    if (content.length > MAX_CONTENT_CHARS) {
      content = content.slice(-MAX_CONTENT_CHARS);
      truncated = true;
    }
    sequence += 1;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void flush();
    }, Math.max(0, debounceMs));
  };

  const sendSnapshot = async (
    snapshotSequence: number,
    snapshotContent: string,
    snapshotTruncated: boolean,
  ) => {
    try {
      const response = await fetchImpl(`${apiBaseUrl}/ci/live-logs`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${releaseToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          repository,
          workflowRunId,
          streamId,
          sequence: snapshotSequence,
          content: snapshotContent,
          truncated: snapshotTruncated,
        }),
      });
      await response.body?.cancel().catch(() => undefined);
      if (response.ok) sentSequence = Math.max(sentSequence, snapshotSequence);
    } catch {
      // Live mirroring is observational and must never change the release result.
    }
  };

  function flush(): Promise<void> {
    if (!enabled || sequence <= sentSequence) return sendTail;
    const snapshotSequence = sequence;
    const snapshotContent = content;
    const snapshotTruncated = truncated;
    sendTail = sendTail.then(() => sendSnapshot(
      snapshotSequence,
      snapshotContent,
      snapshotTruncated,
    ));
    return sendTail;
  }

  const install = () => {
    if (installed) return;
    installed = true;
    for (const method of ['log', 'warn', 'error'] as const) {
      consoleTarget[method] = (...args: unknown[]) => {
        originals[method](...args);
        append(args);
      };
    }
  };

  const close = async () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (installed) {
      consoleTarget.log = originals.log;
      consoleTarget.warn = originals.warn;
      consoleTarget.error = originals.error;
      installed = false;
    }
    await flush();
  };

  return { enabled, install, flush, close };
}
