import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ciTaskMocks = vi.hoisted(() => ({
  listTasks: vi.fn(),
  getTask: vi.fn(),
  getJobLogs: vi.fn(),
  ingestLiveJobLog: vi.fn(),
}));

vi.mock('../src/config/database', () => ({
  AppDataSource: {},
  ensureDataSourceInitialized: vi.fn(),
}));

vi.mock('../src/config/env', () => ({
  getEnvironment: () => ({
    nodeEnv: 'test',
    port: 2003,
    adminToken: 'admin-token-that-is-long-enough-for-tests',
    releaseToken: 'release-token-that-is-long-enough-for-tests',
    adminOrigin: 'https://admin.example.com',
    database: {
      host: '127.0.0.1', port: 3306, username: 'mofu', password: 'secret',
      name: 'mofu_test', synchronize: false,
    },
    storage: {
      region: 'oss-cn-test', bucket: 'mofu-test', accessKeyId: 'key',
      accessKeySecret: 'secret', endpoint: null, publicBaseUrl: 'https://cdn.example.com',
    },
    releaseRootDomain: 'example.com',
    authGate: { enabled: false, password: '', cookieSecret: '' },
  }),
}));

vi.mock('../src/services/ci-task.service', () => ({
  ciTaskService: ciTaskMocks,
}));

import routes from '../src/routes';

const TASK = {
  id: 7,
  kind: 'release',
  project: 'mofu',
  releaseId: 17,
  version: 8,
  displayName: null,
  repository: 'acme-labs/mofu',
  workflowRunId: '4294967297',
  workflowUrl: 'https://github.com/acme-labs/mofu/actions/runs/4294967297',
  status: 'in_progress',
  conclusion: null,
  createdAt: '2026-08-25T00:00:00.000Z',
  runStartedAt: '2026-08-25T00:01:00.000Z',
  completedAt: null,
  jobs: [],
};

function createApp() {
  const app = express();
  app.use(express.json());
  app.use(routes);
  return app;
}

describe('ci task routes', () => {
  beforeEach(() => {
    ciTaskMocks.listTasks.mockReset().mockResolvedValue([TASK]);
    ciTaskMocks.getTask.mockReset().mockResolvedValue(TASK);
    ciTaskMocks.getJobLogs.mockReset().mockResolvedValue({
      taskId: 7,
      jobId: '501',
      available: true,
      content: 'Build complete',
      truncated: false,
      fetchedAt: '2026-08-25T00:02:00.000Z',
      source: 'github',
    });
    ciTaskMocks.ingestLiveJobLog.mockReset().mockResolvedValue({
      taskId: 7,
      jobId: '',
      available: true,
      content: 'Uploading artifact',
      truncated: false,
      fetchedAt: '2026-08-25T00:02:00.000Z',
      source: 'runner',
    });
  });

  it('returns task arrays and exact task details in the shared response envelope', async () => {
    await request(createApp())
      .get('/ci/tasks')
      .expect(200, { code: 0, message: '获取 CI 任务成功', data: [TASK] });
    expect(ciTaskMocks.listTasks).toHaveBeenCalledWith({
      project: undefined,
      kind: undefined,
      version: undefined,
      limit: undefined,
    });
    await request(createApp())
      .get('/ci/tasks/7')
      .expect(200, { code: 0, message: '获取 CI 任务详情成功', data: TASK });
    expect(ciTaskMocks.getTask).toHaveBeenCalledWith(7);
  });

  it('passes validated project/version filters and rejects ambiguous queries', async () => {
    await request(createApp())
      .get('/ci/tasks?project=Whale&kind=release&version=3&limit=20')
      .expect(200);
    expect(ciTaskMocks.listTasks).toHaveBeenLastCalledWith({
      project: 'whale',
      kind: 'release',
      version: 3,
      limit: 20,
    });

    await request(createApp())
      .get('/ci/tasks?version=3')
      .expect(400, {
        code: 400,
        message: '按版本读取 CI 活动时必须提供 project',
        data: null,
      });
    await request(createApp())
      .get('/ci/tasks?project=whale&kind=bootstrap&version=1')
      .expect(400, {
        code: 400,
        message: '项目创建任务没有发布版本',
        data: null,
      });
    await request(createApp())
      .get('/ci/tasks?project=whale&limit=101')
      .expect(400, {
        code: 400,
        message: 'limit 必须是 1 到 100 的整数',
        data: null,
      });
  });

  it('rejects invalid ids and returns 404 for a missing task', async () => {
    await request(createApp()).get('/ci/tasks/not-a-number').expect(400, {
      code: 400,
      message: 'CI 任务 ID 必须是正整数',
      data: null,
    });
    ciTaskMocks.getTask.mockResolvedValueOnce(null);
    await request(createApp()).get('/ci/tasks/99').expect(404, {
      code: 404,
      message: 'CI 任务不存在',
      data: null,
    });
  });

  it('returns an exact Job log without allowing arbitrary Job ids', async () => {
    await request(createApp())
      .get('/ci/tasks/7/jobs/501/logs')
      .expect('Cache-Control', 'no-store')
      .expect(200, {
        code: 0,
        message: '获取 CI Job 日志成功',
        data: {
          taskId: 7,
          jobId: '501',
          available: true,
          content: 'Build complete',
          truncated: false,
          fetchedAt: '2026-08-25T00:02:00.000Z',
          source: 'github',
        },
      });
    expect(ciTaskMocks.getJobLogs).toHaveBeenCalledWith(7, '501');

    await request(createApp()).get('/ci/tasks/7/jobs/not-a-job/logs').expect(400, {
      code: 400,
      message: 'GitHub Job ID 不合法',
      data: null,
    });
    expect(ciTaskMocks.getJobLogs).toHaveBeenCalledTimes(1);
  });

  it('accepts a runner log snapshot for a registered workflow run', async () => {
    await request(createApp())
      .post('/ci/live-logs')
      .send({
        repository: 'acme-labs/mofu-api',
        workflowRunId: '991',
        streamId: '1:release',
        sequence: 3,
        content: 'Uploading artifact',
        truncated: false,
      })
      .expect('Cache-Control', 'no-store')
      .expect(200);
    expect(ciTaskMocks.ingestLiveJobLog).toHaveBeenCalledWith({
      repository: 'acme-labs/mofu-api',
      workflowRunId: '991',
      streamId: '1:release',
      sequence: 3,
      content: 'Uploading artifact',
      truncated: false,
    });
  });
});
