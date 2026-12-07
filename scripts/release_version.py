import argparse
from dataclasses import dataclass
import re
from typing import Optional

NUMBER = r"(?:0|[1-9][0-9]{0,8})"
POSITIVE = r"[1-9][0-9]{0,8}"
APK_VERSION = re.compile(rf"({NUMBER})\.({NUMBER})\.({NUMBER})(?:(?:_(alpha)({NUMBER}))|(?:_(beta)({POSITIVE})))?-r({NUMBER})")
TAG = re.compile(rf"v({NUMBER})\.({NUMBER})\.({NUMBER})(?:-(alpha|beta)\.({POSITIVE}))?")


@dataclass(frozen=True)
class ReleaseVersion:
    version: str
    series: str
    beta: Optional[str]
    alpha: Optional[str] = None

    @classmethod
    def parse(cls, tag: str) -> "ReleaseVersion":
        match = TAG.fullmatch(tag)
        if match is None:
            raise ValueError("Expected vMAJOR.MINOR.PATCH or vMAJOR.MINOR.PATCH-{alpha,beta}.N")
        major, minor, patch, stage, number = match.groups()
        return cls(f"{major}.{minor}.{patch}", f"{major}.{minor}",
                   number if stage == "beta" else None, number if stage == "alpha" else None)

    def require_native_package_release(self) -> None:
        """Require a native V2 release identity for the current APK recipes."""
        if self.version.split(".", 1)[0] != "2":
            raise ValueError("Native V2 packages require a V2 release tag")

    def require_local_alpha_release(self) -> None:
        """Local first-Alpha identity only; no publication or activation authority."""
        if self.version != "2.0.0" or self.alpha != "1":
            raise ValueError("Local Alpha preparation requires v2.0.0-alpha.1")

    def require_private_alpha_update(self) -> None:
        """Ordinary private Preview update, never first cutover or publication."""
        if self.series != "2.0" or self.alpha is None or int(self.alpha) < 2:
            raise ValueError("Private Preview update requires V2.0 Alpha 2 or later")

    def require_local_private_update_candidate(self) -> None:
        """Artifact rehearsal only; this does not establish upgrade compatibility."""
        if self.version == "2.1.0" and self.alpha == "1":
            return
        self.require_private_alpha_update()

    def require_official_release(self) -> None:
        """Publication tag policy only; source, trust and CI gates remain mandatory."""
        if self.version != "2.0.0" or self.beta != "1":
            raise ValueError("Official release blocked: only the initial V2 Beta is in scope")

    def compatible_with_apk(self, installed: str) -> bool:
        """PATCH compatibility within the same V2 environment and supported APK revision."""
        match = APK_VERSION.fullmatch(installed) if isinstance(installed, str) else None
        if match is None or f"{match[1]}.{match[2]}" != self.series:
            return False
        # Historical V1 compatibility fixtures retain their original semantics.
        # Native V2 inventory must never qualify a package for the other environment.
        installed_environment = "beta" if match[4] or match[6] else "production"
        return self.version.split(".", 1)[0] != "2" or (match[8] == "1" and installed_environment == self.environment)

    @property
    def channel(self) -> str:
        return "alpha" if self.alpha is not None else "beta" if self.beta is not None else "stable"

    @property
    def environment(self) -> str:
        return "production" if self.channel == "stable" else "beta"

    @property
    def deployment_channel(self) -> str:
        return "stable" if self.environment == "production" else "beta"

    @property
    def apk_version(self) -> str:
        suffix = f"_alpha{self.alpha}" if self.alpha is not None else f"_beta{self.beta}" if self.beta is not None else ""
        return f"{self.version}{suffix}-r1"


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Print the OpenWrt APK version for a monitor release tag.")
    parser.add_argument("tag")
    parser.add_argument("--official-release", action="store_true",
                        help="Require the initial V2 Beta publication identity (not activation authorization)")
    parser.add_argument("--native-package-release", action="store_true",
                        help="Require a V2 tag for the native package-only build")
    output = parser.add_mutually_exclusive_group()
    output.add_argument("--channel", action="store_true")
    output.add_argument("--deployment-channel", action="store_true")
    args = parser.parse_args()
    try:
        release = ReleaseVersion.parse(args.tag)
        if args.official_release:
            release.require_official_release()
        if args.native_package_release:
            release.require_native_package_release()
        print(release.channel if args.channel else release.deployment_channel if args.deployment_channel else release.apk_version)
    except ValueError as error:
        parser.error(str(error))
