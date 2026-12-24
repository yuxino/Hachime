import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    env: {
      GITLAB_CI: '',
      MOFU_API_BASE_URL: 'https://mofu-api.example.com/api/v1',
    },
  },
});
