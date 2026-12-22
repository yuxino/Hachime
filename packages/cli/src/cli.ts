#!/usr/bin/env node

import { runReleaseWorkflow } from './index.js';
import { createLiveLogReporter } from './live-log-reporter.js';

const reporter = createLiveLogReporter();
reporter.install();

async function main() {
  try {
    await runReleaseWorkflow();
  } catch (error) {
    console.error('\n发布失败');
    console.error(error);
    process.exitCode = 1;
  } finally {
    await reporter.close();
  }
}

void main();
