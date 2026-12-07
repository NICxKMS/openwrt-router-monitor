#!/usr/bin/env python3
"""Exact-base native JIDU supplemental SDK builder for the *paired* monitor APKs.

This is a fail-closed adapter to the firmware repository's supported
scripts/package_build.py. It does NOT run standalone SDK recipe make targets,
copy target libraries, bypass dependency resolution, install APKs or touch a
router. Keep only the exact firmware-trusted native+LuCI pair and original
release-marker contract after authenticating the upstream builder receipt.

Environment:
  JIDU6111_FIRMWARE_REPO       checkout containing scripts/package_build.py
  JIDU6111_FIRMWARE_CHANNEL    stable | development
  JIDU6111_FIRMWARE_TAG        exact installed firmware release tag
  JIDU6111_PINNED_APK3         pinned apk-tools 3.0.11 static verifier
  JIDU6111_MONITOR_JOBS        4 (default) | 8
  JIDU6111_MONITOR_QUALIFY     1 only for offline NONINSTALLABLE test-key mode
"""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tempfile

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/"scripts"))
from apk_identity import verify_apk_pair
from release_trust import official_inputs,FIRMWARE_DER_SHA256,FIRMWARE_PEM_SHA256
from release_version import ReleaseVersion

PACKAGES={
    "nicx-telemetry":"aarch64_cortex-a53",
    "luci-app-nicx-telemetry":"noarch",
}
APKS=("nicx-telemetry","luci-app-nicx-telemetry")


def sha(path):
    with Path(path).open("rb") as stream:
        return hashlib.file_digest(stream,"sha256").hexdigest()


def _read_json(path):
    if path.is_symlink() or not path.is_file() or path.stat().st_size>4*1024*1024:
        raise ValueError("Missing or untrusted native SDK receipt")
    return json.loads(path.read_text())


def _private_parent(path):
    if not path.is_dir() or path.is_symlink():
        raise ValueError("Release output parent must exist as a private directory")
    mode=path.stat()
    if mode.st_uid!=os.getuid() or mode.st_mode&0o022:
        raise ValueError("Release parent cannot be writable by other users")


def _public_der(path):
    return subprocess.check_output(["openssl","pkey","-pubin","-in",str(path),
                                    "-outform","DER"],stderr=subprocess.DEVNULL,timeout=15)


def _private_der(path):
    mode=path.lstat()
    if not stat.S_ISREG(mode.st_mode) or mode.st_uid!=os.getuid() or mode.st_mode&0o077:
        raise ValueError("Operator signer must be a private owner-readable regular file")
    return subprocess.check_output(["openssl","pkey","-in",str(path),"-pubout",
                                    "-outform","DER"],stderr=subprocess.DEVNULL,timeout=15)


def _version(tag):
    parsed=ReleaseVersion.parse(tag)
    parsed.require_native_package_release()
    return parsed.apk_version


def builder_command(firmware_repo,tag,signing_key,output,qualify=False,jobs="4"):
    if jobs not in ("4","8"):
        raise ValueError("Bound native package build to 4 or 8 jobs")
    if not re.fullmatch(r"v[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.]+)?",tag):
        raise ValueError("Invalid pinned firmware release tag")
    channel=os.environ.get("JIDU6111_FIRMWARE_CHANNEL")
    if channel not in ("stable","development"):
        raise ValueError("Exact firmware release channel required")
    cmd=["python3","-B",str(firmware_repo/"scripts/package_build.py"),"build",
         "--channel",channel,"--tag",tag,"--jobs",jobs,"--exact-base",
         "--key",str(signing_key),"--recipe",str(ROOT/"openwrt/luci-app-nicx-telemetry"),
         "--dependency-recipe","nicx-telemetry="+str(ROOT/"openwrt/nicx-telemetry"),
         "--output",str(output)]
    if qualify:
        cmd.extend(("--qualification-public-key",str(ROOT/"scripts/trust/firmware.pub")))
    cmd.append("luci-app-nicx-telemetry")
    return cmd


