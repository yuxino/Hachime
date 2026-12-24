import type { EntityManager } from 'typeorm';
import { resolveRuntimeSettings } from './project-runtime-config.service';
import { assertManagedReleasePrefix } from '../config/release';
import { ReleaseStateConflictError } from '../config/release-state';
import type { BuildRelease } from '../entities/build-release.entity';
import { ProjectRuntimeConfig } from '../entities/project-runtime-config.entity';
import { manifestByteLimit, maxManifestFiles, readManifest } from '../utils/release-manifest';
import { cloudUploadPrefix } from './oss-upload.service';
import { InvalidInventoryError, storageDriverService } from './storage-driver.service';

export class ArtifactMismatchError extends ReleaseStateConflictError {}

// Caller holds the project lock. Do not take a second pooled connection while
// waiting on storage or allow a client to substitute a different storage URL.
export async function assertReleaseArtifacts(
  release: BuildRelease, manager: EntityManager, finalInfo?: Record<string, unknown>,
): Promise<void> {
  const { project, version, ossPrefix } = release;
  const prefix = assertManagedReleasePrefix(project, version, ossPrefix);
  const stored = await manager.getRepository(ProjectRuntimeConfig).findOneBy({ project });
  const { indexFile } = resolveRuntimeSettings(project, stored);
  if (release.status !== 'pending' || release.buildInfo?.stagedUpload !== true) {
    await inspect(prefix, indexFile, release, finalInfo);
    return;
  }

  // No fallback to the final directory. A failed attempt or a legacy direct
  // client could already have put some files there. Only bind this upload to
  // its own snapshot, and re-check the result before switching any pointers.
  const source = await inspect(cloudUploadPrefix(release.previewId), indexFile, release, finalInfo);
  if (source.etags.size !== source.files.size + Number(source.manifest !== null)) {
    throw new ReleaseStateConflictError('云存储未返回完整的文件标识，无法安全复制构建。');
  }
  try {
    const copied = await storageDriverService.copyStagedRelease(
      project, version, prefix, release.previewId, source.etags,
    );
    const target = await inspect(prefix, indexFile, release, finalInfo);
    if (target.manifest !== source.manifest || target.etags.size !== copied.size ||
        [...copied].some(([name, etag]) => target.etags.get(name) !== etag)) {
      throw new Error('Incomplete object copy');
    }
  } catch {
    // Still under the lock and before any DB update. Never compensate after
    // an ambiguous commit: the database may already point at that version.
    try {
      await storageDriverService.removeReleasePrefix(project, version, prefix);
    } catch {
      console.warn('未能清理未发布的构建副本，确认重试时会重新核对目录。');
    }
    throw new ReleaseStateConflictError('云存储复制未完成，线上版本未切换。请核对存储权限后重试确认。');
  }
}

async function inspect(prefix: string, indexFile: string, release: BuildRelease, finalInfo?: Record<string, unknown>) {
  let inventory;
  try {
    inventory = await storageDriverService.inspectRelease(prefix, indexFile, maxManifestFiles, manifestByteLimit);
  } catch (error) {
    if (error instanceof InvalidInventoryError) throw new ArtifactMismatchError('构建文件数量、清单大小或编码不合法，请检查后重新上传。');
    throw new ReleaseStateConflictError('无法核对构建产物，请确认文件已上传，且存储目录可列出、清单可读取。');
  }
  const { files, entryBytes, manifest } = inventory;
  if (!files.has(indexFile) || !entryBytes) {
    throw new ArtifactMismatchError('构建缺少项目入口文件或入口内容为空，请检查入口设置和上传结果。');
  }
  if (files.size > maxManifestFiles || [release.buildInfo?.fileCount, finalInfo?.fileCount].some(
    count => count != null && count !== files.size,
  )) {
    throw new ArtifactMismatchError('构建文件数量与上传声明不一致，请检查产物是否完整。');
  }
  // Legacy direct uploads may omit meta.json. When present it is authoritative
  // for file membership and must identify this exact build.
  if (manifest === null && (release.buildInfo?.manifestRequired === true || finalInfo?.manifestRequired === true)) {
    throw new ArtifactMismatchError('构建缺少已声明的 meta.json 清单，请检查上传结果。');
  }
  if (manifest !== null) {
    try {
      const expected = readManifest(manifest, release).files;
      if (files.size !== expected.length || expected.some(name => !files.has(name))) {
        throw new Error('Mismatched files');
      }
    } catch {
      throw new ArtifactMismatchError('构建清单与当前版本或存储中的文件不一致，请核对后重新上传。');
    }
  }
  return inventory;
}
