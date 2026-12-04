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

# Works when copied into OpenWrt package/ as well as the LuCI feed.
include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
