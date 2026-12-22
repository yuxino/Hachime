-- Additive supplemental attribution. Old events keep their original source and counters.
ALTER TABLE `analytics_events` ADD COLUMN `sourceParam` varchar(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT '';
ALTER TABLE `analytics_events` ADD COLUMN `sourceValue` varchar(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT '';
ALTER TABLE `analytics_events` ADD COLUMN `sourceEvidence` varchar(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT '';
-- Prefer npm run migrate:analytics for idempotent field detection and verification.
