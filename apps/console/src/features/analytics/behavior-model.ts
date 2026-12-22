import { validLinkSourceEvidence } from './analytics-source';
// Journey node grouping adapted from Umami Journey.tsx (MIT).
// Copyright (c) 2022 Umami Software, Inc. See public/licenses/umami.txt.
import type { BehaviorReport, BehaviorStep, FunnelConfiguration, RecentBehaviorVisit } from './behavior-types';
import { dimensionValue } from './analytics-model';

export function visitLocation(context: Omit<NonNullable<RecentBehaviorVisit['context']>, 'language'> & { language?: string } | undefined) {
  if (context?.clientIpSource === 'cdn-node') return { country: 'ZZ', label: '未知地区' };
  const known = (value?: string) => Boolean(value && !['unknown', 'other', 'ZZ'].includes(value));
  const country = known(context?.country) ? context!.country : 'ZZ';
  const area = known(context?.city) ? dimensionValue('city', context!.city, country)
    : known(context?.region) ? dimensionValue('region', context!.region, country).split(' · ')[0] : '';
  return { country, label: [dimensionValue('country', country), area].filter(Boolean).join(' · ') };
}

export const stepKey = (step: BehaviorStep) => JSON.stringify([step.type, step.value, step.target || '']);
export const sameStep = (a: BehaviorStep, b: BehaviorStep) => a.type === b.type && a.value === b.value && (a.target || '') === (b.target || '');
export const eventLabel = (value: string) => value === 'download' ? '点击下载' : value === 'outbound' ? '点击外链' : value;
export const targetLabel = (value: string) => value;
export const stepLabel = (step: BehaviorStep) => step.type === 'path'
  ? step.value === '/' ? '首页 /' : step.value
  : `${eventLabel(step.value)}${step.target ? ` · ${targetLabel(step.target)}` : ['download', 'outbound'].includes(step.value) ? ' · 目标未记录' : ''}`;

/** Keep the destination's useful end visible; the timeline retains the recorded URL. */
export function visitStepSummary(step: BehaviorStep) {
  if (step.type !== 'event' || !step.target) return { label: stepLabel(step) };
  try {
    const url = new URL(step.target);
    let path = url.pathname;
    try { path = decodeURI(path); } catch { /* Keep the recorded encoding. */ }
    const segments = path.split('/').filter(Boolean);
    const detail = path.length > 80 && segments.length > 2 ? `…/${segments.slice(-2).join('/')}` : path;
    return { label: `${eventLabel(step.value)} · ${url.host}`, detail: detail === '/' ? undefined : detail };
  } catch { return { label: stepLabel(step) }; }
}

export function validTarget(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2048) return false;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && url.href === value && !url.username && !url.password && !url.search && !url.hash && !url.port
      && /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(url.hostname) && !/^[\d.]+$/.test(url.hostname)
      && !/(?:^|\.)(?:localhost|local|internal|lan|home|invalid)$/.test(url.hostname);
  } catch { return false; }
}
export type JourneySelection = { index: number; step: BehaviorStep }[];

/** Match complete recorded paths; selecting a page must not discard intervening steps. */
export function selectedJourneys(journeys: BehaviorReport['journeys'], selection: JourneySelection) {
  return journeys.filter(path => selection.every(({ index, step }) => path.steps[index] && sameStep(path.steps[index], step)));
}

export function selectedVisits(visits: RecentBehaviorVisit[], selection: JourneySelection) {
  return visits.filter(visit => selection.every(({ index, step }) => visit.steps[index] && sameStep(visit.steps[index], step)));
}