def preflight(sdk_arg,tag,out_arg,private_arg,public_arg):
    version=_version(tag)
    head=subprocess.check_output(["git","-C",str(ROOT),"rev-parse","HEAD"],text=True).strip()
    if re.fullmatch(r"[a-f0-9]{40}",head) is None:
        raise ValueError("Exact monitor source SHA unavailable")
    if subprocess.check_output(["git","-C",str(ROOT),"status","--porcelain"],text=True).strip():
        raise ValueError("Commit all source edits before compiling signed packages")
    sdk=Path(sdk_arg).resolve(strict=True)
    if not sdk.is_dir():
        raise ValueError("Expected exact archived firmware SDK directory")
    record=_read_json(sdk/"identity.json")
    build=record.get("build",{})
    if (build.get("architecture")!="aarch64_cortex-a53"
            or build.get("board")!="jiorouter,ax6000-jidu6111"
            or build.get("target")!="qualcommbe/ipq95xx"
            or build.get("key_sha256")!=FIRMWARE_PEM_SHA256
            or re.fullmatch(r"[a-f0-9]{32}",str(build.get("build_id")))==None):
        raise ValueError("Firmware SDK identity incompatible with the installed JIDU")
    for filename in ("sdk.tar.zst","recipes.tar.zst"):
        file=sdk/filename
        if file.is_symlink() or not file.is_file() or sha(file)!=record["artifacts"].get(filename):
            raise ValueError("Firmware SDK archive differs from verified retained snapshot")
    fw_value=os.environ.get("JIDU6111_FIRMWARE_REPO")
    fw_tag=os.environ.get("JIDU6111_FIRMWARE_TAG")
    if not fw_value or not fw_tag:
        raise ValueError("Pinned firmware builder checkout and release tag required")
    firmware=Path(fw_value).resolve(strict=True)
    builder=firmware/"scripts/package_build.py"
    if builder.is_symlink() or not builder.is_file():
        raise ValueError("Expected supported firmware supplemental package builder")
    sys.path.insert(0,str(firmware/"scripts"))
    import package_build
    if sdk.resolve()!=((package_build.build_root()/"sdk"/build["build_id"]).resolve()):
        raise ValueError("Supplied SDK does not belong to the firmware build cache")
    requested=Path(out_arg).expanduser().absolute()
    _private_parent(requested.parent.resolve(strict=True))
    output=requested.parent.resolve(strict=True)/requested.name
    if output.exists() or output.is_symlink():
        raise ValueError("Choose a new release output directory")
    for forbidden in (sdk,ROOT,firmware,package_build.build_root()):
        if output==forbidden or output.is_relative_to(forbidden):
            raise ValueError("Release output must be outside source and compiler workspaces")
    public=Path(public_arg).resolve(strict=True)
    signkey=Path(private_arg).resolve(strict=True)
    tool=os.environ.get("JIDU6111_PINNED_APK3")
    if not tool:
        raise ValueError("Independently pinned apk3 verifier required")
    apk,firmware_key,pin=official_inputs(Path(tool).resolve(strict=True))
    if _public_der(firmware_key)!=_public_der(ROOT/"scripts/trust/firmware.pub"):
        raise ValueError("Pinned firmware public trust mismatch")
    actual_signer=hashlib.sha256(_private_der(signkey)).hexdigest()
    given_public=hashlib.sha256(_public_der(public)).hexdigest()
    if actual_signer!=given_public:
        raise ValueError("Private and public signer identity mismatch")
    qualify=os.environ.get("JIDU6111_MONITOR_QUALIFY")=="1"
    if os.environ.get("JIDU6111_MONITOR_QUALIFY","") not in ("","1"):
        raise ValueError("Only explicit offline qualifier flag supported")
    if qualify== (actual_signer==pin):
        raise ValueError("Official releases require firmware trust; test mode requires a distinct test key")
    jobs=os.environ.get("JIDU6111_MONITOR_JOBS","4")
    builder_command(firmware,fw_tag,signkey,output,qualify,jobs)
    # The live reserve/inode check runs BEFORE any output or scratch creation.
    subprocess.run(["python3","-B",str(ROOT/"scripts/check-build-space.py"),
                    str(sdk),str(output)],check=True,
                   stdout=subprocess.DEVNULL,timeout=30)
    return dict(version=version,head=head,sdk=sdk,build=build,firmware=firmware,
                fw_tag=fw_tag,output=output,public=public,signkey=signkey,
                apk=apk,public_digest=actual_signer,qualify=qualify,jobs=jobs,
                pkg_builder=package_build)


def verify_native_output(path,details):
    receipt_name="qualification.json" if details["qualify"] else "firmware.json"
    receipt=_read_json(path/receipt_name)
    if receipt.get("build")!=details["build"] or receipt.get("tag")!=details["fw_tag"]:
        raise ValueError("Native builder returned another firmware/sdk release")
    if receipt.get("exact_base") is not True or bool(receipt.get("qualification_only"))!=details["qualify"]:
        raise ValueError("Native builder failed same-firmware or signing trust policy")
    provenance={name:details["pkg_builder"].recipe_provenance(ROOT/"openwrt"/name)
                for name in APKS}
    if receipt.get("recipes")!=provenance:
        raise ValueError("Built native recipe source tree differs")
    version=details["version"]
    packages={f"{name}-{version}.apk":{"name":name,"version":version,"arch":arch}
              for name,arch in PACKAGES.items()}
    apks={p.name for p in path.glob("*.apk")}
    if apks!=set(packages):
        raise ValueError("Expected exactly native and LuCI, no unrelated APKs")
    assets=receipt.get("assets")
    if type(assets) is not dict or set(assets)!={*apks,"packages.adb"}:
        raise ValueError("Native firmware build contained unexpected assets")
    for name,digest in assets.items():
        f=path/name
        if f.is_symlink() or not f.is_file() or sha(f)!=digest:
            raise ValueError("Native builder asset checksum mismatch")
    verify_apk_pair(path,packages,details["apk"],details["public"],
                    details["public_digest"],details["head"])
    # The signed package index must independently verify too, not just APKs.
    with tempfile.TemporaryDirectory(prefix="nicx-native-index-") as temp:
        k=Path(temp)/"keys";k.mkdir()
        shutil.copyfile(details["public"],k/"operator.pub")
        subprocess.run([str(details["apk"]),"--network=no","--keys-dir",str(k),
                        "verify",str(path/"packages.adb")],
                       capture_output=True,check=True,timeout=30)
    return packages,receipt


