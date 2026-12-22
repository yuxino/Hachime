import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

export type InjectPosition = 'head-start' | 'head-end' | 'body-start' | 'body-end';

@Entity({ name: 'project_script_configs' })
export class ProjectScriptConfig {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ type: 'varchar', length: 100 })
  @Index()
  project!: string;

  @Column({ type: 'int', nullable: true })
  scriptId!: number | null;

  @Column({ type: 'boolean', default: true })
  enabled!: boolean;

  @Column({ type: 'varchar', length: 20, nullable: true })
  customInjectPosition!: InjectPosition | null;

  @Column({ type: 'simple-json', nullable: true })
  variableValues!: Record<string, string> | null;

  @CreateDateColumn()
  createdAt!: Date;

  @UpdateDateColumn()
  updatedAt!: Date;
}
