-- Additive repeatable upgrade for existing analytics_events after the target migration.
-- Run with a DDL-capable account before deploying. Old identities stay unknown.

SET @mofu_identity_ddl = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE `analytics_events` ADD COLUMN `visitorHash` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT ''''', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'analytics_events' AND COLUMN_NAME = 'visitorHash');
PREPARE mofu_identity_statement FROM @mofu_identity_ddl;
EXECUTE mofu_identity_statement;
DEALLOCATE PREPARE mofu_identity_statement;

SET @mofu_identity_ddl = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE `analytics_events` ADD COLUMN `identityHash` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT ''''', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'analytics_events' AND COLUMN_NAME = 'identityHash');
PREPARE mofu_identity_statement FROM @mofu_identity_ddl;
EXECUTE mofu_identity_statement;
DEALLOCATE PREPARE mofu_identity_statement;

SET @mofu_identity_ddl = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE `analytics_events` ADD COLUMN `identityScope` varchar(8) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT ''''', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'analytics_events' AND COLUMN_NAME = 'identityScope');
PREPARE mofu_identity_statement FROM @mofu_identity_ddl;
EXECUTE mofu_identity_statement;
DEALLOCATE PREPARE mofu_identity_statement;

SET @mofu_identity_ddl = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE `analytics_events` ADD COLUMN `clientIp` varchar(45) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT ''''', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'analytics_events' AND COLUMN_NAME = 'clientIp');
PREPARE mofu_identity_statement FROM @mofu_identity_ddl;
EXECUTE mofu_identity_statement;
DEALLOCATE PREPARE mofu_identity_statement;

SET @mofu_identity_ddl = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE `analytics_events` ADD COLUMN `pageUrl` varchar(2048) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT ''''', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'analytics_events' AND COLUMN_NAME = 'pageUrl');
PREPARE mofu_identity_statement FROM @mofu_identity_ddl;
EXECUTE mofu_identity_statement;
DEALLOCATE PREPARE mofu_identity_statement;

SET @mofu_identity_ddl = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE `analytics_events` MODIFY COLUMN `target` varchar(2048) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT ''''', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'analytics_events' AND COLUMN_NAME = 'target' AND COLUMN_TYPE = 'varchar(2048)');
PREPARE mofu_identity_statement FROM @mofu_identity_ddl;
EXECUTE mofu_identity_statement;
DEALLOCATE PREPARE mofu_identity_statement;

SET @mofu_identity_ddl = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE `analytics_events` ADD KEY `IDX_analytics_event_identity` (`identityHash`,`identityScope`,`occurredAt`)', 'SELECT 1') FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'analytics_events' AND INDEX_NAME = 'IDX_analytics_event_identity');
PREPARE mofu_identity_statement FROM @mofu_identity_ddl;
EXECUTE mofu_identity_statement;
DEALLOCATE PREPARE mofu_identity_statement;

-- Follow with npm run migrate:analytics:check to verify types/defaults/indexes.
SHOW FULL COLUMNS FROM analytics_events;
SHOW INDEX FROM analytics_events;