export function stepInterval(previous: string, current: string) {
  const milliseconds = Date.parse(current) - Date.parse(previous);
  if (!Number.isFinite(milliseconds)) return '间隔未知';
  if (milliseconds < 0) return '设备时间回调';
  if (milliseconds < 1000) return '不足 1 秒后';
  const seconds = Math.floor(milliseconds / 1000);
  if (seconds < 60) return `${seconds} 秒后`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒后`;
  return `${Math.floor(seconds / 3600)} 小时 ${Math.floor(seconds % 3600 / 60)} 分后`;
}

export function validClientIpEvidence(value: { clientIpSource?: unknown; connectionIp?: unknown }) {
  return (value.clientIpSource === undefined || typeof value.clientIpSource === 'string' && ['direct', 'aliyun-cdn', 'legacy-unverified', 'cdn-node'].includes(value.clientIpSource))
    && (value.connectionIp === undefined || value.connectionIp === null || typeof value.connectionIp === 'string' && value.connectionIp.length <= 45);
}

export function validGeoEvidence(value: { geoSource?: unknown; geoQueriedAt?: unknown }) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value)) && (value.geoSource === undefined || typeof value.geoSource === 'string' && ['ipinfo', 'ipwhois', 'unknown'].includes(value.geoSource))
    && (value.geoQueriedAt === undefined || value.geoQueriedAt === null || typeof value.geoQueriedAt === 'string'
      && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value.geoQueriedAt)
      && Number.isFinite(Date.parse(value.geoQueriedAt)) && new Date(value.geoQueriedAt).toISOString() === value.geoQueriedAt);
}

export const validVisitorId = (value: unknown): value is string => typeof value === 'string' && /^(?:shared:[a-f0-9]{64}|site:[a-z0-9][a-z0-9_-]{0,127}:[a-f0-9]{64})$/i.test(value);
export function validPageUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2048) return false;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && url.href === value && !url.username && !url.password && !url.search && !url.hash;
  } catch { return false; }
}

export function validRecentVisits(value: unknown, totalVisits: number): value is RecentBehaviorVisit[] {
  const validTime = (time: unknown): time is string => typeof time === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(time) && Number.isFinite(Date.parse(time));
  if (!Array.isArray(value) || value.length > 20 || value.length > totalVisits) return false;
  return value.every((visit: RecentBehaviorVisit, index) => visit && validTime(visit.firstEventAt) && validTime(visit.lastEventAt)
    && (visit.visitorId == null || validVisitorId(visit.visitorId))
    && (visit.identityScope == null || ['shared', 'site'].includes(visit.identityScope))
    && (visit.clientIps === undefined || Array.isArray(visit.clientIps) && visit.clientIps.every(ip => typeof ip === 'string' && ip.length <= 45))
    && (visit.connectionIps === undefined || Array.isArray(visit.connectionIps) && visit.connectionIps.every(ip => typeof ip === 'string' && ip.length <= 45))
    && (visit.clientIpSources === undefined || Array.isArray(visit.clientIpSources) && visit.clientIpSources.every(clientIpSource => validClientIpEvidence({ clientIpSource })))
    && typeof visit.startsMidVisit === 'boolean' && Number.isSafeInteger(visit.totalSteps)
    && (visit.context === undefined || (visit.context && validGeoEvidence(visit.context) && validLinkSourceEvidence(visit.context) && validClientIpEvidence(visit.context) && !Array.isArray(visit.context)
      && [visit.context.country, visit.context.region, visit.context.city, visit.context.language].every(item => typeof item === 'string' && item.length <= 256)))
    && (!visit.context || ['referrer', 'device', 'browser', 'operator'].every(key => visit.context![key as keyof NonNullable<RecentBehaviorVisit['context']>] === undefined || typeof visit.context![key as keyof NonNullable<RecentBehaviorVisit['context']>] === 'string' && visit.context![key as keyof NonNullable<RecentBehaviorVisit['context']>]!.length <= 256))
    && Array.isArray(visit.steps) && visit.steps.length > 0 && visit.steps.length <= 50 && visit.totalSteps >= visit.steps.length
    && visit.steps.every(step => validStep(step) && validGeoEvidence(step) && validClientIpEvidence(step) && validTime(step.occurredAt) && step.occurredAt <= visit.lastEventAt
      && (step.pageUrl === undefined || validPageUrl(step.pageUrl))
      && (step.path === undefined || validStep({ type: 'path', value: step.path })))
    && visit.firstEventAt === visit.steps[0].occurredAt
    && (index === 0 || value[index - 1].lastEventAt >= visit.lastEventAt));
}

export function journeyColumn(journeys: BehaviorReport['journeys'], selection: JourneySelection, index: number) {
  const paths = selectedJourneys(journeys, selection.filter(item => item.index < index));
  const nodes = new Map<string, BehaviorStep & { visits: number }>();
  let ended = 0, continued = 0, total = 0;
  for (const path of paths) {
    // Percentages compare with visits that reached the preceding step.
    // Do not count a visit that ended at step 1 as a new drop at steps 3, 4, 5.
    if (index > 0 && path.steps.length < index) continue;
    total += path.visits;
    const step = path.steps[index];
    if (!step) {
      if (path.continued) continued += path.visits;
      else ended += path.visits;
      continue;
    }
    const key = stepKey(step);
    nodes.set(key, { ...step, visits: (nodes.get(key)?.visits || 0) + path.visits });
  }
  return {
    nodes: [...nodes.values()].sort((a, b) => b.visits - a.visits || stepKey(a).localeCompare(stepKey(b))),
    total, ended, continued,
  };
}

export function validStep(step: unknown): step is BehaviorStep {
  if (!step || typeof step !== 'object') return false;
  const { type, value, target } = step as BehaviorStep;
  return ['path', 'event'].includes(type) && typeof value === 'string' && value.trim() === value && value.length > 0
    && (target === undefined || (type === 'event' && validTarget(target)))
    && value.length <= (type === 'path' ? 200 : 50) && ![...value].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
    && (type === 'event' ? /^[\p{L}\p{N}][\p{L}\p{N} _.-]{0,49}$/u.test(value) : (value.startsWith('/') && !value.startsWith('//') && !/[?#]/.test(value)));
}

export function validFunnel(value: unknown): value is FunnelConfiguration {
  if (!value || typeof value !== 'object') return false;
  const config = value as FunnelConfiguration;
  return Array.isArray(config.steps) && config.steps.length >= 2 && config.steps.length <= 5
    && config.steps.every(validStep) && Number.isInteger(config.windowMinutes)
    && config.windowMinutes >= 1 && config.windowMinutes <= 1440;
}

export function loadFunnel(project: string): FunnelConfiguration | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(`mofu:analytics:funnel:v1:${project}`) || 'null');
    return validFunnel(value) ? value : null;
  } catch { return null; }
}

export function saveFunnel(project: string, value: FunnelConfiguration) {
  try { localStorage.setItem(`mofu:analytics:funnel:v1:${project}`, JSON.stringify(value)); } catch { /* Works without browser storage. */ }
}

export const percentage = (value: number, total: number) => total > 0 ? `${Math.round(value / total * 1000) / 10}%` : '—';

/** Exclude observed CDN peers without discarding a separately verified visitor address. */
export function visitClientIps(visit: RecentBehaviorVisit) {
  const nodes = new Set<string>();
  const visitors = new Set<string>();
  for (const step of visit.steps) {
    if (step.clientIpSource === 'cdn-node') {
      if (step.clientIp) nodes.add(step.clientIp);
      if (step.connectionIp) nodes.add(step.connectionIp);
    } else if (step.clientIpSource === 'direct' || step.clientIpSource === 'aliyun-cdn') {
      if (step.clientIp) visitors.add(step.clientIp);
      if (step.clientIpSource === 'aliyun-cdn' && step.connectionIp) nodes.add(step.connectionIp);
    }
  }
  if (visit.context?.clientIpSource === 'cdn-node') {
    if (visit.steps[0]?.clientIp) nodes.add(visit.steps[0].clientIp);
    if (visit.context.connectionIp) nodes.add(visit.context.connectionIp);
  }
  // Aggregate peers also cover steps beyond the bounded timeline sample.
  if (visit.clientIpSources?.includes('cdn-node')) for (const ip of visit.connectionIps || []) nodes.add(ip);
  return (visit.clientIps || []).filter(ip => !nodes.has(ip) || visitors.has(ip));
}

/** Visit header: keep dual-stack IPv4/IPv6 as one network clue instead of an unordered IP dump. */
export function formatClientIps(ips: string[] | undefined) {
  const values = [...new Set((ips || []).filter(Boolean))];
  if (!values.length) return '';
  const v4 = values.filter((ip) => !ip.includes(':'));
  const v6 = values.filter((ip) => ip.includes(':'));
  if (v4.length && v6.length) return `IPv4 ${v4.join('、')} · IPv6 ${v6.join('、')}`;
  return values.join('、');
}

export function visitIpChanged(previous: string | undefined, current: string | undefined) {
  return Boolean(current) && current !== previous;
}

/** Presentation grouping only; preserve counts and original times for repeated page views. */
export function visitTimeline(visit: RecentBehaviorVisit) {
  const groups: (RecentBehaviorVisit['steps'][number] & { repeats: number; lastOccurredAt: string; rawIndex: number })[] = [];
  visit.steps.forEach((step, rawIndex) => {
    const previous = groups.at(-1);
    if (step.type === 'path' && previous?.type === 'path' && step.value === previous.value && step.pageUrl === previous.pageUrl && step.clientIp === previous.clientIp && step.clientIpSource === previous.clientIpSource && step.connectionIp === previous.connectionIp) {
      previous.repeats++; previous.lastOccurredAt = step.occurredAt;
    } else groups.push({ ...step, repeats: 1, lastOccurredAt: step.occurredAt, rawIndex });
  });
  return groups;
}
