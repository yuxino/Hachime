import { emptyAttribution, parseAttributionQuery } from './attribution';
import { analyticsAcquisitionSource, normalizeAnalyticsLinkSource } from './source';
import { BlockList, isIP } from 'node:net';
import { analyticsIpProvenance } from './client-ip';
import { emptyVisitor, parseVisitorQuery } from './visitor';
import { emptyBrowserDirectory, parseBrowserDirectoryQuery } from './browser-directory';
import { createHmac, randomBytes } from 'node:crypto';
import { Router, type Request } from 'express';
import { getEnvironment } from '../config/env';
import { InMemorySlidingWindowRateLimiter } from '../middleware/auth-verify-rate-limit';
import { successResponse, errorResponse } from '../utils/response';
import { analyticsService, emptyAnalytics, type AnalyticsService } from './service';
import { analyticsCollectionPaused, analyticsSharedDomain, normalizeAnalyticsPageUrl, normalizeAnalyticsPath, normalizeAnalyticsReferrer, normalizeAnalyticsVisitorId } from './privacy';
import { emptyDashboard, parseDashboardQuery } from './dashboard';
import { emptyProjectTrends } from './project-trends';
import { getAnalyticsBrowserContext, normalizeAnalyticsClientIp, enrichAnalyticsRequest, getAnalyticsGeoStatus, getAnalyticsAsnStatus } from './enrichment';
import { analyticsPublicPages } from './public-pages';
import { BehaviorCapacityError, emptyBehavior, emptyFunnel, parseBehaviorEvent, parseBehaviorQuery, parseFunnelQuery } from './behavior';
import {
  classifyAnalyticsAppContainer,
  normalizeAnalyticsColorScheme,
  normalizeAnalyticsEngagement,
  normalizeAnalyticsError,
  normalizeAnalyticsEventProps,
  normalizeAnalyticsReleaseVersion,
  normalizeAnalyticsRolloutVariant,
  normalizeAnalyticsUtm,
  normalizeAnalyticsViewportBucket,
  normalizeAnalyticsVitals,
  normalizeServerReferrerUrl,
} from './telemetry';
import {
  emptyAcquisitionReport,
  emptyQualityReport,
  emptyReleaseComparison,
  type TelemetryEventMeta,
} from './telemetry-service';

type AnalyticsRouterOptions = {
  resolveProject: (req: Request) => Promise<string | null>;
  canAccessProject: (req: Request, project: string) => Promise<boolean>;
  enabled?: () => boolean;
  service?: Pick<AnalyticsService, 'record' | 'summary' | 'dashboard' | 'projectTrends'> & Partial<Pick<AnalyticsService, 'behavior' | 'funnel' | 'visitor' | 'browserDirectory' | 'recordSignal' | 'attribution' | 'acquisition' | 'quality' | 'releaseComparison'>>;
  maxRequestsPerMinute?: number;
};

const receiptProxyPeers = new BlockList();
receiptProxyPeers.addSubnet('127.0.0.0', 8, 'ipv4');
receiptProxyPeers.addAddress('::1', 'ipv6');
function isReceiptProxy(req: Request): boolean {
  const peer = req.socket.remoteAddress;
  return Boolean(peer && isIP(peer) && receiptProxyPeers.check(peer, isIP(peer) === 6 ? 'ipv6' : 'ipv4'));
}

