"""Validate native Preview isolation; generate a temporary exact-bundle config."""
import argparse
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PRODUCTION_ORIGIN = "https://router.nicx.me"
PREVIEW_ORIGIN = "https://beta.router.nicx.me"
FALLBACK_ORIGIN = "https://beta-nicx-router-monitor.nicx.workers.dev"


def validate(config, *, native_only=False):
    production = config["vars"]
    preview = config["previews"]["vars"]
    if config["name"] != "nicx-router-monitor" or "env" in config:
        raise ValueError("Expected one Worker with native Previews")
    if not config.get("preview_urls"):
        raise ValueError("Native Preview URLs must be enabled")
    for target in (production, preview):
        if not re.fullmatch(r"https://[a-z0-9]{20}\.supabase\.co", target["SUPABASE_URL"]):
            raise ValueError("Invalid Supabase target")
        expected = {"SUPABASE_URL", "APP_ORIGIN"}
        if not native_only:
            expected.add("DATABASE_CRON_OWNS_MAINTENANCE")
        if target is preview:
            expected.add("PREVIEW_FALLBACK_ORIGIN")
        if set(target) != expected:
            raise ValueError("Unexpected environment variables")
    if production["SUPABASE_URL"] == preview["SUPABASE_URL"] or preview["APP_ORIGIN"] != PREVIEW_ORIGIN:
        raise ValueError("Preview must use its own database and origin")
    if preview["PREVIEW_FALLBACK_ORIGIN"] != FALLBACK_ORIGIN:
        raise ValueError("Unexpected Preview fallback origin")
    if config["routes"] != [{"pattern": "router.nicx.me", "custom_domain": True, "previews_enabled": True}]:
        raise ValueError("Expected the production custom domain with Preview routing enabled")
    prod_ids = {r["namespace_id"] for r in config["ratelimits"]}
    preview_ids = {r["namespace_id"] for r in config["previews"]["ratelimits"]}
    if prod_ids & preview_ids or not preview_ids:
        raise ValueError("Preview rate limit namespace must be isolated")
    if "triggers" in config["previews"]:
        raise ValueError("Native Previews do not support cron triggers")
    if native_only:
        validate_native_bindings(config)
    return PREVIEW_ORIGIN


def validate_native_bindings(config):
    """The proposed V2-only release shape, not an active runtime switch.

    Fail closed on additional bindings: copying only vars and rate limits
    cannot make an unknown top-level resource safe for a native Preview.
    The legacy validation path remains until coherent retirement is approved.
    """
    expected_top = {"$schema", "name", "account_id", "main",
                    "compatibility_date", "workers_dev", "routes", "assets",
                    "triggers", "ratelimits", "vars", "previews",
                    "observability", "preview_urls"}
    expected_preview = {"ratelimits", "observability", "vars"}
    if (set(config) != expected_top
            or set(config["previews"]) != expected_preview):
        raise ValueError("Unexpected native Worker or Preview bindings")
    if (config["vars"]["APP_ORIGIN"] != PRODUCTION_ORIGIN
            or config["preview_urls"] is not True
            or config["workers_dev"] is not True):
        raise ValueError("Unexpected native Worker origin or routing")
    if config["triggers"] != {"crons": ["*/5 * * * *"]}:
        raise ValueError("Unexpected native Production maintenance schedule")
    if (config["observability"] != {"enabled": False}
            or config["previews"]["observability"] != {"enabled": False}):
        raise ValueError("Unexpected native observability configuration")
    if config["assets"] != {"directory": "../dashboard/dist", "binding": "ASSETS",
                           "not_found_handling": "single-page-application",
                           "run_worker_first": ["/api/*"]}:
        raise ValueError("Unexpected native dashboard asset routing")
    policies = []
    for target in (config, config["previews"]):
        limits = target["ratelimits"]
        if not isinstance(limits, list) or len(limits) != 1:
            raise ValueError("Expected one native API rate limiter")
        limiter = limits[0]
        if (not isinstance(limiter, dict)
                or set(limiter) != {"name", "namespace_id", "simple"}
                or limiter["name"] != "API_RATE_LIMITER"
                or not isinstance(limiter["namespace_id"], str)
                or not re.fullmatch(r"[1-9][0-9]*", limiter["namespace_id"])
                or limiter["simple"] != {"limit": 120, "period": 60}):
            raise ValueError("Unexpected native API rate policy")
        policies.append(limiter["namespace_id"])
    if policies[0] == policies[1]:
        raise ValueError("Preview rate limit namespace must be isolated")


def bundle_config(config, bundle, *, native_only=False):
    validate(config, native_only=native_only)
    bundle = bundle.resolve(strict=True)
    worker, dashboard = bundle / "worker.js", bundle / "dashboard"
    if not worker.is_file() or not (dashboard / "index.html").is_file():
        raise ValueError("Missing verified release bundle")
    # Also replace the top-level binding values in this temporary config.
    # Even accidental inheritance cannot reach production resources.
    # Never carry production routes or cron triggers into a Preview command.
    result = dict(config)
    for key in ("$schema", "routes", "triggers"):
        result.pop(key, None)
    result["vars"] = dict(config["previews"]["vars"])
    result["ratelimits"] = config["previews"]["ratelimits"]
    result["main"] = str(worker)
    result["assets"] = dict(config["assets"], directory=str(dashboard))
    result["no_bundle"] = True
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--bundle", type=Path)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    config = json.loads((ROOT / "apps/worker/wrangler.jsonc").read_text())
    origin = validate(config)
    if args.check:
        if args.bundle or args.output:
            parser.error("--check does not accept bundle paths")
    elif args.bundle and args.output:
        args.output.write_text(json.dumps(bundle_config(config, args.bundle), indent=2))
    else:
        parser.error("Supply --check or both --bundle and --output")
    print(origin)


if __name__ == "__main__":
    main()
