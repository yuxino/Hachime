import { storageDriverService } from './storage-driver.service';

class OssCleanupService {
  async removeReleasePrefix(project: string, version: number, prefix: string): Promise<number> {
    return storageDriverService.removeReleasePrefix(project, version, prefix);
  }
}

export const ossCleanupService = new OssCleanupService();