export function createAnalyticsRouter(options: AnalyticsRouterOptions): Router {
  const router = Router();
  const enabled = options.enabled ?? (() => getEnvironment().analyticsEnabled);
  const service = options.service ?? analyticsService;
  const salt = randomBytes(32);
  const limiter = new InMemorySlidingWindowRateLimiter({ windowMs: 60000, maxAttempts: options.maxRequestsPerMinute ?? 60 });
  const globalLimiter = new InMemorySlidingWindowRateLimiter({ windowMs: 60000, maxAttempts: 6000, maxKeys: 1 });

  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    next();
  });

  router.post('/collect', async (req, res) => {
    if (!enabled() || req.get('DNT') === '1' || req.get('Sec-GPC') === '1' || analyticsCollectionPaused(req.get('Cookie'))) {
      res.status(204).end(); return;
    }
    try {
      const origin = new URL(req.get('Origin') || '');
      if (!['http:', 'https:'].includes(origin.protocol) || origin.origin !== `${req.protocol}://${req.get('Host')}` || origin.username || origin.password) {
        res.status(403).json(errorResponse('统计请求来源无效', 403)); return;
      }
    } catch {
      res.status(403).json(errorResponse('统计请求来源无效', 403)); return;
    }
    if (!req.is('application/json') || !req.body || Array.isArray(req.body)) {
      res.status(400).json(errorResponse('统计请求格式无效', 400)); return;
    }
    const ALLOWED_COLLECT_KEYS = [
      'path', 'pageUrl', 'browserId', 'referrer', 'referrerUrl', 'linkSource', 'utm',
      'visitorId', 'sessionId', 'eventId', 'sequence', 'timestamp', 'type', 'eventName', 'target',
      'releaseVersion', 'rolloutVariant', 'viewportBucket', 'colorScheme', 'eventProps',
      'engagement', 'vitals', 'error',
    ];
    const path = normalizeAnalyticsPath(req.body.path);
    const visitorId = normalizeAnalyticsVisitorId(req.body.visitorId);
    if (path === null || (req.body.referrer !== undefined && (typeof req.body.referrer !== 'string' || req.body.referrer.length > 2048)) || (req.body.visitorId !== undefined && visitorId === null) || Object.keys(req.body).some((key) => !ALLOWED_COLLECT_KEYS.includes(key))) {
      res.status(400).json(errorResponse('统计请求格式无效', 400)); return;
    }
    const linkSource = normalizeAnalyticsLinkSource(req.body.linkSource);
    if (req.body.linkSource !== undefined && linkSource === null) { res.status(400).json(errorResponse('来源标记无效', 400)); return; }
    const utm = req.body.utm === undefined ? null : normalizeAnalyticsUtm(req.body.utm);
    if (req.body.utm !== undefined && utm === null) { res.status(400).json(errorResponse('UTM 参数无效', 400)); return; }
    const referrerUrl = req.body.referrerUrl === undefined ? null : normalizeServerReferrerUrl(req.body.referrerUrl, req.hostname);
    if (req.body.referrerUrl !== undefined && referrerUrl === null) { res.status(400).json(errorResponse('来源路径无效', 400)); return; }
    const releaseVersion = normalizeAnalyticsReleaseVersion(req.body.releaseVersion);
    if (req.body.releaseVersion !== undefined && req.body.releaseVersion !== null && releaseVersion === null) { res.status(400).json(errorResponse('版本号无效', 400)); return; }
    const rolloutVariant = normalizeAnalyticsRolloutVariant(req.body.rolloutVariant);
    if (req.body.rolloutVariant !== undefined && req.body.rolloutVariant !== '' && rolloutVariant === '') { res.status(400).json(errorResponse('灰度分组无效', 400)); return; }
    const viewportBucket = normalizeAnalyticsViewportBucket(req.body.viewportBucket);
    if (req.body.viewportBucket !== undefined && viewportBucket === 'unknown') { res.status(400).json(errorResponse('视口分档无效', 400)); return; }
    const colorScheme = normalizeAnalyticsColorScheme(req.body.colorScheme);
    if (req.body.colorScheme !== undefined && colorScheme === 'unknown') { res.status(400).json(errorResponse('色彩偏好无效', 400)); return; }
    const eventProps = req.body.eventProps === undefined ? null : normalizeAnalyticsEventProps(req.body.eventProps);
    if (req.body.eventProps !== undefined && eventProps === null) { res.status(400).json(errorResponse('事件属性无效', 400)); return; }
    const isSignalType = req.body.type === 'telemetry' || req.body.type === 'error';
    const engagement = req.body.engagement === undefined ? null : normalizeAnalyticsEngagement(req.body.engagement);
    if (req.body.engagement !== undefined && engagement === null) { res.status(400).json(errorResponse('参与度数据无效', 400)); return; }
    const vitals = req.body.vitals === undefined ? null : normalizeAnalyticsVitals(req.body.vitals);
    if (req.body.vitals !== undefined && vitals === null) { res.status(400).json(errorResponse('性能指标无效', 400)); return; }
    const errorPayload = req.body.error === undefined ? null : normalizeAnalyticsError(req.body.error);
    if (req.body.error !== undefined && errorPayload === null) { res.status(400).json(errorResponse('异常数据无效', 400)); return; }
    if (isSignalType && ((req.body.type === 'telemetry' && !engagement && !vitals) || (req.body.type === 'error' && !errorPayload))) {
      res.status(400).json(errorResponse('遥测数据为空', 400)); return;
    }
    const pageUrl = req.body.pageUrl === undefined ? null : normalizeAnalyticsPageUrl(req.body.pageUrl, `${req.protocol}://${req.get('Host')}`);
    const browserId = normalizeAnalyticsVisitorId(req.body.browserId);
    if ((req.body.pageUrl !== undefined && pageUrl === null) || (req.body.browserId !== undefined && browserId === null)) { res.status(400).json(errorResponse('访问标识或页面地址无效', 400)); return; }
    const now = new Date();
    let event;
    if (!isSignalType) {
      try { event = parseBehaviorEvent(req.body, now); }
      catch { res.status(400).json(errorResponse('访问事件格式无效', 400)); return; }
    }
    if (event) {
      if (linkSource) event.linkSource = linkSource;
      event.clientIp = normalizeAnalyticsClientIp(req.ip) ?? '';
      const provenance = analyticsIpProvenance(req);
      event.clientIpSource = provenance.clientIpSource;
      event.connectionIp = provenance.connectionIp ?? '';
      if (pageUrl) event.pageUrl = pageUrl;
      const sharedDomain = req.protocol === 'https' ? analyticsSharedDomain(req.hostname, getEnvironment().releaseRootDomain) : null;
      if (browserId && sharedDomain) { event.browserId = browserId; event.sharedDomain = sharedDomain; }
    }
    // The limiter keeps only a salted minute-scoped address key.
    const key = createHmac('sha256', salt).update(`${Math.floor(Date.now() / 60000)}:${req.ip || req.socket.remoteAddress || 'unknown'}`).digest('hex');
    const decision = limiter.consume(key);
    const globalDecision = globalLimiter.consume('collect');
    if (!decision.allowed || !globalDecision.allowed) {
      res.setHeader('Retry-After', String(Math.max(decision.retryAfterSeconds, globalDecision.retryAfterSeconds)));
      res.status(429).json(errorResponse('统计请求过于频繁', 429)); return;
    }
    try {
      const project = await options.resolveProject(req);
      if (!project || !/^[a-z0-9][a-z0-9_-]{0,127}$/i.test(project)) {
        res.status(404).json(errorResponse('站点不存在', 404)); return;
      }
      if (!await options.canAccessProject(req, project)) {
        res.status(401).json(errorResponse('未授权', 401)); return;
      }
      const referrer = analyticsAcquisitionSource(normalizeAnalyticsReferrer(req.body.referrer, req.hostname), linkSource);
      const recordedPath = normalizeAnalyticsPath(req.body.path, Object.keys(analyticsPublicPages(project)))!;
      const dimensions = await enrichAnalyticsRequest(req);
      const appContainer = classifyAnalyticsAppContainer(req.get('user-agent') || '');
      if (isSignalType) {
        if (service.recordSignal) {
          await service.recordSignal({
            project,
            path: recordedPath,
            day: now.toISOString().slice(0, 10),
            occurredAt: now.getTime(),
            device: dimensions.device,
            releaseVersion: releaseVersion ?? 0,
            rolloutVariant,
            viewportBucket,
            colorScheme,
            engagement,
            vitals,
            error: errorPayload,
          });
        }
        res.status(204).end();
        return;
      }
      const hasTelemetryMeta = Boolean(
        releaseVersion !== null || rolloutVariant || appContainer !== 'none' || referrerUrl ||
        utm || viewportBucket !== 'unknown' || colorScheme !== 'unknown' || eventProps,
      );
      const telemetryMeta: TelemetryEventMeta | undefined = hasTelemetryMeta
        ? {
            releaseVersion,
            rolloutVariant,
            appContainer,
            referrerUrl,
            utm,
            viewportBucket,
            colorScheme,
            eventProps,
          }
        : undefined;
      if (event) {
        const receipt = telemetryMeta
          ? await service.record(project, recordedPath, referrer, now, dimensions, visitorId ?? undefined, event, telemetryMeta)
          : await service.record(project, recordedPath, referrer, now, dimensions, visitorId ?? undefined, event);
        // Only the local reverse proxy receives audit receipts, after transaction commit.
        // Nginx must hide these response headers from public clients.
        if (receipt && isReceiptProxy(req)) {
          res.setHeader('X-Mofu-Analytics-Event-Hash', receipt.eventHash);
          res.setHeader('X-Mofu-Analytics-Project', receipt.project);
          res.setHeader('X-Mofu-Analytics-Outcome', receipt.outcome);
          if (receipt.outcome === 'stored') {
            res.setHeader('X-Mofu-Analytics-Client-IP', receipt.clientIp);
            res.setHeader('X-Mofu-Analytics-IP-Source', receipt.clientIpSource);
            res.setHeader('X-Mofu-Analytics-Connection-IP', receipt.connectionIp);
          }
        }
      }
      else if (telemetryMeta) await service.record(project, recordedPath, referrer, now, dimensions, visitorId ?? undefined, undefined, telemetryMeta);
      else await service.record(project, recordedPath, referrer, now, dimensions, visitorId ?? undefined);
      res.status(204).end();
    } catch (error) {
      if (error instanceof BehaviorCapacityError) {
        res.setHeader('Retry-After', '3600');
        res.status(429).json(errorResponse('访问事件已达到每日容量', 429)); return;
      }
      // Analytics failure must not break navigation; no database or request details escape.
      res.status(503).json(errorResponse('统计暂不可用', 503));
    }
  });

  // Read-only diagnostics: no identity creation or analytics event is recorded here.
  router.get('/browser-context', async (req, res, next) => {
    if (res.locals.controlPlaneRole !== 'admin') { res.status(401).json(errorResponse('未授权', 401)); return; }
    try {
      res.json(successResponse({
        sharedDomain: req.protocol === 'https' ? analyticsSharedDomain(req.hostname, getEnvironment().releaseRootDomain) : null,
        clientIp: normalizeAnalyticsClientIp(req.ip),
        ...analyticsIpProvenance(req),
        ...await getAnalyticsBrowserContext(req),
      }));
    } catch (error) { next(error); }
  });

  router.get('/browsers', async (req, res, next) => {
    if (res.locals.controlPlaneRole !== 'admin') { res.status(401).json(errorResponse('未授权', 401)); return; }
    let query;
    try { query = parseBrowserDirectoryQuery(req.query as Record<string, unknown>); }
    catch (error) { res.status(400).json(errorResponse(error instanceof Error ? error.message : '浏览器条件无效', 400)); return; }
    try { res.json(successResponse(enabled() ? await service.browserDirectory!(query) : emptyBrowserDirectory(query, false))); }
    catch (error) { next(error); }
  });

  router.get('/visitor', async (req, res, next) => {
    if (res.locals.controlPlaneRole !== 'admin') { res.status(401).json(errorResponse('未授权', 401)); return; }
    let query;
    try { query = parseVisitorQuery(req.query as Record<string, unknown>); }
    catch (error) { res.status(400).json(errorResponse(error instanceof Error ? error.message : '访客条件无效', 400)); return; }
    try { res.json(successResponse(enabled() ? await service.visitor!(query) : emptyVisitor(query, false))); }
    catch (error) { next(error); }
  });

  router.get('/behavior', async (req, res, next) => {
    if (res.locals.controlPlaneRole !== 'admin') { res.status(401).json(errorResponse('未授权', 401)); return; }
    let query;
    try { query = parseBehaviorQuery(req.query as Record<string, unknown>); }
    catch (error) { res.status(400).json(errorResponse(error instanceof Error ? error.message : '访问行为条件无效', 400)); return; }
    try { res.json(successResponse(enabled() ? await service.behavior!(query) : emptyBehavior(query, false))); }
    catch (error) { next(error); }
  });

  router.get('/funnel', async (req, res, next) => {
    if (res.locals.controlPlaneRole !== 'admin') { res.status(401).json(errorResponse('未授权', 401)); return; }
    let query;
    try { query = parseFunnelQuery(req.query as Record<string, unknown>); }
    catch (error) { res.status(400).json(errorResponse(error instanceof Error ? error.message : '漏斗条件无效', 400)); return; }
    try { res.json(successResponse(enabled() ? await service.funnel!(query) : emptyFunnel(query, false))); }
    catch (error) { next(error); }
  });

  router.get('/dashboard', async (req, res, next) => {
    if (res.locals.controlPlaneRole !== 'admin') {
      res.status(401).json(errorResponse('未授权', 401)); return;
    }
    let query;
    try { query = parseDashboardQuery(req.query as Record<string, unknown>); }
    catch (error) { res.status(400).json(errorResponse(error instanceof Error ? error.message : '统计筛选条件无效', 400)); return; }
    try {
      const data = enabled() ? await service.dashboard(query) : emptyDashboard(query, false);
      const [geography, network] = await Promise.all([getAnalyticsGeoStatus(), getAnalyticsAsnStatus()]);
      res.json(successResponse({ ...data, geography, network }));
    }
    catch (error) { next(error); }
  });

  router.get('/project-trends', async (req, res, next) => {
    if (res.locals.controlPlaneRole !== 'admin') {
      res.status(401).json(errorResponse('未授权', 401)); return;
    }
    let query;
    try { query = parseDashboardQuery(req.query as Record<string, unknown>); }
    catch (error) { res.status(400).json(errorResponse(error instanceof Error ? error.message : '统计筛选条件无效', 400)); return; }
    try {
      res.json(successResponse(enabled() ? await service.projectTrends(query) : emptyProjectTrends(query, false)));
    } catch (error) { next(error); }
  });

  router.get('/attribution', async (req, res, next) => {
    if (res.locals.controlPlaneRole !== 'admin') {
      res.status(401).json(errorResponse('未授权', 401)); return;
    }
    let query;
    try { query = parseAttributionQuery(req.query as Record<string, unknown>); }
    catch (error) { res.status(400).json(errorResponse(error instanceof Error ? error.message : '统计筛选条件无效', 400)); return; }
    try {
      res.json(successResponse(enabled() && service.attribution ? await service.attribution(query) : emptyAttribution(query)));
    } catch (error) { next(error); }
  });

  router.get('/acquisition', async (req, res, next) => {
    if (res.locals.controlPlaneRole !== 'admin') {
      res.status(401).json(errorResponse('未授权', 401)); return;
    }
    let query;
    try { query = parseDashboardQuery(req.query as Record<string, unknown>, new Date(), 'UTC'); }
    catch (error) { res.status(400).json(errorResponse(error instanceof Error ? error.message : '来源筛选条件无效', 400)); return; }
    try {
      res.json(successResponse(enabled() && service.acquisition ? await service.acquisition(query) : emptyAcquisitionReport(query, false)));
    } catch (error) { next(error); }
  });

  router.get('/quality', async (req, res, next) => {
    if (res.locals.controlPlaneRole !== 'admin') {
      res.status(401).json(errorResponse('未授权', 401)); return;
    }
    const { releaseVersion: rawVersion, rolloutVariant: rawVariant, ...scope } = req.query as Record<string, unknown>;
    let query;
    try { query = parseDashboardQuery(scope, new Date(), 'UTC'); }
    catch (error) { res.status(400).json(errorResponse(error instanceof Error ? error.message : '体验质量筛选条件无效', 400)); return; }
    const releaseVersion = normalizeAnalyticsReleaseVersion(rawVersion);
    if (rawVersion !== undefined && releaseVersion === null) { res.status(400).json(errorResponse('版本号无效', 400)); return; }
    const rolloutVariant = normalizeAnalyticsRolloutVariant(rawVariant);
    if (rawVariant !== undefined && rawVariant !== '' && rolloutVariant === '') { res.status(400).json(errorResponse('灰度分组无效', 400)); return; }
    try {
      res.json(successResponse(
        enabled() && service.quality
          ? await service.quality({ ...query, releaseVersion, rolloutVariant: rolloutVariant || null })
          : emptyQualityReport(query, false),
      ));
    } catch (error) { next(error); }
  });

  router.get('/release-comparison', async (req, res, next) => {
    if (res.locals.controlPlaneRole !== 'admin') {
      res.status(401).json(errorResponse('未授权', 401)); return;
    }
    const { stableVersion: rawStable, candidateVersion: rawCandidate, ...scope } = req.query as Record<string, unknown>;
    let query;
    try { query = parseDashboardQuery(scope, new Date(), 'UTC'); }
    catch (error) { res.status(400).json(errorResponse(error instanceof Error ? error.message : '版本对比条件无效', 400)); return; }
    if (!query.filters.project) {
      res.status(400).json(errorResponse('版本对比必须指定项目', 400)); return;
    }
    const stableVersion = normalizeAnalyticsReleaseVersion(rawStable);
    const candidateVersion = normalizeAnalyticsReleaseVersion(rawCandidate);
    if ((rawStable !== undefined && stableVersion === null) || (rawCandidate !== undefined && candidateVersion === null)) {
      res.status(400).json(errorResponse('对比版本号无效', 400)); return;
    }
    try {
      res.json(successResponse(
        enabled() && service.releaseComparison
          ? await service.releaseComparison({
              project: query.filters.project,
              from: query.from,
              to: query.to,
              stableVersion,
              candidateVersion,
            })
          : emptyReleaseComparison(query.filters.project, query.from, query.to, false),
      ));
    } catch (error) { next(error); }
  });

  router.get('/projects/:project', async (req, res, next) => {
    if (res.locals.controlPlaneRole !== 'admin') {
      res.status(401).json(errorResponse('未授权', 401)); return;
    }
    const { project } = req.params;
    const days = req.query.days ?? '7';
    if (!/^[a-z0-9][a-z0-9_-]{0,127}$/i.test(project) || !['7', '30'].includes(days as string)) {
      res.status(400).json(errorResponse('项目名或统计天数无效', 400)); return;
    }
    try {
      res.json(successResponse(enabled() ? await service.summary(project, Number(days)) : emptyAnalytics(project, Number(days), false)));
    } catch (error) { next(error); }
  });

  router.all('/collect', (_req, res) => { res.setHeader('Allow', 'POST'); res.sendStatus(405); });
  return router;
}
