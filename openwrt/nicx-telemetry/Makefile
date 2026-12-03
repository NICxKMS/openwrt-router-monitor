include $(TOPDIR)/rules.mk

PKG_NAME:=nicx-telemetry
# Buildroot development default; official packaging supplies an explicit V2 tag.
PKG_VERSION:=$(or $(NICX_MONITOR_RELEASE_VERSION),2.0.0_beta1)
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
 Legacy V1 compatibility files retained until migration cleanup.
 Optional iw and ping6 expose additional capabilities when installed.
endef

define Package/nicx-telemetry/conffiles
/etc/config/nicx-telemetry
endef

define Build/Prepare
	$(INSTALL_DIR) $(PKG_BUILD_DIR)
	$(CP) ./src/. $(PKG_BUILD_DIR)/
endef

define Build/Compile
	$(MAKE) -C $(PKG_BUILD_DIR) CC="$(TARGET_CC)" CPPFLAGS="$(TARGET_CPPFLAGS)" CFLAGS="$(TARGET_CFLAGS)" LDFLAGS="$(TARGET_LDFLAGS)" OUT="$(PKG_BUILD_DIR)/bin"
endef

define Package/nicx-telemetry/install
	$(CP) ./files/* $(1)/
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/bin/nicx-daemon $(PKG_BUILD_DIR)/bin/nicx-capture $(PKG_BUILD_DIR)/bin/nicx-http $(1)/usr/lib/nicx-telemetry/
	printf '%s\n' '$(PKG_VERSION)-r$(PKG_RELEASE)' > $(1)/usr/lib/nicx-telemetry/version
	$(INSTALL_DIR) $(1)/etc/nicx-telemetry
	chmod 700 $(1)/etc/nicx-telemetry
	chmod 755 $(1)/etc/init.d/nicx-telemetry $(1)/usr/libexec/rpcd/nicx.telemetry $(1)/usr/lib/nicx-telemetry/agent.sh $(1)/usr/lib/nicx-telemetry/agent-v2.sh
endef

$(eval $(call BuildPackage,nicx-telemetry))
