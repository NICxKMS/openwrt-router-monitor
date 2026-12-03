# Native V2 router package and operation

The planned release is v2.0.0-beta.1 / APK 2.0.0_beta1-r1. The agent is native AArch64 and LuCI is noarch. Build both from the same exact accepted commit in a firmware-matched OpenWrt SDK. Do not use unrelated snapshot feeds or the old architecture-independent agent recipe. The local package build and test-key verification are not firmware trust or an installation authorization.

See [release qualification](releases.md) for package build, signature, ABI, dependency and exact artifact checks. The owner installs the approved packages manually. Establish fresh disabled V2 configuration, bind the original device and owner using a newly rotated credential, and enable collection only after approved checks. Do not import legacy UCI, preferences or old credential files. Do not assume package-manager conffile behavior resets settings.

Native status reports the protocol and current producer/upload state. Stale or missing configuration cannot be treated as an active V2 service. Retain old signed packages and offline recovery artifacts until the coordinated transition is validated. No firmware flash, router access or installation is part of release preparation. Collector capabilities, schedule and limitations are described in [collectors](collectors.md) and [operations](operations.md).

Historical V1 design and prior measurements are preserved at Git commit `6af0490758eff5f786550f6dbb7bdbb3aa001006`, path `docs/router.md`. They are regression context, not active V2 operating instructions.
