import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

// ticketDigest is never a bearer credential. Cookies carry a separate, signed
// proof bound to the target and this row, which is checked on every request.
@Entity({ name: 'preview_grants' })
export class PreviewGrant {
  @PrimaryColumn({ type: 'varchar', length: 64 }) ticketDigest!: string;
  @Index() @Column({ type: 'varchar', length: 64 }) audience!: string;
  @Column({ type: 'boolean' }) singleUse!: boolean;
  @Column({ type: 'boolean', default: false }) used!: boolean;
  @Column({ type: 'bigint' }) redeemUntil!: number;
  @Index() @Column({ type: 'bigint' }) expiresAt!: number;
}
