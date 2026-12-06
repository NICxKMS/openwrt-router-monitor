include $(TOPDIR)/rules.mk

PKG_NAME:=nicx-telemetry
# Buildroot development default; official packaging supplies an explicit V2 tag.
PKG_VERSION:=$(or $(NICX_MONITOR_RELEASE_VERSION),2.0.0_alpha0)
PKG_RELEASE:=1
PKG_LICENSE:=MIT

include $(INCLUDE_DIR)/package.mk

define Package/nicx-telemetry
  SECTION:=net
  CATEGORY:=Network
  TITLE:=Outbound privacy-conscious router telemetry
  DEPENDS:=+curl +ca-bundle +jshn +jsonfilter +ubus +uci +rpcd +coreutils-stat +libcurl +libubus +libubox +libuci +libjson-c +libmbedtls +zlib
endef

define Package/nicx-telemetry/description
 Native V2 daemon, supervised collectors and verified HTTPS transport.
 Native nl80211 netlink reads Wi-Fi; ICMP sockets probe IPv4/IPv6 connectivity.
 No iw or ping6 command is required. Optional WireGuard peer statistics use
 wg only for an explicitly configured WireGuard interface.
endef

define Package/nicx-telemetry/conffiles
/etc/config/nicx-telemetry
endef

define Build/Prepare
	$(INSTALL_DIR) $(PKG_BUILD_DIR)
	$(CP) ./src/. $(PKG_BUILD_DIR)/
endef

define Build/Compile
	$(MAKE) -C $(PKG_BUILD_DIR) CC="$(TARGET_CC)" CPPFLAGS="$(TARGET_CPPFLAGS)" CFLAGS="$(TARGET_CFLAGS)" LDFLAGS="$(TARGET_LDFLAGS)" PACKAGE_VERSION="$(PKG_VERSION)-r$(PKG_RELEASE)" OUT="$(PKG_BUILD_DIR)/bin"
endef

define Package/nicx-telemetry/install
	$(INSTALL_DIR) $(1)/etc/config $(1)/etc/hotplug.d/ntp $(1)/etc/init.d $(1)/lib/upgrade/keep.d $(1)/usr/lib/nicx-telemetry $(1)/usr/libexec/rpcd
	$(INSTALL_DATA) ./files/etc/config/nicx-telemetry $(1)/etc/config/nicx-telemetry
	$(INSTALL_DATA) ./files/etc/hotplug.d/ntp/90-nicx-telemetry $(1)/etc/hotplug.d/ntp/90-nicx-telemetry
	$(INSTALL_BIN) ./files/etc/init.d/nicx-telemetry $(1)/etc/init.d/nicx-telemetry
	$(INSTALL_DATA) ./files/lib/upgrade/keep.d/nicx-telemetry $(1)/lib/upgrade/keep.d/nicx-telemetry
	$(INSTALL_DATA) ./files/usr/lib/nicx-telemetry/common.sh $(1)/usr/lib/nicx-telemetry/common.sh
	$(INSTALL_DATA) ./files/usr/lib/nicx-telemetry/channel.sh $(1)/usr/lib/nicx-telemetry/channel.sh
	$(INSTALL_BIN) ./files/usr/libexec/rpcd/nicx.telemetry $(1)/usr/libexec/rpcd/nicx.telemetry
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/bin/nicx-daemon $(PKG_BUILD_DIR)/bin/nicx-capture $(PKG_BUILD_DIR)/bin/nicx-http $(1)/usr/lib/nicx-telemetry/
	printf '%s\n' '$(PKG_VERSION)-r$(PKG_RELEASE)' > $(1)/usr/lib/nicx-telemetry/version
	chmod 644 $(1)/usr/lib/nicx-telemetry/version
	$(INSTALL_DIR) $(1)/etc/nicx-telemetry
	chmod 700 $(1)/etc/nicx-telemetry
endef

$(eval $(call BuildPackage,nicx-telemetry))
