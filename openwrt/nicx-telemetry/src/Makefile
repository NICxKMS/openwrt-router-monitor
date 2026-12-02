# Target native build; the OpenWrt package recipe supplies TARGET_CC,
# TARGET_CPPFLAGS/CFLAGS/LDFLAGS and an isolated output directory.
CC ?= cc
OUT ?= build
CFLAGS ?= -Os
WARNINGS := -std=c11 -Wall -Wextra -Wpedantic -Werror -Wconversion -Wshadow -Wformat=2
HARDEN := -fPIE -fstack-protector-strong -ffunction-sections -fdata-sections
LINK_HARDEN := -pie -Wl,-z,relro,-z,now,--gc-sections
HEADERS := $(wildcard *.h)
CORE := core.c readers.c clock.c pressure.c process-cpu.c process-memory.c \
	service-packages.c routing.c services.c connectivity.c hardware.c kernel-memory.c qdisc.c
CAPTURE := adguard.c wireguard.c capture-main.c qualcomm.c package-inventory.c wifi.c package-graph.c $(CORE) \
	discovery.c service-roots.c routing-ubus.c services-ubus.c log-feed.c event.c
TRANSPORT := http-protocol.c credential.c clock.c
DAEMON := daemon-main.c daemon.c qualcomm.c diagnostic.c event.c log-reader.c \
	inventory.c scope.c config.c driver.c structural.c upload.c sender.c \
	$(TRANSPORT) control-wire.c retry.c spool.c child.c health.c governor.c \
	runtime.c dispatch.c schedule.c $(filter-out clock.c,$(CORE)) core-wire.c loop.c

.PHONY: all
all: $(OUT)/nicx-daemon $(OUT)/nicx-capture $(OUT)/nicx-http

$(OUT):
	mkdir -p "$@"

$(OUT)/nicx-daemon: $(DAEMON) $(HEADERS) Makefile | $(OUT)
	$(CC) $(CPPFLAGS) $(CFLAGS) $(WARNINGS) $(HARDEN) $(DAEMON) $(LDFLAGS) $(LINK_HARDEN) -luci -lubox -ljson-c -lmbedcrypto -lz -lm -o "$@"

$(OUT)/nicx-capture: $(CAPTURE) $(HEADERS) Makefile | $(OUT)
	$(CC) $(CPPFLAGS) $(CFLAGS) $(WARNINGS) $(HARDEN) -DNV_LOG_PARSE_ONLY $(CAPTURE) $(LDFLAGS) $(LINK_HARDEN) -lubus -lubox -lmbedcrypto -ljson-c -lcurl -lm -o "$@"

$(OUT)/nicx-http: http-main.c $(TRANSPORT) $(HEADERS) Makefile | $(OUT)
	$(CC) $(CPPFLAGS) $(CFLAGS) $(WARNINGS) $(HARDEN) http-main.c $(TRANSPORT) $(LDFLAGS) $(LINK_HARDEN) -lcurl -lz -o "$@"
