-- Additive Telemetry v2 migration for mofu-api.
-- Safe to run repeatedly; does not modify existing analytics_events or analytics_buckets tables.

CREATE TABLE IF NOT EXISTS `analytics_event_enrichment` (
  `project` varchar(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `eventHash` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `day` date NOT NULL,
  `releaseVersion` int unsigned NOT NULL DEFAULT 0,
  `rolloutVariant` varchar(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT '',
  `appContainer` varchar(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'none',
  `referrerUrl` varchar(512) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT '',
  `utmSource` varchar(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT '',
  `utmMedium` varchar(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT '',
  `utmCampaign` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT '',
  `utmContent` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT '',
  `utmTerm` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT '',
  `viewportBucket` varchar(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'unknown',
  `colorScheme` varchar(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'unknown',
  `activeDurationMs` int unsigned NOT NULL DEFAULT 0,
  `maxScrollDepth` tinyint unsigned NOT NULL DEFAULT 0,
  `eventProps` text CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL,
  PRIMARY KEY (`project`, `eventHash`),
  KEY `IDX_analytics_enrichment_retention` (`day`),
  KEY `IDX_analytics_enrichment_release` (`project`, `day`, `releaseVersion`, `rolloutVariant`)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `analytics_acquisition_daily` (
  `project` varchar(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `day` date NOT NULL,
  `acqHash` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `utmSource` varchar(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT '',
  `utmMedium` varchar(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT '',
  `utmCampaign` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT '',
  `utmContent` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT '',
  `appContainer` varchar(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'none',
  `referrerHost` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT '',
  `referrerUrl` varchar(512) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT '',
  `releaseVersion` int unsigned NOT NULL DEFAULT 0,
  `rolloutVariant` varchar(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT '',
  `pageViews` bigint unsigned NOT NULL DEFAULT 0,
  `entries` bigint unsigned NOT NULL DEFAULT 0,
  `isOverflow` tinyint unsigned NOT NULL DEFAULT 0,
  PRIMARY KEY (`project`, `day`, `acqHash`),
  KEY `IDX_analytics_acq_retention` (`day`)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `analytics_quality_daily` (
  `project` varchar(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `day` date NOT NULL,
  `qualityHash` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `releaseVersion` int unsigned NOT NULL DEFAULT 0,
  `rolloutVariant` varchar(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT '',
  `path` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT '/',
  `device` varchar(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'unknown',
  `viewportBucket` varchar(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'unknown',
  `colorScheme` varchar(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'unknown',
  `pageViews` bigint unsigned NOT NULL DEFAULT 0,
  `engagementCount` bigint unsigned NOT NULL DEFAULT 0,
  `activeDurationMsSum` bigint unsigned NOT NULL DEFAULT 0,
  `scrollDepthSum` bigint unsigned NOT NULL DEFAULT 0,
  `scroll50Count` bigint unsigned NOT NULL DEFAULT 0,
  `scroll90Count` bigint unsigned NOT NULL DEFAULT 0,
  `bounceCount` bigint unsigned NOT NULL DEFAULT 0,
  `ttfbCount` bigint unsigned NOT NULL DEFAULT 0,
  `ttfbSum` bigint unsigned NOT NULL DEFAULT 0,
  `ttfbGood` bigint unsigned NOT NULL DEFAULT 0,
  `fcpCount` bigint unsigned NOT NULL DEFAULT 0,
  `fcpSum` bigint unsigned NOT NULL DEFAULT 0,
  `fcpGood` bigint unsigned NOT NULL DEFAULT 0,
  `lcpCount` bigint unsigned NOT NULL DEFAULT 0,
  `lcpSum` bigint unsigned NOT NULL DEFAULT 0,
  `lcpGood` bigint unsigned NOT NULL DEFAULT 0,
  `clsCount` bigint unsigned NOT NULL DEFAULT 0,
  `clsSumScaled` bigint unsigned NOT NULL DEFAULT 0,
  `clsGood` bigint unsigned NOT NULL DEFAULT 0,
  `inpCount` bigint unsigned NOT NULL DEFAULT 0,
  `inpSum` bigint unsigned NOT NULL DEFAULT 0,
  `inpGood` bigint unsigned NOT NULL DEFAULT 0,
  `vitalsSamples` text CHARACTER SET ascii COLLATE ascii_bin NULL,
  PRIMARY KEY (`project`, `day`, `qualityHash`),
  KEY `IDX_analytics_quality_retention` (`day`),
  KEY `IDX_analytics_quality_release` (`project`, `day`, `releaseVersion`, `rolloutVariant`)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `analytics_error_groups` (
  `project` varchar(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `day` date NOT NULL,
  `releaseVersion` int unsigned NOT NULL DEFAULT 0,
  `rolloutVariant` varchar(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT '',
  `fingerprint` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `errorName` varchar(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT 'Error',
  `errorMessage` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT '',
  `sourcePath` varchar(256) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT '',
  `line` int unsigned NOT NULL DEFAULT 0,
  `col` int unsigned NOT NULL DEFAULT 0,
  `samplePath` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT '/',
  `occurrences` bigint unsigned NOT NULL DEFAULT 0,
  `affectedSessions` bigint unsigned NOT NULL DEFAULT 0,
  `firstSeenAt` bigint unsigned NOT NULL,
  `lastSeenAt` bigint unsigned NOT NULL,
  PRIMARY KEY (`project`, `day`, `releaseVersion`, `rolloutVariant`, `fingerprint`),
  KEY `IDX_analytics_error_retention` (`day`)
) ENGINE=InnoDB;

-- Optional per-project analytics configuration column (apply once if missing):
-- ALTER TABLE `project_runtime_configs` ADD COLUMN `analyticsConfig` text NULL;
