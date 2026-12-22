import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { ConditionalRolloutRules } from '../config/conditional-rollout';

export type ProjectBuildMode = 'immediate' | 'stage';

@Entity({ name: 'project_release_policies' })
@Index(['project'], { unique: true })
export class ProjectReleasePolicy {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ type: 'varchar', length: 100 })
  project!: string;

  @Column({ type: 'varchar', length: 20, default: 'immediate' })
  buildMode!: ProjectBuildMode;

  @Column({ type: 'int', nullable: true })
  @Index()
  candidateBuildId!: number | null;

  @Column({ type: 'boolean', default: false })
  enabled!: boolean;

  @Column({ type: 'int', unsigned: true, default: 0 })
  revision!: number;

  @Column({ type: 'json' })
  rules!: ConditionalRolloutRules;

  @CreateDateColumn()
  createdAt!: Date;

  @UpdateDateColumn()
  updatedAt!: Date;
}