def stage_release_output(upstream,verified,packages,details):
    """Preserve the exact five-file legacy release candidate contract.

    Native source/SDK/index/receipt must be verified BEFORE this step; only
    native+LuCI APKs and three original markers are admissible to release
    callers, including verify-beta-candidate.py. Qualification test keys
    remain NONINSTALLABLE by signature, not by an extra copied marker.
    """
    verified.mkdir(mode=0o700)
    for name in sorted(packages):
        shutil.copyfile(upstream/name,verified/name)
    (verified/"SOURCE_COMMIT").write_text(details["head"]+"\n")
    (verified/"SIGNING_KEY_SHA256").write_text(details["public_digest"]+"\n")
    checks="".join(f"{sha(verified/name)}  {name}\n" for name in sorted(packages))
    (verified/"SHA256SUMS").write_text(checks)
    expected=set(packages)|{"SOURCE_COMMIT","SIGNING_KEY_SHA256","SHA256SUMS"}
    if {x.name for x in verified.iterdir()}!=expected:
        raise ValueError("Unexpected file in sealed pair candidate")


def run(argv):
    if len(argv)!=5:
        raise ValueError("Expect exactly SDK_ARCHIVE MONITOR_TAG NEW_OUTPUT PRIVATE_SIGNER PUBLIC_SIGNER")
    details=preflight(*argv)
    # This is the only supported build. Upstream firmware builder checks the
    # exact SDK, dependency closure, base inventory and signed output itself.
    with tempfile.TemporaryDirectory(prefix=".nicx-monitor-pair-",dir=details["output"].parent) as temp:
        scratch=Path(temp)
        upstream=scratch/"native-output"
        verified=scratch/"verified"
        cmd=builder_command(details["firmware"],details["fw_tag"],details["signkey"],
                            upstream,details["qualify"],details["jobs"])
        env=dict(os.environ,KEEP_SUPERSEDED="1",KEEP_FAILED="1",
                 NICX_MONITOR_RELEASE_VERSION=details["version"].removesuffix("-r1"),
                 LC_ALL="C")
        # Native SDK build commands can include the operator's signer path.
        # Preserve diagnostics privately on failure; never stream those paths.
        buildlog=scratch/"native-build.log"
        with buildlog.open("xb") as log:
            buildlog.chmod(0o600)
            completed=subprocess.run(cmd,cwd=details["firmware"],env=env,
                                     stdin=subprocess.DEVNULL,stdout=log,
                                     stderr=subprocess.STDOUT,check=False,timeout=2400)
        if completed.returncode:
            failed=details["output"].with_suffix(".failed-build.log")
            if failed.exists() or failed.is_symlink():
                raise ValueError("Private failed-build log path already exists")
            fd=os.open(failed,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
            with os.fdopen(fd,"wb") as dest,buildlog.open("rb") as src:
                shutil.copyfileobj(src,dest)
            raise RuntimeError("Native firmware builder failed; inspect private retained log")
        packages,receipt=verify_native_output(upstream,details)
        subprocess.run(["python3","-B",str(ROOT/"scripts/check-build-space.py"),
                        str(details["sdk"]),str(details["output"])],
                       check=True,stdout=subprocess.DEVNULL,timeout=30)
        # The exact native firmware receipt/index were authenticated in
        # verify_native_output. Keep them outside final output; the Beta
        # candidate verifier accepts EXACTLY two APKs plus three markers.
        stage_release_output(upstream,verified,packages,details)
        if details["output"].exists() or details["output"].is_symlink():
            raise ValueError("Output path appeared before atomic commit")
        verified.rename(details["output"])
        print("Signed exact native+LuCI pair verified for original source SHA; " +
              ("offline TEST KEY ONLY." if details["qualify"] else "firmware-trusted."))


if __name__=="__main__":
    try:
        run(sys.argv[1:])
    except (OSError,ValueError,RuntimeError,KeyError,subprocess.SubprocessError) as error:
        # Never emit argv, signer's private pathname, or captured package logs.
        print("Monitor supplemental package build stopped: "+type(error).__name__,file=sys.stderr)
        sys.exit(1)
