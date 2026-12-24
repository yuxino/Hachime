import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { ProjectAccessPolicy, ProjectRoutingMode } from '../config/project-runtime';

@Entity({ name: 'project_runtime_configs' })
@Index(['project'], { unique: true })
export class ProjectRuntimeConfig {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ type: 'varchar', length: 100 })
  project!: string;

  @Column({ type: 'varchar', length: 20, default: 'history' })
  routingMode!: ProjectRoutingMode;

  @Column({ type: 'varchar', length: 120, default: 'index.html' })
  indexFile!: string;

  @Column({ type: 'simple-json', nullable: true })
  assetPrefixes!: string[] | null;

  @Column({ type: 'varchar', length: 20, default: 'public' })
  accessPolicy!: ProjectAccessPolicy;

  @Column({ type: 'varchar', length: 120, nullable: true })
  displayName!: string | null;

  @Column({ type: 'text', nullable: true })
  description!: string | null;

  @Column({ type: 'simple-json', nullable: true })
  analyticsConfig!: {
    enabled: boolean;
    collectVitals: boolean;
    collectErrors: boolean;
    collectEngagement: boolean;
    collectAutoEvents: boolean;
  } | null;

  // Excluded from normal reads, including hot-path site routing.
  @Column({ type: 'simple-json', nullable: true, select: false })
  gateBrand!: import('../services/gate-brand').GateBrand | null;

  @CreateDateColumn()
  createdAt!: Date;

  @UpdateDateColumn()
  updatedAt!: Date;
}
