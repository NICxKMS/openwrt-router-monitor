# Firmware repository extraction

The source was extracted from the `nicx-router-monitor/` subtree of [NICxKMS/openwrt-jidu6111](https://github.com/NICxKMS/openwrt-jidu6111), with the subtree moved to the repository root. The extraction also preserves the history of the package dashboard, installer, release feed client, monitoring bundle helper and monitoring-specific Python tests from the firmware root. The [commit map](migration-commit-map.txt) gives original and extracted object IDs. An all-zero extracted ID means that an original commit contributed no distinct commit to the selected paths. The firmware repository retains its original history.

The firmware Development checkpoint was `288616d6c0d34c54cb936794af41a40e7a6f4c79`. Its prior self-feed pin was `ca4be8e923754537dc77dd17eabf43ab81e6087f`. The package source at the checkpoint has the same Git tree as the old pin. The firmware Stable checkpoint was `b4109f1b5f6a18ba6cfe264cb87f6189a4a7bfb4`. The pre-extraction Worker source was unverified. The November 29 coordinated Beta 4 production cutover and subsequent deploys establish current source provenance; see deployment-state.json and verification.md. Stable release approval remains separate.

The Preview validator and Worker configuration came from firmware PR #10 at `fcc0b40d56ca038d5e30554a7c4a35b76525fb52`. Monitor CI uses a loopback URL and local test key. The original production deployment was disabled pending release approval. The subsequent coordinated production cutover was explicitly authorized; PR #5 subsequently merged; release publication remains separate.

The original manual Development Preview workflow is superseded by release-published deployment. See [Monitor releases](releases.md) for the current isolated Preview and Production environments, required secrets, and version compatibility rules.

The named native Worker Preview uses the separate Beta database; its private production snapshot import is not part of release automation.
