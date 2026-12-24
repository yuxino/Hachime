import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { ProjectBuildMode } from './project-release-policy.entity';

export type BuildReleaseStatus = 'pending' | 'uploaded' | 'active' | 'failed' | 'deleting';

@Entity({ name: 'build_releases' })
@Index('UQ_build_releases_preview_id', ['previewId'], { unique: true })
@Index(['project', 'version'], { unique: true })
@Index('UQ_build_releases_project_request_key', ['project', 'requestKey'], { unique: true })
export class BuildRelease {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ type: 'varchar', length: 100 })
  @Index()
  project!: string;

  @Column({ type: 'int' })
  version!: number;

  // Null is allowed during migration only. Startup rejects any incomplete backfill.
  @Column({
    type: 'varchar',
    length: 24,
    nullable: true,
    charset: 'ascii',
    collation: 'ascii_bin',
    update: false,
  })
  readonly previewId!: string | null;

  @Column({ type: 'boolean', default: false, update: false })
  readonly legacyPreview!: boolean;

  // Historical releases predate reservation idempotency, so this remains nullable.
  // New reservations always set it, and update:false makes the key immutable through TypeORM.
  @Column({
    type: 'varchar',
    length: 200,
    nullable: true,
    charset: 'ascii',
    collation: 'ascii_bin',
    update: false,
  })
  readonly requestKey!: string | null;

  @Column({ type: 'varchar', length: 20, default: 'pending' })
  status!: BuildReleaseStatus;

  @Column({ type: 'varchar', length: 20, default: 'immediate', update: false })
  readonly activationModeSnapshot!: ProjectBuildMode;

  @Column({ type: 'varchar', length: 255 })
  ossPrefix!: string;

  @Column({ type: 'varchar', length: 100, nullable: true })
  ossBucket!: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true })
  ossRegion!: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true })
  ossEndpoint!: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true })
  publicUrl!: string | null;

  @Column({ type: 'boolean', default: false })
  isCurrent!: boolean;

  @Column({ type: 'simple-json', nullable: true })
  buildInfo!: Record<string, unknown> | null;

  @Column({ type: 'text', nullable: true })
  failureReason!: string | null;

  @Column({ type: 'datetime', nullable: true })
  activatedAt!: Date | null;

  @CreateDateColumn()
  createdAt!: Date;

  @UpdateDateColumn()
  updatedAt!: Date;
}
