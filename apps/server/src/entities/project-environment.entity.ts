import { Column, Entity, Index, JoinColumn, OneToOne, PrimaryColumn } from 'typeorm';
import { ProjectRuntimeConfig } from './project-runtime-config.entity';

@Entity({ name: 'project_environments' })
@Index(['parentProject', 'label'], { unique: true })
export class ProjectEnvironment {
  @PrimaryColumn({ type: 'varchar', length: 100 })
  project!: string;

  @Column({ type: 'varchar', length: 100 })
  parentProject!: string;

  @Column({ type: 'varchar', length: 63 })
  label!: string;

  // A grant for a deleted environment must never authorize a later reuse of its name.
  @Column({ type: 'varchar', length: 32, unique: true })
  environmentKey!: string;

  @Column({ type: 'int' })
  runtimeId!: number;

  @OneToOne(() => ProjectRuntimeConfig, { onDelete: 'CASCADE', nullable: false })
  @JoinColumn({ name: 'runtimeId' })
  runtime!: ProjectRuntimeConfig;
}
