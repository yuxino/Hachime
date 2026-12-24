import { ensureDataSourceInitialized } from '../config/database';
import { ProjectRuntimeConfig } from '../entities/project-runtime-config.entity';
import { BuildRelease } from '../entities/build-release.entity';
import { normalizeGateBrand, type GateBrand } from './gate-brand';
import { projectRuntimeConfigService } from './project-runtime-config.service';
import { withSqliteConnection } from '../utils/project-release-lock';

// Branding is presentation only. It cannot change routing, credentials or policy.
export async function getGateBrand(project: string): Promise<GateBrand | null> {
  const source = await ensureDataSourceInitialized();
  const row = await source.getRepository(ProjectRuntimeConfig).findOne({
    select: { id: true, gateBrand: true },
    where: { project },
  });
  return row?.gateBrand ? normalizeGateBrand(row.gateBrand) : null;
}

export async function setGateBrand(project: string, brand: GateBrand | null) {
  const db = await ensureDataSourceInitialized();
  const repo = db.getRepository(ProjectRuntimeConfig);
  return withSqliteConnection(db, async () => {
    const row = await repo.findOneBy({ project });
    if (row) {
      const result = await repo.update({ id: row.id, project }, { gateBrand: brand });
      return result.affected === 1;
    }
    if (!(await db.getRepository(BuildRelease).existsBy({ project }))) return false;
    if (brand) {
      // A CLI-only project may still use environment-supplied runtime settings.
      const settings = await projectRuntimeConfigService.getResolvedConfig(project);
      await repo.insert({
        project,
        gateBrand: brand,
        routingMode: settings.routingMode,
        indexFile: settings.indexFile,
        accessPolicy: settings.accessPolicy,
        assetPrefixes: settings.assetPrefixes,
        analyticsConfig: settings.analyticsConfig,
        displayName: settings.displayName,
        description: settings.description,
      });
    }
    return true;
  });
}
