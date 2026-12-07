# Maintained dashboard design system

The dashboard uses one maintained set of semantic light/dark tokens in
`src/styles.css`, task-specific layout styles, and shared controls in
`src/components/ui/primitives.tsx`. Native HTML controls and inline SVG are
preferred; named Lucide imports support existing icons. The old shadcn
generator metadata did not describe these tokens or an active generation
workflow. Do not introduce a second palette, component family, or
generator-driven dependency set. Review proposed components against the
maintained roles, keyboard/focus behavior, responsive fixtures and the
production asset closure before adding dependencies.

Use the pinned workspace lockfile and Node/pnpm versions. ES2022 is a
compilation target, not a guarantee of every browser API or engine. Verify
actual supported clients, including narrow layouts and both themes.
The production fixture uses generated response headers; development rendering
alone cannot verify the deployed policy. Keep fonts and product assets local.


## Local fixture qualification

Development may use the serve-only `NICX_DEV_ENV_DIR` override. Production
build configuration uses the dashboard directory and explicit build-mode
environment values. Never use a development override as proof of a release
channel. Missing public configuration is a distinct runtime setup view;
refused configuration stays a build-time failure.

Run the production browser fixture with `NICX_PROFILE=1 pnpm test:browser`
from the repository root. Set `NICX_EXTRA_VIEWPORTS=1` for the additional
viewport matrix. The fixture serves the emitted headers over loopback and
uses synthetic data, not a deployed backend. A separate unconfigured build
can be checked with `tests/browser/verify-setup-view.mjs` using an absolute
artifact path and a fresh evidence directory. Measure matched manual and
automatic chunks with `tests/browser/measure-dashboard-build.mjs`; report
file-wise gzip separately from local browser transfer. These checks do not
establish screen-reader, physical-device or unsupported-engine behavior.
