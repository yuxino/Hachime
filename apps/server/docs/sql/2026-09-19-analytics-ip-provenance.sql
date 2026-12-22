-- Additive repeatable migration. Does not infer historical IP provenance or rewrite events.
-- Apply before deployment, then run npm run migrate:analytics:check.

SET @mofu_ip_ddl = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE `analytics_events` ADD COLUMN `clientIpSource` varchar(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT ''legacy-unverified''', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'analytics_events' AND COLUMN_NAME = 'clientIpSource');
PREPARE mofu_ip_statement FROM @mofu_ip_ddl;
EXECUTE mofu_ip_statement;
DEALLOCATE PREPARE mofu_ip_statement;

SET @mofu_ip_ddl = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE `analytics_events` ADD COLUMN `connectionIp` varchar(45) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT ''''', 'SELECT 1') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'analytics_events' AND COLUMN_NAME = 'connectionIp');
PREPARE mofu_ip_statement FROM @mofu_ip_ddl;
EXECUTE mofu_ip_statement;
DEALLOCATE PREPARE mofu_ip_statement;
