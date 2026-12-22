import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
vi.mock('../src/config/database', () => ({ AppDataSource: {}, ensureDataSourceInitialized: vi.fn() }));

import { createGithubReleaseRouter } from '../src/routes/github-release';
import { createControlPlaneAuth } from '../src/middleware/control-plane-auth';
import { GitHubReleaseIdentityError, GitHubReleaseIdentityUnavailableError } from '../src/services/github-release-identity.service';

function setup() {
  const verify = vi.fn().mockResolvedValue({ project: 'lumen-web', sha: 'a'.repeat(40) });
  const trigger = vi.fn().mockResolvedValue({ state: 'queued', workflowRunId: '123' });
  const app = express();
  app.use(createControlPlaneAuth({ adminToken: 'admin-secret', releaseToken: 'release-secret' }));
  app.use(express.json());
  app.use('/api/v1/integrations/github-release', createGithubReleaseRouter({
    identity: { verify }, trigger: { trigger },
  } as unknown as Parameters<typeof createGithubReleaseRouter>[0]));
  return { app, verify, trigger };
}

describe('GitHub release route boundary', () => {
  it('requires its own identity even when the request uses an admin token', async () => {
    const { app, verify, trigger } = setup();
    verify.mockRejectedValue(new GitHubReleaseIdentityError());
    const result = await request(app).post('/api/v1/integrations/github-release')
      .set('Authorization', 'Bearer admin-secret').send({ action: 'start' });
    expect(result.status).toBe(401);
    expect(trigger).not.toHaveBeenCalled();
    expect(result.text).not.toContain('admin-secret');
  });

  it('reports a verifier outage without dispatching a build or leaking credentials', async () => {
    const { app, verify, trigger } = setup();
    verify.mockRejectedValue(new GitHubReleaseIdentityUnavailableError());
    const result = await request(app).post('/api/v1/integrations/github-release')
      .set('Authorization', 'Bearer signed-token').send({ action: 'start' });
    expect(result.status).toBe(503);
    expect(result.headers['retry-after']).toBe('30');
    expect(result.headers['cache-control']).toBe('no-store');
    expect(result.text).not.toContain('signed-token');
    expect(trigger).not.toHaveBeenCalled();
  });

  it('authenticates before starting or reading the bound build', async () => {
    const { app, verify, trigger } = setup();
    const result = await request(app).post('/api/v1/integrations/github-release')
      .set('Authorization', 'Bearer signed-token').send({ action: 'status' });
    expect(result.status).toBe(200);
    expect(result.headers['cache-control']).toBe('no-store');
    expect(verify).toHaveBeenCalledWith('signed-token');
    expect(trigger).toHaveBeenCalledWith({ project: 'lumen-web', sha: 'a'.repeat(40) }, 'status');
  });

  it.each([
    ['/integrations/github-release', 'post', 404],
    ['/api/v1/integrations/github-release', 'get', 401],
    ['/api/v1/integrations/github-release/other', 'post', 401],
  ])('does not expose alternate endpoint %s %s', async (path, method, status) => {
    const { app, verify } = setup();
    const agent = request(app);
    const result = await (method === 'get' ? agent.get(path) : agent.post(path)).send({ action: 'start' });
    expect(result.status).toBe(status);
    expect(verify).not.toHaveBeenCalled();
  });

  it.each([{}, { action: 'activate' }, { action: 'start', sha: 'b'.repeat(40) }, [], null])(
    'rejects invalid or caller-overridden inputs %j', async body => {
      const { app, trigger } = setup();
      const result = await request(app).post('/api/v1/integrations/github-release')
        .set('Authorization', 'Bearer signed-token').send(body);
      expect(result.status).toBe(400);
      expect(trigger).not.toHaveBeenCalled();
    });

  it('rejects missing or oversized credentials', async () => {
    const { app, verify } = setup();
    expect((await request(app).post('/api/v1/integrations/github-release').send({ action: 'start' })).status).toBe(401);
    expect(verify).not.toHaveBeenCalled();
  });
});
