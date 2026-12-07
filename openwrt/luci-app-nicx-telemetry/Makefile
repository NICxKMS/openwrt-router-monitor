include $(TOPDIR)/rules.mk

# Buildroot development default; official packaging supplies an explicit V2 tag.
PKG_VERSION:=$(or $(NICX_MONITOR_RELEASE_VERSION),2.0.0_alpha0)
PKG_RELEASE:=1

LUCI_TITLE:=LuCI support for Nicx router telemetry
LUCI_DEPENDS:=+luci-base +nicx-telemetry
# Keep the dashboard and native runtime from different releases from mixing.
LUCI_EXTRA_DEPENDS:=nicx-telemetry (=$(PKG_VERSION)-r$(PKG_RELEASE))
LUCI_PKGARCH:=all
PKG_LICENSE:=MIT

# Publish exact source-authored CSS/JS bytes. The firmware-native supplemental
# builder otherwise defaults to jsmin/csstidy, breaking the immutable static
# payload/source verification (and may create stray *.js.o/*.css.o artifacts).
# Recipe-local settings are fingerprinted by the native SDK cache, so a new
# object group is compiled instead of silently reusing a previously minified
# package. Do not override other system LuCI packages or full-firmware flags.
LUCI_MINIFY_JS:=0
LUCI_MINIFY_CSS:=0

# LuCI copies the source tree with its existing file modes. Git does not
# preserve non-executable permission bits, so normalize only the four
# public static payload files in the staged package, not the checkout.
define Build/Prepare/luci-app-nicx-telemetry
	chmod 0644 "$(PKG_BUILD_DIR)/htdocs/luci-static/resources/nicx-telemetry.css" \
		"$(PKG_BUILD_DIR)/htdocs/luci-static/resources/view/nicx-telemetry.js" \
		"$(PKG_BUILD_DIR)/root/usr/share/luci/menu.d/luci-app-nicx-telemetry.json" \
		"$(PKG_BUILD_DIR)/root/usr/share/rpcd/acl.d/luci-app-nicx-telemetry.json"
endef

# Works when copied into OpenWrt package/ as well as the LuCI feed.
include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
