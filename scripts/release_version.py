import argparse
from dataclasses import dataclass
import re
from typing import Optional

NUMBER = r"(?:0|[1-9][0-9]*)"
APK_VERSION = re.compile(rf"({NUMBER})\.({NUMBER})\.({NUMBER})(?:_beta([1-9][0-9]*))?-r([1-9][0-9]*|0)")
TAG = re.compile(rf"v({NUMBER})\.({NUMBER})\.({NUMBER})(?:-beta\.([1-9][0-9]*))?")


@dataclass(frozen=True)
class ReleaseVersion:
    version: str
    series: str
    beta: Optional[str]

    @classmethod
    def parse(cls, tag: str) -> "ReleaseVersion":
        match = TAG.fullmatch(tag)
        if match is None:
            raise ValueError("Expected vMAJOR.MINOR.PATCH or vMAJOR.MINOR.PATCH-beta.N")
        major, minor, patch, beta = match.groups()
        return cls(f"{major}.{minor}.{patch}", f"{major}.{minor}", beta)

    def require_legacy_web_release(self) -> None:
        """The transitional web release pipeline only verifies protocol 1."""
        if not self.series.startswith("1."):
            raise ValueError("Release blocked: native V2 web bundle, schema and readiness gate not yet enabled")

    def require_native_package_release(self) -> None:
        """Require a native V2 release identity for the current APK recipes."""
        if self.version.split(".", 1)[0] != "2":
            raise ValueError("Native V2 packages require a V2 release tag")

    def require_official_release(self) -> None:
        """Fail closed on the transitional native-agent / legacy-web tree."""
        raise ValueError("Official release blocked: native V2 package, web, schema and readiness gates must agree")

    def compatible_with_apk(self, installed: str) -> bool:
        """Both directions of PATCH compatibility; beta suffix and APK revision are independent."""
        match = APK_VERSION.fullmatch(installed) if isinstance(installed, str) else None
        return match is not None and f"{match[1]}.{match[2]}" == self.series

    @property
    def channel(self) -> str:
        return "stable" if self.beta is None else "beta"

    @property
    def apk_version(self) -> str:
        suffix = "" if self.beta is None else f"_beta{self.beta}"
        return f"{self.version}{suffix}-r1"


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Print the OpenWrt APK version for a monitor release tag.")
    parser.add_argument("tag")
    parser.add_argument("--legacy-web-release", action="store_true", help="Fail closed while the native V2 web release gate is incomplete")
    parser.add_argument("--official-release", action="store_true",
                        help="Reject every official release until the coherent V2 release gate is enabled")
    parser.add_argument("--native-package-release", action="store_true",
                        help="Require a V2 tag for the native package-only build")
    args = parser.parse_args()
    try:
        release = ReleaseVersion.parse(args.tag)
        if args.official_release:
            release.require_official_release()
        if args.legacy_web_release:
            release.require_legacy_web_release()
        if args.native_package_release:
            release.require_native_package_release()
        print(release.apk_version)
    except ValueError as error:
        parser.error(str(error))
